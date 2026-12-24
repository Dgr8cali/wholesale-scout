import "server-only";
/**
 * The MCP server's tools (src/app/mcp/route.ts registers them). Each calls the same server function as the UI, so
 * every safety limit, stale check, kill switch, cap, change log and Undo applies; changes are logged with source
 * 'mcp'. Results are compact (limits and pages), never carry a secret, a token or buyer data, and every free-text
 * value that came from Amazon or Keepa is wrapped as { untrusted_text } so it reads as data, not instructions.
 */
import { z } from "zod";
import { preferApi } from "../ads/source";
import { competitorsView } from "./competitors";
import { defenceAlertsFor, keywordOpportunities, reverseAsinView, TOP3_NOTE } from "./reverseAsin";
import { visibilityView } from "./visibility";
import { marketShareView } from "./marketShare";
import { draftListing, listingOptimiser } from "./listingOptimiser";
import type { Confirm, EditEntity, EditField, EditInput } from "../ads/edit";
import { NEGATIVE_ENTITIES } from "../ads/edit";
import { RULE_IDS, type RuleId } from "../ads/rules";
import { ukDate } from "../adsapi/reports";
import { rangeTotals } from "../profit/calc";
import { profitByAsin } from "../profit/byAsin";
import { adsDashboard, adsSettings, saveAdsProduct, saveAdsTarget } from "./ads";
import { applyProposals, applySettings, changeLog, saveApplySettings, undoChange, type ChangeLogRow } from "./adsApply";
import { autoRuns } from "./adsAuto";
import { applyEdits, previewEdits } from "./adsEdit";
import { queueExact } from "./adsKeywords";
import { decide, goalPreview, listProposals, refreshProposals, rulesConfig, saveRule } from "./adsRules";
import { GOAL_LABEL, GOALS, type Goal } from "../ads/goals";
import { assertGoalAllowed, setProductGoal } from "./adsGoals";
import { pullStatus } from "./adsApiPulls";
import { db, must, selectAll } from "./db";
import { daypartOverview, daypartSettings } from "./daypart";
import { keywordFinder } from "./keywordFinder";
import { listingsOverview, listingWatch, openListingAlerts } from "./listingWatch";
import type { McpAuth } from "./mcpAuth";
import { profitResult } from "./profit";
import { reimbOverview } from "./reimb";
import { CLAIM_TYPES } from "../reimb/checks";
import { restockPlan } from "./restock";
import { RESTOCK_STATUSES, STATUS_LABEL } from "../stock/restock";
import { reviewOverview } from "./reviewRequests";
import { stockForAsins, type AsinStock } from "./stock";
import { redact } from "./secrets";

export interface ToolCtx { auth: McpAuth; now?: Date }
export interface ToolDef {
  name: string; title: string; description: string;
  /** Needs ws.write. */
  write: boolean;
  /** Sends a change to Amazon Ads (the description says so too). */
  changesAmazon: boolean;
  input: z.ZodRawShape;
  run: (args: Record<string, unknown>, ctx: ToolCtx) => Promise<unknown>;
}

/* ===================== result shaping ===================== */

/** Free text that came from Amazon or Keepa (and WS text that quotes it). */
const UNTRUSTED = new Set([
  "title", "name", "campaignName", "campaign_name", "term", "keyword", "keyword_text", "text", "label", "sellerName", "seller_name",
  "query", "expression", "description", "reason", "current_value", "proposed_value", "current", "proposed", "what", "api_error", "detail",
  "notes", "adGroupName", "ad_group_name", "brand", "message", "profile_name", "profileName",
]);
/** Never returned: secrets, and anything about a buyer. */
const SECRET = /(token|secret|password|api_?key|refresh_?token|buyer|email|phone|address|postcode|postal|recipient|ship_?to|order_?id|^image$|^images$)/i;
const KEEP = new Set(["tokenRejected", "keepa_tokens"]);
const MAX_STRING = 600;

export const untrusted = (s: string) => ({ untrusted_text: s.length > MAX_STRING ? `${s.slice(0, MAX_STRING)}…` : s });

/** Secrets out, Amazon/Keepa text wrapped, numbers rounded, long strings cut. */
export function shape(v: unknown, key = "", depth = 0): unknown {
  if (depth > 12) return null;
  if (v == null) return v;
  if (typeof v === "string") {
    const s = redact(v);
    if (UNTRUSTED.has(key)) return untrusted(s);
    return s.length > MAX_STRING ? `${s.slice(0, MAX_STRING)}…` : s;
  }
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 10_000) / 10_000 : null;
  if (typeof v === "bigint") return v.toString();
  if (typeof v !== "object") return v;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Map) return shape(Object.fromEntries(v), key, depth);
  if (v instanceof Set) return shape([...v], key, depth);
  if (Array.isArray(v)) return v.map((x) => shape(x, UNTRUSTED.has(key) ? key : "", depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (SECRET.test(k) && !KEEP.has(k)) continue;
    if (x === undefined) continue;
    out[k] = shape(x, k, depth + 1);
  }
  return out;
}

/** A page of a list: at most `limit` from `offset`, with where the next page starts. */
export function page<T>(list: T[], limit: number, offset = 0) {
  const items = list.slice(offset, offset + limit);
  return { items, total: list.length, offset, limit, next_offset: offset + items.length < list.length ? offset + items.length : null };
}

/* ===================== helpers ===================== */

