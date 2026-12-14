import { GOAL_LABEL, type Goal } from "../ads/goals";
import { preferApi } from "../ads/source";
import "server-only";
import { ALERT_TITLE } from "../listingWatch/kinds";
import { namedDetail } from "../alertEmail";
import { cachedSellerNames } from "./sellerNames";
import { brandsToChase, type BrandSummary } from "../brandMap";
import { getKeepa } from "../keepa/client";
import { withAdsDefaults } from "../pl/adsDefaults";
import { LAUNCH_STEPS } from "../pl/launch";
import { evaluate } from "../pl/gatekeeper";
import { spApiConfigFromEnv } from "../spapi/client";
import { brandSummaries } from "./brandMap";
import { db, must, selectAll } from "./db";
import { favouritesWithLatest } from "./favourites";
import { memo } from "./memo";
import { reimbFacts } from "./reimb";
import { listCandidates } from "./pl";
import { stockLevels } from "./stock";
import { restockNow } from "./restock";
import { duplicateReceipts } from "./stockDuplicates";
import { listingScores } from "./listingOptimiser";
import { amazonWatchFacts } from "./amazonWatch";
import { backupFacts } from "./backups";
import type { BackupProblem } from "../backups";
import { competitorFacts } from "./competitors";
import { defenceFacts } from "./reverseAsin";
import { visibilityFacts } from "./visibility";
import { watchSettings } from "./listingWatch";
import { businessSettings } from "./business";
import { listingScope, topFixes } from "../listing/optimiser";
import { TODAY_CACHE } from "./http";

/**
 * Today's "Next steps": rule-based (no AI) jobs worth doing now. gatherFacts() reads the data;
 * buildSteps() is pure (every rule is unit-tested on plain facts); todaySteps() ranks them and
 * drops what you snoozed or dismissed (today_step_state).
 *
 * Each step carries a fingerprint of the condition behind it: "Done" stores it, and a dismissed
 * step only comes back when the fingerprint changes (a new import, another proposal, a gate filled).
 */

export type Workspace = "System" | "Ads" | "Stock" | "Money" | "Private label" | "Wholesale";

export interface NextStep {
  /** Stable per job: `ads:import`, `stock:reorder:<item>`, `pl:<candidate>`… */
  id: string;
  workspace: Workspace;
  title: string;
  /** One or two plain sentences with the real numbers. */
  why: string;
  minutes: number;
  /** 0 system (first), 1 high, 2 medium, 3 low. */
  priority: 0 | 1 | 2 | 3;
  /** When the condition started: older first within a priority. */
  since: string;
  cta: { label: string; href: string };
  help?: { label: string; href: string };
  /** One-click fixes done in WS itself (POST `href` with `json`); the card offers Undo when the reply names an `undo` URL. */
  actions?: { label: string; href: string; json: Record<string, unknown> }[];
  fingerprint: string;
  /** Steps sharing a group are alternatives: only the first one not hidden is shown. */
  group?: string;
}

export interface Milestone { asin: string; product: string; key: string; date: string; title: string }

export interface TodayFacts {
  system: {
    /** The last nightly Qogita pull, null when none is recorded. */
    cron: { lastAt: string; error: string | null } | null;
    keepa: { available: boolean; tokensLeft: number | null; refillRate: number | null };
    spapi: { configured: boolean; lastSyncAt: string | null; error: string | null };
  };
  ads: {
    /** imported_at of the newest bulk file. */
    lastBulkImport: string | null;
    /** Products with campaigns that aren't archived (enabled: at least one enabled in the last import). */
    products: { asin: string; title: string | null; enabled: boolean }[];
    launches: { asin: string; title: string | null; startDate: string; plan: { from: string; title: string; detail: string }[] }[];
    proposals: { asin: string | null; title: string | null; rule: string; createdAt: string }[];
    /** Open review-tracker alerts (rating down 0.1+, a new 1- or 2-star rating). */
    reviewAlerts?: { id: string; asin: string; title: string | null; kind: "rating_drop" | "low_rating"; detail: string; createdAt: string }[];
    /** Open listing-watch alerts (possible hijacker, Buy Box lost, undercut, no Buy Box). */
    listingAlerts?: { id: string; asin: string; title: string | null; kind: string; detail: string; createdAt: string }[];
    /** Open goal suggestions: a launch plan reached a new phase (Launch, then Grow). */
    goalSuggestions?: { id: string; asin: string; title: string | null; from: string; to: string; reason: string; createdAt: string }[];
  };
  stock: {
    missingCosts: { purchaseId: string; name: string; asin: string; supplier: string | null; units: number; orderedOn: string; landed: number | null; unitCost: number | null }[];
    /** The restock plan's SKUs to act on today: out of stock while selling, send now, reorder now. */
    restock: { key: string; itemId: string | null; name: string; sku: string; status: "out" | "send_now" | "reorder_now"; why: string; atRisk: number; send: { qty: number; by: string } | null; reorder: { qty: number; by: string; cash: number | null } | null }[];
    /** A manual receipt matching a Tracker receipt (item, supplier, quantity, within 14 days). */
    duplicates?: { manualId: string; name: string; sku: string; supplier: string | null; quantity: number; manualDate: string; trackerDate: string; correction?: { id: string; quantity: number; date: string } | null }[];
  };
  /** Own-brand listings with an Amazon listing issue or an optimiser score under 60 (absent before the migration). */
  listings?: { asin: string; title: string | null; score: number | null; errors: number; warnings: number; fix: string | null }[];
  /** Amazon changes not yet read, and rules due a re-check (Settings → Amazon → Rules we depend on). */
  /** Competitor changes not yet seen, one per product (Step 7.5). */
  competitors?: { asin: string; title: string | null; count: number; summary: string; opportunity: boolean }[];
  /** Reverse ASIN defence alerts (Step 7.7): unseen, by product. */
  defence?: { asin: string; title: string | null; count: number; summary: string }[];
  /** Search visibility alerts (Step 7.8): unseen, by product. */
  visibility?: { asin: string; title: string | null; count: number; summary: string }[];
  /** Backup problems (Step 8.0): a failed or stale backup, a failed or overdue restore test (absent before the migration). */
  backups?: BackupProblem[];
  amazon?: { changes: { id: string; source: string; label: string; detectedAt: string; added: number; removed: number }[]; recheck: { id: string; rule: string }[] };
  /** Money → Profit → Reimbursements: open possible claims (absent before the migration). */
  money?: { reimb: { open: number; value: number; dueIn7: number; nearest: string | null } | null };
  pl: {
    candidates: {
      id: string; name: string; status: "draft" | "researching" | "samples"; updatedAt: string;
      verdict: { cls: "pass" | "warn" | "fail" | "empty"; title: string };
      score: number; answered: number;
      gates: { n: string; title: string; status: "pass" | "warn" | "fail" | "empty" }[];
      /** Launch checklist: the first step not done (key), and how many are done. */
      nextLaunchStep: string | null; launchDone: number;
    }[];
    leads: { candidateId: string; candidate: string; toContact: number; best: number | null; awaiting: number; oldestContacted: string | null }[];
  };
  wholesale: {
    /** Brands you applied for (status applied), with the date you applied. */
    applied: { key: string; brand: string; since: string | null; held: number }[];
    /** The best brands to apply for (Home's "Brands to chase"), best first. */
    toChase: { key: string; brand: string; pass: number; warn: number; avgSellers: number | null }[];
    shortlist: { outdated: number; total: number; oldest: string | null };
  };
}

