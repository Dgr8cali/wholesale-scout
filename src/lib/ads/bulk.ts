/**
 * Amazon Ads bulk files (Sponsored Products): read the bulk export, the primary import, and write
 * the bulk upload Phase 2's changes go back as. Pure (SheetJS works in the browser and on the server).
 *
 * The export's "Sponsored Products Campaigns" sheet has one row per entity: Campaign, Bidding
 * adjustment (a placement), Ad group, Product ad (SKU and ASIN: what a campaign advertises),
 * Keyword, Negative keyword, Product targeting (an auto campaign's targeting groups), each with its
 * IDs, settings and performance. "SP Search Term Report" ties each customer search term to the
 * keyword (or targeting) that matched it. The file carries no date range: the performance covers
 * whatever period the export was made for, so the range is given at import (or read from the file
 * name when it has one).
 */
import * as XLSX from "xlsx";
import { date as parseDate, num as parseNum } from "./parse";

export const BULK_CAMPAIGNS_SHEET = "Sponsored Products Campaigns";
export const BULK_TERMS_SHEET = "SP Search Term Report";

/**
 * The bulk sheet's columns, in the exact order of Amazon's export (docs/samples/ads/bulk-template.xlsx):
 * the upload is written in this order so Amazon accepts it.
 */
export const BULK_COLUMNS = [
  "Product", "Entity", "Operation", "Campaign ID", "Ad group ID", "Portfolio ID", "Ad ID", "Keyword ID", "Product Targeting ID",
  "Campaign name", "Ad group name", "Campaign name (Informational only)", "Ad group name (Informational only)", "Portfolio name (Informational only)",
  "Start date", "End date", "Targeting type", "State", "Campaign state (Informational only)", "Ad Group State (Informational only)", "Daily budget",
  "SKU", "ASIN (Informational only)", "Eligibility status (Informational only)", "Reason for ineligibility (Informational only)",
  "Ad Group Default Bid", "Ad Group Default Bid (Informational only)", "Bid", "Keyword text", "Native language keyword", "Native language locale",
  "Match type", "Bidding strategy", "Placement", "Percentage", "Product targeting expression",
  "Resolved product targeting expression (Informational only)", "Audience ID", "Shopper Cohort Percentage", "Shopper Cohort Type",
  "Segment Name (Informational only)", "Sites", "Off-Amazon ad serving",
  "Impressions", "Clicks", "Click-through rate", "Spend", "Sales", "Orders", "Units", "Conversion rate", "ACOS", "CPC", "ROAS",
] as const;
export type BulkColumn = (typeof BULK_COLUMNS)[number];

/* ===================== reading ===================== */

export interface Perf { impressions: number | null; clicks: number; cost: number; orders: number; sales: number; units: number | null }

export interface BulkCampaign extends Perf {
  campaignId: string; name: string; targeting: string | null; state: string | null; budget: number | null; biddingStrategy: string | null;
  startDate: string | null; endDate: string | null; portfolioId: string | null;
}
export interface BulkPlacement extends Perf { campaignId: string; placement: string; percentage: number | null; biddingStrategy: string | null }
export interface BulkAdGroup extends Perf { campaignId: string; adGroupId: string; name: string; defaultBid: number | null; state: string | null }
export interface BulkProductAd extends Perf { campaignId: string; adGroupId: string; adId: string; sku: string | null; asin: string | null; state: string | null; eligibility: string | null }
export interface BulkKeyword extends Perf { campaignId: string; adGroupId: string; keywordId: string; text: string; matchType: string; bid: number | null; state: string | null }
export interface BulkNegative { campaignId: string; adGroupId: string | null; keywordId: string; text: string; matchType: string; state: string | null; level: "ad group" | "campaign" }
export interface BulkTarget extends Perf { campaignId: string; adGroupId: string; targetId: string; expression: string; bid: number | null; state: string | null }
export interface BulkSearchTerm extends Perf {
  campaignId: string; adGroupId: string; campaignName: string | null; adGroupName: string | null;
  /** The keyword (or product targeting) that matched the search: its ID, text and match type. */
  keywordId: string | null; targetId: string | null; keywordText: string | null; matchType: string | null; term: string;
}

