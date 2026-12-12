/**
 * Launch in Amazon: the launch sheet's structure (buildLaunch's create_campaign changes) as Sponsored Products v3
 * items, each with a stable key in the launch, its parent's key and the body to send, in dependency order:
 * campaign → ad group → product ad → targeting → negatives. And the checks the preview shows before anything is
 * sent: every bid against the product's floor and ceiling, the daily budget total against its cap (or the no-cap
 * tick), and duplicates already running. Pure.
 */
import type { BulkChange } from "./bulk";
import type { Launch, LaunchCampaign } from "./launch";

export type LaunchItemKind = "campaign" | "adGroup" | "productAd" | "keyword" | "target" | "autoTarget" | "negativeKeyword";
export type LaunchEntity = "campaigns" | "adGroups" | "productAds" | "keywords" | "targets" | "negativeKeywords";

/** Where each kind goes in the API, and the step it's sent in (all of one step together; a failure stops the launch after it). */
export const KIND: Record<LaunchItemKind, { entity: LaunchEntity; step: number; noun: string }> = {
  campaign: { entity: "campaigns", step: 0, noun: "campaign" },
  adGroup: { entity: "adGroups", step: 1, noun: "ad group" },
  productAd: { entity: "productAds", step: 2, noun: "product ad" },
  keyword: { entity: "keywords", step: 3, noun: "keyword" },
  target: { entity: "targets", step: 3, noun: "product target" },
  autoTarget: { entity: "targets", step: 3, noun: "auto targeting group" },
  negativeKeyword: { entity: "negativeKeywords", step: 4, noun: "negative keyword" },
};
export const STEPS = ["campaigns", "ad groups", "product ads", "targeting", "negatives"] as const;

export interface LaunchItem {
  key: string; kind: LaunchItemKind; parent: string | null; seq: number; label: string;
  /** What's sent, without the parent IDs (campaignId, adGroupId: filled in from the parents' Amazon IDs). */
  body: Record<string, unknown>;
  /** Its state once the launch is enabled. */
  finalState: "enabled" | "paused";
  bid: number | null; budget: number | null;
}

/** The sheet's strategy and placements as the API takes them. */
export const API_STRATEGY: Record<string, string> = { "dynamic bids - down only": "LEGACY_FOR_SALES", "dynamic bids - up and down": "AUTO_FOR_SALES", "fixed bid": "MANUAL", "fixed bids": "MANUAL" };
export const API_PLACEMENT: Record<string, string> = { top: "PLACEMENT_TOP", "product page": "PLACEMENT_PRODUCT_PAGE", "rest of search": "PLACEMENT_REST_OF_SEARCH" };
/** The auto campaign's four targeting groups (Amazon makes them with the ad group). */
export const AUTO_GROUP: Record<string, string> = { "close-match": "QUERY_HIGH_REL_MATCHES", "loose-match": "QUERY_BROAD_REL_MATCHES", substitutes: "ASIN_SUBSTITUTE_RELATED", complements: "ASIN_ACCESSORY_RELATED" };