/** Keepa tokens under this: say so before a big run. */
export const KEEPA_LOW = 100;
/** A bulk file older than this needs refreshing. */
export const BULK_STALE_DAYS = 7;
/** The nightly pull runs at 03:00: older than this, it missed a night. */
const CRON_STALE_H = 36;
/** The Amazon sync runs daily. */
const SYNC_STALE_H = 48;
/** Today shows the reimbursements line when the open possible claims are worth more than this (or a deadline is near). */
export const REIMB_STEP_GBP = 10;
/** Messaged suppliers with no quote after this many days: chase them. */
const CHASE_DAYS = 7;

const DAY = 86_400_000;
const dayOf = (iso: string) => iso.slice(0, 10);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${dayOf(b)}T12:00:00Z`) - Date.parse(`${dayOf(a)}T12:00:00Z`)) / DAY);
/** "19 Oct". */
export const shortDate = (iso: string) => new Date(`${dayOf(iso)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const gbp = (n: number) => `£${n.toFixed(2)}`;
const ago = (from: string, today: string) => { const d = daysBetween(from, today); return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`; };

/** A product's name for a title: up to the first comma, bar or dash ("Dog Seat Belt for Car"). */
export function shortName(title: string | null | undefined, fallback: string): string {
  const t = (title ?? "").split(/\s[|–—-]\s|[,|(]/)[0].trim();
  if (!t) return fallback;
  return t.length > 48 ? `${t.slice(0, 45).trimEnd()}…` : t;
}

/** What each launch checklist step asks you to do next. */
const LAUNCH_ACTION: Record<string, string> = {
  samples_ordered: "Order samples", samples_received: "Chase the samples", sample_chosen: "Choose a sample",
  trademark_filed: "File the trademark", po_placed: "Place the PO", inspection_booked: "Book the pre-shipment inspection",
  inspection_passed: "Get the inspection passed", shipped: "Ship the order", at_fba: "Check the stock reached FBA",
  listing_written: "Write the listing", listing_live: "Put the listing live", ads_launched: "Launch the ads", first_review: "Get the first review",
};

const RULE_WORDS: Record<string, string> = {
  bid_down: "bid-down", bid_up: "bid-up", negative: "negative", harvest: "harvest", pause: "pause", placement: "placement change", budget: "budget change",
  revive: "revive", ngram_negative: "n-gram negative", ngram_winner: "n-gram winner", stock_guard: "stock guard", vis_strong: "visibility ease-off", vis_slipping: "visibility slipping",
  ranked: "rank keyword", slipping: "slipping keyword",
};

/**
 * An Ads launch's milestones, from its start date: the week-1 review, then the plan's own steps
 * (bid changes from day 14, the lower target from day 28, steady from day 49).
 */
export function milestones(l: TodayFacts["ads"]["launches"][number]): Milestone[] {
  const product = shortName(l.title, l.asin);
  const at = (i: number, d: number) => l.plan[i]?.from ?? addDays(l.startDate, d);
  return [
    { asin: l.asin, product, key: "week1", date: addDays(l.startDate, 7), title: `Week-1 review for ${product}` },
    { asin: l.asin, product, key: "bids", date: at(1, 14), title: `Bid changes start for ${product}` },
    { asin: l.asin, product, key: "target", date: at(2, 28), title: `Lower ${product}'s target ACoS` },
    { asin: l.asin, product, key: "steady", date: at(3, 49), title: `Switch ${product} to steady` },
  ];
}

const MILESTONE_WHY: Record<string, (l: TodayFacts["ads"]["launches"][number], m: Milestone) => string> = {
  week1: (l) => `The campaigns went live on ${shortDate(l.startDate)}. Check spend is pacing to budget, approve harvests and clear-cut negatives; bid changes stay held until ${shortDate(addDays(l.startDate, 14))}.`,
  bids: (l) => `Two weeks in (since ${shortDate(addDays(l.startDate, 14))}): ${l.plan[1]?.detail ?? "bid-down proposals start for keywords with 10+ clicks far over target."}`,
  target: (l) => `Four weeks in: ${l.plan[2]?.detail ?? "lower the launch target ACoS by 5 points."}`,
  steady: (l) => `Seven weeks in: ${l.plan[3]?.detail ?? "switch the product's phase to steady."}`,
};