export interface ParsedBulk {
  type: "bulk";
  label: string;
  campaigns: BulkCampaign[]; placements: BulkPlacement[]; adGroups: BulkAdGroup[]; productAds: BulkProductAd[];
  keywords: BulkKeyword[]; negatives: BulkNegative[]; targets: BulkTarget[]; searchTerms: BulkSearchTerm[];
  /** The period the performance covers: given at import, or from the file name; null when unknown. */
  dateFrom: string | null; dateTo: string | null;
  /** Each campaign's ASIN when its product ads advertise exactly one. */
  campaignAsins: Map<string, string>;
  warnings: string[];
}

type Row = Record<string, string>;
const s = (r: Row, k: string) => { const v = (r[k] ?? "").toString().trim(); return v === "" ? null : v; };
const perf = (r: Row): Perf => ({
  impressions: parseNum(r.Impressions), clicks: parseNum(r.Clicks) ?? 0, cost: parseNum(r.Spend) ?? 0,
  orders: parseNum(r.Orders) ?? 0, sales: parseNum(r.Sales) ?? 0, units: parseNum(r.Units),
});
/** The export writes dates as yyyymmdd. */
const ymd = (v: string | null) => (v ? parseDate(v) : null);

/** "bulk-…-20260810-20261002-….xlsx" → that range; otherwise null (it's asked for at import). */
export function bulkRangeFromFileName(name: string): { from: string; to: string } | null {
  const m = name.match(/(20\d{6})\D+(20\d{6})/);
  if (!m) return null;
  const from = parseDate(m[1]), to = parseDate(m[2]);
  return from && to && from <= to ? { from, to } : null;
}

/** Is this workbook (or file name) a bulk export? */
export const isBulkWorkbook = (wb: XLSX.WorkBook) => wb.SheetNames.includes(BULK_CAMPAIGNS_SHEET);