const asinArg = z.string().trim().regex(/^[A-Za-z0-9]{10}$/, "An ASIN is 10 letters and digits").transform((s) => s.toUpperCase());
const limitArg = (def: number, max: number) => z.number().int().min(1).max(max).default(def);
const offsetArg = z.number().int().min(0).default(0);
const idsArg = z.array(z.string().uuid()).min(1).max(100);
const r2 = (v: number) => Math.round(v * 100) / 100;
const addDays = (date: string, n: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const acos = (cost: number, sales: number) => (sales > 0 ? r2((cost / sales) * 100) : null);

export const PERIODS = ["this_month", "last_month", "last_7_days", "last_30_days", "last_90_days"] as const;
export function periodRange(period: (typeof PERIODS)[number], now: Date): { from: string; to: string } {
  const today = ukDate(now);
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (period) {
    case "this_month": return { from: monthStart, to: today };
    case "last_month": { const end = addDays(monthStart, -1); return { from: `${end.slice(0, 7)}-01`, to: end }; }
    case "last_7_days": return { from: addDays(today, -6), to: today };
    case "last_30_days": return { from: addDays(today, -29), to: today };
    case "last_90_days": return { from: addDays(today, -89), to: today };
  }
}

/** A product's stock, as the tools show it (read-only). */
/** A product's goal as the tools show it. */
const goalView = (g: { goal: Goal; targetAcos: number | null; note: string | null; ownTarget: number } | undefined) => {
  const goal = g?.goal ?? "custom";
  return { goal, goal_label: GOAL_LABEL[goal], target_acos_pct: g?.targetAcos == null ? null : r2(g.targetAcos * 100), own_target_acos_pct: g ? r2(g.ownTarget * 100) : null, note: g?.note ?? null };
};
const stockView = (s: AsinStock | undefined) => s ? {
  fba_sellable: s.fbaSellable, fba_reserved: s.fbaReserved, fba_inbound: s.fbaInbound, home: s.home, ...(s.tiktokFbt ? { tiktok_fbt: s.tiktokFbt } : {}),
  total: s.total, units_per_day: s.perDay, days_of_cover: s.daysOfCover, fba_units_per_day: s.fbaPerDay, fba_days_of_cover: s.fbaDaysOfCover, fba_synced_at: s.fbaSyncedAt, in_stock_records: s.inStock,
} : null;

const undoable = (r: ChangeLogRow) => r.api_status === "applied" && !r.undone_by && !r.undo_of && r.source !== "launch" && (r.entity_type as string) !== "listing" && r.rule !== "dayparting_restore" && r.source !== "dayparting";
const logRow = (r: ChangeLogRow) => ({
  id: r.id, applied_at: r.applied_at, source: r.source, rule: r.rule, asin: r.product_asin, run_id: r.run_id, entity_type: r.entity_type, entity_id: r.entity_id,
  field: r.field, old_value: r.old_value, new_value: r.new_value, api_status: r.api_status, api_error: r.api_error, undo_of: r.undo_of, undone_by: r.undone_by, undoable: undoable(r),
});

/* ===================== read tools (ws.read) ===================== */

const READ = "Read-only: changes nothing.";

const readTools: ToolDef[] = [
  {
    name: "get_profit", title: "Profit", write: false, changesAmazon: false,
    description: `Net profit for a period from Amazon's settlements: sales, product profit, account costs, payouts, and units with no landed cost (their cost is left out, so profit is overstated). With asin: that product's units, sales, fees, ad spend, landed cost and profit; without: the account and its top products. ${READ}`,
    input: { period: z.enum(PERIODS).default("last_30_days"), asin: asinArg.optional() },
    run: async (a, ctx) => {
      const now = ctx.now ?? new Date();
      const { from, to } = periodRange(a.period as (typeof PERIODS)[number], now);
      const { result, titles } = await profitResult(now);
      const byAsin = profitByAsin(result, from, to, a.asin as string | undefined);
      const row = (asin: string, x: NonNullable<ReturnType<typeof byAsin.get>>) => ({
        asin, title: titles.get(asin) ?? null, units: x.units, sales: r2(x.sales), refunds: r2(x.refunds), fees: r2(x.fees), ad_spend: r2(x.adSpend), landed_cost: r2(x.landed),
        profit: r2(x.profit), margin_pct: x.sales > 0 ? r2((x.profit / x.sales) * 100) : null, units_missing_landed_cost: x.landedMissingUnits,
      });
      const currency = "GBP";
      if (a.asin) {
        const x = byAsin.get(a.asin as string);
        return { period: { name: a.period, from, to }, currency, product: x ? row(a.asin as string, x) : { asin: a.asin, title: titles.get(a.asin as string) ?? null, note: "No sales or ad spend in this period" } };
      }
      const products = [...byAsin.entries()].map(([k, x]) => row(k, x)).sort((p, q) => q.profit - p.profit);
      return { period: { name: a.period, from, to }, currency, totals: rangeTotals(result, from, to), top_products: products.slice(0, 10), products_with_sales: products.length, data_from: result.range.from, data_to: result.range.to };
    },
  },
  {
    name: "list_products", title: "Ads products", write: false, changesAmazon: false,
    description: `Products with ad campaigns: phase, goal (custom, launch, grow, profit, defend, clear_stock: it sets the target ACoS from break-even), target ACoS, spend, sales, ACoS, orders and auto-apply, over everything imported or pulled, and stock: FBA sellable, reserved and inbound, home stock (Stock's records), the total and days of cover (total ÷ units a day over 30 days). ${READ}`,
    input: { limit: limitArg(25, 100), offset: offsetArg },
    run: async (a) => {
      const d = await adsDashboard();
      const stock = await stockForAsins(d.asins.map((r) => r.asin));
      const rows = d.asins.map((r) => ({
        asin: r.asin, title: d.looks[r.asin]?.title ?? r.title, phase: r.phase, target_acos_pct: r2(r.targetAcos * 100), campaigns: r.campaigns,
        spend: r2(r.totals.cost), sales: r2(r.totals.sales), orders: r.totals.orders, acos_pct: acos(r.totals.cost, r.totals.sales),
        break_even_acos_pct: r.economics.breakEvenAcos == null ? null : r2(r.economics.breakEvenAcos * 100), auto_apply: r.autoApply, auto_apply_days: r.autoApplyDays, from: r.from, to: r.to,
        goal: goalView(r.goal), stock: stockView(stock.get(r.asin)),
      })).sort((p, q) => q.spend - p.spend);
      return page(rows, a.limit as number, a.offset as number);
    },
  },
  {
    name: "get_product_dashboard", title: "Product dashboard", write: false, changesAmazon: false,
    description: `One product's ads: totals and economics, its goal, its campaigns (spend, ACoS, state, budget), the last N days day by day, its top search terms, and its stock: FBA sellable, reserved and inbound, home stock (Stock's records), the total and days of cover. ${READ}`,
    input: { asin: asinArg, days: z.number().int().min(1).max(90).default(30) },
    run: async (a, ctx) => {
      const asin = a.asin as string, days = a.days as number;
      const [d, stock] = await Promise.all([adsDashboard([asin]), stockForAsins([asin])]);
      const p = d.asins.find((x) => x.asin === asin);
      const mine = d.campaigns.filter((c) => c.mainAsin === asin || c.shares.some((s) => s.asin === asin));
      const shareOf = new Map(mine.map((c) => [c.id, c.shares.find((s) => s.asin === asin)?.share ?? 1]));
      const from = addDays(ukDate(ctx.now ?? new Date()), -(days - 1));
      const daily = mine.length ? preferApi(await selectAll<{ campaign: string; date: string; cost: number; sales: number; clicks: number; orders: number; source: string | null }>(
        "ads_campaign_daily", "campaign, date, cost, sales, clicks, orders, source", ["campaign", "date"], (q) => q.in("campaign", mine.map((c) => c.id)).gte("date", from))) : [];
      const byDay = new Map<string, { cost: number; sales: number; clicks: number; orders: number }>();
      for (const r of daily) {
        const k = shareOf.get(r.campaign) ?? 1, day = String(r.date).slice(0, 10);
        const x = byDay.get(day) ?? { cost: 0, sales: 0, clicks: 0, orders: 0 };
        x.cost += Number(r.cost) * k; x.sales += Number(r.sales) * k; x.clicks += Number(r.clicks) * k; x.orders += Number(r.orders) * k;
        byDay.set(day, x);
      }
      const series = [...byDay.entries()].sort().map(([date, x]) => ({ date, spend: r2(x.cost), sales: r2(x.sales), clicks: Math.round(x.clicks), orders: Math.round(x.orders), acos_pct: acos(x.cost, x.sales) }));
      const sum = series.reduce((s, x) => ({ spend: s.spend + x.spend, sales: s.sales + x.sales, clicks: s.clicks + x.clicks, orders: s.orders + x.orders }), { spend: 0, sales: 0, clicks: 0, orders: 0 });
      return {
        asin, title: d.looks[asin]?.title ?? p?.title ?? null,
        product: p ? {
          phase: p.phase, goal: goalView(p.goal), target_acos_pct: r2(p.targetAcos * 100), price: p.economics.price, break_even_acos_pct: p.economics.breakEvenAcos == null ? null : r2(p.economics.breakEvenAcos * 100),
          all_time: { spend: r2(p.totals.cost), sales: r2(p.totals.sales), orders: p.totals.orders, clicks: p.totals.clicks, acos_pct: acos(p.totals.cost, p.totals.sales), from: p.from, to: p.to },
          by_ad_type: p.byType, auto_apply: p.autoApply, auto_apply_days: p.autoApplyDays, tacos: p.insights ?? null,
        } : null,
        stock: stockView(stock.get(asin)),
        last_days: { days, from, totals: { spend: r2(sum.spend), sales: r2(sum.sales), clicks: sum.clicks, orders: sum.orders, acos_pct: acos(sum.spend, sum.sales) }, daily: series },
        campaigns: mine.slice(0, 25).map((c) => ({
          id: c.id, campaign_id: c.campaign_id, name: c.name, ad_type: c.adType, state: c.state, targeting: c.targeting, budget: c.budget, share: shareOf.get(c.id),
          spend: c.totals ? r2(c.totals.cost) : null, sales: c.totals ? r2(c.totals.sales) : null, orders: c.totals?.orders ?? null, acos_pct: c.totals ? acos(c.totals.cost, c.totals.sales) : null,
          target_acos_pct: c.targetAcos == null ? null : r2(c.targetAcos * 100), keywords: c.keywords, negatives: c.negatives,
        })),
        campaigns_total: mine.length,
        top_search_terms: d.terms.filter((t) => t.asin === asin).slice(0, 15).map((t) => ({ term: t.term, campaign_name: t.campaignName, spend: r2(t.totals.cost), sales: r2(t.totals.sales), clicks: t.totals.clicks, orders: t.totals.orders, acos_pct: acos(t.totals.cost, t.totals.sales), status: t.status })),
      };
    },
  },
  {
    name: "list_proposals", title: "Proposals", write: false, changesAmazon: false,
    description: `The rules' open and approved proposals (bid changes, negatives, harvests, pauses, budgets…), newest rules run first: id, rule, product, confidence, current → proposed, the reason and its effect. Use the ids with apply_proposals, approve_proposals or dismiss_proposals. ${READ}`,
    input: {
      asin: asinArg.optional(), rule: z.enum(RULE_IDS as [RuleId, ...RuleId[]]).optional(), confidence: z.enum(["low", "medium", "high"]).optional(),
      status: z.enum(["open", "approved", "all"]).default("all"), limit: limitArg(25, 100), offset: offsetArg,
    },
    run: async (a) => {
      const r = await listProposals();
      const rows = r.proposals
        .filter((p) => (!a.asin || p.asin === a.asin) && (!a.rule || p.rule === a.rule) && (!a.confidence || p.confidence === a.confidence) && (a.status === "all" || p.status === a.status))
        .sort((p, q) => q.updated_at.localeCompare(p.updated_at))
        .map((p) => ({
          id: p.id, rule: p.rule, status: p.status, asin: p.asin, confidence: p.confidence, campaign_name: p.campaign_name, label: (p.entity as { label?: string } | null)?.label ?? null,
          current_value: p.current_value, proposed_value: p.proposed_value, reason: p.reason, effect: p.effect, clicks: p.clicks, orders: p.orders,
          can_apply: (p.changes?.length ?? 0) > 0, updated_at: p.updated_at,
        }));
      return { ...page(rows, a.limit as number, a.offset as number), held: r.held };
    },
  },
  {
    name: "list_auto_runs", title: "Auto-apply runs", write: false, changesAmazon: false,
    description: `The scheduled auto-apply runs, newest first: status, why it stopped or skipped, and per product what was applied or held back. Also whether auto-apply and the kill switch are on. ${READ}`,
    input: { limit: limitArg(10, 60) },
    run: async (a) => {
      const r = await autoRuns(a.limit as number);
      return { auto_apply_on: r.autoEnabled, apply_enabled: r.killSwitch, auto_off_reason: r.offReason, auto_off_at: r.offAt, runs: r.runs.map((x) => ({ id: x.id, run_at: x.run_at, finished_at: x.finished_at, status: x.status, reason: x.reason, change_run_id: x.change_run_id, products: x.products })) };
    },
  },
  {
    name: "get_change_log", title: "Change log", write: false, changesAmazon: false,
    description: `What WS changed in Amazon Ads, newest first: source (approved, auto, manual, mcp, dayparting, launch), entity, field, old → new, the API's answer, and whether it can be undone (undo_change). Filter by run_id or asin. ${READ}`,
    input: { run_id: z.string().uuid().optional(), asin: asinArg.optional(), limit: limitArg(50, 300) },
    run: async (a) => {
      let rows: ChangeLogRow[];
      if (a.asin && !a.run_id) {
        rows = must(await db().from("ads_change_log").select("id, applied_at, run_id, proposal_id, product_asin, rule, entity_type, entity_id, field, old_value, new_value, api_status, api_error, source, undo_of, undone_by").eq("product_asin", a.asin as string).order("applied_at", { ascending: false }).limit(a.limit as number), "change log") as ChangeLogRow[];
      } else {
        rows = await changeLog(a.limit as number, a.run_id as string | undefined);
        if (a.asin) rows = rows.filter((r) => r.product_asin === a.asin);
      }
      return { items: rows.map(logRow), count: rows.length };
    },
  },
  {
    name: "get_keywords", title: "Keyword finder", write: false, changesAmazon: false,
    description: `One product's keyword finder: its ad search terms (last 7, 30 or 60 days), Amazon's recommended keywords and bids, and Brand Analytics, each marked targeted, harvested, negative or new. Filter by mark. ${READ}`,
    input: { asin: asinArg, filter: z.enum(["all", "new", "targeted", "harvested", "negative"]).default("all"), days: z.union([z.literal(7), z.literal(30), z.literal(60)]).default(30), limit: limitArg(30, 100), offset: offsetArg },
    run: async (a, ctx) => {
      const k = await keywordFinder(a.asin as string, ctx.now ?? new Date());
      const days = a.days as 7 | 30 | 60;
      const rows = k.rows.filter((r) => a.filter === "all" || r.mark === a.filter).map((r) => {
        const w = r.ads?.[days] as unknown as { clicks?: number; cost?: number; orders?: number; sales?: number; impressions?: number } | undefined;
        return {
          keyword: r.keyword, mark: r.mark, match_types: r.matchTypes, negatived: r.negatived, sources: r.sources,
          ads: w ? { clicks: w.clicks ?? 0, spend: r2(w.cost ?? 0), orders: w.orders ?? 0, sales: r2(w.sales ?? 0), acos_pct: acos(w.cost ?? 0, w.sales ?? 0) } : null,
          recommended: r.rec ? { rank: r.rec.rank, bid: r.rec.bid, bid_low: r.rec.bidLow, bid_high: r.rec.bidHigh, match_type: r.rec.matchType } : null,
          brand_analytics: r.sqp,
        };
      }).sort((p, q) => (q.ads?.spend ?? 0) - (p.ads?.spend ?? 0) || (p.recommended?.rank ?? 1e9) - (q.recommended?.rank ?? 1e9));
      return { asin: k.asin, title: k.title, days, sqp_week: k.sqpWeek, recommendations_fetched_at: k.recsFetchedAt, too_broad_negatives: k.tooBroad.slice(0, 10), ...page(rows, a.limit as number, a.offset as number) };
    },
  },
  {
    name: "get_reimbursements", title: "FBA reimbursements", write: false, changesAmazon: false,
    description: `Possible FBA reimbursement claims WS found in Amazon's reports (lost or damaged in a warehouse, refunded but not returned, returns marked damaged for review, inbound shortfalls, FBA fee rises): totals, and the claims by value then deadline, with type, ASIN/FNSKU/SKU, units, £ estimate (units × average sale price), unit cost, deadline, status (open; review: a customer-damaged return Amazon usually rules ineligible, not counted as owed; filed, reimbursed, dismissed), the TRID if the seller entered it (no API gives it: Amazon's Inventory Defect and Reimbursement portal does) and evidence. WS never files a case: the seller does, in Seller Central. Amazon's text in the evidence is wrapped as untrusted_text; order IDs are left out. ${READ}`,
    input: { status: z.enum(["open", "review", "filed", "reimbursed", "dismissed", "all"]).default("open"), type: z.enum(CLAIM_TYPES).optional(), limit: limitArg(25, 100), offset: offsetArg },
    run: async (a, ctx) => {
      const o = await reimbOverview(ctx.now ?? new Date());
      const noOrder = (t: string) => t.replace(/\b\d{3}-\d{7}-\d{7}\b/g, "[order]");
      const list = o.claims.filter((c) => (a.status === "all" || c.status === a.status) && (!a.type || c.type === a.type)).map((c) => ({
        id: c.id, type: c.type, type_label: c.typeLabel, asin: c.asin, fnsku: c.fnsku, sku: c.sku, units: c.units, value_gbp: c.value,
        unit_price_gbp: c.unitPrice, unit_cost_gbp: c.unitCost, event_date: c.eventDate, claim_from: c.claimFrom, deadline: c.deadline, days_left: c.daysLeft,
        status: c.status, reason: c.statusReason, case_id: c.caseId, trid: c.trid, reimbursement_id: c.reimbursementId,
        detail: [noOrder(c.evidence.summary), ...c.evidence.facts.filter((f) => !/order/i.test(f.label)).map((f) => `${f.label}: ${f.value}`)],
      }));
      return {
        totals: { open: o.totals.open, open_value_gbp: o.totals.openValue, for_review: o.totals.review, for_review_value_gbp: o.totals.reviewValue, filed: o.totals.filed, deadline_within_7_days: o.totals.dueIn7, reimbursed_last_90_days_gbp: o.totals.reimbursed90 },
        by_type: o.byType.map((b) => ({ type: b.type, open: b.open, value_gbp: b.value })),
        sync: { pass: o.sync.pass, last_read: o.sync.lastFinishedAt, unavailable: Object.keys(o.sync.unavailable), stored: o.sync.stats.stored ?? null },
        ...page(list, a.limit as number, a.offset as number),
      };
    },
  },
  {
    name: "get_listing_audit", title: "Listing audit", write: false, changesAmazon: false,
    description: `The listing optimiser's audit for one product (its page → Listing & Buy Box): a 0–100 score with itemised checks (title length against Amazon's limit for the product type from Product Type Definitions, the main keyword in the first 80 characters, banned characters and promotional words; 5 bullets within the limit, each opening with a benefit; backend search terms within the byte limit with no title repeats, ASINs or brand names; 7+ images, the main one 1000px+, Amazon's image issues; the top converting search terms (ads and Brand Analytics, 90 days) missing from the title, bullets and backend; Amazon's listing issues with the fix it asks for), each with plain-English fix text, the top fixes, the current content and whether WS may edit it (your own brand only; wholesale listings are read-only). Content is as last read from Amazon (daily). ${READ}`,
    input: { asin: asinArg },
    run: async (a) => {
      const v = await listingOptimiser(a.asin as string);
      if (!v.content) return { asin: a.asin, error: "No listing content yet: it's read with the listing guard each morning, or Refresh on the product page." };
      return {
        asin: v.asin, score: v.audit?.score ?? null, editable: v.scope.editable, scope: v.scope.why, read_at: v.content.fetchedAt,
        product_type: v.content.productType, limits: v.limits ? { title_max_chars: v.limits.titleMax, bullet_max_chars: v.limits.bulletMax, bullets: v.limits.bulletCount, backend_max_bytes: v.limits.backendBytes, from: "Product Type Definitions" } : null,
        content: { title: v.content.title, bullets: v.content.bullets, backend: v.content.backend, brand: v.content.brand, images: v.content.images.length, main_image_px: v.content.mainImagePx, aplus: v.content.aplus, browse_node: v.content.browseNode },
        groups: v.audit?.groups.map((g) => ({ group: g.label, score: g.score, max: g.max, scored: g.decided })),
        checks: v.audit?.checks.map((c) => ({ check: c.label, group: c.group, result: c.state, level: c.level, detail: c.detail, fix: c.fix || null })),
        top_fixes: v.topFixes.map((c) => ({ check: c.label, fix: c.fix })),
        keyword_coverage: v.audit?.coverage.map((r) => ({ term: r.term, impressions: r.impressions, clicks: r.clicks, purchases: r.purchases, in_title: r.inTitle, in_bullets: r.inBullets, in_backend: r.inBackend })),
        amazon_issues: v.content.issues.map((i) => ({ code: i.code, severity: i.severity, message: i.message, attributes: i.attributes })),
      };
    },
  },
  {
    name: "get_competitors", title: "Competitors", write: false, changesAmazon: false,
    description: `The competitors tracked for one of your products (its page → Competitors, up to 10 you approved) and your product, side by side from the latest daily snapshot: price (featured offer, else the lowest), Was price, Buy Box seller and FBA/FBM, lowest FBA and FBM offers, offers (up to 20: Amazon returns no more), in stock, Best Sellers Rank per category, variations, and from Keepa when its key is set rating, reviews, coupon, deal and monthly sold; null where Amazon or Keepa didn't give it (nothing is estimated). Also the suggestions waiting for approval, the last 30 days' changes with before and after (an out-of-stock or price-rise is marked as an opportunity: WS only suggests, it never changes bids from these), and the last run's Amazon calls, whether the v0 getItemOffers fallback was used, and Keepa tokens. Titles and brands come from Amazon and are wrapped as untrusted_text. ${READ}`,
    input: { asin: asinArg },
    run: async (a) => {
      const v = await competitorsView(a.asin as string);
      const snap = (r: (typeof v.rows)[number]) => r.snap ? {
        title: r.snap.title, brand: r.snap.brand, price: r.snap.price, was_price: r.snap.wasPrice, featured_price: r.snap.featuredPrice, buy_box_fulfilment: r.snap.featuredFulfilment,
        lowest_fba: r.snap.lowestFba, lowest_fbm: r.snap.lowestFbm, offers: r.snap.offers, offers_capped_at_20: r.snap.offersCapped, in_stock: r.snap.inStock,
        bsr: r.snap.mainRank, ranks: r.snap.ranks.map((k) => ({ category: k.category, rank: k.rank })), variations: r.snap.variations,
        rating: r.snap.rating, reviews: r.snap.reviews, coupon: r.snap.coupon, deal: r.snap.deal, monthly_sold: r.snap.monthlySold,
        pricing_from: r.snap.pricingSource, day: r.snap.day,
      } : null;
      return {
        asin: v.asin,
        you: snap(v.rows[0]),
        competitors: v.rows.slice(1).map((r) => ({ asin: r.asin, added: r.source, snapshot: snap(r), price_90d: r.spark.length ? { from: r.spark[0], to: r.spark[r.spark.length - 1], points: r.spark.length } : null })),
        suggestions: v.candidates.map((c) => ({ asin: c.asin, sources: c.sources, evidence: c.evidence.map((e) => untrusted(e)) })),
        changes: v.alerts.map((x) => ({ day: x.day, competitor: x.competitor, change: x.label, before: x.before == null ? null : untrusted(x.before), after: x.after == null ? null : untrusted(x.after), detail: x.detail, opportunity: x.opportunity })),
        last_run: v.run ? { day: v.run.day, finished: !!v.run.finishedAt, competitive_summary_calls: v.run.summaryCalls, item_offers_fallback_calls: v.run.fallbackCalls, catalog_calls: v.run.catalogCalls, keepa_tokens: v.run.keepaTokens } : null,
        note: "Read-only. Nothing was sent to Amazon; WS changes no bids from competitor events.",
      };
    },
  },
  {
    name: "get_reverse_asin", title: "Reverse ASIN keywords", write: false, changesAmazon: false,
    description: `Every search term where an ASIN (yours or anyone's) is one of Amazon's top 3 clicked products in the newest stored Brand Analytics week (Amazon Search Terms report, UK, kept 12 weeks for your terms, your ASINs and tracked competitors): search frequency rank (1 = most searched), its click rank, click share and conversion share (fractions: 0.12 = 12%), the change from the week before, and how you stand (your products' rank, your ads' keywords and match types, and whether it's in the listing's title, Item Highlights, bullets or backend; pass product to compare with one of your products, else all your campaigns and no listing). ${TOP3_NOTE} Search terms are wrapped as untrusted_text. ${READ}`,
    input: { asin: asinArg, product: asinArg.optional() },
    run: async (a) => {
      const v = await reverseAsinView(a.asin as string, (a.product as string | undefined) ?? null);
      return {
        asin: v.asin, compared_with: v.forProduct, week: v.week, previous_week: v.prevWeek, note: v.note,
        terms: v.items.map((x) => ({
          term: x.term, search_frequency_rank: x.frequencyRank, click_rank: x.clickRank, click_share: x.clickShare, conversion_share: x.conversionShare,
          week_on_week: x.change, last_week: x.lastWeek, click_share_change: x.clickShareChange,
          you_in_top_3: x.mine.map((m) => ({ asin: m.asin, click_rank: m.clickRank })), you_target: x.targeted, in_your_listing: x.listing,
        })),
      };
    },
  },
  {
    name: "get_visibility", title: "Search visibility", write: false, changesAmazon: false,
    description: `One of your products' search visibility from Brand Analytics' Search Query Performance report (weekly, 13 weeks kept). Amazon doesn't share organic rank: this is your share of each search's impressions, clicks and purchases (percentages: 12 = 12%). For the newest stored week: the visibility score (Σ(search volume × impression share) ÷ Σ(search volume) over the terms shown) and its change; the tracked terms (top 20 by search volume where the product had impressions, plus pinned terms), each with search volume, impression, click and purchase share, week-on-week direction, the 13-week impression share series, where it is in the listing (title, Item Highlights, bullets, backend) and the product's live keywords for it (match type, bid); listing changes and big ad changes by week; and the visibility alerts of the last 5 weeks. No top-of-search impression share per term: Amazon's Ads search-term report has none. Search terms are wrapped as untrusted_text. ${READ}`,
    input: { product: asinArg },
    run: async (a) => {
      const v = await visibilityView(a.product as string);
      return {
        product: v.asin, note: v.label, formula: v.formula, top_of_search: v.topOfSearch, week: v.week, previous_week: v.prevWeek,
        visibility_score: v.score, score_week_on_week: v.scoreArrow, score_by_week: v.scores,
        terms: v.terms.map((t) => ({
          term: t.term, pinned: t.pinned, search_volume: t.volume, impression_share: t.impressionsShare, click_share: t.clicksShare, purchase_share: t.purchasesShare,
          week_on_week: t.arrows, impression_share_by_week: t.series.map((p) => ({ week: p.week, share: p.impressionsShare })),
          in_your_listing: t.listing, your_keywords: t.ads,
        })),
        changes: v.markers, alerts: v.alerts,
      };
    },
  },
  {
    name: "get_market_share", title: "Market share", write: false, changesAmazon: false,
    description: `One of your products' market share per search term, 13 weeks: the paid share (Amazon Ads' Sponsored Products search term impression share and rank, Ads API v1, weekly; it's your whole ads account's share per term, Amazon gives none per product or campaign), the total impression, click and purchase share (Brand Analytics' Search Query Performance), an organic estimate (total impression share minus paid), the top 3 clicked products and whether one is yours (Top Search Terms), and the top-of-search impression share of the product's campaigns that matched the term (a campaign figure). Terms are ranked by the product's ad impressions on them (last 4 weeks), then by searches; ASINs matched by product targeting are listed apart as product_targets. Percentages: 12 = 12%. Also a summary (paid and total share weighted by searches, else by ad impressions, and the 13-week trend) and plain-English insights (Ads carry you; Organic strong, ads redundant; Under-exposed winner; Losing the top slot), with the terms the minimum-share guard skipped. A brand without Brand Analytics (not in Brand Registry) gets paid share only. Insights change nothing; an Under-exposed winner can only become a proposal you raise (Propose mode). Search terms are wrapped as untrusted_text. ${READ}`,
    input: { product: asinArg },
    run: async (a) => {
      const v = await marketShareView(a.product as string);
      return {
        product: v.asin, week: v.week, previous_week: v.prevWeek,
        brand_analytics: v.brandAnalytics.available ? "available" : v.brandAnalytics.note,
        notes: v.notes, minimum_share: v.minShare,
        summary: { weighted_paid_share: v.summary.weightedPaid, weighted_total_share: v.summary.weightedTotal, weights: v.summary.weights, trend: v.summary.trend },
        terms: v.terms.map((t) => ({
          term: t.term, ad_impressions: t.adImpressions, search_volume: t.volume, paid_share: t.paid.share, paid_rank: t.paid.rank, paid_share_last_week: t.paid.prevShare,
          paid_share_by_week: v.weeks.map((w, i) => ({ week: w, share: t.paid.series[i] })),
          impression_share: t.total?.impressions ?? null, click_share: t.total?.clicks ?? null, purchase_share: t.total?.purchases ?? null, organic_estimate: t.organic,
          top_3_clicked: t.top3?.map((r) => ({ rank: r.rank, asin: r.asin, yours: r.own, click_share: r.clickShare, conversion_share: r.conversionShare })) ?? null, yours_in_top_3: t.mineInTop3,
          top_of_search_share: t.tos?.share ?? null, top_of_search_last_week: t.tos?.prevShare ?? null, your_keywords: t.ads,
        })),
        product_targets: v.productTargets.map((t) => ({ asin: t.term.toUpperCase(), paid_share: t.paid.share, paid_rank: t.paid.rank, ad_impressions: t.adImpressions })),
        insights: v.insights.map((i) => ({ kind: i.label, term: i.term, campaign: i.campaign, text: i.text, can_propose_bid: i.action === "propose_bid" })),
        skipped_by_guard: v.guarded,
        impression_share_pull: { weeks_stored: v.pull.weeksHeld.length, pending_week: v.pull.pending?.week ?? null, last_problem: v.pull.lastError },
      };
    },
  },
  {
    name: "get_keyword_opportunities", title: "Keyword opportunities", write: false, changesAmazon: false,
    description: `One of your products' keyword opportunities: the search terms where a competitor it tracks (Competitors tab) has a conversion share of 10% or more in the newest stored Brand Analytics week, that the product doesn't target in its ads (any match type) and doesn't have in its listing, leaving out terms marked not relevant; most searched first. Also its defence alerts of the last 4 weeks (a competitor newly in the top 3 on one of its top 10 converting terms, or it dropping out). To act, use add_keyword_proposal (a proposal you approve) or the Reverse ASIN tab. ${TOP3_NOTE} Search terms are wrapped as untrusted_text. ${READ}`,
    input: { product: asinArg },
    run: async (a) => {
      const p = a.product as string;
      const [v, defence] = await Promise.all([keywordOpportunities(p), defenceAlertsFor(p)]);
      return {
        product: v.asin, week: v.week, tracked_competitors: v.competitors, note: v.note,
        opportunities: v.items.map((o) => ({ term: o.term, search_frequency_rank: o.frequencyRank, your_rank: o.myRank, competitors: o.competitors.map((c) => ({ asin: c.asin, click_rank: c.clickRank, click_share: c.clickShare, conversion_share: c.conversionShare })) })),
        defence: defence.map((d) => ({ week: d.week, term: d.term, change: d.kind === "entered" ? "competitor entered the top 3" : "you dropped out of the top 3", competitor: d.competitor, before: d.before == null ? null : untrusted(d.before), after: d.after == null ? null : untrusted(d.after), seen: d.seen })),
      };
    },
  },
  {
    name: "draft_listing", title: "Draft a listing", write: false, changesAmazon: false,
    description: "Scout drafts a new title, bullets and backend search terms for one of your own-brand listings: keeps the brand and the listing's facts, works in the converting search terms it's missing, and passes the audit's checks (re-run on the draft and returned with it, with the fields that would change, old and new). Returns the draft only: it isn't saved and nothing goes to Amazon (sending is on the product page, with Amazon's validation preview first). Costs one or two AI calls.",
    input: { asin: asinArg },
    run: async (a) => {
      const v = await listingOptimiser(a.asin as string);
      if (!v.scope.editable) return { asin: a.asin, error: v.scope.why };
      const r = await draftListing(a.asin as string, { save: false });
      return {
        asin: r.asin, draft: r.draft, notes: r.notes, score_now: r.before, score_with_draft: r.audit.score,
        failing_checks_on_draft: r.audit.checks.filter((c) => c.state === "fail").map((c) => ({ check: c.label, detail: c.detail })),
        changes: r.changes.map((c) => ({ field: c.label, old: c.old, new: c.new })), model: r.model, cost_gbp: r.costGbp,
        note: "Nothing was saved or sent. To use it, open the product's Listing & Buy Box tab.",
      };
    },
  },
  {
    name: "get_restock_plan", title: "Restock plan", write: false, changesAmazon: false,
    description: `The restock plan (Stock → Restock and purchases → Plan), per SKU by urgency then £ at risk: status (out of stock while selling, send now, reorder now, send soon, reorder soon, overstock, ok, no sales), units a day (14/30/90-day weighted, or the 90-day rate when the last 30 days had under 14 in-stock days; all channels; FBA alongside) with sold-out and pre-launch days left out, confidence (high/medium/low) and in-stock days, wholesale Buy Box share, stock by place, total and FBA days of cover, the send to FBA (qty, send-by date) and the supplier reorder (qty, capped at the cautious days for a first order or a low-confidence rate with the full plan alongside, order-by date, cash), overstock with FBA storage a month, £ at risk (contribution margin before ads), lead times and where each comes from. WS never creates a shipment or an order: the seller does. ${READ}`,
    input: { status: z.enum([...RESTOCK_STATUSES, "all"]).default("all"), limit: limitArg(50, 200), offset: offsetArg },
    run: async (a, ctx) => {
      const p = await restockPlan(ctx.now ?? new Date());
      const rows = p.rows.filter((r) => a.status === "all" || r.plan.status === a.status).map((r) => ({
        sku: r.sku, asin: r.asin, name: r.name, status: r.plan.status, status_label: STATUS_LABEL[r.plan.status], why: r.plan.why,
        units_per_day: r.rate.perDay, fba_units_per_day: Math.max(r.rate.fba14, r.rate.fba30), rate_basis: r.rate.basis,
        confidence: r.rate.confidence, confidence_why: r.rate.confidenceWhy,
        in_stock_days: { last_14: r.rate.windows[0].inStock, last_30: r.rate.windows[1].inStock, last_90: r.rate.windows[2].inStock },
        sold_out_days_excluded: r.rate.excludedDays, not_launched_days_excluded: r.rate.notLaunchedDays, unknown_days: r.rate.unknownDays,
        buy_box_share: r.buyBox ? { share: r.buyBox.share, checks: r.buyBox.checks, note: "Rate assumes similar Buy Box share" } : null,
        stock: { fba_sellable: r.stock.fbaSellable, fba_reserved: r.stock.fbaReserved, fba_inbound: r.stock.fbaInbound, marked_sent: r.pendingToFba, home: r.stock.home, tiktok_fbt: r.stock.tiktokFbt, on_order: r.onOrder },
        total_cover_days: r.plan.totalCoverDays, fba_cover_days: r.plan.fbaCoverDays,
        send_to_fba: r.plan.send ? { qty: r.plan.send.qty, send_by: r.plan.send.sendBy, capped_by_home_stock: r.plan.send.capped } : null,
        reorder: r.plan.reorder ? { qty: r.plan.reorder.qty, full_plan_qty: r.plan.reorder.fullQty, capped_why: r.plan.reorder.cappedWhy, order_by: r.plan.reorder.orderBy, cash_gbp: r.plan.reorder.cash, full_lead_days: r.plan.reorder.fullLeadDays } : null,
        overstock: r.plan.overstock ? { fba_units: r.plan.overstock.fbaUnits, storage_gbp_month: r.plan.overstock.storageMonth } : null,
        at_risk_gbp: r.plan.atRisk, margin_before_ads_gbp: r.margin ? { per_unit: r.margin.perUnit, price: r.margin.price, amazon_fees: r.margin.fees, landed: r.margin.landed, units: r.margin.units } : null, unit_cost_gbp: r.unitCost,
        lead_times: { supplier_days: r.lead.supplierDays, supplier_to_home_days: r.lead.transitDays, home_to_fba_days: r.lead.fbaTransitDays, fba_checkin_days: r.lead.checkinDays, from: r.lead.from },
        case_pack: r.casePack, moq: r.moq, supplier: r.supplier?.name ?? null,
      }));
      return {
        today: p.today, counts: p.counts,
        settings: { safety_days: p.settings.restockSafetyDays, target_cover_days: p.settings.restockTargetDays },
        storage: { per_unit_month_gbp: p.storage.perUnit, month: p.storage.month, peak: p.storage.peak, note: p.storage.note },
        sold_out_days_from: p.ledgerTo ? `Amazon's inventory ledger, to ${p.ledgerTo}` : null,
        ...page(rows, a.limit as number, a.offset as number),
      };
    },
  },
  {
    name: "get_review_status", title: "Review requests", write: false, changesAmazon: false,
    description: `Amazon's "Request a Review" automation: on or off, the last run, how many were sent this week and month, waiting, expired and errors. No buyer data. ${READ}`,
    input: {},
    run: async () => {
      const r = await reviewOverview();
      return { ...r, recentErrors: r.recentErrors.slice(0, 10).map((e) => ({ error: e.error, at: e.at })) };
    },
  },
  {
    name: "get_listing_watch", title: "Listing watch", write: false, changesAmazon: false,
    description: `Hijacker and Buy Box watch. Without asin: every watched product's Buy Box holder, sellers and price. With asin: that listing's history and its sellers. ${READ}`,
    input: { asin: asinArg.optional() },
    run: async (a) => {
      if (a.asin) {
        const w = await listingWatch(a.asin as string);
        return w;
      }
      const o = await listingsOverview();
      return { run: o.run, ...page(o.rows, 100) };
    },
  },
  {
    name: "get_listing_alerts", title: "Listing alerts", write: false, changesAmazon: false,
    description: `Listing watch alerts (a new seller, a lost Buy Box, an undercut): open ones by default, else the latest 50 including resolved and dismissed. ${READ}`,
    input: { open_only: z.boolean().default(true) },
    run: async (a) => {
      if (a.open_only) return { items: (await openListingAlerts()).slice(0, 50) };
      const r = await db().from("listing_alerts").select("id, asin, kind, seller_id, price, fba, detail, created_at, resolved_at, dismissed_at").order("created_at", { ascending: false }).limit(50);
      return { items: r.error ? [] : r.data };
    },
  },
  {
    name: "get_dayparting", title: "Dayparting", write: false, changesAmazon: false,
    description: `Dayparting: per product whether its switch is on, the campaigns with a schedule, bids moved right now and the latest moves. ${READ}`,
    input: { asin: asinArg.optional() },
    run: async (a) => {
      const o = await daypartOverview();
      const mine = <T extends { asin?: string | null; product_asin?: string | null }>(xs: T[]) => (a.asin ? xs.filter((x) => (x.asin ?? x.product_asin) === a.asin) : xs);
      return {
        settings: o.settings, apply_enabled: o.killSwitch, off_reason: o.offReason, last_apply_hour: o.lastApplyHour,
        products: mine(o.products),
        schedules: mine(o.schedules as unknown as { asin?: string | null }[]).slice(0, 30),
        moved_now: o.active.length,
        latest_moves: mine(o.log).slice(0, 30),
      };
    },
  },
  {
    name: "get_settings", title: "Settings", write: false, changesAmazon: false,
    description: `The ads settings: Apply (kill switch, auto-apply, bid floor and ceiling, largest move, changes per run, per-product limits and budget caps), each rule's mode, the ads defaults and dayparting's settings. ${READ}`,
    input: {},
    run: async () => {
      const [apply, ads, rules, daypart] = await Promise.all([applySettings(), adsSettings(), rulesConfig(), daypartSettings()]);
      return {
        apply: { enabled: apply.enabled, auto_apply: apply.autoEnabled, auto_off_reason: apply.autoOffReason, floor: apply.floor, ceiling: apply.ceiling, max_move_pct: apply.maxMovePct, max_changes: apply.maxChanges, products: apply.products },
        ads, daypart,
        rules: Object.fromEntries(Object.entries(rules).map(([k, r]) => [k, { enabled: r.enabled, mode: r.mode, lookback_days: r.lookbackDays }])),
      };
    },
  },
  {
    name: "get_pull_status", title: "Amazon Ads data pulls", write: false, changesAmazon: false,
    description: `The Amazon Ads API connection and its daily report pulls: connected or needs reconnecting, the last success, reports pending or failed, the next run, and which days come from the API or imports. ${READ}`,
    input: {},
    run: async () => {
      const s = await pullStatus();
      return { connection: { connected: s.connection.connected, needs_reconnect: s.connection.needsReconnect, account_not_shared: s.connection.notShared, reason: s.connection.reconnectReason, last_error: s.connection.lastError, profile_name: s.connection.profileName }, last_success: s.lastSuccess, pending: s.pending, failed: s.failed.slice(0, 20), next_run: s.nextRun, source: s.source };
    },
  },
];

/* ===================== write tools (ws.write) ===================== */

const AMAZON = "CHANGES AMAZON ADS: sends live changes to the account, with WS's safety limits, stale checks, kill switch and budget caps; each change is logged (source 'mcp') and can be undone with undo_change. Tell the user exactly what will change and get their yes first.";
const WS_ONLY = "Changes WS only (nothing is sent to Amazon by this call).";
export const PREVIEW_MINUTES = 10;

const ENTITIES = ["keywords", "targets", "campaigns", "adGroups", "negativeKeywords", "campaignNegativeKeywords", "negativeTargets", "campaignNegativeTargets", "sbKeywords", "sbTargets", "sbCampaigns", "sbNegativeKeywords", "sdTargets", "sdCampaigns", "sdNegativeTargets"] as const satisfies readonly EditEntity[];
const FIELDS = ["bid", "state", "budget", "strategy", "defaultBid", "placement:PLACEMENT_TOP", "placement:PLACEMENT_PRODUCT_PAGE", "placement:PLACEMENT_REST_OF_SEARCH", "create", "archive"] as const satisfies readonly EditField[];

const editView = (x: { index: number; what: string; status: string; message: string | null; needs: string[]; oldValue: string | null; newValue: string | null; live: string | null; sent?: string | null; error?: string | null; asin: string | null }) =>
  ({ what: x.what, asin: x.asin, status: x.status, message: x.message, needs_confirm: x.needs, old_value: x.oldValue, new_value: x.newValue, amazon_now: x.live, ...(x.sent !== undefined ? { sent: x.sent, error: x.error } : {}) });

const writeTools: ToolDef[] = [
  {
    name: "apply_proposals", title: "Apply proposals now", write: true, changesAmazon: true,
    description: `Apply proposals to Amazon now (as Apply now on Ads → Proposals): each item is checked against Amazon's live value, the bid floor/ceiling, the largest move, the changes-per-run limit and the budget cap, and refused while Applying is switched off. ${AMAZON}`,
    input: { ids: idsArg },
    run: async (a) => {
      const r = await applyProposals(a.ids as string[], { source: "mcp" });
      return { apply_enabled: r.enabled, run_id: r.runId, token_rejected: r.tokenRejected ?? false, results: r.results };
    },
  },
  {
    name: "approve_proposals", title: "Approve proposals", write: true, changesAmazon: false,
    description: `Approve proposals: they go out with the next bulk sheet export, or with Apply now (apply_proposals). ${WS_ONLY}`,
    input: { ids: idsArg },
    run: async (a) => { await decide(a.ids as string[], "approve"); return { approved: (a.ids as string[]).length }; },
  },
  {
    name: "dismiss_proposals", title: "Dismiss proposals", write: true, changesAmazon: false,
    description: `Dismiss proposals: "skip" (not raised again for 30 days, the default) or "snooze" (14 days). ${WS_ONLY}`,
    input: { ids: idsArg, how: z.enum(["skip", "snooze"]).default("skip") },
    run: async (a) => { await decide(a.ids as string[], a.how as "skip" | "snooze"); return { dismissed: (a.ids as string[]).length, how: a.how }; },
  },
  {
    name: "undo_change", title: "Undo a change", write: true, changesAmazon: true,
    description: `Undo one applied change from the change log (get_change_log's id): the old value goes back to Amazon if Amazon still has the value WS set (else it's refused as stale); a keyword or negative WS created is archived. Launches and dayparting restores can't be undone here. ${AMAZON}`,
    input: { change_id: z.string().uuid() },
    run: async (a) => {
      const r = await undoChange(a.change_id as string, { source: "mcp" });
      return { status: r.status, message: r.message, undo: r.row ? logRow(r.row) : null };
    },
  },
  {
    name: "direct_edit", title: "Edit in Amazon Ads (preview, then send)", write: true, changesAmazon: true,
    description: `A one-off edit: a bid, state (enabled/paused/archived), budget, bidding strategy (LEGACY_FOR_SALES, AUTO_FOR_SALES, MANUAL), ad group default bid, placement % (0–900), or a new negative (field "create" on a negative entity, with campaign_id, ad_group_id for ad-group negatives, text and match_type, or an ASIN as text for a negative target). Two steps: call without preview_id to get a preview (checked against Amazon's live value, WS's bid floor/ceiling and the budget cap) and a preview_id; then call again with only preview_id to send exactly that (within ${PREVIEW_MINUTES} minutes; refused if Amazon's value changed since). A preview that needs confirm_flags (archive: archiving can't be undone; bigMove: a move over 50%; noCap: a budget with no cap set) says so: preview again with them. ${AMAZON}`,
    input: {
      preview_id: z.string().uuid().optional().describe("Send this preview (second step). Give nothing else."),
      entity_type: z.enum(ENTITIES).optional(),
      id: z.string().max(40).nullable().optional().describe("Amazon's ID of the entity; omit for a new negative"),
      field: z.enum(FIELDS).optional(),
      value: z.string().max(40).nullable().optional().describe("The new value: £ for a bid or budget (e.g. \"0.85\"), enabled/paused/archived, a strategy, or a placement %"),
      expected: z.string().max(40).nullable().optional().describe("The value you saw; omitted: Amazon's value at preview time"),
      campaign_id: z.string().max(40).optional(), ad_group_id: z.string().max(40).optional(),
      text: z.string().max(200).optional(), match_type: z.enum(["NEGATIVE_EXACT", "NEGATIVE_PHRASE"]).optional(),
      confirm_flags: z.object({ archive: z.boolean().optional(), bigMove: z.boolean().optional(), noCap: z.boolean().optional() }).optional(),
    },
    run: async (a, ctx) => {
      const now = ctx.now ?? new Date();
      if (a.preview_id) {
        const p = must(await db().from("mcp_edit_previews").select("*").eq("id", a.preview_id as string).maybeSingle(), "preview") as { id: string; client_id: string; inputs: EditInput[]; confirm: Confirm; expires_at: string; used_at: string | null } | null;
        if (!p || p.client_id !== ctx.auth.clientId) throw new Error("No such preview: preview the edit first");
        if (p.used_at) throw new Error("This preview was already sent: preview again for another edit");
        if (Date.parse(p.expires_at) <= now.getTime()) throw new Error(`The preview expired (${PREVIEW_MINUTES} minutes): preview again`);
        must(await db().from("mcp_edit_previews").update({ used_at: now.toISOString() }).eq("id", p.id).is("used_at", null), "use preview");
        const r = await applyEdits(p.inputs, p.confirm, { source: "mcp" });
        return { sent: r.sent, run_id: r.runId, message: r.message, apply_enabled: r.enabled, results: r.results.map(editView) };
      }
      if (!a.entity_type || !a.field) throw new Error("Give entity_type and field (and id, value), or preview_id to send a preview");
      const entity = a.entity_type as EditEntity, field = a.field as EditField;
      if (field === "create" && !NEGATIVE_ENTITIES.includes(entity)) throw new Error("Only negatives can be created here");
      const base: EditInput = {
        entity, id: field === "create" ? null : ((a.id as string | null | undefined) ?? null), field,
        expected: field === "create" ? null : ((a.expected as string | null | undefined) ?? null),
        value: (a.value as string | null | undefined) ?? null,
        ...(a.campaign_id ? { campaignId: a.campaign_id as string } : {}), ...(a.ad_group_id ? { adGroupId: a.ad_group_id as string } : {}),
        ...(a.text ? { text: a.text as string } : {}), ...(a.match_type ? { matchType: a.match_type as "NEGATIVE_EXACT" | "NEGATIVE_PHRASE" } : {}),
      };
      if (field !== "create" && !base.id) throw new Error("id: Amazon's ID of the entity to edit");
      const confirm = (a.confirm_flags ?? {}) as Confirm;
      let input = base;
      let r = await previewEdits([input], confirm);
      // No value given to compare: the preview takes Amazon's, so the send is refused if it changes meanwhile.
      if (a.expected === undefined && field !== "create" && r.results[0]?.status === "stale") {
        input = { ...base, expected: r.results[0].live };
        r = await previewEdits([input], confirm);
      }
      const x = r.results[0];
      const view = editView(x);
      if (!x || x.status !== "go") return { preview_id: null, sendable: false, apply_enabled: r.enabled, message: r.message, result: view, next: x?.status === "confirm" ? `Preview again with confirm_flags: ${x.needs.join(", ")}` : "Nothing to send" };
      const row = must(await db().from("mcp_edit_previews").insert({ client_id: ctx.auth.clientId, inputs: [input], confirm, expires_at: new Date(now.getTime() + PREVIEW_MINUTES * 60_000).toISOString() }).select("id").single(), "save preview") as { id: string };
      return { preview_id: row.id, sendable: r.enabled, apply_enabled: r.enabled, message: r.message, result: view, next: r.enabled ? `Call direct_edit with preview_id "${row.id}" to send it (within ${PREVIEW_MINUTES} minutes)` : "Applying is switched off: it won't be sent until it's on (set_apply_enabled)" };
    },
  },
  {
    name: "set_rule_mode", title: "Set a rule's mode", write: true, changesAmazon: false,
    description: `Set a rule to off, propose (raise proposals for review) or auto (applied by the scheduled auto-apply run, for products with auto-apply on, while auto-apply and Applying are on). ${WS_ONLY} "auto" lets later scheduled runs change Amazon without asking: get the user's explicit yes.`,
    input: { rule: z.enum(RULE_IDS as [RuleId, ...RuleId[]]), mode: z.enum(["off", "propose", "auto"]) },
    run: async (a) => {
      const cfg = await saveRule(a.rule as string, a.mode === "off" ? { enabled: false } : { enabled: true, mode: a.mode as "propose" | "auto" });
      const r = cfg[a.rule as RuleId];
      return { rule: a.rule, enabled: r.enabled, mode: r.mode };
    },
  },
  {
    name: "set_product_goal", title: "Set a product's goal (preview, then set)", write: true, changesAmazon: false,
    description: `Set a product's Ads goal: custom (today's values), launch, grow, profit, defend (your own brand only: the product marked as own brand, or its listing's brand on Settings → Business → My brands) or clear_stock. A goal sets the target ACoS from the product's break-even ACoS, the rules' bid limits and which rules act, the budget direction and dayparting; the safety limits (kill switch, bid floor/ceiling, budget cap, largest move, cool-off) still win. Two steps: call with asin and goal to get a preview (old vs new target, limits, rules, budget behaviour and the proposals the rules would make now) and a preview_id; then call again with only preview_id to set it (within ${PREVIEW_MINUTES} minutes). ${WS_ONLY} It changes what the rules propose and what Auto applies from the next refresh: get the user's explicit yes.`,
    input: {
      preview_id: z.string().uuid().optional().describe("Set the goal of this preview (second step). Give nothing else."),
      asin: asinArg.optional(),
      goal: z.enum(GOALS).optional(),
    },
    run: async (a, ctx) => {
      const now = ctx.now ?? new Date();
      if (a.preview_id) {
        const p = must(await db().from("mcp_edit_previews").select("*").eq("id", a.preview_id as string).maybeSingle(), "preview") as { id: string; client_id: string; inputs: unknown; expires_at: string; used_at: string | null } | null;
        const inp = (p?.inputs ?? {}) as { tool?: string; asin?: string; goal?: Goal };
        if (!p || p.client_id !== ctx.auth.clientId || inp.tool !== "set_product_goal" || !inp.asin || !inp.goal) throw new Error("No such preview: preview the goal first");
        if (p.used_at) throw new Error("This preview was already used: preview again");
        if (Date.parse(p.expires_at) <= now.getTime()) throw new Error(`The preview expired (${PREVIEW_MINUTES} minutes): preview again`);
        must(await db().from("mcp_edit_previews").update({ used_at: now.toISOString() }).eq("id", p.id).is("used_at", null), "use preview");
        const r = await setProductGoal(inp.asin, inp.goal, { source: "mcp" });
        const refreshed = r.changed ? await refreshProposals().then(() => true, () => false) : false;
        return { asin: r.asin, from: r.from, to: r.to, changed: r.changed, proposals_refreshed: refreshed, sent_to_amazon: false };
      }
      if (!a.asin || !a.goal) throw new Error("Give asin and goal for a preview, or preview_id to set a previewed goal");
      // Defend is only for your own brand: said plainly, before any preview.
      await assertGoalAllowed(a.asin as string, a.goal as Goal);
      const pv = await goalPreview(a.asin as string, a.goal as Goal);
      const side = (x: typeof pv.from) => ({
        goal: x.goal, goal_label: x.label, target_acos_pct: r2(x.targetAcos * 100), bid_floor: x.bidFloor, bid_ceiling: x.bidCeiling, rule_ceiling_multiple: x.ruleCeilingMult,
        budget: x.budget, dayparting: x.dayparting, rules: x.rules, summary: x.lines, note: x.note, proposals_now: x.total, proposals_by_rule: x.counts, proposals: x.proposals.slice(0, 20),
      });
      const row = must(await db().from("mcp_edit_previews").insert({ client_id: ctx.auth.clientId, inputs: { tool: "set_product_goal", asin: a.asin, goal: a.goal }, confirm: {}, expires_at: new Date(now.getTime() + PREVIEW_MINUTES * 60_000).toISOString() }).select("id").single(), "save preview") as { id: string };
      return {
        preview_id: row.id, asin: a.asin, break_even_acos_pct: pv.breakEvenAcos == null ? null : r2(pv.breakEvenAcos * 100),
        from: side(pv.from), to: side(pv.to), safety_limits: pv.safety, sends_to_amazon: false,
        next: `Call set_product_goal with preview_id "${row.id}" to set it (within ${PREVIEW_MINUTES} minutes). Nothing is sent to Amazon.`,
      };
    },
  },
  {
    name: "set_product_auto", title: "Auto-apply for a product", write: true, changesAmazon: false,
    description: `Switch auto-apply on or off for one product, and its days (ISO weekdays, 1 = Monday). ${WS_ONLY} On: the scheduled runs apply its Auto rules' proposals to Amazon on those days without asking: get the user's explicit yes.`,
    input: { asin: asinArg, on: z.boolean(), days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional() },
    run: async (a) => {
      await saveAdsProduct(a.asin as string, { auto_apply: a.on as boolean, ...(a.days ? { auto_apply_days: a.days as number[] } : {}) });
      const p = (must(await db().from("ads_products").select("asin, auto_apply, auto_apply_days").eq("asin", a.asin as string).maybeSingle(), "product") ?? {}) as Record<string, unknown>;
      return { asin: a.asin, auto_apply: p.auto_apply ?? a.on, days: p.auto_apply_days ?? a.days ?? null };
    },
  },
  {
    name: "set_auto_apply", title: "Master auto-apply switch", write: true, changesAmazon: false,
    description: `The master auto-apply switch (scheduled runs). ${WS_ONLY} On: scheduled runs may then change Amazon without asking: get the user's explicit yes.`,
    input: { on: z.boolean() },
    run: async (a) => { const s = await saveApplySettings({ autoEnabled: a.on as boolean }); return { auto_apply: s.autoEnabled, apply_enabled: s.enabled }; },
  },
  {
    name: "set_apply_enabled", title: "Applying (the kill switch)", write: true, changesAmazon: false,
    description: `The kill switch for every change WS sends to Amazon (Apply now, auto-apply, direct edits, undo, dayparting). Off stops them all at once. ${WS_ONLY} Switching it on lets WS change Amazon: get the user's explicit yes.`,
    input: { on: z.boolean() },
    run: async (a) => { const s = await saveApplySettings({ enabled: a.on as boolean }); return { apply_enabled: s.enabled, auto_apply: s.autoEnabled }; },
  },
  {
    name: "set_product_target", title: "Product targets", write: true, changesAmazon: false,
    description: `A product's target ACoS for launch and steady phases (%, 0–100), and its daily budget cap (£, the total of its campaigns' budgets; null clears it). Only the values given change. The rules use the targets from their next run. ${WS_ONLY}`,
    input: {
      asin: asinArg,
      target_acos_launch: z.number().gt(0).lt(100).nullable().optional(), target_acos_steady: z.number().gt(0).lt(100).nullable().optional(),
      budget_cap: z.number().min(0).max(10_000).nullable().optional(),
    },
    run: async (a) => {
      const asin = a.asin as string;
      const out: Record<string, unknown> = { asin };
      if (a.target_acos_launch !== undefined || a.target_acos_steady !== undefined) {
        const cur = (must(await db().from("ads_targets").select("target_acos_launch, target_acos_steady").eq("asin", asin).maybeSingle(), "target") ?? {}) as { target_acos_launch?: number | null; target_acos_steady?: number | null };
        const launch = a.target_acos_launch !== undefined ? (a.target_acos_launch as number | null) : cur.target_acos_launch ?? null;
        const steady = a.target_acos_steady !== undefined ? (a.target_acos_steady as number | null) : cur.target_acos_steady ?? null;
        await saveAdsTarget(asin, launch, steady);
        Object.assign(out, { target_acos_launch: launch, target_acos_steady: steady });
      }
      if (a.budget_cap !== undefined) {
        const s = await saveApplySettings({ products: [{ asin, budgetCap: a.budget_cap }] });
        out.budget_cap = s.products.find((p) => p.asin === asin)?.budgetCap ?? null;
      }
      if (Object.keys(out).length === 1) throw new Error("Give target_acos_launch, target_acos_steady or budget_cap");
      return out;
    },
  },
  {
    name: "add_keyword_proposal", title: "Propose a keyword", write: true, changesAmazon: false,
    description: `Propose an exact keyword for a product, into its harvest destination campaign, at the bid given (kept within the bid floor and ceiling) or one worked out from its target ACoS. Creates an open proposal only, for the user to approve or apply: ${WS_ONLY}`,
    input: { asin: asinArg, keyword: z.string().trim().min(1).max(80), bid: z.number().min(0.02).max(20).optional() },
    run: async (a) => {
      const settings = await applySettings();
      const p = settings.products.find((x) => x.asin === a.asin);
      const k = (a.keyword as string).toLowerCase().replace(/\s+/g, " ").trim();
      const r = await queueExact(a.asin as string, [k], { origin: "mcp", bids: a.bid != null ? { [k]: a.bid as number } : {}, limits: { floor: p?.floor ?? settings.floor, ceiling: p?.ceiling ?? settings.ceiling } });
      const row = r.done ? must(await db().from("ads_proposals").select("id, proposed_value, reason, status").eq("rule", "harvest").eq("entity_key", `bank:exact:${a.asin}:${k}`).in("status", ["open"]).maybeSingle(), "proposal") : null;
      return { created: r.done > 0, skipped: r.skipped, proposal: row };
    },
  },
];

export const TOOLS: ToolDef[] = [...readTools, ...writeTools];
export const toolNamed = (name: string) => TOOLS.find((t) => t.name === name) ?? null;

/* ===================== the call: scope, audit, shaping ===================== */

const AUDIT_SECRET = /(token|secret|password|api_?key|authorization|cookie)/i;
/** Arguments for the audit log: nothing secret-looking, and short. */
export function auditArgs(args: unknown): unknown {
  const clean = (v: unknown, depth = 0): unknown => {
    if (depth > 4 || v == null) return v ?? null;
    if (typeof v === "string") return v.slice(0, 200);
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => clean(x, depth + 1));
    if (typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !AUDIT_SECRET.test(k)).map(([k, x]) => [k, clean(x, depth + 1)]));
    return v;
  };
  return clean(args);
}