/** Every step the facts call for, unranked and before snoozes and dismissals. */
export function buildSteps(f: TodayFacts, now: Date): NextStep[] {
  const today = now.toISOString().slice(0, 10);
  const nowIso = now.toISOString();
  const out: NextStep[] = [];

  /* ---------- System: first ---------- */
  const cron = f.system.cron;
  if (!cron) {
    out.push({ id: "system:cron", workspace: "System", title: "Check the nightly cron", why: "No nightly Qogita pull has been recorded, so nothing is re-screened overnight.", minutes: 5, priority: 0, since: nowIso,
      cta: { label: "Open Qogita pulls", href: "/new-run?tab=qogita" }, fingerprint: "none" });
  } else if (cron.error) {
    out.push({ id: "system:cron", workspace: "System", title: "Fix the failed nightly pull", why: `The nightly Qogita pull on ${shortDate(cron.lastAt)} failed: ${cron.error}.`, minutes: 10, priority: 0, since: cron.lastAt,
      cta: { label: "Open Qogita pulls", href: "/new-run?tab=qogita" }, fingerprint: `error:${cron.lastAt}` });
  } else if (now.getTime() - Date.parse(cron.lastAt) > CRON_STALE_H * 3_600_000) {
    out.push({ id: "system:cron", workspace: "System", title: "The nightly cron missed a night", why: `The last nightly Qogita pull ran on ${shortDate(cron.lastAt)} (${ago(cron.lastAt, today)}); it should run every night at 03:00.`, minutes: 10, priority: 0, since: cron.lastAt,
      cta: { label: "Open Qogita pulls", href: "/new-run?tab=qogita" }, fingerprint: `stale:${cron.lastAt}` });
  }
  const k = f.system.keepa;
  if (k.available && k.tokensLeft != null && k.tokensLeft < KEEPA_LOW) {
    const wait = k.refillRate ? Math.ceil((KEEPA_LOW - k.tokensLeft) / k.refillRate) : null;
    out.push({ id: "system:keepa", workspace: "System", title: "Keepa tokens are low", minutes: 1, priority: 0, since: nowIso,
      why: `${plural(k.tokensLeft, "token")} left${k.refillRate ? `, refilling ${k.refillRate} a minute` : ""}.${wait ? ` Hold big runs for about ${plural(wait, "minute")}.` : ""}`,
      cta: { label: "See runs", href: "/runs" }, help: { label: "Show me how", href: "/help/concepts/keepa-tokens" },
      // Comes back the next day it's still low.
      fingerprint: `low:${today}` });
  }
  const sp = f.system.spapi;
  if (!sp.configured) {
    out.push({ id: "system:spapi", workspace: "System", title: "Reconnect SP-API", why: "The SP-API keys aren't set, so gating checks, fees and the Amazon sync are off.", minutes: 10, priority: 0, since: nowIso,
      cta: { label: "Open Settings", href: "/settings" }, help: { label: "Show me how", href: "/help/howto/add-an-env-var" }, fingerprint: "unset" });
  } else if (sp.error) {
    out.push({ id: "system:spapi", workspace: "System", title: "The Amazon sync failed", why: `The last SP-API sync${sp.lastSyncAt ? ` (${shortDate(sp.lastSyncAt)})` : ""} stopped with: ${sp.error}.`, minutes: 10, priority: 0, since: sp.lastSyncAt ?? nowIso,
      cta: { label: "Open Purchases", href: "/stock/purchases" }, fingerprint: `error:${sp.lastSyncAt}` });
  } else if (sp.lastSyncAt && now.getTime() - Date.parse(sp.lastSyncAt) > SYNC_STALE_H * 3_600_000) {
    out.push({ id: "system:spapi", workspace: "System", title: "The Amazon sync has stopped", why: `The SP-API sync last finished on ${shortDate(sp.lastSyncAt)} (${ago(sp.lastSyncAt, today)}); orders, FBA stock and fees are that old.`, minutes: 10, priority: 0, since: sp.lastSyncAt,
      cta: { label: "Open Purchases", href: "/stock/purchases" }, fingerprint: `stale:${sp.lastSyncAt}` });
  }

  /* ---------- Ads ---------- */
  for (const g of f.ads.goalSuggestions ?? []) {
    out.push({
      id: `ads:goal:${g.id}`, workspace: "Ads", priority: 2, minutes: 3, since: g.createdAt,
      title: `Set ${shortName(g.title, g.asin)}'s goal to ${GOAL_LABEL[g.to as Goal] ?? g.to}?`,
      why: `${g.reason} Now ${GOAL_LABEL[g.from as Goal] ?? g.from}. Nothing changes until you set it: preview it on the product.`,
      cta: { label: "Preview the goal", href: `/products/${g.asin}` },
      fingerprint: g.id,
    });
  }
  for (const a of f.ads.reviewAlerts ?? []) {
    out.push({
      id: `ads:review-alert:${a.id}`, workspace: "Ads", priority: 1, minutes: 5, since: a.createdAt,
      title: `${a.kind === "rating_drop" ? "Star rating down" : "New 1- or 2-star rating"} on ${shortName(a.title, a.asin)}`,
      why: `${a.detail} Read the newest reviews on Amazon and check the listing, stock and returns.`,
      cta: { label: "Open Reviews", href: `/products/${a.asin}?tab=reviews` },
      fingerprint: a.id,
    });
  }
  const LISTING_TITLE: Record<string, string> = ALERT_TITLE;
  const LISTING_DO: Record<string, string> = {
    hijacker: "Test-buy from them, report it in Brand Registry (Report a violation) and keep the evidence. Don't contact the seller.",
    buybox_lost: "Check your price, stock and the winner's offer.",
    undercut: "Decide whether to match the price or hold.",
    no_buy_box: "Check the price against Amazon's reference prices and the listing's health in Seller Central.",
    share_low: "Compare your price with the Buy Box price and the profit at that price before matching.",
    share_drop: "See who's winning it now and whether matching their price still pays.",
    listing_issue: "Fix the errors in Seller Central (Manage inventory → the listing's issues).",
    listing_suppressed: "Open the listing in Seller Central to see why it can't be bought.",
    listing_price_missing: "Set a price on the offer in Seller Central.",
    listing_status: "Check the listing in Seller Central.",
    listing_title: "Check the change is right; if it isn't yours, raise it with Brand Registry or Seller Support.",
    listing_brand: "Check the change is right; if it isn't yours, raise it with Brand Registry or Seller Support.",
    listing_image: "Check the new main image; if it isn't yours, raise it with Brand Registry or Seller Support.",
    listing_bullets: "Check the change is right; if it isn't yours, raise it with Brand Registry or Seller Support.",
    listing_category: "A new category can change fees and search placement: check it's right.",
  };
  for (const a of f.ads.listingAlerts ?? []) {
    out.push({
      id: `ads:listing-alert:${a.id}`, workspace: "Ads", priority: ["hijacker", "buybox_lost", "listing_suppressed", "listing_issue"].includes(a.kind) ? 0 : 1, minutes: 10, since: a.createdAt,
      title: `${LISTING_TITLE[a.kind] ?? a.kind} on ${shortName(a.title, a.asin)}`,
      why: `${a.detail} ${LISTING_DO[a.kind] ?? ""}`.trim(),
      cta: { label: a.kind.startsWith("listing_") ? "Open Listing guard" : "Open Listing watch", href: `/products/${a.asin}?tab=listing` },
      fingerprint: a.id,
    });
  }
  const last = f.ads.lastBulkImport;
  const titleOf = (asin: string) => f.ads.products.find((p) => p.asin === asin)?.title ?? f.ads.launches.find((l) => l.asin === asin)?.title ?? null;
  const launchedSince = f.ads.launches.filter((l) => l.startDate <= today && (!last || l.startDate > dayOf(last)));
  const lastTxt = last ? `the last one is from ${shortDate(last)}, ${ago(last, today)}` : "none has been imported yet";
  if (launchedSince.length) {
    const first = launchedSince.sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
    const name = shortName(first.title, first.asin);
    out.push({
      // As old as the last import: everything Ads shows (proposals included) is that old.
      id: "ads:import", workspace: "Ads", title: `Import a fresh bulk file for ${name}`, minutes: 5, priority: 1, since: last ?? first.startDate,
      why: `Its campaigns started on ${shortDate(first.startDate)} and no bulk file has been imported since (${lastTxt}). Until then All products and the rules can't see them.`,
      cta: { label: "Import bulk file", href: "/ads/launch?tab=imports&import=1" }, help: { label: "Show me how", href: "/help/howto/ads-importing-reports" },
      fingerprint: `${last ?? "none"}:${launchedSince.map((l) => l.asin).sort().join(",")}`,
    });
  } else if (f.ads.products.length && (!last || daysBetween(last, today) > BULK_STALE_DAYS)) {
    const live = f.ads.products.filter((p) => p.enabled);
    const p = live[0] ?? f.ads.products[0];
    const name = shortName(p.title, p.asin);
    out.push({
      id: "ads:import", workspace: "Ads", title: `Import a fresh bulk file for ${name}${live.length > 1 ? ` and ${plural(live.length - 1, "other")}` : ""}`, minutes: 5, priority: 1, since: last ?? nowIso,
      why: `The ads figures stop at the last bulk file: ${lastTxt}. A fresh one (last 30 days) brings spend, sales and the proposals up to date.`,
      cta: { label: "Import bulk file", href: "/ads/launch?tab=imports&import=1" }, help: { label: "Show me how", href: "/help/howto/ads-importing-reports" },
      fingerprint: `stale:${last ?? "none"}`,
    });
  }

  if (f.ads.proposals.length) {
    const ps = [...f.ads.proposals].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const n = ps.length;
    const kinds = new Map<string, number>();
    for (const p of ps) kinds.set(p.rule, (kinds.get(p.rule) ?? 0) + 1);
    const products = [...new Set(ps.map((p) => shortName(p.title ?? (p.asin ? titleOf(p.asin) : null), p.asin ?? "an unassigned campaign")))];
    const kindTxt = [...kinds].map(([r, c]) => plural(c, RULE_WORDS[r] ?? r.replace(/_/g, " "))).join(", ");
    out.push({
      id: "ads:proposals", workspace: "Ads", title: `Review ${plural(n, "proposal")}`, minutes: Math.min(30, 5 * Math.ceil(Math.max(5, n * 2) / 5)), priority: 1, since: ps[0].createdAt,
      why: `${kindTxt} for ${products.slice(0, 2).join(" and ")}${products.length > 2 ? ` and ${plural(products.length - 2, "more product")}` : ""}, waiting since ${shortDate(ps[0].createdAt)}.${last ? ` They're based on data up to the bulk file of ${shortDate(last)}.` : ""}`,
      cta: { label: "Review proposals", href: "/ads/proposals?tab=review" }, help: { label: "Show me how", href: "/help/howto/ads-rules-and-proposals" },
      fingerprint: `${n}:${ps[n - 1].createdAt}`,
    });
  }

  for (const l of f.ads.launches) {
    const ms = milestones(l);
    ms.forEach((m, i) => {
      const until = ms[i + 1]?.date ?? addDays(m.date, 14);
      if (today < m.date || today >= until) return;
      out.push({
        id: `ads:milestone:${l.asin}:${m.key}`, workspace: "Ads", title: m.title, minutes: m.key === "week1" ? 15 : 10, priority: 1, since: m.date,
        why: MILESTONE_WHY[m.key](l, m),
        cta: { label: "Open the product", href: `/products/${l.asin}` }, help: { label: "Show me how", href: "/help/ads-playbook" },
        fingerprint: m.date,
      });
    });
  }

  /* ---------- Stock ---------- */
  // One step for every open order missing a cost (oldest first), so they don't crowd the list.
  const costs = [...f.stock.missingCosts].sort((a, b) => a.orderedOn.localeCompare(b.orderedOn));
  if (costs.length) {
    const c = costs[0];
    const what = (x: typeof c) => (x.unitCost == null && x.landed! > 0 ? `a landed cost (${gbp(x.landed!)} a unit) but no supplier price` : x.unitCost == null ? "no supplier price and no landed cost" : "no landed cost");
    const names = [...new Set(costs.map((x) => shortName(x.name, x.asin)))];
    const allNoPrice = costs.every((x) => x.unitCost == null && x.landed! > 0);
    out.push({
      id: "stock:costs", workspace: "Stock", minutes: 2 * Math.min(5, costs.length) + (costs.length > 1 ? 1 : 0), priority: 2, since: c.orderedOn,
      title: names.length === 1 ? `Add costs for ${names[0]}` : `Add costs for ${names[0]} and ${plural(names.length - 1, "more product")}`,
      why: costs.length === 1
        ? `The order of ${plural(c.units, "unit")}${c.supplier ? ` from ${c.supplier}` : ""} on ${shortDate(c.orderedOn)} has ${what(c)}.`
        : `${costs.length} open orders have ${allNoPrice ? "a landed cost but no supplier price" : "a cost missing"}: ${costs.slice(0, 4).map((x) => `${shortName(x.name, x.asin)} (${shortDate(x.orderedOn)}${allNoPrice ? `, landed ${gbp(x.landed!)}` : ""})`).join(", ")}${costs.length > 4 ? ` and ${costs.length - 4} more` : ""}.`,
      // The oldest one's edit dialog, on Stock → Purchases.
      cta: { label: costs.length === 1 ? "Add costs" : "Add the first", href: `/stock/purchases?edit=${c.purchaseId}` },
      fingerprint: costs.map((x) => x.purchaseId).sort().join(","),
    });
  }
  // Own-brand listings: Amazon's listing issues, or a weak optimiser score.
  for (const l of f.listings ?? []) {
    const name = shortName(l.title, l.asin);
    const issues = l.errors + l.warnings;
    out.push({
      id: `listing:opt:${l.asin}`, workspace: "Ads", minutes: 15, priority: l.errors ? 1 : 2, since: nowIso,
      title: issues ? `Fix ${plural(issues, "listing issue")} on ${name}` : `Improve the listing for ${name} (score ${l.score})`,
      why: `${issues ? `Amazon reports ${[l.errors ? plural(l.errors, "error") : "", l.warnings ? plural(l.warnings, "warning") : ""].filter(Boolean).join(" and ")} on the listing. ` : ""}Listing score ${l.score ?? "not known"} of 100.${l.fix ? ` First: ${l.fix}` : ""}`,
      cta: { label: "Open the listing", href: `/products/${l.asin}?tab=listing` },
      fingerprint: `${l.score}:${l.errors}:${l.warnings}`,
    });
  }

  // Possible duplicate receipts: a manual copy of a Tracker receipt counts the delivery twice.
  for (const d of f.stock.duplicates ?? []) {
    out.push({
      id: `stock:dup:${d.manualId}`, workspace: "Stock", title: `Possible duplicate receipt: ${shortName(d.name, d.sku)}`, minutes: 2, priority: 1, since: `${d.manualDate}T00:00:00Z`,
      why: `${plural(d.quantity, "unit")} received by hand on ${shortDate(d.manualDate)} and ${d.quantity} from the Tracker on ${shortDate(d.trackerDate)}${d.supplier ? `, both from ${d.supplier}` : ""}. If it was one delivery, remove the manual copy (an adjustment you can undo), or mark it already corrected.`,
      cta: { label: "Open Movements", href: "/stock/movements" },
      actions: [
        { label: "Remove the manual copy", href: "/api/stock/duplicates", json: { manualId: d.manualId } },
        ...(d.correction ? [{ label: `Already corrected (${d.correction.quantity} on ${shortDate(d.correction.date)})`, href: "/api/stock/duplicates/link", json: { manualId: d.manualId, adjustmentId: d.correction.id } }] : []),
      ],
      fingerprint: `${d.quantity}:${d.manualDate}:${d.trackerDate}`,
    });
  }

  // The restock plan: one line per SKU to act on today.
  for (const r of f.stock.restock ?? []) {
    const name = shortName(r.name, "an item");
    const title = r.status === "send_now" ? `Send ${plural(r.send?.qty ?? 0, "unit")} of ${name} to FBA`
      : r.status === "reorder_now" ? `Reorder ${name}${r.reorder ? ` (${plural(r.reorder.qty, "unit")})` : ""}`
      : `${name} is out of stock`;
    out.push({
      id: `stock:restock:${r.key}`, workspace: "Stock", title, minutes: 10, priority: 1, since: nowIso,
      why: `${r.why}${r.atRisk > 0 ? ` About ${gbp(r.atRisk)} of profit at risk.` : ""} WS never creates the shipment or the order.`,
      cta: { label: "Open the plan", href: "/stock/plan" }, help: { label: "Show me how", href: "/help/howto/stock-restock-plan" },
      fingerprint: `${r.status}:${r.send?.qty ?? ""}:${r.reorder?.qty ?? ""}`,
    });
  }

  /* ---------- Reverse ASIN: defence ---------- */
  for (const c of f.defence ?? []) {
    out.push({
      id: `ads:defence:${c.asin}`, workspace: "Ads", minutes: 5, priority: 2, since: nowIso,
      title: `${plural(c.count, "top-3 change")} on ${c.title ? c.title.slice(0, 60) : c.asin}'s top search terms`,
      why: `${c.summary[0]?.toUpperCase() ?? ""}${c.summary.slice(1)}. From Brand Analytics, week on week (Amazon's top 3 clicked products only).`,
      cta: { label: "Open Reverse ASIN", href: `/ads/keywords?tab=reverse-asin&asin=${c.asin}` },
      fingerprint: `${c.count}:${c.summary}`,
    });
  }

  /* ---------- Search visibility ---------- */
  for (const c of f.visibility ?? []) {
    out.push({
      id: `ads:visibility:${c.asin}`, workspace: "Ads", minutes: 5, priority: 2, since: nowIso,
      title: `${plural(c.count, "visibility drop")} on ${c.title ? c.title.slice(0, 60) : c.asin}`,
      why: `${c.summary[0]?.toUpperCase() ?? ""}${c.summary.slice(1)}, week on week. From Brand Analytics (Amazon doesn't share organic rank).`,
      cta: { label: "Open Visibility", href: `/products/${c.asin}?tab=keywords` },
      fingerprint: `${c.count}:${c.summary}`,
    });
  }

  /* ---------- Competitors ---------- */
  // One grouped line per product; WS only suggests (no bid changes from competitor events).
  for (const c of f.competitors ?? []) {
    out.push({
      id: `ads:competitors:${c.asin}`, workspace: "Ads", minutes: 5, priority: c.opportunity ? 2 : 3, since: nowIso,
      title: `${plural(c.count, "competitor change")} on ${c.title ? c.title.slice(0, 60) : c.asin}`,
      why: `${c.summary[0]?.toUpperCase() ?? ""}${c.summary.slice(1)}.${c.opportunity ? " A competitor is out of stock or raised its price: an opportunity to check your ads (WS changes no bids)." : ""}`,
      cta: { label: "Open Competitors", href: `/products/${c.asin}?tab=competitors` },
      fingerprint: `${c.count}:${c.summary}`,
    });
  }

  /* ---------- Backups ---------- */
  for (const b of f.backups ?? []) {
    out.push({ id: `system:backup:${b.kind}`, workspace: "System", title: b.title, why: b.why, minutes: 15, priority: 0, since: b.since,
      cta: { label: "How to check a backup", href: "/help/howto/backups" }, fingerprint: b.key });
  }

  /* ---------- Amazon rules ---------- */
  const am = f.amazon;
  if (am?.changes.length) {
    const labels = [...new Set(am.changes.map((c) => c.label))];
    out.push({
      id: "system:amazon-changes", workspace: "System", minutes: 10, priority: 1, since: am.changes.map((c) => c.detectedAt).sort()[0],
      title: `Amazon changed ${labels.length === 1 ? labels[0] : `${labels.length} pages WS watches`}`,
      why: `${labels.join(", ")}: ${am.changes.reduce((a, c) => a + c.added, 0)} lines added, ${am.changes.reduce((a, c) => a + c.removed, 0)} removed. Check whether a limit, window or API date WS depends on moved.`,
      cta: { label: "See the changes", href: "/settings?tab=amazon-rules" },
      fingerprint: am.changes.map((c) => c.id).sort().join(","),
    });
  }
  if (am?.recheck.length) {
    out.push({
      id: "system:amazon-rules-recheck", workspace: "System", minutes: 5 * am.recheck.length, priority: 3, since: nowIso,
      title: `Re-check ${plural(am.recheck.length, "Amazon rule")} WS depends on`,
      why: `Not checked against Amazon's docs for 90 days, or never: ${am.recheck.map((r) => r.rule).slice(0, 3).join("; ")}${am.recheck.length > 3 ? "…" : ""}.`,
      cta: { label: "Open Rules we depend on", href: "/settings?tab=amazon-rules" },
      fingerprint: am.recheck.map((r) => r.id).sort().join(","),
    });
  }

  /* ---------- Money ---------- */
  // Reimbursements: one line when the open possible claims are worth over £10 or a deadline is within 7 days.
  const rb = f.money?.reimb;
  if (rb && rb.open && (rb.value > REIMB_STEP_GBP || rb.dueIn7 > 0)) {
    out.push({
      id: "money:reimbursements", workspace: "Money", minutes: Math.min(30, 5 * rb.open), priority: rb.dueIn7 ? 1 : 2, since: nowIso,
      title: rb.dueIn7 ? `File ${plural(rb.dueIn7, "reimbursement claim")} before the deadline` : `Review ${plural(rb.open, "possible reimbursement claim")}`,
      why: `${plural(rb.open, "open possible claim")}, about ${gbp(rb.value)}${rb.dueIn7 ? `; ${rb.dueIn7} with a deadline in the next 7 days` : ""}${rb.nearest ? ` (the nearest ${shortDate(rb.nearest)})` : ""}. You file them yourself in Seller Central.`,
      cta: { label: "Open Reimbursements", href: "/ads/profit?tab=reimbursements" }, help: { label: "Show me how", href: "/help/howto/reimbursements" },
      fingerprint: `${rb.open}:${rb.dueIn7}`,
    });
  }

  /* ---------- Private label ---------- */
  for (const c of f.pl.candidates) {
    const name = shortName(c.name, "a candidate");
    const href = `/pl/candidates/${c.id}`;
    const done = c.gates.filter((g) => g.status !== "empty").length;
    const base = { workspace: "Private label" as const, priority: 2 as const, since: c.updatedAt, help: { label: "Show me how", href: "/help/pages/private-label" } };
    if (c.status === "samples" || c.launchDone > 0) {
      if (!c.nextLaunchStep) continue;
      const action = LAUNCH_ACTION[c.nextLaunchStep] ?? c.nextLaunchStep.replace(/_/g, " ");
      out.push({ ...base, id: `pl:${c.id}`, title: `${action} for ${name}`, minutes: 15,
        why: `${plural(c.launchDone, "launch step")} of 13 done; this one is next on the checklist.`,
        cta: { label: "Open its launch", href: `${href}?tab=launch` }, help: { label: "Show me how", href: "/help/howto/pl-launch-checklist" }, fingerprint: `launch:${c.nextLaunchStep}` });
      continue;
    }
    const failed = c.gates.find((g) => g.status === "fail");
    const open = c.gates.find((g) => g.status === "empty");
    if (c.verdict.cls === "pass") {
      out.push({ ...base, id: `pl:${c.id}`, title: `Order samples for ${name}`, minutes: 20,
        why: `Scored ${c.score}/30 with every gate clear. Get three quotes and order samples from two suppliers.`,
        cta: { label: "Open suppliers & quotes", href: `${href}?tab=suppliers` }, help: { label: "Show me how", href: "/help/howto/pl-quotes-and-landed-cost" }, fingerprint: "pass" });
    } else if (failed) {
      out.push({ ...base, id: `pl:${c.id}`, title: `Fix or drop ${name}`, minutes: 15,
        why: `Gate ${failed.n} (${failed.title}) failed${c.answered >= 10 ? ` and it scores ${c.score}/30` : `, with ${c.answered} of 10 score lines in`}. A failed gate isn't overridden by the score.`,
        cta: { label: `Open Gate ${failed.n}`, href: `${href}?tab=gates&gate=${failed.n}` }, help: { label: "Show me how", href: "/help/howto/waive-a-gate" }, fingerprint: `fail:${failed.n}` });
    } else if (open) {
      out.push({ ...base, id: `pl:${c.id}`, title: `Finish Gate ${open.n} (${open.title}) for ${name}`, minutes: 20,
        why: `${done} of ${c.gates.length} gates have answers and ${c.answered} of 10 score lines are in; the verdict means something once all ten are.`,
        cta: { label: `Open Gate ${open.n}`, href: `${href}?tab=gates&gate=${open.n}` }, fingerprint: `open:${open.n}:${c.answered}` });
    } else {
      out.push({ ...base, id: `pl:${c.id}`, title: `Decide on ${name}`, minutes: 10,
        why: `Every gate has an answer and it scores ${c.score}/30: ${c.verdict.title.toLowerCase()}.`,
        cta: { label: "Open the candidate", href }, fingerprint: `decide:${c.verdict.cls}:${c.score}` });
    }
  }
  for (const l of f.pl.leads) {
    const name = shortName(l.candidate, "a candidate");
    if (l.toContact > 0) {
      out.push({
        id: `pl:suppliers:${l.candidateId}`, workspace: "Private label", title: `Message ${plural(l.toContact, "supplier")} for ${name}`, minutes: Math.min(30, 5 * Math.ceil((5 + l.toContact) / 5)), priority: 3, since: nowIso,
        why: `${plural(l.toContact, "Alibaba listing")} score 60 or more${l.best != null ? ` (best ${Math.round(l.best)})` : ""} and haven't been messaged yet.`,
        cta: { label: "Open suppliers", href: `/pl/candidates/${l.candidateId}?tab=suppliers` }, help: { label: "Show me how", href: "/help/howto/pl-finding-suppliers" },
        fingerprint: String(l.toContact),
      });
    }
    if (l.awaiting > 0 && l.oldestContacted && daysBetween(l.oldestContacted, today) >= CHASE_DAYS) {
      out.push({
        id: `pl:chase:${l.candidateId}`, workspace: "Private label", title: `Chase ${plural(l.awaiting, "supplier")} for ${name}`, minutes: 5, priority: 3, since: l.oldestContacted,
        why: `Messaged ${l.awaiting === 1 ? "on" : "from"} ${shortDate(l.oldestContacted)} (${ago(l.oldestContacted, today)}) with no quote back yet.`,
        cta: { label: "Open suppliers", href: `/pl/candidates/${l.candidateId}?tab=suppliers` },
        fingerprint: `${l.awaiting}:${l.oldestContacted}`,
      });
    }
  }

  /* ---------- Wholesale ---------- */
  for (const b of f.wholesale.applied) {
    if (b.since && daysBetween(b.since, today) < CHASE_DAYS) continue;
    out.push({
      id: `wholesale:approval:${b.key}`, workspace: "Wholesale", title: `Chase your ${b.brand} approval`, minutes: 5, priority: 3, since: b.since ?? nowIso,
      why: `You applied${b.since ? ` on ${shortDate(b.since)} (${ago(b.since, today)})` : ""} and it's still pending${b.held ? `; ${plural(b.held, "Buy or Check product")} wait on it` : ""}.`,
      cta: { label: "Open the brand", href: `/brands/${encodeURIComponent(b.key)}` }, help: { label: "Show me how", href: "/help/howto/apply-for-brand-approval" },
      fingerprint: b.since ?? "applied",
    });
  }
  for (const b of f.wholesale.toChase) {
    // Only brands with a product worth buying now.
    if (b.pass < 1) continue;
    out.push({
      id: `wholesale:apply:${b.key}`, workspace: "Wholesale", title: `Apply to sell ${b.brand}`, minutes: 10, priority: 3, since: nowIso, group: "wholesale:apply",
      why: `${plural(b.pass, "Buy product")} and ${plural(b.warn, "Check product")} are held back by brand gating${b.avgSellers != null ? `, with ${b.avgSellers} FBA sellers on average` : ""}.`,
      // The brand's products filtered to those Buy and Check ones.
      cta: { label: "Open the brand", href: `/brands/${encodeURIComponent(b.key)}?verdict=buy,check` }, help: { label: "Show me how", href: "/help/howto/apply-for-brand-approval" },
      fingerprint: `${b.pass}:${b.warn}`,
    });
  }
  const s = f.wholesale.shortlist;
  if (s.outdated > 0) {
    out.push({
      id: "wholesale:shortlist", workspace: "Wholesale", title: `Re-screen ${plural(s.outdated, "shortlisted product")}`, minutes: 2, priority: 3, since: s.oldest ?? nowIso,
      why: `${s.outdated} of ${s.total} were last screened over a week ago${s.oldest ? ` (the oldest on ${shortDate(s.oldest)})` : ""}; prices and sellers move.`,
      cta: { label: "Open Shortlist", href: "/shortlist?tab=products" },
      fingerprint: String(s.outdated),
    });
  }
  return out;
}