export function parseBulk(data: ArrayBuffer | Uint8Array, opts: { fileName?: string; dateFrom?: string | null; dateTo?: string | null } = {}): ParsedBulk {
  // nodim: the range comes from the cells, not the sheet's <dimension> tag. Amazon's exporter (Apache
  // POI) has written "A1:BB1" there (the header row only), which hid every other row (Oct 2026).
  const wb = XLSX.read(data, { type: "array", nodim: true });
  if (!isBulkWorkbook(wb)) throw new Error(`${opts.fileName || "This file"}: no "${BULK_CAMPAIGNS_SHEET}" sheet, so not an Amazon Ads bulk export`);
  // As text, as shown in the file: IDs stay exact (they're stored as text), money as written.
  const sheet = (name: string): Row[] => (wb.Sheets[name] ? XLSX.utils.sheet_to_json<Row>(wb.Sheets[name], { defval: "", raw: false }) : []);
  const rows = sheet(BULK_CAMPAIGNS_SHEET).filter((r) => !s(r, "Product") || /sponsored products/i.test(r.Product));
  const of = (e: string) => rows.filter((r) => (r.Entity ?? "").trim().toLowerCase() === e);
  const warnings: string[] = [];

  const campaigns: BulkCampaign[] = of("campaign").map((r) => ({
    campaignId: s(r, "Campaign ID")!, name: s(r, "Campaign name") ?? s(r, "Campaign name (Informational only)") ?? "",
    targeting: s(r, "Targeting type"), state: s(r, "State"), budget: parseNum(r["Daily budget"]), biddingStrategy: s(r, "Bidding strategy"),
    startDate: ymd(s(r, "Start date")), endDate: ymd(s(r, "End date")), portfolioId: s(r, "Portfolio ID"), ...perf(r),
  }));
  const allPlacements: BulkPlacement[] = of("bidding adjustment").map((r) => ({
    campaignId: s(r, "Campaign ID")!, placement: (s(r, "Placement") ?? "").replace(/^Placement\s+/i, ""), percentage: parseNum(r.Percentage),
    biddingStrategy: s(r, "Bidding strategy"), ...perf(r),
  }));
  const allAdGroups: BulkAdGroup[] = of("ad group").map((r) => ({
    campaignId: s(r, "Campaign ID")!, adGroupId: s(r, "Ad group ID")!, name: s(r, "Ad group name") ?? s(r, "Ad group name (Informational only)") ?? "",
    defaultBid: parseNum(r["Ad Group Default Bid"]) ?? parseNum(r["Ad Group Default Bid (Informational only)"]), state: s(r, "State"), ...perf(r),
  }));
  const allProductAds: BulkProductAd[] = of("product ad").map((r) => ({
    campaignId: s(r, "Campaign ID")!, adGroupId: s(r, "Ad group ID")!, adId: s(r, "Ad ID")!, sku: s(r, "SKU"),
    asin: s(r, "ASIN (Informational only)")?.toUpperCase() ?? null, state: s(r, "State"), eligibility: s(r, "Eligibility status (Informational only)"), ...perf(r),
  }));
  const allKeywords: BulkKeyword[] = of("keyword").map((r) => ({
    campaignId: s(r, "Campaign ID")!, adGroupId: s(r, "Ad group ID")!, keywordId: s(r, "Keyword ID")!, text: s(r, "Keyword text") ?? "",
    matchType: s(r, "Match type") ?? "", bid: parseNum(r.Bid), state: s(r, "State"), ...perf(r),
  }));
  const allNegatives: BulkNegative[] = [...of("negative keyword"), ...of("campaign negative keyword")].map((r) => ({
    campaignId: s(r, "Campaign ID")!, adGroupId: s(r, "Ad group ID"), keywordId: s(r, "Keyword ID")!, text: s(r, "Keyword text") ?? "",
    matchType: s(r, "Match type") ?? "", state: s(r, "State"), level: /campaign/i.test(r.Entity) || !s(r, "Ad group ID") ? "campaign" : "ad group",
  }));
  const allTargets: BulkTarget[] = of("product targeting").map((r) => ({
    campaignId: s(r, "Campaign ID")!, adGroupId: s(r, "Ad group ID")!, targetId: s(r, "Product Targeting ID")!,
    expression: s(r, "Product targeting expression") ?? s(r, "Resolved product targeting expression (Informational only)") ?? "", bid: parseNum(r.Bid), state: s(r, "State"), ...perf(r),
  }));
  const allTerms: BulkSearchTerm[] = sheet(BULK_TERMS_SHEET).filter((r) => s(r, "Customer search term")).map((r) => ({
    campaignId: s(r, "Campaign ID")!, adGroupId: s(r, "Ad group ID") ?? "", campaignName: s(r, "Campaign name (Informational only)"), adGroupName: s(r, "Ad group name (Informational only)"),
    keywordId: s(r, "Keyword ID"), targetId: s(r, "Product Targeting ID"), keywordText: s(r, "Keyword text") ?? s(r, "Product targeting expression"),
    matchType: s(r, "Match type"), term: s(r, "Customer search term")!.toLowerCase(), ...perf(r),
  }));

  // A row whose campaign has no Campaign row in the file can't be stored: skip it and say which.
  const known = new Set(campaigns.map((c) => c.campaignId));
  const skipped = new Map<string, Map<string, number>>();
  const keep = <T extends { campaignId: string }>(list: T[], what: string): T[] => list.filter((x) => {
    if (known.has(x.campaignId)) return true;
    const m = skipped.get(x.campaignId ?? "(none)") ?? new Map<string, number>();
    m.set(what, (m.get(what) ?? 0) + 1);
    skipped.set(x.campaignId ?? "(none)", m);
    return false;
  });
  const placements = keep(allPlacements, "placement");
  const adGroups = keep(allAdGroups, "ad group");
  const productAds = keep(allProductAds, "product ad");
  const keywords = keep(allKeywords, "keyword");
  const negatives = keep(allNegatives, "negative keyword");
  const targets = keep(allTargets, "product targeting row");
  const searchTerms = keep(allTerms, "search term");
  for (const [id, m] of skipped) {
    const n = [...m.values()].reduce((a, b) => a + b, 0);
    warnings.push(`Skipped ${n} row${n === 1 ? "" : "s"} for campaign ${id}, which has no Campaign row in the file: ${[...m].map(([w, k]) => `${k} ${w}${k === 1 ? "" : "s"}`).join(", ")}`);
  }

  for (const [what, list, key] of [["keyword", keywords, "keywordId"], ["negative keyword", negatives, "keywordId"], ["campaign", campaigns, "campaignId"]] as const) {
    const missing = (list as unknown as Record<string, unknown>[]).filter((x) => !x[key]).length;
    if (missing) warnings.push(`${missing} ${what} row${missing === 1 ? "" : "s"} without an ID`);
  }
  // What each campaign advertises: one ASIN maps it; several leave it to you.
  const campaignAsins = new Map<string, string>();
  for (const c of campaigns) {
    const asins = [...new Set(productAds.filter((p) => p.campaignId === c.campaignId && p.asin).map((p) => p.asin!))];
    if (asins.length === 1) campaignAsins.set(c.campaignId, asins[0]);
    else if (asins.length > 1) warnings.push(`"${c.name}" advertises ${asins.length} ASINs (${asins.join(", ")}): set which one it counts towards`);
  }
  const range = opts.dateFrom && opts.dateTo ? { from: opts.dateFrom, to: opts.dateTo } : bulkRangeFromFileName(opts.fileName ?? "");
  if (!range) warnings.push("A bulk export doesn't say which dates its figures cover: give the range it was exported for");
  return {
    type: "bulk", label: "Bulk export", campaigns, placements, adGroups, productAds, keywords, negatives, targets, searchTerms,
    dateFrom: range?.from ?? null, dateTo: range?.to ?? null, campaignAsins, warnings,
  };
}

