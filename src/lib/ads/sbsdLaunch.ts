/**
 * Sponsored Brands and Sponsored Display creation: the inputs, Amazon's creative rules checked before
 * anything is sent, the items in dependency order, and the bid and budget checks. Pure: the server
 * side (src/lib/server/adsSbSdLaunch.ts) sends them.
 *
 * SB: one campaign (the brand from Brand Registry, CPC), one ad group, one ad (product collection: logo,
 * headline, 3 ASINs and a landing page; or video: 1 ASIN and a video), keywords and negatives.
 * SD: a product-targeting campaign (T00020: competitor ASINs and categories) and/or a views-remarketing
 * campaign (T00030: viewers of the product or similar ones, over a lookback), each with an ad group, the
 * product ad and its targets. CPC only.
 *
 * Created paused by default: the campaigns are paused and what's under them is enabled, so nothing serves
 * until "Enable launch" switches the campaigns on.
 */
import type { LaunchLimits } from "./launchApi";

export type SbFormat = "productCollection" | "video";
export type SbMatch = "broad" | "phrase" | "exact";
export interface SbKeywordIn { text: string; matchType: SbMatch; bid: number }
export interface SbLaunchInput {
  adType: "SB";
  format: SbFormat;
  /** The product the launch belongs to (its cap, its page in WS): the first of `asins`. */
  asin: string;
  name: string;
  brandEntityId: string;
  brandName: string;
  /** Product collection: up to 3 shown in the ad (Amazon wants exactly 3). Video: the 1 advertised. */
  asins: string[];
  headline?: string;
  /** "assetId:version" from the asset library. */
  logoAssetId?: string;
  videoAssetId?: string;
  landingPage: { type: "PRODUCT_LIST"; asins: string[] } | { type: "STORE"; url: string };
  keywords: SbKeywordIn[];
  negatives?: { text: string; matchType: "negativeExact" | "negativePhrase" }[];
  budget: number;
  startDate: string;
}

export type SdLookback = 7 | 14 | 30 | 60 | 90;
export interface SdProductTarget { type: "asin"; asin: string; bid: number }
export interface SdCategoryTarget { type: "category"; categoryId: string; label?: string; bid: number }
export interface SdAudience { type: "views"; product: "exactProduct" | "similarProduct"; lookback: SdLookback; bid: number }
export interface SdLaunchInput {
  adType: "SD";
  asin: string;
  sku: string;
  name: string;
  /** Each campaign's daily budget (one per tactic used). */
  budget: number;
  defaultBid: number;
  startDate: string;
  targets: (SdProductTarget | SdCategoryTarget)[];
  audiences: SdAudience[];
}
export type SbSdLaunchInput = SbLaunchInput | SdLaunchInput;

export type SbSdItemKind = "sbCampaign" | "sbAdGroup" | "sbAd" | "sbKeyword" | "sbNegativeKeyword" | "sdCampaign" | "sdAdGroup" | "sdProductAd" | "sdTarget";
export type SbSdKindEntity = "sbCampaigns" | "sbAdGroups" | "sbAds" | "sbKeywords" | "sbNegativeKeywords" | "sdCampaigns" | "sdAdGroups" | "sdProductAds" | "sdTargets";
export const SBSD_KIND: Record<SbSdItemKind, { entity: SbSdKindEntity; step: number; noun: string; parent: "campaign" | "adGroup" | null }> = {
  sbCampaign: { entity: "sbCampaigns", step: 0, noun: "campaign", parent: null },
  sdCampaign: { entity: "sdCampaigns", step: 0, noun: "campaign", parent: null },
  sbAdGroup: { entity: "sbAdGroups", step: 1, noun: "ad group", parent: "campaign" },
  sdAdGroup: { entity: "sdAdGroups", step: 1, noun: "ad group", parent: "campaign" },
  sbAd: { entity: "sbAds", step: 2, noun: "ad", parent: "adGroup" },
  sdProductAd: { entity: "sdProductAds", step: 2, noun: "product ad", parent: "adGroup" },
  sbKeyword: { entity: "sbKeywords", step: 3, noun: "keyword", parent: "adGroup" },
  sdTarget: { entity: "sdTargets", step: 3, noun: "target", parent: "adGroup" },
  sbNegativeKeyword: { entity: "sbNegativeKeywords", step: 4, noun: "negative keyword", parent: "adGroup" },
};
export const SBSD_STEPS = ["campaigns", "ad groups", "ads", "keywords and targets", "negatives"] as const;
export const isSbSdKind = (k: string): k is SbSdItemKind => k in SBSD_KIND;