export interface StepState { step_id: string; fingerprint: string | null; snoozed_until: string | null; dismissed_at: string | null }

/** Hidden: snoozed until later, or dismissed while its condition hasn't changed. */
export function isHidden(s: NextStep, state: StepState | undefined, now: Date): boolean {
  if (!state) return false;
  if (state.snoozed_until && Date.parse(state.snoozed_until) > now.getTime()) return true;
  return !!state.dismissed_at && state.fingerprint === s.fingerprint;
}

/** Ranked by priority, then age (oldest first); hidden steps out; one step per group. */
export function rankSteps(steps: NextStep[], states: StepState[], now: Date): NextStep[] {
  const byId = new Map(states.map((s) => [s.step_id, s]));
  const seen = new Set<string>();
  return steps
    .filter((s) => !isHidden(s, byId.get(s.id), now))
    // Stable: equal steps keep the rules' order (brands best first).
    .sort((a, b) => a.priority - b.priority || a.since.localeCompare(b.since))
    .filter((s) => { if (!s.group) return true; if (seen.has(s.group)) return false; seen.add(s.group); return true; });
}

/** The next dated thing coming up (for "You're all caught up"). */
export function nextScheduled(f: TodayFacts, now: Date): { date: string; title: string } | null {
  const today = now.toISOString().slice(0, 10);
  const future = f.ads.launches.flatMap(milestones).filter((m) => m.date > today).sort((a, b) => a.date.localeCompare(b.date));
  return future[0] ? { date: future[0].date, title: future[0].title } : null;
}