/* ===================== writing (Phase 2) ===================== */

/**
 * One change for Amazon, as a bulk upload row. Updates change bids, states, budgets and placement
 * percentages on existing entities (by ID); creates add keywords and negative keywords.
 */
/** A change to a Sponsored Brands or Display entity: sent through the API only (the bulk sheet is Sponsored Products). */
export type SbSd = "SB" | "SD";
export type BulkChange =
  | { kind: "keyword_bid"; campaignId: string; adGroupId: string; keywordId: string; bid: number; adType?: SbSd }
  | { kind: "keyword_state"; campaignId: string; adGroupId: string; keywordId: string; state: "enabled" | "paused" | "archived"; /** Set with the state (re-enabling at a bid). */ bid?: number; adType?: SbSd }
  | { kind: "ad_group_bid"; campaignId: string; adGroupId: string; defaultBid: number }
  | { kind: "campaign_budget"; campaignId: string; dailyBudget: number; adType?: SbSd }
  | { kind: "campaign_state"; campaignId: string; state: "enabled" | "paused" | "archived"; adType?: SbSd }
  | { kind: "placement"; campaignId: string; biddingStrategy: string; placement: string; percentage: number }
  | { kind: "create_keyword"; campaignId: string; adGroupId: string; text: string; matchType: "Exact" | "Phrase" | "Broad"; bid: number }
  | { kind: "create_negative"; campaignId: string; adGroupId: string | null; text: string; matchType: "Negative exact" | "Negative phrase"; adType?: SbSd }
  | { kind: "target_bid"; campaignId: string; adGroupId: string; targetId: string; bid: number; adType?: SbSd }
  | { kind: "target_state"; campaignId: string; adGroupId: string; targetId: string; state: "enabled" | "paused" | "archived"; adType?: SbSd }
  /**
   * A new manual campaign with one ad group, its product ad and keywords. New entities have no ID
   * yet: the campaign's and ad group's names stand in as temporary IDs, which is how Amazon links
   * rows created in the same upload.
   */
  | { kind: "create_campaign"; name: string; dailyBudget: number; biddingStrategy: string; startDate: string; adGroupName: string; defaultBid: number; sku: string;
      keywords: { text: string; matchType: "Exact" | "Phrase" | "Broad"; bid: number }[];
      /** Auto: Amazon targets by itself, through the four targeting groups (close-match, loose-match, substitutes, complements). */
      targetingType?: "Manual" | "Auto";
      /** Product targeting rows: an auto campaign's targeting groups, or asin="B0…" in a manual one. */
      targets?: { expression: string; bid: number; state: "enabled" | "paused" }[];
      placements?: { placement: string; percentage: number }[];
      /** Negative keywords in its ad group from the start (the product's blacklist). */
      negatives?: { text: string; matchType: "Negative phrase" | "Negative exact" }[] }
  /** Negative keywords can't be paused: archived is how one is switched off. */
  | { kind: "negative_state"; campaignId: string; adGroupId: string | null; keywordId: string; state: "enabled" | "archived" };