export interface SbSdItem {
  key: string; kind: SbSdItemKind; parent: string | null; seq: number; label: string;
  body: Record<string, unknown>; finalState: "enabled" | "paused";
  bid?: number; budget?: number;
}

/** Amazon's moderation of a new SB ad: hours, up to 72 (Amazon's own estimate comes with the status). */
export const MODERATION_NOTE = "Sponsored Brands ads go through Amazon's moderation before they serve: usually within a day, and it can take up to 72 hours. WS reads the status from Amazon (Launches → Check moderation).";

/* ===================== creative rules ===================== */

export const HEADLINE_MAX = 50;
export const BRAND_NAME_MAX = 30;
export const LOGO_RULES = { minWidth: 400, minHeight: 400, maxBytes: 1024 * 1024, mimes: ["image/png", "image/jpeg"] } as const;
export const VIDEO_RULES = {
  maxBytes: 500 * 1024 * 1024, mimes: ["video/mp4", "video/quicktime"], minSeconds: 6, maxSeconds: 45,
  sizes: [[1280, 720], [1920, 1080], [3840, 2160]] as [number, number][],
} as const;
const ASIN = /^[A-Z0-9]{10}$/;
const STORE_URL = /^https:\/\/www\.amazon\.co\.uk\/stores\/[^\s]+$/i;