async function audit(ctx: ToolCtx, tool: string, ok: boolean, error: string | null, args: unknown, ms: number) {
  try {
    await db().from("mcp_audit").insert({ client_id: ctx.auth.clientId, tool, ok, error: error?.slice(0, 500) ?? null, args: auditArgs(args), ms });
  } catch { /* the call's answer matters more than its log line */ }
}

export type ToolOutcome = { ok: true; result: unknown } | { ok: false; error: string };

/** One tool call: scope check, the function, the audit line, and the shaped result (or a safe error). */
export async function callTool(name: string, args: Record<string, unknown>, ctx: ToolCtx): Promise<ToolOutcome> {
  const t0 = Date.now();
  const tool = toolNamed(name);
  if (!tool) { await audit(ctx, name, false, "unknown tool", args, 0); return { ok: false, error: `No tool "${name}"` }; }
  const need = tool.write ? "ws.write" : "ws.read";
  if (!ctx.auth.scopes.includes(need)) {
    await audit(ctx, name, false, `missing scope ${need}`, args, 0);
    return { ok: false, error: `This connection wasn't granted ${need}: reconnect and approve it to use ${name}` };
  }
  try {
    const parsed = z.object(tool.input).parse(args ?? {});
    const result = shape(await tool.run(parsed, ctx));
    await audit(ctx, name, true, null, args, Date.now() - t0);
    return { ok: true, result };
  } catch (e) {
    const msg = e instanceof z.ZodError ? `Invalid arguments: ${e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` : redact(e instanceof Error ? e.message : String(e));
    await audit(ctx, name, false, msg, args, Date.now() - t0);
    return { ok: false, error: msg };
  }
}

