/**
 * Ads Phase 2: the rules that turn imported performance into proposed changes (negatives, harvested
 * keywords, bids, pauses, placements, budgets). Each proposal names the entity by Amazon's IDs,
 * the current and proposed value, the reason in real numbers, a confidence and the bulk-sheet rows
 * that make the change (src/lib/ads/bulk.ts). Pure: the server feeds it data, the tests feed it the
 * pill box account's bulk export.
 */
import type { GoalInput } from "./goals";
import type { BulkChange } from "./bulk";
import { GUARD_PAUSE_DAYS, GUARD_SLOW_DAYS } from "../stock/cover";
import { harvestDestination, type HarvestDestination } from "./destination";
import { dailySignals, windowOf, type DailyRow, type DailySignals } from "./daily";
import { chooseRanges } from "./metrics";
import { ngramTable, termHasGram, type GramTerm } from "./ngrams";
import { normTerm, whitelistHit, type KeywordLists } from "./lists";
import { trackedTerms } from "../keywords/visibility";
import { limitBid, DEFAULT_LIMITS } from "./apply";
import { conversionTxt, DEFAULT_SMOOTHING_K, priorConversion, smoothedConversion, type Prior } from "./smooth";

export type RuleId = "harvest" | "negative" | "bid_down" | "bid_up" | "pause" | "placement" | "budget" | "revive"
  | "ngram_negative" | "ngram_winner" | "stock_guard" | "vis_strong" | "vis_slipping";
/** Rules removed with the rank checker (Step 7.8b): their proposals stay in the history, read-only. */
export type LegacyRuleId = "ranked" | "slipping";
export type Confidence = "low" | "medium" | "high";
export type RuleMode = "propose" | "auto";

export interface Threshold { key: string; label: string; unit: "count" | "times" | "pct" | "gbp" | "days" | "points"; default: number }
export interface RuleMeta {
  id: RuleId; label: string; summary: string; thresholds: Threshold[];
  /** Its analysis window by default (days), or null when the rule reads no performance window. */
  lookback: number | null;
}
/** The windows a rule can read: 7, 14, 30 or 60 days. */
export const LOOKBACKS = [7, 14, 30, 60] as const;

export const RULES: RuleMeta[] = [
  {
    id: "harvest", label: "Harvest",
    summary: "A search term with orders at or under the target ACoS, found by an auto, broad or phrase target, becomes an exact keyword in the product's newest enabled Exact campaign (or the one set in its Harvest into campaign), and a negative exact where it was found.",
    thresholds: [
      { key: "minOrders", label: "Orders at least", unit: "count", default: 2 },
      { key: "cpcMultiplier", label: "Bid = the term's CPC ×", unit: "times", default: 1.1 },
    ],
    lookback: 60,
  },
  {
    id: "negative", label: "Negative",
    summary: "A search term with no order after enough clicks, or after spending a share of the price, becomes a negative exact in its campaign. (Words wasting across several terms: N-gram negative.)",
    thresholds: [
      { key: "minClicks", label: "Clicks with no order", unit: "count", default: 15 },
      { key: "spendOfPrice", label: "Or spend with no order, % of price", unit: "pct", default: 50 },
    ],
    lookback: 60,
  },
  {
    id: "bid_down", label: "Bid down",
    summary: "A keyword or target with enough clicks and ACoS well over the target gets the bid that would hit the target at its smoothed conversion rate (its own, pulled towards the product's).",
    thresholds: [
      { key: "minClicks", label: "Clicks at least", unit: "count", default: 10 },
      { key: "overTarget", label: "ACoS over target ×", unit: "times", default: 1.2 },
      { key: "floor", label: "Lowest bid", unit: "gbp", default: 0.1 },
    ],
    lookback: 60,
  },
  {
    id: "bid_up", label: "Bid up",
    summary: "A keyword converting well under the target, in a campaign held back (out of budget on several days, or its impressions falling week on week), gets a higher bid, at most the bid for the target at its smoothed conversion. Held back while the product's listing health is poor. Needs the daily Campaign report.",
    thresholds: [
      { key: "underTarget", label: "ACoS under target ×", unit: "times", default: 0.7 },
      { key: "minOrders", label: "Orders at least", unit: "count", default: 2 },
      { key: "impressionsFall", label: "Or impressions down week on week by", unit: "pct", default: 10 },
      { key: "step", label: "Raise by", unit: "pct", default: 15 },
      { key: "cap", label: "Highest bid", unit: "gbp", default: 1.5 },
    ],
    lookback: 14,
  },
  {
    id: "pause", label: "Pause",
    summary: "A keyword with many clicks and no order is paused.",
    thresholds: [
      { key: "minClicks", label: "Clicks with no order", unit: "count", default: 25 },
    ],
    lookback: 60,
  },
  {
    id: "placement", label: "Placement",
    summary: "A placement whose ACoS is clearly better than the campaign's, and itself near the target, gets a higher bid adjustment; clearly worse, a lower one.",
    thresholds: [
      { key: "margin", label: "Better or worse than the campaign by", unit: "pct", default: 25 },
      { key: "raiseMaxOverTarget", label: "Raise only if its ACoS at most target ×", unit: "times", default: 1.2 },
      { key: "step", label: "Change the adjustment by", unit: "points", default: 20 },
      { key: "max", label: "Highest adjustment", unit: "pct", default: 100 },
      { key: "minClicks", label: "Placement clicks at least", unit: "count", default: 10 },
    ],
    lookback: 60,
  },
  {
    id: "budget", label: "Budget",
    summary: "A campaign that keeps running out of budget at or under the target ACoS gets more budget; one far over the target for two weeks gets less. Needs the daily Campaign report.",
    thresholds: [
      { key: "hitDays", label: "Days out of budget at least (in the window)", unit: "count", default: 3 },
      { key: "up", label: "Raise by", unit: "pct", default: 20 },
      { key: "overTarget", label: "Cut when ACoS over target ×", unit: "times", default: 1.5 },
      { key: "overDays", label: "For", unit: "days", default: 14 },
      { key: "down", label: "Cut by", unit: "pct", default: 25 },
    ],
    lookback: 7,
  },
  {
    id: "revive", label: "Revive",
    summary: "An exact keyword that has sold before but had no impressions lately gets a higher bid: its campaign had none in the daily Campaign report, or it had none in a recent short bulk export.",
    thresholds: [
      { key: "minOrders", label: "Lifetime orders at least", unit: "count", default: 3 },
      { key: "step", label: "Raise by", unit: "pct", default: 10 },
    ],
    lookback: 14,
  },
  {
    id: "ngram_negative", label: "N-gram negative",
    summary: "A word or word pair with many clicks (or the price spent) and no order, across several search terms and in none with an order, becomes a negative phrase in every ad group where it has served for that product.",
    thresholds: [
      { key: "minClicks", label: "Clicks with no order", unit: "count", default: 20 },
      { key: "spendOfPrice", label: "Or spend with no order, % of price", unit: "pct", default: 100 },
      { key: "minTerms", label: "In distinct search terms at least", unit: "count", default: 3 },
    ],
    lookback: 60,
  },
  {
    id: "ngram_winner", label: "N-gram winner",
    summary: "A word or word pair selling at or under the target ACoS across several terms puts its best terms forward for harvest, even when each alone is under the harvest threshold.",
    thresholds: [
      { key: "minOrders", label: "Orders at least", unit: "count", default: 5 },
      { key: "minTerms", label: "Across terms with an order, at least", unit: "count", default: 3 },
      { key: "topTerms", label: "Terms to harvest", unit: "count", default: 5 },
    ],
    lookback: 60,
  },
  {
    id: "stock_guard", label: "Stock guard",
    summary: "Low FBA stock slows a product's ads before it runs out: budgets and bids cut, then campaigns paused; once stock is back, the values from before are restored.",
    thresholds: [
      { key: "slowDays", label: "Slow down under (days of FBA cover)", unit: "days", default: GUARD_SLOW_DAYS },
      { key: "budgetCut", label: "Budget cut", unit: "pct", default: 50 },
      { key: "bidCut", label: "Bid cut", unit: "pct", default: 30 },
      { key: "pauseDays", label: "Pause under (days of FBA cover)", unit: "days", default: GUARD_PAUSE_DAYS },
      { key: "restoreDays", label: "Restore over (days of FBA cover)", unit: "days", default: 21 },
    ],
    lookback: null,
  },
  {
    // @amazon-rule ba.sqp.fields
    id: "vis_strong", label: "Strong organic visibility — ease off",
    summary: "An exact keyword whose search the product already wins in Brand Analytics (Search Query Performance: your share of the search's impressions and of its purchases both at or over the thresholds, week after week) gets a lower bid: the ad pays for visibility the listing already has. Amazon doesn't share organic rank; this reads your shares. A search whose 4-week average share is too small is left alone. Weekly; a week with too few impressions for the search doesn't count.",
    thresholds: [
      { key: "minImpressionShare", label: "Impression share at least", unit: "pct", default: 10 },
      { key: "minPurchaseShare", label: "And purchase share at least", unit: "pct", default: 10 },
      { key: "weeks", label: "Weeks running", unit: "count", default: 2 },
      { key: "minQueryImpressions", label: "A week counts from (search's impressions)", unit: "count", default: 50 },
      { key: "minAvgShare", label: "Minimum average impression share (4 weeks)", unit: "pct", default: 1 },
      { key: "step", label: "Lower by", unit: "pct", default: 20 },
    ],
    lookback: null,
  },
  {
    id: "vis_slipping", label: "Visibility slipping",
    summary: "On a pinned or top-10 search term (Brand Analytics, by searches), when your impression share falls well below its average of the weeks before, the keywords you bid on for that search get a higher bid, within the bid ceiling and the move limit. Needs 4 full weeks of history before it can fire, and leaves alone a search whose average share is too small to tell a real drop from noise. Held while the campaign is running out of budget. Weekly; a week with too few impressions for the search doesn't count.",
    thresholds: [
      { key: "drop", label: "Impression share down at least", unit: "pct", default: 30 },
      { key: "avgWeeks", label: "Against the average of the weeks before", unit: "count", default: 4 },
      { key: "topTerms", label: "Top terms by searches (plus pinned)", unit: "count", default: 10 },
      { key: "minQueryImpressions", label: "A week counts from (search's impressions)", unit: "count", default: 50 },
      { key: "minAvgShare", label: "Minimum average impression share", unit: "pct", default: 1 },
      { key: "step", label: "Raise by", unit: "pct", default: 10 },
    ],
    lookback: null,
  },
];