/* ===================== reading the data ===================== */

/** A part that can't be read leaves its rules out, not the page. */
const safe = async <T>(p: Promise<T>, fallback: T): Promise<T> => { try { return await p; } catch { return fallback; } };

type CampaignRow = { asin: string | null; state: string | null; archived: boolean };

async function adsFacts(): Promise<TodayFacts["ads"]> {
  const d = db();
  const [bulk, camps, prods, plans, props] = await Promise.all([
    d.from("ads_imports").select("imported_at").in("report_type", ["bulk", "api_targeting"]).order("imported_at", { ascending: false }).limit(1),
    d.from("ads_campaigns").select("asin, state, archived"),
    d.from("ads_products").select("asin, title"),
    d.from("ads_launch_plans").select("asin, start_date, plan"),
    d.from("ads_proposals").select("asin, rule, created_at").eq("status", "open"),
  ]);
  const titles = new Map((must(prods, "ads products") as { asin: string; title: string | null }[]).map((p) => [p.asin, p.title]));
  // Before the review tracker's migration there's no table: no alerts.
  const alerts = await d.from("review_alerts").select("id, asin, kind, detail, created_at").is("dismissed_at", null).then((r) => (r.error ? [] : (r.data ?? []) as { id: string; asin: string; kind: "rating_drop" | "low_rating"; detail: string; created_at: string }[]), () => []);
  const listing = await d.from("listing_alerts").select("id, asin, kind, detail, created_at, seller_id").is("resolved_at", null).is("dismissed_at", null).then((r) => (r.error ? [] : (r.data ?? []) as { id: string; asin: string; kind: string; detail: string; created_at: string; seller_id: string | null }[]), () => []);
  const goalRows = await d.from("ads_goal_suggestions").select("id, asin, from_goal, to_goal, reason, created_at").eq("status", "open").then((r) => (r.error ? [] : (r.data ?? []) as { id: string; asin: string; from_goal: string; to_goal: string; reason: string; created_at: string }[]), () => []);
  const sellerName = await cachedSellerNames(listing.map((a) => a.seller_id)).catch(() => new Map<string, string | null>());
  const byAsin = new Map<string, boolean>();
  for (const c of must(camps, "campaigns") as CampaignRow[]) {
    if (c.archived || !c.asin) continue;
    byAsin.set(c.asin, (byAsin.get(c.asin) ?? false) || c.state === "enabled");
  }
  return {
    lastBulkImport: (must(bulk, "imports") as { imported_at: string }[])[0]?.imported_at ?? null,
    products: [...byAsin].map(([asin, enabled]) => ({ asin, title: titles.get(asin) ?? null, enabled })),
    launches: (must(plans, "launch plans") as { asin: string; start_date: string; plan: { from: string; title: string; detail: string }[] }[])
      .map((l) => ({ asin: l.asin, title: titles.get(l.asin) ?? null, startDate: l.start_date, plan: l.plan ?? [] })),
    proposals: (must(props, "proposals") as { asin: string | null; rule: string; created_at: string }[])
      .map((p) => ({ asin: p.asin, title: p.asin ? titles.get(p.asin) ?? null : null, rule: p.rule, createdAt: p.created_at })),
    reviewAlerts: alerts.map((a) => ({ id: a.id, asin: a.asin, title: titles.get(a.asin) ?? null, kind: a.kind, detail: a.detail, createdAt: a.created_at })),
    goalSuggestions: goalRows.map((g) => ({ id: g.id, asin: g.asin, title: titles.get(g.asin) ?? null, from: g.from_goal, to: g.to_goal, reason: g.reason, createdAt: g.created_at })),
    listingAlerts: listing.map((a) => ({ id: a.id, asin: a.asin, title: titles.get(a.asin) ?? null, kind: a.kind, detail: namedDetail(a.detail, a.seller_id, a.seller_id ? sellerName.get(a.seller_id) : null), createdAt: a.created_at })),
  };
}

