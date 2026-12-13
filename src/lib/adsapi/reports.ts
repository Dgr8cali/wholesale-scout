/**
 * The Sponsored Products reports the app pulls (Amazon Ads Reporting API v3), the dates each covers,
 * and how their rows become the same shapes the bulk-export import stores. Read-only: these only ask
 * Amazon to build report files.
 *
 * Units match the file imports: spend and sales in the account's currency, orders = 7-day purchases,
 * sales = 7-day sales, units = 7-day units sold. Match types and states use the bulk file's wording
 * ("Broad", "enabled") so rules, proposals and exports read API rows like imported ones.
 */
import type { ReportRequest } from "./client";

export type SpReportKind = "campaigns" | "search_terms" | "targeting" | "advertised_products";
export type SbSdReportKind = "sb_campaigns" | "sb_search_terms" | "sb_targeting" | "sb_purchased_products" | "sd_campaigns" | "sd_targeting" | "sd_advertised_products";
export type ReportKind = SpReportKind | SbSdReportKind;
export type Trigger = "backfill" | "daily" | "manual";
export const SP_KINDS: SpReportKind[] = ["campaigns", "search_terms", "targeting", "advertised_products"];
export const SB_SD_KINDS: SbSdReportKind[] = ["sb_campaigns", "sb_search_terms", "sb_targeting", "sb_purchased_products", "sd_campaigns", "sd_targeting", "sd_advertised_products"];
export const KINDS: ReportKind[] = [...SP_KINDS, ...SB_SD_KINDS];

type AdProduct = "SPONSORED_PRODUCTS" | "SPONSORED_BRANDS" | "SPONSORED_DISPLAY";
interface Def { label: string; reportTypeId: string; adProduct: AdProduct; groupBy: string[]; timeUnit: "DAILY" | "SUMMARY"; columns: string[]; core: string[] }

const PERF = ["impressions", "clicks", "cost", "purchases7d", "sales7d"];
/** The campaign's top-of-search impression share (spCampaigns only; not per search term). */
export const TOP_OF_SEARCH = "topOfSearchImpressionShare";
/** SB and SD name their metrics without the window (SB attributes over 14 days, SD over its own window). */
const PERF_SBSD = ["impressions", "clicks", "cost", "purchases", "sales"];
/**
 * `columns` is what we ask for; `core` is the fallback when Amazon rejects a column name (400): the
 * same report without the optional columns (units, status, budget). Names are from Amazon's v3
 * report-type docs; none has been checked against a live response yet.
 */