export const LEGACY_RULE_LABEL: Record<LegacyRuleId, string> = { ranked: "Ranked — ease off (rank checks, removed)", slipping: "Slipping (rank checks, removed)" };
/** Every rule's label, the removed rank rules' too (their old proposals are still listed). */
export const RULE_LABEL = { ...Object.fromEntries(RULES.map((r) => [r.id, r.label])), ...LEGACY_RULE_LABEL } as Record<RuleId | LegacyRuleId, string>;
export const RULE_IDS = RULES.map((r) => r.id);

export interface RuleConfig { enabled: boolean; mode: RuleMode; thresholds: Record<string, number>; /** Its analysis window, days (null: none). */ lookbackDays: number | null }
export type RulesConfig = Record<RuleId, RuleConfig>;

export const DEFAULT_RULES: RulesConfig = Object.fromEntries(RULES.map((r) => [r.id, {
  enabled: true, mode: "propose", thresholds: Object.fromEntries(r.thresholds.map((t) => [t.key, t.default])), lookbackDays: r.lookback,
}])) as RulesConfig;

/** The nearest allowed window (7, 14, 30, 60). */
const snapLookback = (v: number) => LOOKBACKS.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), LOOKBACKS[0] as number);

/** Saved settings over the defaults: unknown keys dropped, missing ones defaulted. */
export function mergeRules(saved: Partial<Record<string, Partial<RuleConfig>>>): RulesConfig {
  return Object.fromEntries(RULES.map((r) => {
    const s = saved[r.id] ?? {};
    const thresholds = Object.fromEntries(r.thresholds.map((t) => {
      const v = Number(s.thresholds?.[t.key]);
      return [t.key, Number.isFinite(v) && v >= 0 ? v : t.default];
    }));
    // The window: saved, else the old "over the last N days" thresholds (windowDays, quietDays), else the default.
    const old = Number(s.thresholds?.windowDays ?? s.thresholds?.quietDays);
    const lb = Number(s.lookbackDays);
    const lookbackDays = r.lookback == null ? null : Number.isFinite(lb) && lb > 0 ? snapLookback(lb) : Number.isFinite(old) && old > 0 ? snapLookback(old) : r.lookback;
    return [r.id, { enabled: s.enabled ?? true, mode: s.mode === "auto" ? "auto" : "propose", thresholds, lookbackDays }];
  })) as RulesConfig;
}

/* ===================== input ===================== */

export interface Perf { impressions: number | null; clicks: number; cost: number; orders: number; sales: number }

export interface RuleProduct {
  asin: string; price: number | null; /** Fraction (0.3). */ targetAcos: number; sku: string | null;
  /** FBA stock and days of cover (Stock guard); null when unknown. */
  stock?: {
    fulfillable: number; unitsPerDay: number | null; daysOfCover: number | null; source: string; total?: number; home?: number; tiktok_fbt?: number;
    /** FBA sellable ÷ the faster FBA rate (14 or 30 days): what the stock guard reads when it's there. */
    fbaDaysOfCover?: number | null; fbaUnitsPerDay?: number | null; fbaSource?: string;
  } | null;
  /** The values a stock-guard batch changed, to put back once stock recovers. */
  guard?: { label: string; restores: BulkChange[] } | null;
  /** Launch plan start: weeks 1–2 are harvest only. */
  launchStart?: string | null;
  /** Its whitelist (never negatived or paused) and blacklist (negative phrase in new campaigns). */
  lists?: KeywordLists;
  /**
   * TACoS mode: targetAcos above is the ACoS the target TACoS allows (target TACoS ÷ ad share of
   * sales); this says so in the reasons, and Strong organic visibility eases off harder.
   */
  tacos?: { targetTacos: number; adShare: number | null; capped: boolean } | null;
  /** Listing health says the listing, not the bids, is the problem: Bid up waits (the message says why). */
  listingProblem?: string | null;
  /** Its bid limits (Apply's: the product's floor and ceiling, else the account's, and the largest move); DEFAULT_LIMITS when missing. */
  limits?: { floor: number; ceiling: number; maxMovePct: number } | null;
  /** "Harvest into campaign": the Amazon campaign ID harvested terms go to; null picks the newest enabled Exact one. */
  harvestCampaignId?: string | null;
  /**
   * Its Ads goal (goals.ts), when not Custom: which way Budget may move, Bid up's ceiling multiple, and
   * Defend's brand and top converting exact keywords (their own target; bid up allowed on them).
   */
  goal?: {
    name: string; budget: "both" | "raise" | "cut"; ceilingMult: number;
    defend: { targetAcos: number; underTarget: number; brand: string[]; terms: string[] } | null;
  } | null;
}
export interface RuleCampaign extends Perf {
  id: string; campaignId: string | null; name: string; asin: string | null; targeting: string | null; state: string | null;
  budget: number | null; biddingStrategy: string | null; startDate?: string | null; firstSeen?: string | null;
  /** Daily rows (from a daily campaign report), for the budget rules; usually empty. */
  daily: DailyRow[];
}
export interface RuleAdGroup { adGroupId: string; campaign: string; defaultBid: number | null; state: string | null }
export interface RuleKeyword extends Perf {
  keywordId: string; campaign: string; adGroupId: string; text: string; matchType: string; bid: number | null; state: string | null;
  /** Its performance per imported range (for Revive's lifetime orders and recent impressions). */
  history: { from: string; to: string; impressions: number | null; orders: number }[];
}
export interface RuleTarget extends Perf { targetId: string; campaign: string; adGroupId: string; expression: string; bid: number | null; state: string | null }
export interface RulePlacement extends Perf { campaign: string; placement: string; percentage: number | null }
export interface RuleTerm extends Perf {
  campaign: string; term: string; adGroupIds: string[];
  /** The import range these figures cover (per-range rows; null when summed already). */
  from?: string | null; to?: string | null;
  /** The match types of the keywords that matched it; null for product targeting (auto). Empty when the report doesn't say. */
  matchTypes: (string | null)[];
}
export interface RuleNegative { campaign: string; adGroupId: string | null; text: string; matchType: string }

export interface VisWeekRow {
  /** The week's Sunday. */ week: string; query: string; volume: number | null;
  /** The search's impressions for every product. */ queryImpressions: number | null;
  impressionsShare: number | null; purchasesShare: number | null; impressionsAsin: number | null;
}
export interface VisEvidence { week: string; impressionsShare: number | null; purchasesShare: number | null; queryImpressions: number | null }

export interface RulesInput {
  products: Record<string, RuleProduct>;
  /** Each product's Ads goal (goals.ts runGoalRules); none or all Custom: the rules as they are. */
  goals?: Record<string, GoalInput> | null;
  campaigns: RuleCampaign[]; adGroups: RuleAdGroup[]; keywords: RuleKeyword[]; targets: RuleTarget[];
  placements: RulePlacement[]; terms: RuleTerm[]; negatives: RuleNegative[];
  /**
   * Brand Analytics Search Query Performance per product (the visibility rules): one row per week and
   * search, shares in % (0–100), and the product's pinned terms. A product missing here has no data.
   */
  visibility?: Record<string, { rows: VisWeekRow[]; pins: string[] }>;
  /** The range the entity figures cover (the latest bulk export). */
  range: { from: string; to: string } | null;
  today: string;
  /**
   * Search terms per import range (not summed), so each rule counts only the ranges in its own
   * window; without them, `terms` (summed) is used by every rule.
   */
  termRows?: RuleTerm[];
  /** Smoothing weight in clicks (Advertising → Automation → Ad settings; default 20). */
  smoothingK?: number;
}

/* ===================== output ===================== */

export interface Proposal {
  rule: RuleId;
  /** One open proposal per rule and key. */
  key: string;
  asin: string | null;
  campaign: string; campaignName: string; campaignState: string | null;
  entity: { type: "keyword" | "target" | "search term" | "word" | "gram" | "placement" | "campaign" | "product"; label: string; campaignId: string | null; adGroupId: string | null; keywordId: string | null; targetId: string | null;
    /** Harvest and N-gram winner: the campaign the term goes to; null is "no destination" (nothing to export). */
    destination?: HarvestDestination | null;
    /** The visibility rules: the search's shares by week, the evidence behind the change. */
    evidence?: VisEvidence[] };
  current: string; proposed: string; reason: string; confidence: Confidence; effect: string | null;
  changes: BulkChange[];
  /** "word-level" negatives are listed apart from term-level ones. */
  group: string | null;
  clicks: number; orders: number;
}
/**
 * A visibility rule's guard held a search back: its keywords' open proposals from before the guard
 * are dismissed with the reason (adsRules refreshProposals), not left open or silently dropped.
 */
export interface GuardedVisibility { rule: RuleId; asin: string; query: string; keywordIds: string[]; guards: ("share" | "history")[]; reason: string }
export interface RulesResult { proposals: Proposal[]; notes: Partial<Record<RuleId, string[]>>; guarded?: GuardedVisibility[] }

/* ===================== helpers ===================== */

/** Low under 10 clicks, medium 10–29, high from 30 clicks or 3 orders. */
export function confidence(clicks: number, orders: number): Confidence {
  if (orders >= 3 || clicks >= 30) return "high";
  if (clicks >= 10) return "medium";
  return "low";
}