const up = (s: "enabled" | "paused") => s.toUpperCase();
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** The launch's items in sending order. `paused`: everything is created PAUSED (negatives can't be paused: they go enabled). */
export function launchItems(l: Launch, paused: boolean): LaunchItem[] {
  const out: LaunchItem[] = [];
  const state = (final: "enabled" | "paused") => up(paused ? "paused" : final);
  const creates = l.changes.filter((c): c is Extract<BulkChange, { kind: "create_campaign" }> => c.kind === "create_campaign");
  creates.forEach((c, i) => {
    const k: LaunchCampaign["kind"] = l.campaigns[i]?.kind ?? "Auto";
    const camp = `camp:${k}`, ag = `ag:${k}`;
    const strategy = API_STRATEGY[norm(c.biddingStrategy)] ?? "LEGACY_FOR_SALES";
    out.push({
      key: camp, kind: "campaign", parent: null, seq: 0, label: c.name, finalState: "enabled", bid: null, budget: c.dailyBudget,
      body: {
        name: c.name, targetingType: c.targetingType === "Auto" ? "AUTO" : "MANUAL", state: state("enabled"), startDate: c.startDate,
        budget: { budgetType: "DAILY", budget: c.dailyBudget },
        dynamicBidding: { strategy, placementBidding: (c.placements ?? []).map((p) => ({ placement: API_PLACEMENT[norm(p.placement)] ?? p.placement, percentage: Math.round(p.percentage) })) },
      },
    });
    out.push({ key: ag, kind: "adGroup", parent: camp, seq: 0, label: c.adGroupName, finalState: "enabled", bid: c.defaultBid, budget: null, body: { name: c.adGroupName, state: state("enabled"), defaultBid: c.defaultBid } });
    out.push({ key: `ad:${k}`, kind: "productAd", parent: ag, seq: 0, label: `SKU ${c.sku}`, finalState: "enabled", bid: null, budget: null, body: { sku: c.sku, state: state("enabled") } });
    for (const kw of c.keywords) {
      const mt = kw.matchType.toUpperCase();
      out.push({ key: `kw:${k}:${mt}:${norm(kw.text)}`, kind: "keyword", parent: ag, seq: 0, label: `${kw.text} (${kw.matchType.toLowerCase()})`, finalState: "enabled", bid: kw.bid, budget: null, body: { keywordText: kw.text, matchType: mt, state: state("enabled"), bid: kw.bid } });
    }
    for (const t of c.targets ?? []) {
      const group = AUTO_GROUP[t.expression];
      if (c.targetingType === "Auto" && group) {
        out.push({ key: `auto:${k}:${t.expression}`, kind: "autoTarget", parent: ag, seq: 0, label: `${t.expression}${t.state === "paused" ? " (stays paused)" : ""}`, finalState: t.state, bid: t.bid, budget: null, body: { expression: [{ type: group }], expressionType: "AUTO", state: state(t.state), bid: t.bid } });
      } else {
        const asin = t.expression.match(/^asin="([A-Z0-9]{10})"$/i)?.[1]?.toUpperCase();
        if (!asin) continue;
        out.push({ key: `pt:${k}:${asin}`, kind: "target", parent: ag, seq: 0, label: `ASIN ${asin}`, finalState: t.state, bid: t.bid, budget: null, body: { expression: [{ type: "ASIN_SAME_AS", value: asin }], expressionType: "MANUAL", state: state(t.state), bid: t.bid } });
      }
    }
    for (const n of c.negatives ?? []) {
      const mt = n.matchType === "Negative exact" ? "NEGATIVE_EXACT" : "NEGATIVE_PHRASE";
      out.push({ key: `neg:${k}:${mt}:${norm(n.text)}`, kind: "negativeKeyword", parent: ag, seq: 0, label: `${n.text} (${n.matchType.toLowerCase()})`, finalState: "enabled", bid: null, budget: null, body: { keywordText: n.text, matchType: mt, state: "ENABLED" } });
    }
  });
  return out
    .map((x, i) => ({ x, i }))
    .sort((a, b) => KIND[a.x.kind].step - KIND[b.x.kind].step || a.i - b.i)
    .map(({ x }, seq) => ({ ...x, seq }));
}

/** The body as sent: the parents' Amazon IDs in, the state as given. */
export function bodyFor(item: Pick<LaunchItem, "kind" | "body">, campaignId: string | null, adGroupId: string | null): Record<string, unknown> {
  if (item.kind === "campaign") return { ...item.body };
  if (item.kind === "adGroup") return { campaignId, ...item.body };
  return { campaignId, adGroupId, ...item.body };
}

/** Does an entity Amazon lists match this item (a look-up after a send with no answer, or a retry)? */
export function matchesItem(item: Pick<LaunchItem, "kind" | "body">, x: Record<string, unknown>): boolean {
  if (/archived/i.test(String(x.state ?? ""))) return false;
  const b = item.body;
  switch (item.kind) {
    case "campaign": case "adGroup": return norm(String(x.name ?? "")) === norm(String(b.name));
    case "productAd": return norm(String(x.sku ?? "")) === norm(String(b.sku));
    case "keyword": case "negativeKeyword": return norm(String(x.keywordText ?? "")) === norm(String(b.keywordText)) && String(x.matchType ?? "").toUpperCase() === String(b.matchType);
    case "target": case "autoTarget": {
      const want = (b.expression as { type: string; value?: string }[])[0];
      const got = ((x.expression ?? []) as { type: string; value?: string }[])[0];
      return !!got && got.type === want.type && String(got.value ?? "").toUpperCase() === String(want.value ?? "").toUpperCase();
    }
  }
}