export const REPORTS: Record<ReportKind, Def> = {
  campaigns: {
    label: "Campaigns (daily)", reportTypeId: "spCampaigns", adProduct: "SPONSORED_PRODUCTS", groupBy: ["campaign"], timeUnit: "DAILY",
    // topOfSearchImpressionShare: spCampaigns grouped by campaign (Step 7.9). @amazon-rule ads.sp-campaigns.top-of-search
    columns: ["date", "campaignId", "campaignName", "campaignStatus", "campaignBudgetAmount", "campaignBudgetCurrencyCode", ...PERF, "unitsSoldClicks7d", TOP_OF_SEARCH],
    core: ["date", "campaignId", "campaignName", ...PERF],
  },
  search_terms: {
    label: "Search terms (daily)", reportTypeId: "spSearchTerm", adProduct: "SPONSORED_PRODUCTS", groupBy: ["searchTerm"], timeUnit: "DAILY",
    columns: ["date", "campaignId", "campaignName", "adGroupId", "adGroupName", "keywordId", "keyword", "matchType", "targeting", "searchTerm", ...PERF, "unitsSoldClicks7d"],
    core: ["date", "campaignId", "campaignName", "adGroupId", "adGroupName", "keywordId", "keyword", "matchType", "targeting", "searchTerm", ...PERF],
  },
  targeting: {
    label: "Targeting: keywords and product targets (summary)", reportTypeId: "spTargeting", adProduct: "SPONSORED_PRODUCTS", groupBy: ["targeting"], timeUnit: "SUMMARY",
    columns: ["campaignId", "campaignName", "adGroupId", "adGroupName", "keywordId", "keyword", "keywordBid", "keywordType", "matchType", "targeting", "adKeywordStatus", ...PERF, "unitsSoldClicks7d"],
    core: ["campaignId", "campaignName", "adGroupId", "adGroupName", "keywordId", "keyword", "keywordBid", "keywordType", "matchType", "targeting", ...PERF],
  },
  advertised_products: {
    label: "Advertised products (summary)", reportTypeId: "spAdvertisedProduct", adProduct: "SPONSORED_PRODUCTS", groupBy: ["advertiser"], timeUnit: "SUMMARY",
    columns: ["campaignId", "campaignName", "adGroupId", "adGroupName", "advertisedAsin", "advertisedSku", ...PERF, "unitsSoldClicks7d"],
    core: ["campaignId", "campaignName", "adGroupId", "adGroupName", "advertisedAsin", "advertisedSku", ...PERF],
  },
  sb_campaigns: {
    label: "SB campaigns (daily)", reportTypeId: "sbCampaigns", adProduct: "SPONSORED_BRANDS", groupBy: ["campaign"], timeUnit: "DAILY",
    columns: ["date", "campaignId", "campaignName", "campaignStatus", "campaignBudgetAmount", "campaignBudgetCurrencyCode", ...PERF_SBSD, "unitsSold"],
    core: ["date", "campaignId", "campaignName", ...PERF_SBSD],
  },
  sb_search_terms: {
    label: "SB search terms (daily)", reportTypeId: "sbSearchTerm", adProduct: "SPONSORED_BRANDS", groupBy: ["searchTerm"], timeUnit: "DAILY",
    columns: ["date", "campaignId", "campaignName", "adGroupId", "adGroupName", "keywordId", "keywordText", "matchType", "searchTerm", ...PERF_SBSD, "unitsSold"],
    core: ["date", "campaignId", "campaignName", "adGroupId", "keywordId", "keywordText", "matchType", "searchTerm", ...PERF_SBSD],
  },
  sb_targeting: {
    label: "SB keywords and targets (summary)", reportTypeId: "sbTargeting", adProduct: "SPONSORED_BRANDS", groupBy: ["targeting"], timeUnit: "SUMMARY",
    columns: ["campaignId", "campaignName", "adGroupId", "adGroupName", "keywordId", "keywordText", "keywordBid", "keywordType", "matchType", "targetingExpression", "targetingId", "targetingText", "targetingType", "adKeywordStatus", ...PERF_SBSD, "unitsSold"],
    core: ["campaignId", "campaignName", "adGroupId", "keywordId", "keywordText", "keywordType", "matchType", "targetingExpression", "targetingId", "targetingText", ...PERF_SBSD],
  },
  sb_purchased_products: {
    label: "SB purchased products (summary)", reportTypeId: "sbPurchasedProduct", adProduct: "SPONSORED_BRANDS", groupBy: ["purchasedAsin"], timeUnit: "SUMMARY",
    columns: ["campaignId", "campaignName", "adGroupId", "purchasedAsin", "orders14d", "sales14d", "unitsSold14d"],
    core: ["campaignId", "campaignName", "purchasedAsin", "orders14d", "sales14d"],
  },
  sd_campaigns: {
    label: "SD campaigns (daily)", reportTypeId: "sdCampaigns", adProduct: "SPONSORED_DISPLAY", groupBy: ["campaign"], timeUnit: "DAILY",
    columns: ["date", "campaignId", "campaignName", "campaignStatus", "campaignBudgetAmount", "campaignBudgetCurrencyCode", ...PERF_SBSD, "unitsSold"],
    core: ["date", "campaignId", "campaignName", ...PERF_SBSD],
  },
  sd_targeting: {
    label: "SD targets (summary)", reportTypeId: "sdTargeting", adProduct: "SPONSORED_DISPLAY", groupBy: ["targeting"], timeUnit: "SUMMARY",
    columns: ["campaignId", "campaignName", "adGroupId", "adGroupName", "targetingId", "targetingExpression", "targetingText", ...PERF_SBSD, "unitsSold"],
    core: ["campaignId", "campaignName", "adGroupId", "targetingId", "targetingExpression", "targetingText", ...PERF_SBSD],
  },
  sd_advertised_products: {
    label: "SD advertised products (summary)", reportTypeId: "sdAdvertisedProduct", adProduct: "SPONSORED_DISPLAY", groupBy: ["advertiser"], timeUnit: "SUMMARY",
    columns: ["campaignId", "campaignName", "adGroupId", "adGroupName", "promotedAsin", "promotedSku", ...PERF_SBSD, "unitsSold"],
    core: ["campaignId", "campaignName", "adGroupId", "promotedAsin", "promotedSku", ...PERF_SBSD],
  },
};