/** The headline against Amazon's SB rules: length, all caps, repeated or excessive punctuation, links, claims. */
export function headlineProblems(h: string): { problems: string[]; warnings: string[] } {
  const problems: string[] = [], warnings: string[] = [];
  const t = h.trim();
  if (!t) problems.push("Write the headline");
  if (t.length > HEADLINE_MAX) problems.push(`The headline is ${t.length} characters: Amazon's limit is ${HEADLINE_MAX}`);
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (letters.length >= 4 && letters === letters.toUpperCase()) problems.push("The headline is in capitals: Amazon refuses all-caps headlines (capitalise words normally)");
  else if (t.split(/\s+/).filter((w) => w.length >= 4 && /^[A-Z]+$/.test(w)).length >= 2) warnings.push("Several words in capitals: Amazon allows capitals only for brand names and acronyms");
  if (/([!?.,*~])\1/.test(t)) problems.push("Repeated punctuation (\"!!\", \"??\", \"..\"): Amazon refuses it");
  if ((t.match(/!/g) ?? []).length > 1) problems.push("More than one exclamation mark: Amazon refuses excessive punctuation");
  if (/[*~^#@_|<>{}[\]\\]/.test(t.replace(/#1\b/g, ""))) warnings.push("Unusual symbols in the headline: Amazon may refuse it");
  if (/(https?:|www\.|\.co(m|\.uk)\b|@)/i.test(t)) problems.push("No links, web addresses or emails in the headline");
  if (/(#1|no\.? ?1\b|number one|best[- ]?sell|cheapest|lowest price|guarantee)/i.test(t)) warnings.push("Claims like \"#1\", \"best seller\" or \"cheapest\" need proof Amazon can check: moderation usually refuses them");
  if (/(free shipping|free delivery|sale|% off|discount|deal)/i.test(t)) warnings.push("Prices, discounts and delivery offers in the headline are often refused: Amazon wants them out of SB creative");
  return { problems, warnings };
}

/** An uploaded asset against the logo or video rules (what WS can see: type, size, dimensions, length). */
export function assetProblems(kind: "logo" | "video", a: { mime: string; bytes: number; width?: number | null; height?: number | null; seconds?: number | null }): string[] {
  const out: string[] = [];
  if (kind === "logo") {
    if (!(LOGO_RULES.mimes as readonly string[]).includes(a.mime)) out.push("The logo must be a PNG or JPG");
    if (a.bytes > LOGO_RULES.maxBytes) out.push(`The logo is ${(a.bytes / 1024 / 1024).toFixed(1)} MB: at most 1 MB`);
    if (a.width != null && a.height != null && (a.width < LOGO_RULES.minWidth || a.height < LOGO_RULES.minHeight)) out.push(`The logo is ${a.width}×${a.height} px: at least ${LOGO_RULES.minWidth}×${LOGO_RULES.minHeight}`);
    if (a.width == null || a.height == null) out.push("WS couldn't read the logo's size: use a PNG or JPG");
  } else {
    if (!(VIDEO_RULES.mimes as readonly string[]).includes(a.mime)) out.push("The video must be an MP4 or MOV");
    if (a.bytes > VIDEO_RULES.maxBytes) out.push(`The video is ${Math.round(a.bytes / 1024 / 1024)} MB: at most 500 MB`);
    if (a.width != null && a.height != null && !VIDEO_RULES.sizes.some(([w, h]) => w === a.width && h === a.height)) out.push(`The video is ${a.width}×${a.height}: Amazon wants 16:9 at 1280×720, 1920×1080 or 3840×2160`);
    if (a.seconds != null && (a.seconds < VIDEO_RULES.minSeconds || a.seconds > VIDEO_RULES.maxSeconds)) out.push(`The video runs ${Math.round(a.seconds)} s: Amazon wants 6 to 45 seconds`);
  }
  return out;
}

/** Everything about the SB input Amazon would refuse, before anything is sent. */
export function sbInputProblems(i: SbLaunchInput): { problems: string[]; warnings: string[] } {
  const problems: string[] = [], warnings: string[] = [];
  if (!i.name?.trim()) problems.push("Name the campaign");
  if ((i.name ?? "").length > 128) problems.push("The campaign name is over 128 characters");
  if (!i.brandEntityId) problems.push("Choose your brand (from Brand Registry)");
  if (!i.brandName?.trim()) problems.push("Give the brand name shown in the ad");
  if ((i.brandName ?? "").trim().length > BRAND_NAME_MAX) problems.push(`The brand name is over ${BRAND_NAME_MAX} characters`);
  const bad = i.asins.filter((a) => !ASIN.test(a));
  if (bad.length) problems.push(`Not ASINs: ${bad.join(", ")}`);
  if (new Set(i.asins).size !== i.asins.length) problems.push("The same ASIN twice");
  if (i.format === "productCollection") {
    if (i.asins.length !== 3) problems.push(`A product collection ad shows 3 products: ${i.asins.length} given${i.asins.length < 3 ? " (add related products of your brand)" : ""}`);
    const h = headlineProblems(i.headline ?? "");
    problems.push(...h.problems); warnings.push(...h.warnings);
    if (!i.logoAssetId) problems.push("Upload the brand logo (Assets) and choose it");
  } else {
    if (i.asins.length !== 1) problems.push(`A video ad advertises 1 product: ${i.asins.length} given`);
    if (!i.videoAssetId) problems.push("Upload the video (Assets) and choose it");
  }
  if (i.landingPage.type === "PRODUCT_LIST") {
    const lp = i.landingPage.asins;
    if (i.format === "productCollection" && lp.length < 3) problems.push("A product list landing page needs at least 3 ASINs");
    if (lp.length > 100) problems.push("A product list landing page takes at most 100 ASINs");
    if (lp.some((a) => !ASIN.test(a))) problems.push("The landing page has something that isn't an ASIN");
  } else if (!STORE_URL.test(i.landingPage.url.trim())) problems.push("The store page must be your Amazon Store's address (https://www.amazon.co.uk/stores/…)");
  if (!i.keywords.length) problems.push("Add at least one keyword");
  const seen = new Set<string>();
  for (const k of i.keywords) {
    const t = norm(k.text);
    if (!t) { problems.push("An empty keyword"); continue; }
    if (t.split(" ").length > 10) problems.push(`"${k.text}" is over 10 words`);
    if (t.length > 80) problems.push(`"${k.text}" is over 80 characters`);
    const key = `${t}|${k.matchType}`;
    if (seen.has(key)) problems.push(`"${k.text}" (${k.matchType}) twice`);
    seen.add(key);
  }
  if (!(i.budget >= 1)) problems.push("The daily budget must be at least £1");
  return { problems, warnings };
}

export function sdInputProblems(i: SdLaunchInput): { problems: string[]; warnings: string[] } {
  const problems: string[] = [], warnings: string[] = [];
  if (!i.name?.trim()) problems.push("Name the campaign");
  if (!ASIN.test(i.asin)) problems.push("An ASIN is 10 letters and digits");
  if (!i.sku?.trim()) problems.push("The SKU is needed for the product ad");
  if (!i.targets.length && !i.audiences.length) problems.push("Add product targets (ASINs or categories) or a views audience");
  const asins = i.targets.filter((t): t is SdProductTarget => t.type === "asin").map((t) => t.asin);
  if (asins.some((a) => !ASIN.test(a))) problems.push("A product target that isn't an ASIN");
  if (asins.includes(i.asin)) warnings.push("Targeting your own ASIN: SD shows your ad on your own page (usually a waste)");
  if (new Set(asins).size !== asins.length) problems.push("The same ASIN targeted twice");
  if (i.targets.some((t) => t.type === "category" && !/^\d+$/.test(t.categoryId))) problems.push("A category target needs Amazon's category ID (digits)");
  if (i.audiences.some((a) => ![7, 14, 30, 60, 90].includes(a.lookback))) problems.push("The lookback is 7, 14, 30, 60 or 90 days");
  if (!(i.budget >= 1)) problems.push("The daily budget must be at least £1");
  if (!(i.defaultBid > 0)) problems.push("Give the default bid");
  return { problems, warnings };
}

/* ===================== items ===================== */

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export function sbItems(i: SbLaunchInput, paused: boolean): SbSdItem[] {
  const out: SbSdItem[] = [];
  let seq = 0;
  const add = (it: Omit<SbSdItem, "seq">) => out.push({ ...it, seq: seq++ });
  add({
    key: "c1", kind: "sbCampaign", parent: null, label: i.name.trim(), finalState: "enabled", budget: i.budget,
    body: { name: i.name.trim(), state: paused ? "PAUSED" : "ENABLED", budget: i.budget, budgetType: "DAILY", brandEntityId: i.brandEntityId, startDate: i.startDate, costType: "CPC", bidding: { bidOptimization: true } },
  });
  add({ key: "g1", kind: "sbAdGroup", parent: "c1", label: `${i.name.trim()} · ad group`, finalState: "enabled", body: { name: `${i.name.trim()} - ad group`, state: "ENABLED" } });
  const landingPage = i.landingPage.type === "STORE" ? { pageType: "STORE", url: i.landingPage.url.trim() } : { pageType: "PRODUCT_LIST", asins: i.landingPage.asins };
  const creative = i.format === "productCollection"
    ? { brandName: i.brandName.trim(), brandLogoAssetID: i.logoAssetId, headline: (i.headline ?? "").trim(), asins: i.asins }
    : { asins: i.asins, videoAssetIds: [i.videoAssetId] };
  add({
    key: "a1", kind: "sbAd", parent: "g1", label: `${i.format === "video" ? "Video" : "Product collection"} ad`, finalState: "enabled",
    body: { name: `${i.name.trim()} - ${i.format === "video" ? "video" : "collection"}`, state: "ENABLED", ...(i.format === "productCollection" ? { landingPage } : {}), creative, format: i.format },
  });
  i.keywords.forEach((k, n) => add({ key: `k${n + 1}`, kind: "sbKeyword", parent: "g1", label: `${k.text.trim()} (${k.matchType})`, finalState: "enabled", bid: k.bid, body: { keywordText: k.text.trim(), matchType: k.matchType, bid: k.bid } }));
  (i.negatives ?? []).forEach((k, n) => add({ key: `n${n + 1}`, kind: "sbNegativeKeyword", parent: "g1", label: `−${k.text.trim()} (${k.matchType === "negativeExact" ? "exact" : "phrase"})`, finalState: "enabled", body: { keywordText: k.text.trim(), matchType: k.matchType } }));
  return out;
}

export const sdDate = (iso: string) => iso.replace(/-/g, "");
export function sdExpression(t: SdProductTarget | SdCategoryTarget | SdAudience): Record<string, unknown>[] {
  if (t.type === "asin") return [{ type: "asinSameAs", value: t.asin }];
  if (t.type === "category") return [{ type: "asinCategorySameAs", value: t.categoryId }];
  return [{ type: "views", value: [{ type: t.product }, { type: "lookback", value: String(t.lookback) }] }];
}
const targetLabel = (t: SdProductTarget | SdCategoryTarget | SdAudience) =>
  t.type === "asin" ? `ASIN ${t.asin}` : t.type === "category" ? `Category ${t.label ?? t.categoryId}` : `Viewed ${t.product === "exactProduct" ? "this product" : "similar products"}, ${t.lookback} days`;

export function sdItems(i: SdLaunchInput, paused: boolean): SbSdItem[] {
  const out: SbSdItem[] = [];
  let seq = 0;
  const add = (it: Omit<SbSdItem, "seq">) => out.push({ ...it, seq: seq++ });
  const groups: { tag: string; tactic: "T00020" | "T00030"; what: string; list: (SdProductTarget | SdCategoryTarget | SdAudience)[] }[] = [];
  if (i.targets.length) groups.push({ tag: "p", tactic: "T00020", what: "product targeting", list: i.targets });
  if (i.audiences.length) groups.push({ tag: "v", tactic: "T00030", what: "views remarketing", list: i.audiences });
  for (const g of groups) {
    const name = groups.length > 1 ? `${i.name.trim()} - ${g.what}` : i.name.trim();
    add({ key: `c${g.tag}`, kind: "sdCampaign", parent: null, label: name, finalState: "enabled", budget: i.budget, body: { name, tactic: g.tactic, budgetType: "daily", budget: i.budget, startDate: sdDate(i.startDate), costType: "cpc", state: paused ? "paused" : "enabled" } });
    add({ key: `g${g.tag}`, kind: "sdAdGroup", parent: `c${g.tag}`, label: `${name} · ad group`, finalState: "enabled", bid: i.defaultBid, body: { name: `${name} - ad group`, defaultBid: i.defaultBid, bidOptimization: "clicks", state: "enabled" } });
    add({ key: `a${g.tag}`, kind: "sdProductAd", parent: `g${g.tag}`, label: `${i.asin} (${i.sku.trim()})`, finalState: "enabled", body: { sku: i.sku.trim(), state: "enabled" } });
    g.list.forEach((t, n) => add({ key: `t${g.tag}${n + 1}`, kind: "sdTarget", parent: `g${g.tag}`, label: targetLabel(t), finalState: "enabled", bid: t.bid, body: { state: "enabled", bid: t.bid, expressionType: "manual", expression: sdExpression(t) } }));
  }
  return out;
}

export function sbsdItems(i: SbSdLaunchInput, paused: boolean): SbSdItem[] {
  return i.adType === "SB" ? sbItems(i, paused) : sdItems(i, paused);
}

/** The body as sent: the parents' Amazon IDs filled in (SB v4: strings; SD: exact int64). */
export function sbsdBody(it: Pick<SbSdItem, "kind" | "body">, campaignId: string | null, adGroupId: string | null): Record<string, unknown> {
  const b = { ...it.body };
  delete b.format;
  const int = (v: string | null) => (v == null ? undefined : BigInt(v));
  switch (it.kind) {
    case "sbAdGroup": return { ...b, campaignId };
    case "sbAd": return { ...b, adGroupId };
    case "sbKeyword": case "sbNegativeKeyword": return { ...b, campaignId: int(campaignId), adGroupId: int(adGroupId) };
    case "sdAdGroup": return { ...b, campaignId: int(campaignId) };
    case "sdProductAd": return { ...b, campaignId: int(campaignId), adGroupId: int(adGroupId) };
    case "sdTarget": return { ...b, adGroupId: int(adGroupId) };
    default: return b;
  }
}

/** Whether an entity Amazon lists is this item (an earlier send that got no answer). */
export function sbsdMatches(it: Pick<SbSdItem, "kind" | "body">, x: Record<string, unknown>): boolean {
  const b = it.body;
  switch (it.kind) {
    case "sbCampaign": case "sdCampaign": case "sbAdGroup": case "sdAdGroup": case "sbAd":
      return norm(String(x.name ?? "")) === norm(String(b.name));
    case "sdProductAd": return String(x.sku ?? "") === String(b.sku);
    case "sbKeyword": case "sbNegativeKeyword":
      return norm(String(x.keywordText ?? "")) === norm(String(b.keywordText)) && String(x.matchType ?? "").toLowerCase() === String(b.matchType).toLowerCase();
    case "sdTarget": return JSON.stringify(x.expression ?? null) === JSON.stringify(b.expression);
  }
}

/* ===================== checks ===================== */

export interface SbSdCheck {
  counts: Partial<Record<SbSdItemKind, number>>;
  totalBudget: number;
  budgetNow: number;
  bids: { key: string; label: string; what: string; bid: number; ok: boolean }[];
  problems: string[];
  needs: "noCap"[];
  warnings: string[];
}

const gbp = (n: number) => `£${n.toFixed(2)}`;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** The input's own problems, every bid against the floor and ceiling, the budget against the product's cap (or the no-cap tick). */
export function checkSbSd(input: SbSdLaunchInput, items: SbSdItem[], limits: LaunchLimits, budgetNow: number, opts: { today: string; noCap?: boolean; duplicates?: string[] }): SbSdCheck {
  const own = input.adType === "SB" ? sbInputProblems(input) : sdInputProblems(input);
  const problems = [...own.problems], warnings = [...own.warnings], needs: "noCap"[] = [];
  const counts: Partial<Record<SbSdItemKind, number>> = {};
  for (const it of items) counts[it.kind] = (counts[it.kind] ?? 0) + 1;
  const totalBudget = r2(items.reduce((a, it) => a + (it.budget ?? 0), 0));
  const bids = items.filter((it) => it.bid != null).map((it) => ({ key: it.key, label: it.label, what: SBSD_KIND[it.kind].noun, bid: it.bid!, ok: it.bid! >= limits.floor - 1e-9 && it.bid! <= limits.ceiling + 1e-9 }));
  const out = bids.filter((b) => !b.ok);
  if (out.length) problems.push(`${out.length} bid${out.length === 1 ? " is" : "s are"} outside this product's ${gbp(limits.floor)}–${gbp(limits.ceiling)} floor and ceiling (${[...new Set(out.map((b) => gbp(b.bid)))].join(", ")})`);
  if (limits.budgetCap != null) {
    if (budgetNow + totalBudget > limits.budgetCap + 1e-9) problems.push(`Budget cap: with this launch the product's campaigns would total ${gbp(r2(budgetNow + totalBudget))} a day (${gbp(budgetNow)} now + ${gbp(totalBudget)}), over its ${gbp(limits.budgetCap)} cap`);
  } else if (!opts.noCap) needs.push("noCap");
  if (input.startDate < opts.today) problems.push(`The start date ${input.startDate} is in the past`);
  if (opts.duplicates?.length) warnings.push(`Already running with the same name: ${opts.duplicates.map((n) => `"${n}"`).join(", ")}`);
  if (input.adType === "SB") warnings.push(MODERATION_NOTE);
  return { counts, totalBudget, budgetNow: r2(budgetNow), bids, problems: [...new Set(problems)], needs, warnings: [...new Set(warnings)] };
}

/* ===================== moderation ===================== */

export type ModerationState = "pending" | "approved" | "rejected" | "live" | "unknown";
export interface Moderation { state: ModerationState; status: string; eta: string | null; violations: string[] }

/** Amazon's moderation answer, or an ad's creativeStatus, as one state. */
export function readModeration(adStatus: unknown, result?: Record<string, unknown> | null): Moderation {
  const status = String(result?.moderationStatus ?? adStatus ?? "").toUpperCase();
  const state: ModerationState = /REJECT/.test(status) ? "rejected" : /PUBLISHED|LIVE/.test(status) ? "live" : /APPROVED/.test(status) ? "approved" : /PENDING|SUBMITTED|IN_PROGRESS|MODERATION/.test(status) ? "pending" : "unknown";
  const violations: string[] = [];
  for (const v of (result?.policyViolations ?? []) as Record<string, unknown>[]) {
    const where = (v.violatingTextContents ?? v.violatingImageContents ?? v.violatingVideoContents ?? []) as Record<string, unknown>[];
    const text = where.map((w) => String((w as { moderatedComponent?: string }).moderatedComponent ?? "")).filter(Boolean).join(", ");
    violations.push(`${String(v.policyDescription ?? v.name ?? "Policy")}${text ? ` (${text})` : ""}`);
  }
  return { state, status: status || "UNKNOWN", eta: (result?.etaForModeration as string | undefined) ?? null, violations };
}