const acosOf = (p: Pick<Perf, "cost" | "sales">) => (p.sales > 0 ? p.cost / p.sales : p.cost > 0 ? Infinity : null);
const gbp = (v: number) => `£${v.toFixed(2)}`;
const pct = (v: number | null, dp = 1) => (v == null ? "—" : Number.isFinite(v) ? `${(v * 100).toFixed(dp)}%` : "no sales");
/** To the penny, without float noise (0.5 × 1.15 is 0.57499…). */
/** "54.4% ACoS", or "no sales" when there's spend and no sale. */
const acosTxt = (a: number | null) => (a != null && !Number.isFinite(a) ? "no sales" : `${pct(a)} ACoS`);
const round2 = (v: number) => Math.round(Number((v * 100).toFixed(6))) / 100;
const DAY = 86_400_000;
const dayTxt = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const perfTxt = (p: Perf) => `${plural(p.clicks, "click")}, ${plural(p.orders, "order")}, ${gbp(p.cost)} spent${p.sales ? `, ${gbp(p.sales)} sales` : ""}`;
const isExact = (m: string | null | undefined) => /^exact$/i.test(m ?? "");
const live = (state: string | null | undefined) => !/archived|paused/i.test(state ?? "");
const notArchived = (state: string | null | undefined) => !/archived/i.test(state ?? "");
/** Does a negative phrase (its words, in order) occur in the term? */
const containsPhrase = (term: string, phrase: string) => ` ${term.toLowerCase()} `.includes(` ${phrase.toLowerCase().trim()} `);

/** The visibility rules' average-share window, in weeks. */
const AVG_WEEKS = 4;

const RULE_ORDER = Object.fromEntries(RULE_IDS.map((r, i) => [r, i])) as Record<RuleId, number>;
const CONF_ORDER: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };

/* ===================== the rules ===================== */