/** Summaries whose bids, states and spend split want a month, not a week. */
const THIRTY = new Set<ReportKind>(["targeting", "sb_targeting", "sd_targeting", "sb_purchased_products"]);

/** The ad type a report is about. */
export const reportAdType = (kind: ReportKind): "SP" | "SB" | "SD" => (kind.startsWith("sb_") ? "SB" : kind.startsWith("sd_") ? "SD" : "SP");

/**
 * The report request. `core`: true, the core columns only; "no_tos", every column but the top-of-search
 * share (the first fallback when Amazon refuses a column, so a refused share doesn't cost the status and budget).
 */
export function reportBody(kind: ReportKind, from: string, to: string, core: boolean | "no_tos" = false): ReportRequest {
  const d = REPORTS[kind];
  const columns = core === true ? d.core : core === "no_tos" ? d.columns.filter((c) => c !== TOP_OF_SEARCH) : d.columns;
  return {
    name: `Wholesale Scout ${d.reportTypeId} ${from} to ${to}`, startDate: from, endDate: to,
    configuration: { adProduct: d.adProduct, groupBy: d.groupBy, columns, reportTypeId: d.reportTypeId, timeUnit: d.timeUnit, format: "GZIP_JSON" },
  };
}

/* ===================== dates ===================== */

/** Today's date in the UK (the UK profile's day), YYYY-MM-DD. */
export const ukDate = (now: Date = new Date()): string => now.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
/** Minutes since UK midnight. */
export function ukMinutes(now: Date = new Date()): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  return Number(p.find((x) => x.type === "hour")!.value) % 24 * 60 + Number(p.find((x) => x.type === "minute")!.value);
}
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** The daily pull starts from 06:30 UK time. */
export const DAILY_AT_MINUTES = 6 * 60 + 30;

/**
 * The days a pull covers, ending yesterday (today's still filling). Backfill: the last 30 days. The
 * daily pull: the last 7 (attribution is revised after the fact, so recent days are fetched again),
 * except targeting, whose keyword performance is a range the rules read as a window like a bulk
 * export's: it stays 30 days so a daily refresh doesn't narrow it to a week.
 */
export function windowFor(kind: ReportKind, trigger: Trigger, now: Date = new Date()): { from: string; to: string } {
  const to = addDays(ukDate(now), -1);
  const days = trigger === "backfill" || THIRTY.has(kind) ? 30 : 7;
  return { from: addDays(to, -(days - 1)), to };
}

/** When the next daily pull is due: today 06:30 UK if that's still ahead and none ran today, else tomorrow. As an ISO instant. */
export function nextDailyAt(ranToday: boolean, now: Date = new Date()): string {
  const day = ranToday || ukMinutes(now) >= DAILY_AT_MINUTES ? addDays(ukDate(now), 1) : ukDate(now);
  // 06:30 on that UK date: find the UTC instant (BST is UTC+1, GMT UTC+0).
  for (const offset of [0, 1]) {
    const t = new Date(`${day}T06:30:00Z`); t.setUTCHours(t.getUTCHours() - offset);
    if (ukDate(t) === day && ukMinutes(t) === DAILY_AT_MINUTES) return t.toISOString();
  }
  return new Date(`${day}T06:30:00Z`).toISOString();
}

/* ===================== polling ===================== */

const BACKOFF_S = [30, 30, 60, 60, 120, 180, 300];
/** Seconds to wait before checking again: 30 s at first, backing off to 5 minutes; Amazon's Retry-After if longer. */
export const backoffS = (attempts: number, retryAfterS?: number) => Math.max(BACKOFF_S[Math.min(attempts, BACKOFF_S.length - 1)], retryAfterS ?? 0);
/** A report Amazon hasn't finished in this long is given up on. */
export const GIVE_UP_MS = 2 * 60 * 60_000;