const money = (n: number) => n.toFixed(2);

/**
 * The bidding strategy as the upload takes it: "Dynamic bids - down only", "Dynamic bids - up and
 * down", "Fixed bid". Amazon's export writes them with an en dash, which the upload rejects, so a
 * strategy read from an import is mapped back here.
 */
export function uploadStrategy(s: string): string {
  const plain = s.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim();
  const known = ["Dynamic bids - down only", "Dynamic bids - up and down", "Fixed bid"].find((k) => k.toLowerCase() === plain.toLowerCase());
  return known ?? plain;
}

const PLACEMENTS: Record<string, string> = { top: "Top", "rest of search": "Rest Of Search", "product page": "Product Page", "amazon business": "Amazon Business" };
/** "top" or the export's "Placement top" → the upload's "Placement Top". */
export function uploadPlacement(p: string): string {
  const key = p.replace(/^placement\s+/i, "").trim().toLowerCase();
  return `Placement ${PLACEMENTS[key] ?? key.replace(/\b\w/g, (c) => c.toUpperCase())}`;
}

/** Columns Amazon matches exactly (names, IDs standing in for new entities' names, and fixed values): ASCII only. */
const ASCII_COLUMNS: BulkColumn[] = ["Product", "Entity", "Operation", "Campaign ID", "Ad group ID", "Campaign name", "Ad group name", "State", "Targeting type", "Match type", "Bidding strategy", "Placement"];

/**
 * What would make Amazon reject the upload: a character outside ASCII in a name or a fixed-value
 * column (an en dash in a campaign name is "invalid characters"). Empty when the sheet is fine.
 */