/** Own-brand listings (on My brands and typed Own brand) with an Amazon issue or a score under 60. */
export const LISTING_SCORE_TODAY = 60;
async function listingFacts(): Promise<NonNullable<TodayFacts["listings"]>> {
  const scores = await listingScores();
  if (!scores.size) return [];
  const asins = [...scores.keys()];
  const [types, biz] = await Promise.all([watchSettings(asins), businessSettings()]);
  return asins.flatMap((asin) => {
    const s = scores.get(asin)!;
    if (!listingScope({ type: types.get(asin)?.type ?? "wholesale", brand: s.brand, myBrands: biz.myBrands }).editable) return [];
    const issues = s.audit?.checks.filter((c) => c.group === "issues" && c.state === "fail") ?? [];
    const errors = issues.filter((c) => c.level === "error").length, warnings = issues.length - errors;
    if (!issues.length && !(s.score != null && s.score < LISTING_SCORE_TODAY)) return [];
    return [{ asin, title: s.title, score: s.score, errors, warnings, fix: s.audit ? topFixes(s.audit, 1)[0]?.fix ?? null : null }];
  });
}

async function stockFacts(now: Date): Promise<TodayFacts["stock"]> {
  const [{ items }, purchases, restock, dups] = await Promise.all([
    stockLevels(),
    db().from("purchases").select("id, asin, supplier_name, units, unit_cost_gbp, landed_gbp, status, ordered_on, stock_item_id").in("status", ["ordered", "received", "sent", "live"]),
    restockNow(now).catch(() => []),
    duplicateReceipts().catch(() => []),
  ]);
  const names = new Map(items.map((i) => [i.item.id, i.item.name]));
  const byAsin = new Map(items.filter((i) => i.item.asin).map((i) => [i.item.asin!, i.item.name]));
  type P = { id: string; asin: string; supplier_name: string | null; units: number; unit_cost_gbp: number | null; landed_gbp: number | null; ordered_on: string; stock_item_id: string | null };
  const missingCosts = (must(purchases, "purchases") as P[])
    .filter((p) => p.unit_cost_gbp == null || !(Number(p.landed_gbp) > 0))
    .map((p) => ({
      purchaseId: p.id, asin: p.asin, name: (p.stock_item_id && names.get(p.stock_item_id)) || byAsin.get(p.asin) || p.asin,
      supplier: p.supplier_name, units: p.units, orderedOn: p.ordered_on,
      landed: p.landed_gbp == null ? null : Number(p.landed_gbp), unitCost: p.unit_cost_gbp == null ? null : Number(p.unit_cost_gbp),
    }));
  const duplicates = dups.map((d) => {
    const c = d.corrections.find((x) => x.id === d.suggestedCorrectionId);
    return { manualId: d.manualId, name: d.name, sku: d.sku, supplier: d.supplier, quantity: d.quantity, manualDate: d.manualDate, trackerDate: d.trackerDate, correction: c ? { id: c.id, quantity: c.quantity, date: c.date } : null };
  });
  return { missingCosts, restock: restock as TodayFacts["stock"]["restock"], duplicates };
}