export function runRules(input: RulesInput, config: RulesConfig = DEFAULT_RULES): RulesResult {
  const out: Proposal[] = [];
  const notes: Partial<Record<RuleId, string[]>> = {};
  const visGuarded: GuardedVisibility[] = [];
  const note = (r: RuleId, s: string) => { const list = (notes[r] ??= []); if (!list.includes(s)) list.push(s); };
  const on = (r: RuleId) => config[r]?.enabled !== false;
  const th = (r: RuleId) => config[r]?.thresholds ?? DEFAULT_RULES[r].thresholds;
  const campaign = new Map(input.campaigns.map((c) => [c.id, c]));
  const product = (c: RuleCampaign) => (c.asin ? input.products[c.asin] ?? null : null);
  /** Goal Defend: an exact keyword with the brand in it, or one of the top converting search terms, runs at the defend target. */
  const defended = (p: RuleProduct | null, text: string, matchType: string) => {
    const d = p?.goal?.defend;
    if (!d || !isExact(matchType)) return null;
    const t = text.trim().toLowerCase();
    return d.brand.some((b) => containsPhrase(t, b)) || d.terms.includes(t) ? d : null;
  };

  /* ---- Each rule's window: the last N days of the data (to the latest import) ---- */
  const lb = (r: RuleId) => config[r]?.lookbackDays ?? RULES.find((x) => x.id === r)!.lookback ?? 60;
  const dataEnd = input.range?.to ?? input.today;
  const windowStart = (r: RuleId) => new Date(Date.parse(`${dataEnd}T00:00:00Z`) - (lb(r) - 1) * DAY).toISOString().slice(0, 10);
  /** Search terms over the rule's window: the import ranges that reach into it, summed per campaign and term. */
  const termsFor = (r: RuleId): RuleTerm[] => {
    if (!input.termRows) return input.terms;
    const start = windowStart(r);
    const rows = input.termRows.filter((t) => !t.to || t.to >= start);
    const early = rows.map((t) => t.from).filter((f): f is string => !!f && f < start).sort()[0];
    if (early) note(r, `Search terms: an import starts ${dayTxt(early)}, before the ${lb(r)}-day window (from ${dayTxt(start)}). A range can't be split into days, so it counts in full: import a search term report of the last ${lb(r)} days for an exact window`);
    const out = new Map<string, RuleTerm>();
    for (const t of rows) {
      const k = `${t.campaign}|${t.term}`;
      const cur = out.get(k) ?? { campaign: t.campaign, term: t.term, adGroupIds: [], matchTypes: [], impressions: null, clicks: 0, cost: 0, orders: 0, sales: 0 };
      cur.clicks += t.clicks; cur.cost += t.cost; cur.orders += t.orders; cur.sales += t.sales;
      cur.impressions = t.impressions == null ? cur.impressions : (cur.impressions ?? 0) + t.impressions;
      for (const g of t.adGroupIds) if (!cur.adGroupIds.includes(g)) cur.adGroupIds.push(g);
      cur.matchTypes.push(...t.matchTypes);
      out.set(k, cur);
    }
    return [...out.values()];
  };

  /* ---- Smoothed conversion: a keyword's own, pulled towards its product's by k clicks ---- */
  const k = input.smoothingK ?? DEFAULT_SMOOTHING_K;
  const sumOf = (cs: RuleCampaign[]) => cs.reduce((a, c) => ({ clicks: a.clicks + c.clicks, orders: a.orders + c.orders }), { clicks: 0, orders: 0 });
  const account = sumOf(input.campaigns);
  const priors = new Map<string, Prior>();
  const priorFor = (asin: string | null) => {
    const key = asin ?? "";
    if (!priors.has(key)) priors.set(key, priorConversion(asin ? sumOf(input.campaigns.filter((c) => c.asin === asin)) : null, account, k));
    return priors.get(key)!;
  };
  const smooth = (x: { orders: number; clicks: number }, asin: string | null) => {
    const prior = priorFor(asin);
    const v = smoothedConversion(x.orders, x.clicks, prior.value, k);
    return { v, txt: conversionTxt(x.orders, x.clicks, v, prior) };
  };

  /* ---- Whitelist: never negatived or paused ---- */
  const white = (asin: string | null, text: string) => (asin ? whitelistHit(text, input.products[asin]?.lists?.whitelist ?? []) : null);
  const rangeDays = input.range ? Math.round((Date.parse(input.range.to) - Date.parse(input.range.from)) / DAY) + 1 : null;
  const rangeTxt = input.range ? ` (${dayTxt(input.range.from)} – ${dayTxt(input.range.to)})` : "";
  const perMonth = (cost: number) => (rangeDays ? (cost / rangeDays) * 30 : null);
  const negativesIn = (cid: string) => input.negatives.filter((n) => n.campaign === cid);
  const negatedExact = (cid: string, term: string) => negativesIn(cid).some((n) =>
    (/exact/i.test(n.matchType) && n.text.trim().toLowerCase() === term) || (/phrase/i.test(n.matchType) && containsPhrase(term, n.text)));
  const base = (rule: RuleId, c: RuleCampaign) => ({ rule, asin: c.asin, campaign: c.id, campaignName: c.name, campaignState: c.state, group: null });
  const unexportable = (r: RuleId, c: RuleCampaign) => { if (!c.campaignId) { note(r, `"${c.name}" has no Amazon campaign ID yet (import a bulk export)`); return true; } return false; };
  const needsPrice = (r: RuleId, c: RuleCampaign) => {
    const p = product(c);
    if (!p?.price) { if (c.clicks) note(r, c.asin ? `${c.asin} has no price yet (set it on its product page)` : `"${c.name}" has no ASIN: set one on All products`); return null; }
    return p;
  };
  // Keywords, targets and placements carry the latest bulk export's figures: one range.
  const bulkRules: RuleId[] = input.termRows ? ["pause", "bid_down", "placement"] : ["negative", "harvest", "ngram_negative", "ngram_winner", "pause", "bid_down", "placement"];
  for (const r of bulkRules) {
    if (on(r) && rangeDays && rangeDays > lb(r) + 2) note(r, `The latest bulk export covers ${rangeDays} days, more than the ${lb(r)}-day window: its figures count in full. Export the last ${lb(r)} days for this rule`);
  }

  /* ---- Negative (term-level and word-level) ---- */
  if (on("negative")) {
    const t = th("negative");
    for (const term of termsFor("negative")) {
      const c = campaign.get(term.campaign);
      if (!c || term.orders > 0) continue;
      const price = product(c)?.price ?? null;
      const byClicks = term.clicks >= t.minClicks;
      const bySpend = price != null && price > 0 && term.cost >= (price * t.spendOfPrice) / 100;
      if (!byClicks && !bySpend) continue;
      if (negatedExact(c.id, term.term) || unexportable("negative", c)) continue;
      const w = white(c.asin, term.term);
      if (w) { note("negative", `"${term.term}" (${perfTxt(term)}) is on the whitelist ("${w}"): never negatived`); continue; }
      const adGroupId = term.adGroupIds.length === 1 ? term.adGroupIds[0] : null;
      const saved = perMonth(term.cost);
      out.push({
        ...base("negative", c), key: `term:${c.id}:${term.term}`,
        entity: { type: "search term", label: term.term, campaignId: c.campaignId, adGroupId, keywordId: null, targetId: null },
        current: "showing", proposed: `negative exact${adGroupId ? "" : " (campaign)"}`,
        reason: `${perfTxt(term)}${price ? ` = ${Math.round((term.cost / price) * 100)}% of the ${gbp(price)} price` : ""}${rangeTxt}. No order after ${byClicks ? `${t.minClicks}+ clicks` : `spending ${t.spendOfPrice}% of the price`}.`,
        confidence: confidence(term.clicks, term.orders),
        effect: saved != null ? `Saves about ${gbp(saved)} a month at this rate` : null,
        changes: [{ kind: "create_negative", campaignId: c.campaignId!, adGroupId, text: term.term, matchType: "Negative exact" }],
        clicks: term.clicks, orders: 0,
      });
    }
  }

  /* ---- Harvest (Rule 1), and Rule 10's candidates through the same path ---- */
  const kwIn = (cid: string) => input.keywords.filter((k) => k.campaign === cid && notArchived(k.state));
  const harvested = new Set<string>();
  const fromNonExact = (term: RuleTerm, c: RuleCampaign) => /auto/i.test(c.targeting ?? "") || term.matchTypes.some((m) => !isExact(m))
    || (term.matchTypes.length === 0 && kwIn(c.id).some((k) => !isExact(k.matchType)));
  /** A term into the product's harvest destination, and a negative exact where it was found. */
  const harvestTerm = (rule: "harvest" | "ngram_winner", term: RuleTerm, c: RuleCampaign, p: RuleProduct, lead: string) => {
    const t = th("harvest");
    const key = `term:${c.id}:${term.term}`;
    if (harvested.has(key) || unexportable(rule, c)) return;
    const a = acosOf(term);
    const sm = smooth(term, p.asin);
    const conv = sm.v;
    const cpc = term.cost / term.clicks;
    const cap = p.targetAcos * p.price! * conv;
    const bid = Math.max(0.02, round2(Math.min(cpc * t.cpcMultiplier, cap)));
    const found = term.matchTypes.length ? [...new Set(term.matchTypes.map((m) => (m ? m.toLowerCase() : "auto targeting")))].join("/") : (c.targeting ?? "").toLowerCase();
    const why = `${lead}"${term.term}": ${perfTxt(term)} = ${acosTxt(a)}${rule === "harvest" ? `, at or under the ${pct(p.targetAcos, 0)} target` : ""}${rangeTxt}, found by ${found} in ${c.name}.`;
    const w = white(p.asin, term.term);
    const row = {
      ...base(rule, c), key,
      current: `${found} in ${c.name}`, confidence: confidence(term.clicks, term.orders), clicks: term.clicks, orders: term.orders,
    };
    const entity = { type: "search term" as const, label: term.term, campaignId: c.campaignId, adGroupId: term.adGroupIds[0] ?? null, keywordId: null, targetId: null };
    const dest = harvestDestination(p.asin, input, p.harvestCampaignId);
    if (!dest.campaign) {
      // No negative either: it would stop the term where it sells, with nowhere else to run.
      harvested.add(key);
      out.push({
        ...row, entity: { ...entity, destination: null }, proposed: "no destination",
        reason: `${why} ${dest.why}, so there's nowhere to send it: enable or launch an Exact campaign, or pick one in "Harvest into campaign" (the product's page → Price, costs and target).`,
        effect: null, changes: [],
      });
      return;
    }
    const target = dest.campaign;
    // Covered only by a running exact keyword. A paused one is re-enabled (no negative: the term keeps
    // selling where it was found until the keyword runs again); an archived one counts as absent.
    const same = input.keywords.filter((k) => k.campaign === target.id && isExact(k.matchType) && notArchived(k.state) && k.text.trim().toLowerCase() === term.term);
    const exists = same.some((k) => live(k.state));
    const paused = exists ? null : same[0] ?? null;
    if (paused) {
      harvested.add(key);
      out.push({
        ...row, entity: { ...entity, destination: dest.to },
        proposed: `re-enable exact in ${target.name} at ${gbp(bid)}`,
        reason: `${why} ${target.name} has it as a paused exact keyword${paused.bid != null ? ` (bid ${gbp(paused.bid)})` : ""}: re-enabled, with no negative where it was found. Bid: the term's ${gbp(cpc)} CPC × ${t.cpcMultiplier}, capped at ${pct(p.targetAcos, 0)} × ${gbp(p.price!)} × ${pct(conv)} smoothed conversion = ${gbp(cap)} (${sm.txt}).`,
        effect: "The term gets its exact bid back",
        changes: [{ kind: "keyword_state", campaignId: target.campaignId!, adGroupId: paused.adGroupId, keywordId: paused.keywordId, state: "enabled", bid }],
      });
      return;
    }
    // Found in the destination itself: a negative there would block the new keyword.
    const negate = target.id !== c.id && !negatedExact(c.id, term.term) && !w;
    if (exists && !negate) return;
    if (w) note(rule, `"${term.term}" is on the whitelist ("${w}"): harvested without the negative where it was found`);
    const changes: BulkChange[] = [];
    if (!exists) changes.push({ kind: "create_keyword", campaignId: target.campaignId!, adGroupId: dest.adGroupId, text: term.term, matchType: "Exact", bid });
    if (negate) changes.push({ kind: "create_negative", campaignId: c.campaignId!, adGroupId: term.adGroupIds.length === 1 ? term.adGroupIds[0] : null, text: term.term, matchType: "Negative exact" });
    harvested.add(key);
    out.push({
      ...row, entity: { ...entity, destination: dest.to },
      proposed: [exists ? `already exact in ${target.name}` : `exact in ${target.name} at ${gbp(bid)}`, negate ? `negative exact in ${c.name}` : null].filter(Boolean).join(" + "),
      reason: exists
        ? `${why} ${target.name} already has it as an exact keyword, so only the negative is needed.`
        : `${why} Bid: the term's ${gbp(cpc)} CPC × ${t.cpcMultiplier}, capped at ${pct(p.targetAcos, 0)} × ${gbp(p.price!)} × ${pct(conv)} smoothed conversion = ${gbp(cap)} (${sm.txt}).`,
      effect: "The term gets its own exact bid; the negative stops the broader target buying the same clicks",
      changes,
    });
  };
  if (on("harvest")) {
    const t = th("harvest");
    for (const term of termsFor("harvest")) {
      const c = campaign.get(term.campaign);
      if (!c || term.orders < t.minOrders) continue;
      const p = needsPrice("harvest", c);
      if (!p) continue;
      const a = acosOf(term);
      if (a == null || a > p.targetAcos || !fromNonExact(term, c)) continue;
      harvestTerm("harvest", term, c, p, "");
    }
  }

  /* ---- N-grams (Rules 9 and 10) ---- */
  const gramTermsOf = (ts: RuleTerm[]): GramTerm[] => ts.flatMap((t) => {
    const c = campaign.get(t.campaign);
    return c?.asin ? [{ asin: c.asin, campaign: c.id, adGroupIds: t.adGroupIds, term: t.term, impressions: t.impressions, clicks: t.clicks, cost: t.cost, orders: t.orders, sales: t.sales }] : [];
  });
  if (on("ngram_negative")) {
    const t = th("ngram_negative");
    for (const g of ngramTable(gramTermsOf(termsFor("ngram_negative")))) {
      const p = input.products[g.asin];
      const bySpend = p?.price != null && p.price > 0 && g.cost >= p.price * t.spendOfPrice / 100;
      if (g.orders > 0 || g.convertingTerms > 0 || g.terms < t.minTerms || (g.clicks < t.minClicks && !bySpend)) continue;
      const w = white(g.asin, g.gram);
      if (w) { note("ngram_negative", `"${g.gram}" (${perfTxt(g)}) is on the whitelist ("${w}"): never negatived`); continue; }
      const changes: BulkChange[] = [];
      const where: string[] = [];
      for (const sv of g.servedIn) {
        const c = campaign.get(sv.campaign);
        if (!c?.campaignId) continue;
        const has = (ag: string | null) => negativesIn(c.id).some((n) => /phrase/i.test(n.matchType) && n.text.trim().toLowerCase() === g.gram && (n.adGroupId == null || n.adGroupId === ag));
        const groups = sv.adGroupIds.filter((ag) => ag && !has(ag));
        for (const ag of groups) changes.push({ kind: "create_negative", campaignId: c.campaignId, adGroupId: ag, text: g.gram, matchType: "Negative phrase" });
        if (groups.length) where.push(c.name);
      }
      if (!changes.length) continue;
      const first = campaign.get(g.servedIn[0].campaign)!;
      out.push({
        ...base("ngram_negative", first), key: `ngram:${g.asin}:${g.gram}`, group: null,
        entity: { type: "gram", label: g.gram, campaignId: null, adGroupId: null, keywordId: null, targetId: null },
        current: `in ${plural(g.terms, "search term")}`, proposed: `negative phrase in ${plural(changes.length, "ad group")} (${where.join(", ")})`,
        reason: `"${g.gram}" is in ${g.terms} search terms (${g.examples.slice(0, 3).map((x) => `"${x}"`).join(", ")}${g.terms > 3 ? "…" : ""}): ${perfTxt(g)}${p?.price ? ` = ${Math.round((g.cost / p.price) * 100)}% of the ${gbp(p.price)} price` : ""}${rangeTxt}, and in no term with an order.`,
        confidence: confidence(g.clicks, 0), effect: perMonth(g.cost) != null ? `Saves about ${gbp(perMonth(g.cost)!)} a month at this rate` : null,
        changes, clicks: g.clicks, orders: 0,
      });
    }
  }
  if (on("ngram_winner")) {
    const t = th("ngram_winner");
    const winTerms = termsFor("ngram_winner");
    for (const g of ngramTable(gramTermsOf(winTerms))) {
      const p = input.products[g.asin];
      if (!p?.price || g.orders < t.minOrders || g.convertingTerms < t.minTerms || g.acos == null || g.acos > p.targetAcos) continue;
      const cands = winTerms
        .filter((x) => x.orders > 0 && termHasGram(x.term, g.gram) && campaign.get(x.campaign)?.asin === g.asin && fromNonExact(x, campaign.get(x.campaign)!))
        .sort((a, b) => b.orders - a.orders || (acosOf(a) ?? 0) - (acosOf(b) ?? 0))
        .slice(0, t.topTerms);
      for (const term of cands) harvestTerm("ngram_winner", term, campaign.get(term.campaign)!, p, `"${g.gram}" sells across ${g.convertingTerms} terms (${plural(g.orders, "order")}, ${acosTxt(g.acos)}, target ${pct(p.targetAcos, 0)}). `);
    }
  }

  /* ---- Pause ---- */
  const paused = new Set<string>();
  if (on("pause")) {
    const t = th("pause");
    for (const k of input.keywords) {
      const c = campaign.get(k.campaign);
      if (!c || !live(k.state) || k.orders > 0 || k.clicks < t.minClicks || unexportable("pause", c)) continue;
      const w = white(c.asin, k.text);
      if (w) { note("pause", `"${k.text}" (${perfTxt(k)}) is on the whitelist ("${w}"): never paused`); continue; }
      paused.add(k.keywordId);
      out.push({
        ...base("pause", c), key: `kw:${k.keywordId}`,
        entity: { type: "keyword", label: `${k.text} (${k.matchType.toLowerCase()})`, campaignId: c.campaignId, adGroupId: k.adGroupId, keywordId: k.keywordId, targetId: null },
        current: "enabled", proposed: "paused",
        reason: `${perfTxt(k)}${rangeTxt}: no order after ${t.minClicks}+ clicks.`,
        confidence: confidence(k.clicks, 0), effect: perMonth(k.cost) != null ? `Saves about ${gbp(perMonth(k.cost)!)} a month at this rate` : null,
        changes: [{ kind: "keyword_state", campaignId: c.campaignId!, adGroupId: k.adGroupId, keywordId: k.keywordId, state: "paused" }],
        clicks: k.clicks, orders: 0,
      });
    }
  }

  /* ---- Bid down (keywords and product targets) ---- */
  if (on("bid_down")) {
    const t = th("bid_down");
    const items = [
      ...input.keywords.map((k) => ({ x: k as Perf, id: k.keywordId, kind: "keyword" as const, label: `${k.text} (${k.matchType.toLowerCase()})`, text: k.text, matchType: k.matchType, campaign: k.campaign, adGroupId: k.adGroupId, bid: k.bid, state: k.state })),
      ...input.targets.map((k) => ({ x: k as Perf, id: k.targetId, kind: "target" as const, label: k.expression, text: k.expression, matchType: "", campaign: k.campaign, adGroupId: k.adGroupId, bid: k.bid, state: k.state })),
    ];
    for (const it of items) {
      const c = campaign.get(it.campaign);
      if (!c || !live(it.state) || it.x.clicks < t.minClicks || paused.has(it.id)) continue;
      const a = acosOf(it.x);
      const p0 = a != null ? needsPrice("bid_down", c) : null;
      const dk = it.kind === "keyword" ? defended(p0, it.text, it.matchType) : null;
      const p = p0 && dk ? { ...p0, targetAcos: dk.targetAcos } : p0;
      if (!p || a == null || a <= p.targetAcos * t.overTarget || unexportable("bid_down", c)) continue;
      const current = it.bid ?? input.adGroups.find((g) => g.adGroupId === it.adGroupId)?.defaultBid ?? null;
      if (current == null) continue;
      const sm = smooth(it.x, c.asin);
      const conv = sm.v;
      const ideal = p.targetAcos * p.price! * conv;
      const bid = Math.max(t.floor, round2(ideal));
      if (bid >= current) continue;
      const cpc = it.x.cost / it.x.clicks;
      const saved = cpc > bid ? perMonth(it.x.clicks * (cpc - bid)) : null;
      out.push({
        ...base("bid_down", c), key: `${it.kind === "keyword" ? "kw" : "tg"}:${it.id}`,
        entity: { type: it.kind, label: it.label, campaignId: c.campaignId, adGroupId: it.adGroupId, keywordId: it.kind === "keyword" ? it.id : null, targetId: it.kind === "target" ? it.id : null },
        current: gbp(current), proposed: gbp(bid),
        reason: (Number.isFinite(a) ? `${perfTxt(it.x)} = ${pct(a)} ACoS, over ${t.overTarget} × the ${pct(p.targetAcos, 0)} target${rangeTxt}. ` : `${perfTxt(it.x)}, no sales${rangeTxt}. `) +
          `Conversion: ${sm.txt}. The bid for ${pct(p.targetAcos, 0)} ACoS at ${gbp(p.price!)} and ${pct(conv)} smoothed conversion is ${gbp(ideal)}${ideal < t.floor ? `, so the ${gbp(t.floor)} floor` : ""}.`,
        confidence: confidence(it.x.clicks, it.x.orders),
        effect: saved != null ? `About ${gbp(saved)} a month less at the same clicks (CPC ${gbp(cpc)} → at most ${gbp(bid)})` : null,
        changes: [it.kind === "keyword"
          ? { kind: "keyword_bid", campaignId: c.campaignId!, adGroupId: it.adGroupId, keywordId: it.id, bid }
          : { kind: "target_bid", campaignId: c.campaignId!, adGroupId: it.adGroupId, targetId: it.id, bid }],
        clicks: it.x.clicks, orders: it.x.orders,
      });
    }
  }

  /* ---- Daily data (Bid up, Budget, Revive): the daily Campaign report ---- */
  const bt = th("budget");
  const signalCache = new Map<string, DailySignals | null>();
  /** A campaign's daily signals over a window (days out of budget counted within it). */
  const signalsOver = (c: RuleCampaign, days: number) => {
    const key = `${c.id}|${days}`;
    if (!signalCache.has(key)) signalCache.set(key, dailySignals(c.daily, c.budget, input.today, days));
    return signalCache.get(key)!;
  };
  const anyDaily = input.campaigns.some((c) => c.daily.length);
  const DAILY_HOW = "Import the daily Campaign report (Sponsored Products, Campaign, time unit Daily) on Ads → Imports";
  /** A campaign's daily signals when recent enough; otherwise a note says why not. */
  const signalsFor = (r: RuleId, c: RuleCampaign, days = lb(r)) => {
    const sg = signalsOver(c, days);
    if (!sg) return null;
    if (!sg.fresh) { note(r, `"${c.name}": its daily data ends ${dayTxt(sg.last)}, too old to act on. ${DAILY_HOW}`); return null; }
    return sg;
  };
  const pctChange = (x: number) => `${x > 0 ? "+" : ""}${Math.round(x * 100)}%`;

  /* ---- Bid up ---- */
  if (on("bid_up")) {
    const t = th("bid_up");
    if (!anyDaily) note("bid_up", `Needs days out of budget or the impressions trend: neither is in the bulk export. ${DAILY_HOW}`);
    else note("bid_up", "Impression share itself needs the Amazon Ads API: days out of budget and impressions falling week on week stand in for it");
    for (const k of input.keywords) {
      const c = campaign.get(k.campaign);
      if (!c || !live(k.state) || k.orders < t.minOrders || k.bid == null) continue;
      const p0 = needsPrice("bid_up", c);
      const dk = defended(p0, k.text, k.matchType);
      // Defend: brand and top terms at the defend target, with the usual Bid up multiple.
      const p = p0 && dk ? { ...p0, targetAcos: dk.targetAcos } : p0;
      const under = dk ? dk.underTarget : t.underTarget;
      const a = acosOf(k);
      if (!p || a == null || a >= p.targetAcos * under) continue;
      if (p.listingProblem) { note("bid_up", `${p.asin}: ${p.listingProblem} Bid up is held back for it until the listing converts`); continue; }
      // Impressions compare week on week; days out of budget count over the rule's window.
      const sg = signalsFor("bid_up", c, 7);
      if (!sg) continue;
      const limitedDays = signalsOver(c, lb("bid_up"))?.budgetLimitedDays ?? 0;
      const limited = limitedDays >= bt.hitDays;
      const sm = smooth(k, c.asin);
      const ceiling = round2(p.targetAcos * p.price! * sm.v * (p.goal?.ceilingMult ?? 1));
      const falling = sg.impressionsChange != null && sg.impressionsChange <= -t.impressionsFall / 100;
      if ((!limited && !falling) || unexportable("bid_up", c)) continue;
      const bid = Math.min(t.cap, round2(k.bid * (1 + t.step / 100)), ceiling);
      if (bid <= k.bid) { note("bid_up", `"${k.text}": its ${gbp(k.bid)} bid is already at or over the ${gbp(ceiling)} the target allows at its smoothed conversion (${sm.txt})`); continue; }
      const why = [
        limited ? `${c.name} ran out of budget on ${limitedDays} of the last ${lb("bid_up")} days (to ${dayTxt(sg.last)})` : null,
        falling ? `its impressions fell ${pctChange(sg.impressionsChange!)} week on week (${sg.week.impressions.toLocaleString("en-GB")} against ${sg.prevWeek.impressions.toLocaleString("en-GB")})` : null,
      ].filter(Boolean).join(", and ");
      out.push({
        ...base("bid_up", c), key: `kw:${k.keywordId}`,
        entity: { type: "keyword", label: `${k.text} (${k.matchType.toLowerCase()})`, campaignId: c.campaignId, adGroupId: k.adGroupId, keywordId: k.keywordId, targetId: null },
        current: gbp(k.bid), proposed: gbp(bid),
        reason: `${perfTxt(k)} = ${pct(a)} ACoS, under ${under} × the ${pct(p.targetAcos, 0)} ${dk ? "defend " : ""}target${rangeTxt}, and ${why}. Raised ${t.step}%, at most ${gbp(ceiling)}: the bid for the target at ${pct(sm.v)} smoothed conversion (${sm.txt})${(p.goal?.ceilingMult ?? 1) !== 1 ? `, × ${p.goal!.ceilingMult} for the ${p.goal!.name} goal` : ""}.`,
        confidence: confidence(k.clicks, k.orders), effect: `Up to ${t.step}% more per click on a keyword selling at ${pct(a)} ACoS`,
        changes: [{ kind: "keyword_bid", campaignId: c.campaignId!, adGroupId: k.adGroupId, keywordId: k.keywordId, bid }],
        clicks: k.clicks, orders: k.orders,
      });
    }
  }

  /* ---- Placement ---- */
  if (on("placement")) {
    const t = th("placement");
    for (const c of input.campaigns) {
      const ca = acosOf(c);
      if (ca == null || !Number.isFinite(ca) || !c.campaignId) continue;
      for (const pl of input.placements.filter((x) => x.campaign === c.id && x.clicks >= t.minClicks)) {
        const pa = acosOf(pl);
        if (pa == null) continue;
        const cur = pl.percentage ?? 0;
        const better = pa <= ca * (1 - t.margin / 100), worse = pa >= ca * (1 + t.margin / 100);
        // Raise only a placement that is itself near the target: better than a bad campaign isn't good enough.
        const target = product(c)?.targetAcos ?? null;
        if (better && (target == null || pa > target * t.raiseMaxOverTarget)) {
          if (cur < t.max) note("placement", `${pl.placement[0].toUpperCase() + pl.placement.slice(1)} in ${c.name}: ${pct(pa)} ACoS beats the campaign's ${pct(ca)}, but ${target == null ? "the campaign has no ASIN, so no target" : `is over ${t.raiseMaxOverTarget} × the ${pct(target, 0)} target`}: not raised`);
          continue;
        }
        const next = better ? Math.min(t.max, cur + t.step) : worse ? Math.max(0, cur - t.step) : cur;
        if (next === cur) continue;
        const diff = Number.isFinite(pa) ? Math.round(Math.abs(1 - pa / ca) * 100) : null;
        const name = pl.placement[0].toUpperCase() + pl.placement.slice(1);
        out.push({
          ...base("placement", c), key: `pl:${c.id}:${pl.placement.toLowerCase()}`,
          entity: { type: "placement", label: name, campaignId: c.campaignId, adGroupId: null, keywordId: null, targetId: null },
          current: `+${cur}%`, proposed: `+${next}%`,
          reason: `${name}: ${perfTxt(pl)}: ${acosTxt(pa)} against the campaign's ${pct(ca)}${diff != null ? `: ${diff}% ${better ? "better" : "worse"}` : ""}${rangeTxt}.${better ? ` Within ${t.raiseMaxOverTarget} × the ${pct(product(c)!.targetAcos, 0)} target.` : ""}`,
          confidence: confidence(pl.clicks, pl.orders),
          effect: better ? `More of ${c.name}'s clicks from its best-converting placement` : `Fewer clicks from a placement converting worse than the rest`,
          changes: [{ kind: "placement", campaignId: c.campaignId, biddingStrategy: c.biddingStrategy ?? "Dynamic bids - down only", placement: pl.placement, percentage: next }],
          clicks: pl.clicks, orders: pl.orders,
        });
      }
    }
  }

  /* ---- Budget ---- */
  if (on("budget")) {
    if (!anyDaily) note("budget", `Needs days out of budget: the bulk export has totals only. ${DAILY_HOW}`);
    else note("budget", "When in the day a budget runs out needs hourly data: the Amazon Ads API");
    for (const c of input.campaigns) {
      if (!c.daily.length || !c.budget || !c.campaignId || !live(c.state)) continue;
      const p = product(c);
      if (!p) { note("budget", `"${c.name}" has no ASIN, so no target ACoS`); continue; }
      const sg = signalsFor("budget", c);
      if (!sg) continue;
      const wk: Perf = sg.week;
      const hits = sg.budgetLimitedDays;
      const wa = acosOf(wk);
      const spanW = windowOf(c.daily, sg.last, bt.overDays);
      const span = { length: spanW.days };
      const sp: Perf = spanW;
      const sa = acosOf(sp);
      let next: number | null = null, reason = "", conf: Perf = wk;
      const may = p.goal?.budget ?? "both";
      if (may !== "cut" && hits >= bt.hitDays && wa != null && wa <= p.targetAcos) {
        next = round2(c.budget * (1 + bt.up / 100));
        reason = `Spent its ${gbp(c.budget)} budget on ${hits} of the last ${lb("budget")} days at ${pct(wa)} ACoS (target ${pct(p.targetAcos, 0)}): ${perfTxt(wk)}.`;
      } else if (may !== "raise" && span.length >= bt.overDays && sa != null && sa > p.targetAcos * bt.overTarget) {
        next = round2(c.budget * (1 - bt.down / 100));
        reason = `${acosTxt(sa)} over the last ${bt.overDays} days, over ${bt.overTarget} × the ${pct(p.targetAcos, 0)} target: ${perfTxt(sp)}.`;
        conf = sp;
      }
      if (next == null || next === c.budget) continue;
      out.push({
        ...base("budget", c), key: `cp:${c.id}`,
        entity: { type: "campaign", label: c.name, campaignId: c.campaignId, adGroupId: null, keywordId: null, targetId: null },
        current: `${gbp(c.budget)}/day`, proposed: `${gbp(next)}/day`, reason, confidence: confidence(conf.clicks, conf.orders),
        effect: next > c.budget ? "More of the day's searches at an ACoS within target" : `Up to ${gbp((c.budget - next) * 30)} a month less on a campaign far over target`,
        changes: [{ kind: "campaign_budget", campaignId: c.campaignId, dailyBudget: next }],
        clicks: conf.clicks, orders: conf.orders,
      });
    }
  }

  /* ---- Revive ---- */
  if (on("revive")) {
    const t: Record<string, number> = { ...th("revive"), quietDays: lb("revive") };
    const latest = input.keywords.flatMap((k) => k.history.map((h) => h.to)).sort().at(-1) ?? null;
    const recentOf = (k: RuleKeyword) => k.history.find((h) => latest && h.to >= new Date(Date.parse(latest) - DAY).toISOString().slice(0, 10) && (Date.parse(h.to) - Date.parse(h.from)) / DAY + 1 <= t.quietDays + 1);
    let candidates = 0, seen = 0;
    for (const k of input.keywords) {
      const c = campaign.get(k.campaign);
      if (!c || !isExact(k.matchType) || !notArchived(k.state) || k.bid == null) continue;
      const lifetime = chooseRanges(k.history.map((h) => ({ ...h, rank: 0 }))).reduce((a, h) => a + h.orders, 0);
      if (lifetime < t.minOrders) continue;
      candidates++;
      // Quiet: its campaign (running) had no impressions over the last N days of the daily report,
      // or the keyword had none in a short bulk export.
      const sg = signalsOver(c, lb("revive"));
      const daily = sg && sg.fresh && live(c.state) && live(k.state) ? windowOf(c.daily, sg.last, t.quietDays) : null;
      const recent = recentOf(k);
      if (daily && daily.days >= t.quietDays - 1) seen++;
      else if (recent) seen++;
      const quiet = daily && daily.days >= t.quietDays - 1 && daily.impressions === 0
        ? { from: daily.from!, to: daily.to!, by: `${c.name} had no impressions` }
        : recent && (recent.impressions ?? 0) === 0 ? { from: recent.from, to: recent.to, by: "no impressions" } : null;
      if (!quiet || unexportable("revive", c)) continue;
      const bid = round2(k.bid * (1 + t.step / 100));
      out.push({
        ...base("revive", c), key: `kw:${k.keywordId}`,
        entity: { type: "keyword", label: `${k.text} (exact)`, campaignId: c.campaignId, adGroupId: k.adGroupId, keywordId: k.keywordId, targetId: null },
        current: gbp(k.bid), proposed: gbp(bid),
        reason: `${plural(lifetime, "order")} imported in all, but ${quiet.by} ${dayTxt(quiet.from)} – ${dayTxt(quiet.to)}.`,
        confidence: confidence(0, lifetime), effect: "Back into the auction for a keyword that has sold",
        changes: [{ kind: "keyword_bid", campaignId: c.campaignId!, adGroupId: k.adGroupId, keywordId: k.keywordId, bid }],
        clicks: k.clicks, orders: lifetime,
      });
    }
    if (candidates && !seen) note("revive", `Needs the last ${t.quietDays} days: ${DAILY_HOW} (or a bulk export of just the last ${t.quietDays} days)`);
    else if (candidates) note("revive", "A keyword gone quiet inside a busy campaign needs keyword-level daily data: the Amazon Ads API");
  }

  /* ---- Stock guard (Rule 11) ---- */
  if (on("stock_guard")) {
    const t = th("stock_guard");
    for (const p of Object.values(input.products)) {
      const st = p.stock;
      if (!st) continue;
      // FBA cover when it's known: an ad sells only what's at FBA, so stock at home doesn't keep the ads on.
      const atFba = st.fbaDaysOfCover != null;
      const cover = atFba ? st.fbaDaysOfCover! : st.daysOfCover;
      if (cover == null) continue;
      const camps = input.campaigns.filter((c) => c.asin === p.asin && c.campaignId && notArchived(c.state));
      const days = (n: number | null | undefined) => (n == null || !Number.isFinite(n) || n >= 9999 ? "no end" : `${n.toFixed(1)} days`);
      let coverTxt: string;
      if (atFba) {
        const besides = (st.total ?? st.fulfillable) - st.fulfillable;
        coverTxt = `${st.fulfillable} sellable at FBA${besides > 0 ? ` (${besides} more reserved, inbound or at home don't count: an ad can't sell them yet)` : ""}, selling ${(st.fbaUnitsPerDay ?? 0).toFixed(1)} a day at FBA (${st.fbaSource ?? "the faster of the last 14 and 30 days"}) = ${days(cover)} at FBA${st.daysOfCover != null ? `, ${days(st.daysOfCover)} in total` : ""}`;
      } else {
        const held = st.total != null && st.total !== st.fulfillable
          ? `${st.total} in stock (FBA ${st.fulfillable}, self-ship ${st.home ?? 0}, TikTok ${st.tiktok_fbt ?? 0})`
          : `${st.fulfillable} in FBA stock`;
        coverTxt = `${held}, selling ${st.unitsPerDay != null ? st.unitsPerDay.toFixed(1) : "0"} a day (${st.source}) = ${days(cover)} of cover`;
      }
      if (cover < t.pauseDays) {
        for (const c of camps.filter((x) => live(x.state))) out.push({
          ...base("stock_guard", c), key: `stock:${c.id}`,
          entity: { type: "campaign", label: c.name, campaignId: c.campaignId, adGroupId: null, keywordId: null, targetId: null },
          current: c.state ?? "enabled", proposed: "paused",
          reason: `${coverTxt}: under ${t.pauseDays} days. Pause before the listing runs out and the ad spend turns into lost rank.`,
          confidence: "high", effect: "No ad spend on stock that's about to run out; restored when stock is back",
          changes: [{ kind: "campaign_state", campaignId: c.campaignId!, state: "paused" }], clicks: c.clicks, orders: c.orders,
        });
      } else if (cover < t.slowDays) {
        for (const c of camps.filter((x) => live(x.state))) {
          const changes: BulkChange[] = [];
          if (c.budget) changes.push({ kind: "campaign_budget", campaignId: c.campaignId!, dailyBudget: Math.max(1, round2(c.budget * (1 - t.budgetCut / 100))) });
          for (const k of input.keywords.filter((x) => x.campaign === c.id && live(x.state) && x.bid != null)) changes.push({ kind: "keyword_bid", campaignId: c.campaignId!, adGroupId: k.adGroupId, keywordId: k.keywordId, bid: Math.max(0.02, round2(k.bid! * (1 - t.bidCut / 100))) });
          for (const k of input.targets.filter((x) => x.campaign === c.id && live(x.state) && x.bid != null)) changes.push({ kind: "target_bid", campaignId: c.campaignId!, adGroupId: k.adGroupId, targetId: k.targetId, bid: Math.max(0.02, round2(k.bid! * (1 - t.bidCut / 100))) });
          if (!changes.length) continue;
          out.push({
            ...base("stock_guard", c), key: `stock:${c.id}`,
            entity: { type: "campaign", label: c.name, campaignId: c.campaignId, adGroupId: null, keywordId: null, targetId: null },
            current: c.budget ? `${gbp(c.budget)}/day` : "—", proposed: `budget −${t.budgetCut}%, ${plural(changes.length - (c.budget ? 1 : 0), "bid")} −${t.bidCut}%`,
            reason: `${coverTxt}: under ${t.slowDays} days. Slow the ads so the stock lasts until it's replenished.`,
            confidence: "high", effect: "Fewer ad sales while stock is short; the values are put back when it recovers",
            changes, clicks: c.clicks, orders: c.orders,
          });
        }
      } else if (cover > t.restoreDays && p.guard?.restores.length) {
        const c = camps[0] ?? input.campaigns.find((x) => x.asin === p.asin);
        if (!c) continue;
        out.push({
          ...base("stock_guard", c), key: `stock-restore:${p.asin}`,
          entity: { type: "product", label: p.asin, campaignId: null, adGroupId: null, keywordId: null, targetId: null },
          current: `slowed by ${p.guard.label}`, proposed: `restore ${plural(p.guard.restores.length, "value")} from before`,
          reason: `${coverTxt}: over ${t.restoreDays} days again. Put back the budgets, bids and states the stock guard changed in ${p.guard.label}.`,
          confidence: "high", effect: "The ads back where they were before stock ran low",
          changes: p.guard.restores, clicks: 0, orders: 0,
        });
      }
    }
  }

  /* ---- Search visibility (Rules 12 and 13): Brand Analytics shares, weekly ---- */
  if (on("vis_strong") || on("vis_slipping")) {
    const shareTxt = (v: number | null) => (v == null ? "—" : `${v.toFixed(Math.abs(v) < 1 && v !== 0 ? 2 : 1)}%`);
    const evTxt = (e: VisEvidence[]) => e.map((x) => `week of ${dayTxt(x.week)}: impressions ${shareTxt(x.impressionsShare)}, purchases ${shareTxt(x.purchasesShare)} (${(x.queryImpressions ?? 0).toLocaleString("en-GB")} impressions for the search)`).join("; ");
    const ev = (r: VisWeekRow): VisEvidence => ({ week: r.week, impressionsShare: r.impressionsShare, purchasesShare: r.purchasesShare, queryImpressions: r.queryImpressions });
    const addWeeks = (w: string, n: number) => new Date(Date.parse(`${w}T00:00:00Z`) + n * 7 * DAY).toISOString().slice(0, 10);
    const advertised = [...new Set(input.keywords.filter((k) => live(k.state) && k.bid != null).map((k) => campaign.get(k.campaign)?.asin).filter((a): a is string => !!a))].sort();
    for (const asin of advertised) {
      const vis = input.visibility?.[asin];
      const rows = vis?.rows ?? [];
      if (!rows.length) {
        for (const r of ["vis_strong", "vis_slipping"] as RuleId[]) if (on(r)) note(r, `${asin}: no Brand Analytics data (Search Query Performance has no rows for it): skipped`);
        continue;
      }
      const byWeek = new Map<string, Map<string, VisWeekRow>>();
      for (const r of rows) {
        const m = byWeek.get(r.week) ?? new Map<string, VisWeekRow>();
        m.set(normTerm(r.query), r);
        byWeek.set(r.week, m);
      }
      const latest = [...byWeek.keys()].sort().at(-1)!;
      const rowOf = (w: string, q: string) => byWeek.get(w)?.get(q) ?? null;
      const enough = (r: VisWeekRow | null, min: number) => !!r && (r.queryImpressions ?? 0) >= min;
      const kwsFor = (q: string, exactOnly: boolean) => input.keywords.filter((k) => {
        const c = campaign.get(k.campaign);
        return c?.asin === asin && live(k.state) && k.bid != null && normTerm(k.text) === q && (!exactOnly || isExact(k.matchType));
      });
      const lim = input.products[asin]?.limits ?? DEFAULT_LIMITS;
      /** The search's average impression share over these weeks' rows (thin weeks left out); null with none. */
      const avgShare = (rs: (VisWeekRow | null)[], min: number) => {
        const ok = rs.filter((r): r is VisWeekRow => enough(r, min) && r!.impressionsShare != null);
        return ok.length ? { avg: ok.reduce((a, r) => a + r.impressionsShare!, 0) / ok.length, rows: ok } : null;
      };
      const guard = (rule: RuleId, q: string, exactOnly: boolean, guards: GuardedVisibility["guards"], detail: string, minShare: number) => {
        note(rule, `${asin} "${q}": ${detail}`);
        const ids = kwsFor(q, exactOnly).map((k) => k.keywordId);
        const reason = guards.includes("share") ? `noise – share under ${minShare}% (rule guard added)` : "needs 4 weeks of history (rule guard added)";
        if (ids.length) visGuarded.push({ rule, asin, query: q, keywordIds: ids, guards, reason });
      };
      const push = (rule: RuleId, k: RuleKeyword, want: number, reason: string, effect: string, evidence: VisEvidence[]) => {
        const c = campaign.get(k.campaign)!;
        if (unexportable(rule, c)) return;
        const lb2 = limitBid(k.bid, want, lim);
        if ("blocked" in lb2) { note(rule, `"${k.text}" (${k.matchType.toLowerCase()}): ${lb2.blocked}`); return; }
        out.push({
          ...base(rule, c), key: `kw:${k.keywordId}`,
          entity: { type: "keyword", label: `${k.text} (${k.matchType.toLowerCase()})`, campaignId: c.campaignId, adGroupId: k.adGroupId, keywordId: k.keywordId, targetId: null, evidence },
          current: gbp(k.bid!), proposed: gbp(lb2.bid),
          reason: `${reason}${lb2.note ? ` Bid limits: ${lb2.note}.` : ""} Ads: ${perfTxt(k)}.`,
          confidence: confidence(k.clicks, k.orders), effect,
          changes: [{ kind: "keyword_bid", campaignId: c.campaignId!, adGroupId: k.adGroupId, keywordId: k.keywordId, bid: lb2.bid }], clicks: k.clicks, orders: k.orders,
        });
      };

      if (on("vis_strong")) {
        const t = th("vis_strong");
        const n = Math.max(1, Math.round(t.weeks));
        const weeks = Array.from({ length: n }, (_, i) => addWeeks(latest, i - n + 1));
        const tacos = input.products[asin]?.tacos;
        const step = tacos ? t.step * 1.25 : t.step;
        const queries = new Set(input.keywords.filter((k) => isExact(k.matchType) && campaign.get(k.campaign)?.asin === asin).map((k) => normTerm(k.text)));
        for (const q of queries) {
          const hist = weeks.map((w) => rowOf(w, q));
          if (hist.some((r) => !r)) continue;
          if (hist.some((r) => !enough(r, t.minQueryImpressions))) { note("vis_strong", `${asin} "${q}": a week under ${t.minQueryImpressions} impressions for the search doesn't count`); continue; }
          const four = avgShare(Array.from({ length: AVG_WEEKS }, (_, i) => rowOf(addWeeks(latest, -i), q)), t.minQueryImpressions);
          if (!four || four.avg < t.minAvgShare) { guard("vis_strong", q, true, ["share"], `share too small to act on (${AVG_WEEKS}-week average impression share ${shareTxt(four?.avg ?? 0)}, under ${t.minAvgShare}%)`, t.minAvgShare); continue; }
          if (!hist.every((r) => (r!.impressionsShare ?? 0) >= t.minImpressionShare && (r!.purchasesShare ?? 0) >= t.minPurchaseShare)) continue;
          const evidence = hist.map((r) => ev(r!));
          for (const k of kwsFor(q, true)) {
            push("vis_strong", k, Math.max(0.02, round2(k.bid! * (1 - step / 100))),
              `Brand Analytics: for "${q}" your impression share and purchase share were both at or over ${t.minImpressionShare}% and ${t.minPurchaseShare}% for ${plural(n, "week")} running (${evTxt(evidence)}). The listing already wins this search, so the exact keyword's bid is lowered ${step}%${tacos ? ` (TACoS mode eases off harder than the usual ${t.step}%)` : ""}.`,
              `Up to ${step}% less per click on a search the listing already wins`, evidence);
          }
        }
      }

      if (on("vis_slipping")) {
        const t = th("vis_slipping");
        const cur = [...(byWeek.get(latest)?.values() ?? [])];
        const terms = trackedTerms(cur.map((r) => ({ ...r, clicksShare: null, purchasesAsin: null })), vis?.pins ?? [], Math.max(1, Math.round(t.topTerms)));
        const need = Math.max(1, Math.round(t.avgWeeks));
        const prior = Array.from({ length: need }, (_, i) => addWeeks(latest, -(i + 1)));
        const stored = prior.filter((w) => byWeek.has(w)).length;
        if (stored < need) note("vis_slipping", `${asin}: needs ${need} weeks of history (${plural(stored, "full week")} stored before the week of ${dayTxt(latest)}): it can't fire yet`);
        for (const q of terms) {
          const now = rowOf(latest, q);
          if (!now || now.impressionsShare == null) continue;
          if (!enough(now, t.minQueryImpressions)) { note("vis_slipping", `${asin} "${q}": the week of ${dayTxt(latest)} had under ${t.minQueryImpressions} impressions for the search: not acted on`); continue; }
          const a = avgShare(prior.map((w) => rowOf(w, q)), t.minQueryImpressions);
          const before = (a?.rows ?? []).slice().reverse();
          const avg = a?.avg ?? 0;
          const fails: GuardedVisibility["guards"] = [];
          if (avg < t.minAvgShare) fails.push("share");
          if (stored < need || before.length < need) fails.push("history");
          if (fails.length) {
            const detail = [
              fails.includes("share") ? `share too small to act on (${need}-week average impression share ${shareTxt(avg)}, under ${t.minAvgShare}%)` : null,
              fails.includes("history") ? `needs ${need} weeks of history (${plural(before.length, "usable week")} before the week of ${dayTxt(latest)})` : null,
            ].filter(Boolean).join("; ");
            guard("vis_slipping", q, false, fails, detail, t.minAvgShare);
            continue;
          }
          if (now.impressionsShare > avg * (1 - t.drop / 100)) continue;
          const down = Math.round((1 - now.impressionsShare / avg) * 100);
          const kws = kwsFor(q, false);
          if (!kws.length) { note("vis_slipping", `${asin} "${q}": impression share down ${down}% but no live keyword bids on it`); continue; }
          const evidence = [...before, now].map(ev);
          for (const k of kws) {
            const c = campaign.get(k.campaign)!;
            const limited = signalsOver(c, 14)?.budgetLimitedDays ?? 0;
            if (limited >= bt.hitDays) { note("vis_slipping", `"${k.text}": ${c.name} ran out of budget on ${limited} of the last 14 days; a higher bid would only spend it sooner (see Budget)`); continue; }
            push("vis_slipping", k, round2(k.bid! * (1 + t.step / 100)),
              `Brand Analytics: your impression share on "${q}" fell to ${shareTxt(now.impressionsShare)} in the week of ${dayTxt(latest)}, ${down}% under its ${before.length}-week average of ${shareTxt(avg)} (${evTxt(evidence)}). Raised ${t.step}%, within the bid ceiling and move limit.`,
              "More ad visibility while organic visibility recovers", evidence);
          }
        }
      }
    }
  }

  /* ---- Blacklist: the product's never-fit words, as negative phrases in its broad and auto campaigns ---- */
  if (on("negative")) {
    for (const p of Object.values(input.products)) {
      const bl = p.lists?.blacklist ?? [];
      if (!bl.length) continue;
      for (const c of input.campaigns.filter((x) => x.asin === p.asin && x.campaignId && live(x.state))) {
        const auto = /auto/i.test(c.targeting ?? "");
        if (!auto && !kwIn(c.id).some((x) => !isExact(x.matchType))) continue;
        const have = negativesIn(c.id).filter((x) => /phrase/i.test(x.matchType)).map((x) => normTerm(x.text));
        const missing = bl.filter((b) => !have.includes(b));
        if (!missing.length) continue;
        const list = missing.map((b) => `"${b}"`).join(", ");
        out.push({
          ...base("negative", c), key: `blacklist:${c.id}`,
          entity: { type: "campaign", label: c.name, campaignId: c.campaignId, adGroupId: null, keywordId: null, targetId: null },
          current: `${missing.length} of ${plural(bl.length, "blacklist term")} not negatived`, proposed: `negative phrase: ${list}`,
          reason: `${p.asin}'s blacklist (Advertising → Automation → Ad settings → Keyword lists) says ${list} never fit${missing.length === 1 ? "s" : ""} the product: ${c.name} (${auto ? "auto" : "broad/phrase"}) gets ${missing.length === 1 ? "it" : "them"} as campaign-level negative phrase${missing.length === 1 ? "" : "s"} before it buys clicks on them.`,
          confidence: "high", effect: "No clicks bought on searches the product can't sell to",
          changes: missing.map((text): BulkChange => ({ kind: "create_negative", campaignId: c.campaignId!, adGroupId: null, text, matchType: "Negative phrase" })),
          clicks: 0, orders: 0,
        });
      }
    }
  }

  /* ---- One change per entity; stock and launch weeks come first ---- */
  const BID_PRIORITY: RuleId[] = ["pause", "bid_down", "vis_strong", "vis_slipping", "bid_up", "revive"];
  const guarded = new Set(out.filter((p) => p.rule === "stock_guard").map((p) => p.campaign));
  const SAFE: RuleId[] = ["stock_guard", "harvest", "ngram_winner", "negative", "ngram_negative"];
  const launchWeeks = (asin: string | null) => {
    const start = asin ? input.products[asin]?.launchStart : null;
    if (!start) return false;
    const days = (Date.parse(input.today) - Date.parse(start)) / DAY;
    return days >= 0 && days < 14;
  };
  const best = new Map<string, Proposal>();
  const kept: Proposal[] = [];
  for (const p of out) {
    if (!SAFE.includes(p.rule) && guarded.has(p.campaign)) { note(p.rule, `"${p.campaignName}" is under the stock guard: its other changes wait`); continue; }
    if (!SAFE.includes(p.rule) && launchWeeks(p.asin)) { note(p.rule, `${p.asin} is in launch weeks 1–2: harvest and negatives only`); continue; }
    if (BID_PRIORITY.includes(p.rule) && p.key.startsWith("kw:")) {
      const cur = best.get(p.key);
      if (cur && BID_PRIORITY.indexOf(cur.rule) <= BID_PRIORITY.indexOf(p.rule)) continue;
      best.set(p.key, p);
      continue;
    }
    kept.push(p);
  }
  out.length = 0;
  out.push(...kept, ...best.values());

  // TACoS mode: every rule that compares with the target says how it was set.
  const TARGET_RULES: RuleId[] = ["harvest", "ngram_winner", "bid_down", "bid_up", "placement", "budget"];
  for (const x of out) {
    const pr = x.asin ? input.products[x.asin] : null;
    if (!pr?.tacos || !TARGET_RULES.includes(x.rule)) continue;
    const tc = pr.tacos;
    x.reason += ` TACoS mode: target TACoS ${pct(tc.targetTacos, 0)}${tc.adShare ? ` ÷ ${pct(tc.adShare, 0)} ad share of sales = ${pct(pr.targetAcos, 0)} ACoS allowed${tc.capped ? " (capped at 100%)" : ""}` : " (no split of ad and organic sales yet: used as the ACoS target)"}.`;
  }
  for (const x of out) if (x.rule === "vis_strong" && x.asin && input.products[x.asin]?.tacos && !/TACoS mode/.test(x.reason)) x.reason += " TACoS mode.";

  out.sort((a, b) => (a.asin ?? "~").localeCompare(b.asin ?? "~") || RULE_ORDER[a.rule] - RULE_ORDER[b.rule] || CONF_ORDER[a.confidence] - CONF_ORDER[b.confidence] || b.clicks - a.clicks);
  return { proposals: out, notes, guarded: visGuarded };
}