/* ===================== parsing ===================== */

type Raw = Record<string, unknown>;
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? 0 : Number(v));
const numOrNull = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const str = (v: unknown) => (v == null || v === "" ? null : String(v));
const rows = (json: unknown): Raw[] => (Array.isArray(json) ? (json as Raw[]) : []);

export interface Perf { impressions: number | null; clicks: number; cost: number; orders: number; sales: number; units: number | null }
/** The first of these columns the row has (SP names its metrics by window; SB and SD don't). */
const first = (r: Raw, keys: string[]) => { for (const k of keys) if (r[k] != null && r[k] !== "") return r[k]; return null; };
const perf = (r: Raw): Perf => ({
  impressions: numOrNull(r.impressions), clicks: num(r.clicks), cost: num(r.cost),
  orders: num(first(r, ["purchases7d", "purchases", "purchases14d", "orders14d"])), sales: num(first(r, ["sales7d", "sales", "sales14d"])),
  units: numOrNull(first(r, ["unitsSoldClicks7d", "unitsSold", "unitsSold14d"])),
});

/** "BROAD" → "Broad", as the bulk file says it. */
export const matchTypeName = (v: unknown): string | null => { const s = str(v); return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : null; };
/** "ENABLED" → "enabled". */
export const stateName = (v: unknown): string | null => str(v)?.toLowerCase() ?? null;

export interface CampaignDayRow extends Perf {
  date: string; campaignId: string; campaignName: string; state: string | null; budget: number | null; currency: string | null;
  /** topOfSearchImpressionShare as Amazon sent it (SP only; null when not asked for or not given). */
  topOfSearchShare: number | null;
}
export function parseCampaigns(json: unknown): CampaignDayRow[] {
  return rows(json).filter((r) => str(r.date) && str(r.campaignId)).map((r) => ({
    date: String(r.date), campaignId: String(r.campaignId), campaignName: str(r.campaignName) ?? String(r.campaignId),
    state: stateName(r.campaignStatus), budget: numOrNull(r.campaignBudgetAmount), currency: str(r.campaignBudgetCurrencyCode), ...perf(r),
    topOfSearchShare: numOrNull(r[TOP_OF_SEARCH]),
  }));
}

export interface SearchTermRow extends Perf { date: string; campaignId: string; campaignName: string; adGroupId: string; adGroupName: string | null; keywordId: string; keywordText: string | null; matchType: string | null; term: string }
export function parseSearchTerms(json: unknown): SearchTermRow[] {
  return rows(json).filter((r) => str(r.date) && str(r.campaignId) && str(r.searchTerm)).map((r) => ({
    date: String(r.date), campaignId: String(r.campaignId), campaignName: str(r.campaignName) ?? String(r.campaignId),
    adGroupId: str(r.adGroupId) ?? "", adGroupName: str(r.adGroupName), keywordId: str(r.keywordId) ?? "",
    keywordText: str(r.keyword) ?? str(r.targeting), matchType: matchTypeName(r.matchType), term: String(r.searchTerm).toLowerCase(), ...perf(r),
  }));
}

interface TargetBase extends Perf { campaignId: string; campaignName: string; adGroupId: string; id: string; bid: number | null; state: string | null }
export interface KeywordRow extends TargetBase { text: string; matchType: string }
export interface ProductTargetRow extends TargetBase { expression: string }
/** Keywords and product targets come in one report: a keywordType of TARGETING_EXPRESSION* is a product target. */
export function parseTargeting(json: unknown): { keywords: KeywordRow[]; targets: ProductTargetRow[] } {
  const keywords: KeywordRow[] = [], targets: ProductTargetRow[] = [];
  for (const r of rows(json)) {
    const id = str(r.keywordId), campaignId = str(r.campaignId), adGroupId = str(r.adGroupId);
    if (!id || !campaignId || !adGroupId) continue;
    const base = { campaignId, campaignName: str(r.campaignName) ?? campaignId, adGroupId, id, bid: numOrNull(r.keywordBid), state: stateName(r.adKeywordStatus), ...perf(r) };
    if (/^TARGETING_EXPRESSION/i.test(String(r.keywordType ?? ""))) targets.push({ ...base, expression: str(r.targeting) ?? str(r.keyword) ?? "" });
    else if (str(r.keyword)) keywords.push({ ...base, text: String(r.keyword), matchType: matchTypeName(r.matchType) ?? "" });
  }
  return { keywords, targets };
}