export function bulkProblems(changes: BulkChange[]): string[] {
  const out = new Set<string>();
  for (const r of changes.flatMap(bulkRows)) {
    for (const k of ASCII_COLUMNS) {
      const v = r[k];
      const bad = v ? [...v].filter((ch) => ch.charCodeAt(0) > 0x7e || ch.charCodeAt(0) < 0x20) : [];
      if (bad.length) out.add(`${r.Entity} ${k} "${v}" has ${[...new Set(bad)].map((ch) => `"${ch}" (U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")})`).join(", ")}: Amazon accepts only plain ASCII there`);
    }
  }
  return [...out];
}

type BulkRow = Partial<Record<BulkColumn, string>>;

/** A change as rows of BULK_COLUMNS: only the columns Amazon reads for it; informational columns blank. */
export function bulkRows(c: BulkChange): BulkRow[] {
  if (c.kind === "create_campaign") {
    const p = { Product: "Sponsored Products", Operation: "Create", "Campaign ID": c.name };
    return [
      { ...p, Entity: "Campaign", "Campaign name": c.name, "Start date": c.startDate.replace(/-/g, ""), "Targeting type": c.targetingType ?? "Manual", State: "enabled", "Daily budget": money(c.dailyBudget), "Bidding strategy": uploadStrategy(c.biddingStrategy) },
      ...(c.placements ?? []).map((x) => ({ ...p, Entity: "Bidding adjustment", "Bidding strategy": uploadStrategy(c.biddingStrategy), Placement: uploadPlacement(x.placement), Percentage: String(Math.round(x.percentage)) })),
      { ...p, Entity: "Ad group", "Ad group ID": c.adGroupName, "Ad group name": c.adGroupName, State: "enabled", "Ad Group Default Bid": money(c.defaultBid) },
      { ...p, Entity: "Product ad", "Ad group ID": c.adGroupName, SKU: c.sku, State: "enabled" },
      ...c.keywords.map((k) => ({ ...p, Entity: "Keyword", "Ad group ID": c.adGroupName, "Keyword text": k.text, "Match type": k.matchType, Bid: money(k.bid), State: "enabled" })),
      ...(c.targets ?? []).map((t) => ({ ...p, Entity: "Product targeting", "Ad group ID": c.adGroupName, "Product targeting expression": t.expression, Bid: money(t.bid), State: t.state })),
      ...(c.negatives ?? []).map((x) => ({ ...p, Entity: "Negative keyword", "Ad group ID": c.adGroupName, "Keyword text": x.text, "Match type": x.matchType, State: "enabled" })),
    ];
  }
  return [bulkRow(c)];
}

function bulkRow(c: Exclude<BulkChange, { kind: "create_campaign" }>): BulkRow {
  const base = { Product: "Sponsored Products", "Campaign ID": c.campaignId };
  switch (c.kind) {
    case "keyword_bid":
      return { ...base, Entity: "Keyword", Operation: "Update", "Ad group ID": c.adGroupId, "Keyword ID": c.keywordId, Bid: money(c.bid) };
    case "keyword_state":
      return { ...base, Entity: "Keyword", Operation: "Update", "Ad group ID": c.adGroupId, "Keyword ID": c.keywordId, State: c.state, ...(c.bid != null ? { Bid: money(c.bid) } : {}) };
    case "ad_group_bid":
      return { ...base, Entity: "Ad group", Operation: "Update", "Ad group ID": c.adGroupId, "Ad Group Default Bid": money(c.defaultBid) };
    case "campaign_budget":
      return { ...base, Entity: "Campaign", Operation: "Update", "Daily budget": money(c.dailyBudget) };
    case "campaign_state":
      return { ...base, Entity: "Campaign", Operation: "Update", State: c.state };
    case "placement":
      return { ...base, Entity: "Bidding adjustment", Operation: "Update", "Bidding strategy": uploadStrategy(c.biddingStrategy), Placement: uploadPlacement(c.placement), Percentage: String(Math.round(c.percentage)) };
    case "create_keyword":
      return { ...base, Entity: "Keyword", Operation: "Create", "Ad group ID": c.adGroupId, "Keyword text": c.text, "Match type": c.matchType, Bid: money(c.bid), State: "enabled" };
    case "create_negative":
      return c.adGroupId
        ? { ...base, Entity: "Negative keyword", Operation: "Create", "Ad group ID": c.adGroupId, "Keyword text": c.text, "Match type": c.matchType, State: "enabled" }
        : { ...base, Entity: "Campaign negative keyword", Operation: "Create", "Keyword text": c.text, "Match type": c.matchType, State: "enabled" };
    case "target_bid":
      return { ...base, Entity: "Product targeting", Operation: "Update", "Ad group ID": c.adGroupId, "Product Targeting ID": c.targetId, Bid: money(c.bid) };
    case "target_state":
      return { ...base, Entity: "Product targeting", Operation: "Update", "Ad group ID": c.adGroupId, "Product Targeting ID": c.targetId, State: c.state };
    case "negative_state":
      return c.adGroupId
        ? { ...base, Entity: "Negative keyword", Operation: "Update", "Ad group ID": c.adGroupId, "Keyword ID": c.keywordId, State: c.state }
        : { ...base, Entity: "Campaign negative keyword", Operation: "Update", "Keyword ID": c.keywordId, State: c.state };
  }
}

/** The sheets an upload has: only these. */
export const BULK_UPLOAD_SHEETS = [BULK_CAMPAIGNS_SHEET] as const;

/**
 * The bulk upload: the "Sponsored Products Campaigns" sheet alone, in the export's exact column
 * order with one row per change. Amazon validates every sheet in the file, and one whose first
 * three headers aren't Product, Entity, Operation (the export's "Sheet3" version sheet) fails the
 * whole upload (docs/samples/ads/bulk-error-report.xlsx), so the export's other sheets are left out.
 */
export function writeBulk(changes: BulkChange[]): XLSX.WorkBook {
  const problems = bulkProblems(changes);
  if (problems.length) throw new Error(`The bulk sheet would be rejected: ${problems.join("; ")}`);
  const wb = XLSX.utils.book_new();
  const rows = changes.flatMap(bulkRows).map((r) => BULK_COLUMNS.map((k) => r[k] ?? ""));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[...BULK_COLUMNS], ...rows]), BULK_CAMPAIGNS_SHEET);
  return wb;
}