async function plFacts(): Promise<TodayFacts["pl"]> {
  const { candidates, settings, card, adsCpc } = await listCandidates();
  const steps = must(await db().from("pl_launch_steps").select("candidate_id, step, done"), "launch steps") as { candidate_id: string; step: string; done: boolean }[];
  const active = candidates.filter((c) => c.status === "draft" || c.status === "researching" || c.status === "samples");
  const out: TodayFacts["pl"]["candidates"] = active.map((c) => {
    const fields = Object.fromEntries(Object.entries(c.fields).map(([k, v]) => [k, v.value]));
    const e = evaluate(withAdsDefaults(fields, adsCpc), c.category, settings, card, new Date(), c.waivers);
    const done = new Set(steps.filter((x) => x.candidate_id === c.id && x.done).map((x) => x.step));
    return {
      id: c.id, name: c.name, status: c.status as "draft" | "researching" | "samples", updatedAt: c.updated_at,
      verdict: { cls: e.v.cls, title: e.v.title }, score: e.sc.total, answered: e.sc.answered,
      gates: e.gates.map((g) => ({ n: g.g.n, title: g.g.title, status: g.status })),
      nextLaunchStep: LAUNCH_STEPS.find((x) => !done.has(x.key))?.key ?? null, launchDone: done.size,
    };
  });
  const names = new Map(active.map((c) => [c.id, c.name]));
  const leads = await selectAll<{ candidate_id: string; score: number | null; status: string; flags: string[]; updated_at: string }>(
    "pl_supplier_leads", "candidate_id, score, status, flags, updated_at", ["id"], (q) => q.in("status", ["new", "contacted"]));
  const per = new Map<string, TodayFacts["pl"]["leads"][number]>();
  for (const l of leads) {
    const name = names.get(l.candidate_id);
    if (!name) continue;
    const x = per.get(l.candidate_id) ?? { candidateId: l.candidate_id, candidate: name, toContact: 0, best: null, awaiting: 0, oldestContacted: null };
    const score = l.score == null ? null : Number(l.score);
    if (l.status === "new" && (score ?? 0) >= 60 && !(l.flags ?? []).includes("OFF_PRODUCT")) { x.toContact++; x.best = Math.max(x.best ?? 0, score ?? 0); }
    if (l.status === "contacted") { x.awaiting++; if (!x.oldestContacted || l.updated_at < x.oldestContacted) x.oldestContacted = l.updated_at; }
    per.set(l.candidate_id, x);
  }
  return { candidates: out, leads: [...per.values()] };
}