/**
 * Open visibility proposals a guard now holds back (their rule and keyword, `kw:<id>`, in `guarded`)
 * and that this run didn't raise again: dismissed with the guard's reason rather than left open.
 */
export function guardDismissals(open: { id: string; rule: string; entity_key: string; status: string }[], guarded: GuardedVisibility[], raised: Set<string>): { id: string; reason: string }[] {
  const byKey = new Map<string, string>();
  for (const g of guarded) for (const k of g.keywordIds) if (!byKey.has(`${g.rule}|kw:${k}`)) byKey.set(`${g.rule}|kw:${k}`, g.reason);
  return open.filter((e) => e.status === "open" && !raised.has(`${e.rule}|${e.entity_key}`) && byKey.has(`${e.rule}|${e.entity_key}`))
    .map((e) => ({ id: e.id, reason: byKey.get(`${e.rule}|${e.entity_key}`)! }));
}

/** Proposals per rule and product (the Rules page's dry run). */
export function countByRule(r: RulesResult): Record<RuleId, { total: number; byAsin: Record<string, number> }> {
  const out = Object.fromEntries(RULE_IDS.map((id) => [id, { total: 0, byAsin: {} as Record<string, number> }])) as Record<RuleId, { total: number; byAsin: Record<string, number> }>;
  for (const p of r.proposals) {
    out[p.rule].total++;
    const k = p.asin ?? "No ASIN";
    out[p.rule].byAsin[k] = (out[p.rule].byAsin[k] ?? 0) + 1;
  }
  return out;
}