/* ===================== the checks ===================== */

export interface LaunchLimits { floor: number; ceiling: number; budgetCap: number | null }
export interface Duplicates { campaigns: { name: string; campaignId: string | null }[]; keywords: { text: string; matchType: string; campaign: string }[] }
export interface BidCheck { key: string; label: string; what: string; bid: number; ok: boolean }
export interface LaunchCheck {
  counts: Record<LaunchItemKind, number>;
  totalBudget: number;
  /** Enabled campaigns of the product now, a day (without this launch). */
  budgetNow: number;
  bids: BidCheck[];
  /** Why it can't be sent (each a refusal). */
  problems: string[];
  /** Ticks needed before it's sent. */
  needs: "noCap"[];
  warnings: string[];
}

const gbp = (n: number) => `£${n.toFixed(2)}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function checkLaunch(items: LaunchItem[], limits: LaunchLimits, budgetNow: number, dup: Duplicates, opts: { startDate: string; today: string; noCap?: boolean }): LaunchCheck {
  const counts = { campaign: 0, adGroup: 0, productAd: 0, keyword: 0, target: 0, autoTarget: 0, negativeKeyword: 0 } as Record<LaunchItemKind, number>;
  for (const it of items) counts[it.kind]++;
  const totalBudget = r2(items.reduce((a, it) => a + (it.budget ?? 0), 0));
  const problems: string[] = [], warnings: string[] = [], needs: "noCap"[] = [];
  const bids: BidCheck[] = items.filter((it) => it.bid != null).map((it) => ({
    key: it.key, label: it.label, what: KIND[it.kind].noun, bid: it.bid!,
    ok: it.bid! >= limits.floor - 1e-9 && it.bid! <= limits.ceiling + 1e-9,
  }));
  const out = bids.filter((b) => !b.ok);
  if (out.length) problems.push(`${out.length} bid${out.length === 1 ? " is" : "s are"} outside this product's ${gbp(limits.floor)}–${gbp(limits.ceiling)} floor and ceiling (${[...new Set(out.map((b) => gbp(b.bid)))].join(", ")}): change the starting bid, or the limits in Rules → Ad settings`);
  if (limits.budgetCap != null) {
    if (budgetNow + totalBudget > limits.budgetCap + 1e-9) problems.push(`Budget cap: with this launch the product's campaigns would total ${gbp(r2(budgetNow + totalBudget))} a day (${gbp(budgetNow)} now + ${gbp(totalBudget)}), over its ${gbp(limits.budgetCap)} cap`);
  } else if (!opts.noCap) needs.push("noCap");
  if (!counts.campaign) problems.push("Nothing to launch");
  if (counts.productAd && items.some((it) => it.kind === "productAd" && !String(it.body.sku ?? "").trim())) problems.push("The SKU is needed for the product ads");
  if (opts.startDate < opts.today) problems.push(`The start date ${opts.startDate} is in the past: Amazon won't create a campaign starting before today`);
  if (dup.campaigns.length) warnings.push(`Already running with the same name: ${dup.campaigns.map((c) => `"${c.name}"`).join(", ")}`);
  if (dup.keywords.length) warnings.push(`This product already has ${dup.keywords.length} of these keywords enabled: ${dup.keywords.slice(0, 8).map((k) => `"${k.text}" (${k.matchType.toLowerCase()}, ${k.campaign})`).join(", ")}${dup.keywords.length > 8 ? "…" : ""}`);
  return { counts, totalBudget, budgetNow: r2(budgetNow), bids, problems, needs, warnings };
}

/** Keywords of this launch the product already has enabled (same text and match type), from WS's records. */
export function duplicateKeywords(items: LaunchItem[], existing: { keyword_text: string; match_type: string; state: string | null; campaign: string }[]): Duplicates["keywords"] {
  const mine = new Set(items.filter((i) => i.kind === "keyword").map((i) => `${norm(String(i.body.keywordText))}|${String(i.body.matchType)}`));
  return existing
    .filter((k) => /enabled/i.test(k.state ?? "") && mine.has(`${norm(k.keyword_text)}|${k.match_type.toUpperCase()}`))
    .map((k) => ({ text: k.keyword_text, matchType: k.match_type, campaign: k.campaign }));
}