async function wholesaleFacts(): Promise<{ facts: TodayFacts["wholesale"]; awaiting: number }> {
  // The same cached map as the Brands page and the old Home tile.
  const [brands, favs] = await Promise.all([safe(memo("brands:all", 60_000, brandSummaries), [] as BrandSummary[]), safe(favouritesWithLatest(), [])]);
  const applied = brands.filter((b) => b.approval?.status === "applied")
    .map((b) => ({ key: b.key, brand: b.brand, since: b.approval?.status_date ?? null, held: b.pass + b.warn }));
  const toChase = brandsToChase(brands, 5).filter((b) => b.approval?.status !== "applied")
    .map((b) => ({ key: b.key, brand: b.brand, pass: b.pass, warn: b.warn, avgSellers: b.avgSellers }));
  const old = favs.filter((f) => f.outdated);
  const dates = old.map((f) => (f.latest ? String((f.latest as { updated_at?: string }).updated_at ?? "") : "")).filter(Boolean).sort();
  return {
    facts: { applied, toChase, shortlist: { outdated: old.length, total: favs.length, oldest: dates[0] ?? null } },
    // Brands you've applied to, and ones that need approval for a product that's a Buy now.
    awaiting: brands.filter((b) => b.gating === "applied" || (b.gating === "approval_needed" && b.pass > 0)).length,
  };
}

async function systemFacts(): Promise<TodayFacts["system"]> {
  const d = db();
  const keepa = getKeepa();
  const [pull, sync, tokens] = await Promise.all([
    d.from("qogita_pulls").select("started_at, error").eq("kind", "nightly").order("started_at", { ascending: false }).limit(1),
    d.from("amazon_sync").select("finished_at, error").eq("id", 1).maybeSingle(),
    keepa.available ? memo("keepa:tokens", 30_000, () => keepa.tokenStatus().catch(() => null)) : Promise.resolve(null),
  ]);
  const last = (must(pull, "nightly pulls") as { started_at: string; error: string | null }[])[0];
  const s = (sync.data ?? null) as { finished_at: string | null; error: string | null } | null;
  return {
    cron: last ? { lastAt: last.started_at, error: last.error } : null,
    keepa: { available: keepa.available, tokensLeft: tokens?.tokensLeft ?? null, refillRate: tokens?.refillRate ?? null },
    spapi: { configured: !!spApiConfigFromEnv(), lastSyncAt: s?.finished_at ?? null, error: s?.error ?? null },
  };
}

/** The key numbers under the steps: at most six, each one you can act on. */
export interface TodayNumbers {
  adSpend: { cost: number; sales: number; days: number; lastData: string | null } | null;
  proposals: number; candidates: number; stockDue: number;
  keepa: number | null; brandsAwaiting: number;
}

async function adSpendWeek(now: Date): Promise<TodayNumbers["adSpend"]> {
  const from = new Date(now.getTime() - 7 * DAY).toISOString().slice(0, 10);
  const rows = preferApi(await selectAll<{ campaign: string; date: string; cost: number; sales: number; source: string }>("ads_campaign_daily", "campaign, date, cost, sales, source", ["campaign", "date", "source"], (q) => q.gte("date", from)));
  const ranges = must(await db().from("ads_campaign_ranges").select("date_to").order("date_to", { ascending: false }).limit(1), "ranges") as { date_to: string | null }[];
  const lastData = [rows.map((r) => r.date).sort().at(-1), ranges[0]?.date_to].filter(Boolean).sort().at(-1) ?? null;
  return { cost: rows.reduce((a, r) => a + Number(r.cost), 0), sales: rows.reduce((a, r) => a + Number(r.sales), 0), days: new Set(rows.map((r) => r.date)).size, lastData };
}

const EMPTY: TodayFacts = {
  system: { cron: null, keepa: { available: false, tokensLeft: null, refillRate: null }, spapi: { configured: true, lastSyncAt: null, error: null } },
  ads: { lastBulkImport: null, products: [], launches: [], proposals: [] },
  stock: { missingCosts: [], restock: [] },
  pl: { candidates: [], leads: [] },
  wholesale: { applied: [], toChase: [], shortlist: { outdated: 0, total: 0, oldest: null } },
};

export async function gatherFacts(now = new Date()): Promise<{ facts: TodayFacts; numbers: TodayNumbers }> {
  const [system, ads, stock, pl, w, spend, reimb, listings] = await Promise.all([
    safe(systemFacts(), EMPTY.system), safe(adsFacts(), EMPTY.ads), safe(stockFacts(now), EMPTY.stock), safe(plFacts(), EMPTY.pl),
    safe(wholesaleFacts(), { facts: EMPTY.wholesale, awaiting: 0 }), safe(adSpendWeek(now), null), safe(reimbFacts(now), null), safe(listingFacts(), []),
  ]);
  const amazon = await safe(amazonWatchFacts(now), { changes: [], recheck: [] });
  const competitors = await safe(competitorFacts(now), []);
  const defence = await safe(defenceFacts(now), []);
  const visibility = await safe(visibilityFacts(now), []);
  const backups = await safe(backupFacts(now), null);
  const facts: TodayFacts = { system, ads, stock, money: { reimb }, pl, wholesale: w.facts, listings, amazon, competitors, defence, visibility, ...(backups ? { backups } : {}) };
  return {
    facts,
    numbers: {
      adSpend: spend, proposals: ads.proposals.length, candidates: pl.candidates.length, stockDue: stock.restock.length,
      keepa: system.keepa.tokensLeft, brandsAwaiting: w.awaiting,
    },
  };
}

/* ===================== snoozes and dismissals ===================== */

/** "Later" hides a step for this long. */
export const SNOOZE_MS = 24 * 3_600_000;

async function stepStates(): Promise<StepState[]> {
  // Before the migration the table isn't there: nothing is snoozed.
  const r = await db().from("today_step_state").select("step_id, fingerprint, snoozed_until, dismissed_at");
  return r.error ? [] : (r.data as StepState[]);
}

export interface TodayView {
  date: string;
  steps: NextStep[];
  /** Steps hidden by Later or Done (they come back when the snooze ends or the condition changes). */
  hidden: number;
  numbers: TodayNumbers;
  next: { date: string; title: string } | null;
}

/**
 * Today's view. The facts (a dozen queries across every workspace) are cached for 60 s and dropped by
 * any write through the API (http.ts); Later / Done are read fresh, so they show at once.
 */
export async function todaySteps(now = new Date()): Promise<TodayView> {
  const [{ facts, numbers }, states] = await Promise.all([memo(`${TODAY_CACHE}facts`, 60_000, () => gatherFacts(now)), stepStates()]);
  const all = buildSteps(facts, now);
  const byId = new Map(states.map((s) => [s.step_id, s]));
  return {
    date: now.toISOString().slice(0, 10), steps: rankSteps(all, states, now),
    hidden: all.filter((s) => isHidden(s, byId.get(s.id), now)).length, numbers, next: nextScheduled(facts, now),
  };
}

/** Later (24 h) or Done (until the condition changes). */
export async function setStepState(id: string, action: "snooze" | "dismiss" | "restore", fingerprint: string | null, now = new Date()) {
  if (!id || id.length > 200) throw new Error("A step id is required");
  const row = {
    step_id: id, fingerprint, updated_at: now.toISOString(),
    snoozed_until: action === "snooze" ? new Date(now.getTime() + SNOOZE_MS).toISOString() : null,
    dismissed_at: action === "dismiss" ? now.toISOString() : null,
  };
  must(await db().from("today_step_state").upsert(row, { onConflict: "step_id" }), "save step");
  return row;
}