/** The upload as .xlsx bytes. */
export const writeBulkFile = (changes: BulkChange[]): Uint8Array => XLSX.write(writeBulk(changes), { type: "array", bookType: "xlsx" }) as Uint8Array;

/** A change in a few words, for a batch's change list (IDs, since the names live in the app). */
export function describeChange(c: BulkChange): string {
  switch (c.kind) {
    case "keyword_bid": return `Keyword ${c.keywordId}: bid £${c.bid.toFixed(2)}`;
    case "keyword_state": return `Keyword ${c.keywordId}: ${c.state}${c.bid != null ? ` at £${money(c.bid)}` : ""}`;
    case "target_bid": return `Target ${c.targetId}: bid £${c.bid.toFixed(2)}`;
    case "target_state": return `Target ${c.targetId}: ${c.state}`;
    case "ad_group_bid": return `Ad group ${c.adGroupId}: default bid £${c.defaultBid.toFixed(2)}`;
    case "campaign_budget": return `Campaign ${c.campaignId}: budget £${c.dailyBudget.toFixed(2)}/day`;
    case "campaign_state": return `Campaign ${c.campaignId}: ${c.state}`;
    case "placement": return `Campaign ${c.campaignId}: ${c.placement.replace(/^Placement\s+/i, "")} +${Math.round(c.percentage)}%`;
    case "create_keyword": return `New keyword "${c.text}" (${c.matchType.toLowerCase()}) at £${c.bid.toFixed(2)} in campaign ${c.campaignId}`;
    case "create_negative": return `New ${c.matchType.toLowerCase()} "${c.text}" in campaign ${c.campaignId}${c.adGroupId ? "" : " (campaign level)"}`;
    case "negative_state": return `Negative ${c.keywordId}: ${c.state}`;
    case "create_campaign": return `New ${c.targetingType === "Auto" ? "auto" : "manual"} campaign "${c.name}" at £${c.dailyBudget.toFixed(2)}/day: ${c.keywords.length ? `${c.keywords.length} keywords` : `${c.targets?.length ?? 0} targets`}${c.negatives?.length ? `, ${c.negatives.length} negative${c.negatives.length === 1 ? "" : "s"}` : ""}`;
  }
}