export interface AdvertisedRow extends Perf { campaignId: string; campaignName: string; adGroupId: string; asin: string; sku: string | null }
export function parseAdvertised(json: unknown): AdvertisedRow[] {
  return rows(json).filter((r) => str(r.campaignId) && str(r.adGroupId) && str(r.advertisedAsin)).map((r) => ({
    campaignId: String(r.campaignId), campaignName: str(r.campaignName) ?? String(r.campaignId), adGroupId: String(r.adGroupId),
    asin: String(r.advertisedAsin), sku: str(r.advertisedSku), ...perf(r),
  }));
}

/* ===================== SB and SD ===================== */

/** SB search terms: as SP's, the keyword's text under keywordText. */
export function parseSbSearchTerms(json: unknown): SearchTermRow[] {
  return rows(json).filter((r) => str(r.date) && str(r.campaignId) && str(r.searchTerm)).map((r) => ({
    date: String(r.date), campaignId: String(r.campaignId), campaignName: str(r.campaignName) ?? String(r.campaignId),
    adGroupId: str(r.adGroupId) ?? "", adGroupName: str(r.adGroupName), keywordId: str(r.keywordId) ?? "",
    keywordText: str(r.keywordText) ?? str(r.keyword), matchType: matchTypeName(r.matchType), term: String(r.searchTerm).toLowerCase(), ...perf(r),
  }));
}

/** SB keywords (a keyword text) and targets (a targeting expression); SD targets. */
export function parseSbSdTargeting(json: unknown): { keywords: KeywordRow[]; targets: ProductTargetRow[] } {
  const keywords: KeywordRow[] = [], targets: ProductTargetRow[] = [];
  for (const r of rows(json)) {
    const campaignId = str(r.campaignId), adGroupId = str(r.adGroupId);
    if (!campaignId || !adGroupId) continue;
    const kwId = str(r.keywordId), tgId = str(r.targetingId), text = str(r.keywordText);
    const base = { campaignId, campaignName: str(r.campaignName) ?? campaignId, adGroupId, bid: numOrNull(r.keywordBid), state: stateName(r.adKeywordStatus), ...perf(r) };
    const isKeyword = kwId && text && !/^TARGETING_EXPRESSION/i.test(String(r.keywordType ?? r.targetingType ?? ""));
    if (isKeyword) keywords.push({ ...base, id: kwId!, text: text!, matchType: matchTypeName(r.matchType) ?? "" });
    else if (tgId || kwId) targets.push({ ...base, id: (tgId ?? kwId)!, expression: str(r.targetingText) ?? str(r.targetingExpression) ?? "" });
  }
  return { keywords, targets };
}

export interface PurchasedRow { campaignId: string; campaignName: string; asin: string; orders: number; sales: number; units: number | null }
export function parseSbPurchased(json: unknown): PurchasedRow[] {
  return rows(json).filter((r) => str(r.campaignId) && str(r.purchasedAsin)).map((r) => {
    const p = perf(r);
    return { campaignId: String(r.campaignId), campaignName: str(r.campaignName) ?? String(r.campaignId), asin: String(r.purchasedAsin).toUpperCase(), orders: p.orders, sales: p.sales, units: p.units };
  });
}

/** SD advertised products: the promoted ASIN and SKU. */
export function parseSdAdvertised(json: unknown): AdvertisedRow[] {
  return rows(json).filter((r) => str(r.campaignId) && str(r.adGroupId) && str(r.promotedAsin)).map((r) => ({
    campaignId: String(r.campaignId), campaignName: str(r.campaignName) ?? String(r.campaignId), adGroupId: String(r.adGroupId),
    asin: String(r.promotedAsin), sku: str(r.promotedSku), ...perf(r),
  }));
}
