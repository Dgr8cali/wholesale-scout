import "server-only";
/**
 * Listing optimiser (Step 7.4). Content: read with the listing guard each day (getListingsItem with
 * attributes, issues and summaries; getCatalogItem; A+ publish records) and stored in listing_content;
 * Amazon's limits per product type from Product Type Definitions (listing_ptd, re-read weekly). The
 * audit runs on that, the search terms (ads + Brand Analytics, 90 days) and the brand lists.
 *
 * Changes go to Amazon only from "Send to Amazon": your own brand only, the Apply kill switch on, a
 * VALIDATION_PREVIEW first, then the real patchListingsItem. The previous values are kept for Undo;
 * each field is logged in the change log. Never automatic, never part of Auto-apply or a rule, not in
 * the MCP server (it gets the audit and a draft only).
 */
import { ukDate } from "../adsapi/reports";
import {
  applyOf, auditListing, relevantTerms, termKey, backendLimit, buildPatch, brandKey, highlightsLimit, sendProblems, titleLimit, fieldChanges, fieldValues, listingScope, parseListingContent, parsePtdLimits, parseSalesTraffic, sqpShare, termStats, topFixes, undoOf, withText,
  type Audit, type AuditCheck, type DismissedTerm, type FieldChange, type ListingContent, type ListingText, type PtdLimits, type RawCatalogItem, type RawListingItem, type TermStat, type TrafficWindow,
} from "../listing/optimiser";
import { bytes } from "../pl/listing";
import { AMAZON_BRANDS } from "../pl/amazon-brands";
import { getSpApi, SpApiError, type SpApiClient } from "../spapi/client";
import { askModel } from "./adsAi";
import { applySettings } from "./adsApply";
import { businessSettings } from "./business";
import { db, must, selectAll } from "./db";
import { watchSettings } from "./listingWatch";
import { brandTerms } from "./plNiches";

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString();
/** Search terms read for coverage (days). */
export const TERM_DAYS = 90;
/** Product type definitions are re-read after this many days. */
export const PTD_MAX_AGE_DAYS = 7;
/** A validation preview older than this must be run again before submitting (minutes). */
export const PREVIEW_VALID_MIN = 30;
/** Before/after windows for a change's results (days), and Amazon's lag before the after-report is asked for. */
export const RESULT_DAYS = 14;
const REPORT_LAG_DAYS = 2;
const SALES_TRAFFIC = "GET_SALES_AND_TRAFFIC_REPORT";

/* ===================== content and limits ===================== */

type ContentRow = {
  asin: string; sku: string | null; product_type: string | null; title: string | null; bullets: string[]; description: string | null; backend: string | null; brand: string | null;
  images: ListingContent["images"]; main_image_px: number | null; highlights?: string | null; aplus: boolean | null; browse_node: string | null; issues: ListingContent["issues"]; language_tag: string | null;
  fetched_at: string; score: number | null; audit: Audit | null; audited_at: string | null;
};
const toContent = (r: ContentRow): ListingContent => ({
  asin: r.asin, sku: r.sku, productType: r.product_type, title: r.title, bullets: r.bullets ?? [], description: r.description, backend: r.backend, brand: r.brand, highlights: r.highlights ?? null,
  images: r.images ?? [], mainImagePx: r.main_image_px, aplus: r.aplus, browseNode: r.browse_node, issues: r.issues ?? [], languageTag: r.language_tag,
});

export async function storedContent(asin: string): Promise<(ListingContent & { fetchedAt: string }) | null> {
  const r = await db().from("listing_content").select("*").eq("asin", asin).maybeSingle();
  if (r.error || !r.data) return null;
  return { ...toContent(r.data as ContentRow), fetchedAt: (r.data as ContentRow).fetched_at };
}

export async function ptdLimits(productType: string | null): Promise<(PtdLimits & { fetchedAt: string }) | null> {
  if (!productType) return null;
  const r = await db().from("listing_ptd").select("limits, fetched_at").eq("product_type", productType).maybeSingle();
  const row = r.error ? null : (r.data as { limits: PtdLimits; fetched_at: string } | null);
  return row ? { ...row.limits, fetchedAt: row.fetched_at } : null;
}

/**
 * Read the product type's schema from Amazon when it's missing or a week old, or stored before Step 7.6 (no
 * highlightsAttr key: Item Highlights weren't read then); store only the limits.
 */
export async function ensurePtd(sp: SpApiClient, productType: string, now = new Date()): Promise<PtdLimits | null> {
  const cur = await ptdLimits(productType);
  if (cur && "highlightsAttr" in cur && now.getTime() - Date.parse(cur.fetchedAt) < PTD_MAX_AGE_DAYS * DAY) return cur;
  const { schema, version } = await sp.productTypeSchema(productType);
  const limits = parsePtdLimits(productType, schema);
  must(await db().from("listing_ptd").upsert({ product_type: productType, limits, version, fetched_at: iso(now) }, { onConflict: "product_type" }), "product type limits");
  return limits;
}

/** Store what the guard (or Refresh) read, the product type's limits and the audit. */
export async function storeListingContent(sp: SpApiClient, asin: string, sku: string | null, listing: unknown, catalog: unknown, now = new Date()) {
  const aplus = await sp.aplusPublished(asin).catch(() => null);
  const c = parseListingContent({ asin, sku, listing: listing as RawListingItem | null, catalog: catalog as RawCatalogItem | null, marketplaceId: sp.config.marketplaceId, aplus });
  must(await db().from("listing_content").upsert({
    asin, sku, product_type: c.productType, title: c.title, bullets: c.bullets, description: c.description, backend: c.backend, brand: c.brand, highlights: c.highlights ?? null,
    images: c.images, main_image_px: c.mainImagePx, aplus: c.aplus, browse_node: c.browseNode, issues: c.issues, language_tag: c.languageTag, fetched_at: iso(now),
  }, { onConflict: "asin" }), "listing content");
  if (c.productType) await ensurePtd(sp, c.productType, now).catch(() => null);
  await reraiseResolved(asin, c.issues.map((i) => i.code), now);
  await auditAndStore(asin, now);
  return c;
}

/* ===================== "Resolved – stale" ===================== */

type Resolution = { asin: string; code: string; resolved_at: string; note: string | null };

/** The issue codes marked resolved – stale for a listing. */
async function resolutions(asin: string): Promise<{ code: string; resolvedAt: string }[]> {
  const r = await db().from("listing_issue_resolutions").select("code, resolved_at").eq("asin", asin);
  return r.error ? [] : ((r.data ?? []) as Resolution[]).map((x) => ({ code: x.code, resolvedAt: x.resolved_at }));
}

/**
 * Mark an Amazon listing issue "Resolved – stale" (it came from an old rejected submission and every live image is
 * fine): it stops lowering the score and leaves Today. A refresh after this that still finds it brings it back.
 */
export async function resolveIssue(asin: string, code: string, note: string | null = null, now = new Date()) {
  const content = await storedContent(asin);
  if (!content) throw new Error("No listing content yet: refresh from Amazon first");
  if (!content.issues.some((i) => i.code === code)) throw new Error(`Amazon doesn't report issue ${code} on this listing now`);
  must(await db().from("listing_issue_resolutions").upsert({ asin, code, resolved_at: iso(now), note: note?.slice(0, 500) ?? null }, { onConflict: "asin,code" }), "resolve issue");
  return listingOptimiser(asin, now);
}

/** Converting terms marked "Not relevant to this product" (Step 7.5). */
export async function dismissedTerms(asin: string): Promise<DismissedTerm[]> {
  const r = await db().from("listing_term_dismissals").select("term, reason, dismissed_at").eq("asin", asin);
  return r.error ? [] : ((r.data ?? []) as { term: string; reason: string; dismissed_at: string }[])
    .map((x) => ({ term: x.term, reason: x.reason, dismissedAt: x.dismissed_at })).sort((a, b) => a.term.localeCompare(b.term));
}

/**
 * Mark a converting term "Not relevant to this product" with a reason ("pill dispenser 14 day" on a 7-day box): it leaves
 * keyword coverage, the main keyword and Scout's drafts until restored. WS only; nothing goes to Amazon.
 */
export async function dismissTerm(asin: string, term: string, reason: string, now = new Date()) {
  const t = termKey(term), why = reason.replace(/\s+/g, " ").trim();
  if (!t || t.length > 200) throw new Error("Which term? (up to 200 characters)");
  if (!why) throw new Error("Say why it isn't relevant (e.g. \"14-day organiser; this box is 7-day\")");
  must(await db().from("listing_term_dismissals").upsert({ asin, term: t, reason: why.slice(0, 300), dismissed_at: iso(now) }, { onConflict: "asin,term" }), "dismiss term");
  return listingOptimiser(asin, now);
}

/** Bring a dismissed term back into coverage and drafts. */
export async function restoreTerm(asin: string, term: string) {
  must(await db().from("listing_term_dismissals").delete().eq("asin", asin).eq("term", termKey(term)), "restore term");
  return listingOptimiser(asin);
}

/** Undo "Resolved – stale": the issue counts again. */
export async function unresolveIssue(asin: string, code: string) {
  must(await db().from("listing_issue_resolutions").delete().eq("asin", asin).eq("code", code), "unresolve issue");
  return listingOptimiser(asin);
}

/** On a refresh (a read from Amazon after the mark): a resolved issue Amazon still reports comes back. */
export async function reraiseResolved(asin: string, codesNow: string[], now = new Date()) {
  const marked = await resolutions(asin);
  const back = marked.filter((m) => codesNow.includes(m.code) && Date.parse(m.resolvedAt) < now.getTime());
  for (const m of back) {
    await db().from("listing_issue_resolutions").delete().eq("asin", asin).eq("code", m.code);
    console.log(`[listing] ${asin}: issue ${m.code} is still reported by Amazon after a refresh: re-raised`);
  }
  return back.map((m) => m.code);
}

/** Read one listing from Amazon now (read-only) and audit it. */
export async function refreshListing(asin: string, opts: { sp?: SpApiClient | null; now?: Date } = {}) {
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp?.config.sellerId) throw new Error(!sp ? "SP-API isn't set up" : "SPAPI_SELLER_ID isn't set");
  const { skusByAsin } = await import("./listingGuard");
  const sku = (await skusByAsin()).get(asin) ?? null;
  const [listing, catalog] = await Promise.all([sku ? sp.listingsItem(sku) : Promise.resolve(null), sp.catalogItem(asin)]);
  await storeListingContent(sp, asin, sku, listing, catalog, opts.now ?? new Date());
  return listingOptimiser(asin, opts.now);
}

/** Refresh every listing the optimiser edits (your own brand): one request from the page or a script. */
export async function refreshOwnListings(opts: { sp?: SpApiClient | null; now?: Date } = {}) {
  const { guardAsins } = await import("./listingGuard");
  const asins = await guardAsins(opts.now);
  const types = await watchSettings(asins);
  const out: { asin: string; score: number | null; editable: boolean; error?: string }[] = [];
  for (const asin of asins) {
    if (types.get(asin)?.type !== "own_brand") continue;
    try {
      const r = await refreshListing(asin, opts);
      out.push({ asin, score: r.audit?.score ?? null, editable: r.scope.editable });
    } catch (e) {
      out.push({ asin, score: null, editable: false, error: (e as Error).message.slice(0, 200) });
    }
  }
  return out;
}

/* ===================== search terms and brands ===================== */

const day = (v: unknown) => String(v).slice(0, 10);

/** The product's search terms over the last 90 days: its campaigns' ad search terms and Brand Analytics SQP. */
export async function listingTerms(asin: string, now = new Date()): Promise<TermStat[]> {
  const today = ukDate(now);
  const since = new Date(now.getTime() - (TERM_DAYS + 2) * DAY).toISOString().slice(0, 10);
  const camps = await selectAll<{ id: string; asin: string | null; asins: string[] | null; archived: boolean | null }>("ads_campaigns", "id, asin, asins, archived", ["id"]).catch(() => []);
  const ids = camps.filter((c) => !c.archived && (c.asin === asin || (!c.asin && (c.asins ?? []).includes(asin)))).map((c) => c.id);
  const [ads, sqp] = await Promise.all([
    ids.length ? selectAll<Record<string, unknown>>("ads_search_terms", "term, date_from, date_to, impressions, clicks, orders, source, campaign", ["id"], (q) => q.in("campaign", ids).gte("date_to", since)).catch(() => []) : Promise.resolve([]),
    selectAll<{ query: string; week_start: string; impressions_asin: number | null; clicks_asin: number | null; purchases_asin: number | null }>("kw_sqp_weekly", "query, week_start, impressions_asin, clicks_asin, purchases_asin", ["week_start", "query"], (q) => q.eq("asin", asin).gte("week_start", since)).catch(() => []),
  ]);
  return termStats({
    ads: ads.map((t) => ({ term: String(t.term), dateFrom: day(t.date_from), dateTo: day(t.date_to), impressions: t.impressions == null ? null : Number(t.impressions), clicks: Number(t.clicks), orders: Number(t.orders), source: t.source === "api" ? "api" : "import" })),
    sqp: sqp.map((s) => ({ ...s, week_start: day(s.week_start) })), today, days: TERM_DAYS,
  });
}

/** Brands to keep out of the backend: yours (My brands and this listing's), and others' (Private label's big-brand list, Amazon's own, other listings' brands). */
export async function brandLists(asin: string, ownBrand: string | null) {
  const [biz, big, others] = await Promise.all([
    businessSettings(), brandTerms().catch(() => [] as string[]),
    selectAll<{ asin: string; brand: string | null }>("listing_content", "asin, brand", ["asin"]).catch(() => []),
  ]);
  const own = [...new Set([...biz.myBrands, ...(ownBrand ? [ownBrand] : [])].filter(Boolean))];
  const mine = new Set(own.map(brandKey));
  const competitors = [...new Set([...big, ...AMAZON_BRANDS, ...others.filter((o) => o.asin !== asin).map((o) => o.brand ?? "")].filter((b) => b && !mine.has(brandKey(b))))];
  return { own, competitors, myBrands: biz.myBrands };
}

/* ===================== the audit ===================== */

export interface ListingOptimiserView {
  asin: string; content: (ListingContent & { fetchedAt: string }) | null; limits: (PtdLimits & { fetchedAt: string }) | null;
  audit: Audit | null; topFixes: AuditCheck[]; terms: TermStat[]; dismissed: DismissedTerm[];
  scope: { editable: boolean; why: string; type: "own_brand" | "wholesale" };
  brands: { own: string[]; competitors: string[] };
  draft: (ListingText & { source: string; updatedAt: string; model: string | null; costGbp: number | null; outOfDate: string | null }) | null;
  /** Issue codes marked "Resolved – stale". */
  resolved: { code: string; resolvedAt: string }[];
  changes: ListingChangeView[];
  applyEnabled: boolean;
}

/** The audit on what's stored (no Amazon call); the score is kept for All products and Today. */
export async function auditAndStore(asin: string, now = new Date()) {
  const content = await storedContent(asin);
  if (!content) return null;
  const [limits, allTerms, brands, resolved, dismissed] = await Promise.all([ptdLimits(content.productType), listingTerms(asin, now), brandLists(asin, content.brand), resolutions(asin), dismissedTerms(asin)]);
  const audit = auditListing({ content, limits, terms: allTerms, brands, resolved, dismissed });
  must(await db().from("listing_content").update({ score: audit.score, audit, audited_at: iso(now) }).eq("asin", asin), "listing audit");
  // The terms left after "Not relevant": what the terms table shows and what Scout's drafts work from.
  return { content, limits, terms: relevantTerms(allTerms, dismissed), brands, audit, dismissed, resolved };
}

async function scopeOf(asin: string, brand: string | null) {
  const [types, biz] = await Promise.all([watchSettings([asin]), businessSettings()]);
  const type = types.get(asin)?.type ?? "wholesale";
  return { ...listingScope({ type, brand, myBrands: biz.myBrands }), type };
}

export async function listingOptimiser(asin: string, now = new Date()): Promise<ListingOptimiserView> {
  const a = await auditAndStore(asin, now);
  const [scope, draftRow, changes, apply] = await Promise.all([
    scopeOf(asin, a?.content.brand ?? null),
    db().from("listing_drafts").select("*").eq("asin", asin).maybeSingle(),
    listingChanges(asin, now),
    applySettings().catch(() => ({ enabled: false })),
  ]);
  const dr = draftRow.error ? null : (draftRow.data as { title: string; highlights: string | null; bullets: string[]; backend: string; source: string; updated_at: string; model: string | null; cost_gbp: number | null } | null);
  return {
    asin, content: a?.content ?? null, limits: a?.limits ?? null, audit: a?.audit ?? null, topFixes: a ? topFixes(a.audit) : [], terms: (a?.terms ?? []).slice(0, 50), dismissed: a?.dismissed ?? [],
    scope, brands: { own: a?.brands.own ?? [], competitors: a?.brands.competitors ?? [] },
    draft: dr ? { title: dr.title, highlights: dr.highlights ?? "", bullets: dr.bullets ?? [], backend: dr.backend, source: dr.source, updatedAt: dr.updated_at, model: dr.model, costGbp: dr.cost_gbp == null ? null : Number(dr.cost_gbp), outOfDate: draftOutOfDate(dr, a?.limits ?? null) } : null,
    resolved: await resolutions(asin),
    changes, applyEnabled: apply.enabled,
  };
}

/** Stored scores for All products and Today (no Amazon call, no re-audit). */
export async function listingScores(): Promise<Map<string, { score: number | null; errors: number; title: string | null; audit: Audit | null; brand: string | null }>> {
  const [rows, res] = await Promise.all([
    selectAll<{ asin: string; score: number | null; issues: ListingContent["issues"]; title: string | null; audit: Audit | null; brand: string | null }>("listing_content", "asin, score, issues, title, audit, brand", ["asin"]).catch(() => []),
    selectAll<Resolution>("listing_issue_resolutions", "asin, code, resolved_at, note", ["asin", "code"]).catch(() => [] as Resolution[]),
  ]);
  const resolved = new Set(res.map((r) => `${r.asin}|${r.code}`));
  return new Map(rows.map((r) => [r.asin, { score: r.score, errors: (r.issues ?? []).filter((i) => i.severity !== "INFO" && !resolved.has(`${r.asin}|${i.code}`)).length, title: r.title, audit: r.audit, brand: r.brand }]));
}

/* ===================== drafts ===================== */

const DRAFT_TOOL = {
  name: "listing_draft",
  description: "A new title, bullets and backend search terms for the listing.",
  input_schema: {
    type: "object" as const,
    properties: {
      title: { type: "string", description: "The new title: brand first, then the main keyword; 75 characters or fewer." },
      highlights: { type: "string", description: "Item Highlights: feature or benefit phrases (not a full sentence) that don't repeat the title; 125 characters or fewer. Empty when the product type has none." },
      bullets: { type: "array", items: { type: "string" }, description: "The bullets, each opening with a benefit." },
      backend: { type: "string", description: "Backend search terms: space-separated words not in the title, no brands, no ASINs, no punctuation." },
      notes: { type: "array", items: { type: "string" }, description: "What changed and why, one line each." },
    },
  },
};
const DRAFT_SYSTEM = "You write Amazon UK listing copy for a small seller's own brand. British English. Plain, specific, no hype. You never invent facts: every claim comes from the listing's current title, bullets or description. You keep the brand name exactly as given.";

/** Trim to a limit at a word boundary. */
const fit = (s: string, max: number | null) => {
  const t = s.replace(/\s+/g, " ").trim();
  if (max == null || t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return (cut.lastIndexOf(" ") > max * 0.6 ? cut.slice(0, cut.lastIndexOf(" ")) : t.slice(0, max)).replace(/[,;:\s-]+$/, "");
};

/** Cut to a limit at a word boundary (for a title). */
export const fitTitle = (s: string, max: number) => fit(s, max);

/** The backend made safe: no title words, brands, ASINs or repeats, within Amazon's byte limit. */
export function cleanBackend(backend: string, title: string, brands: string[], limit: number | null): string {
  const tw = new Set(title.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").split(" ").filter(Boolean));
  const bw = new Set(brands.flatMap((b) => b.toLowerCase().split(/[^\p{L}\p{N}']+/u)).filter((w) => w.length > 1));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of backend.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").split(" ").filter(Boolean)) {
    if (tw.has(w) || bw.has(w) || seen.has(w) || /^b0[a-z0-9]{8}$/i.test(w)) continue;
    const next = [...out, w].join(" ");
    if (limit != null && bytes(next) > limit) break;
    seen.add(w); out.push(w);
  }
  return out.join(" ");
}

/** Make a draft fit Amazon's limits and the rules no model should be trusted with (brand first, the backend's words). */
export function tidyDraft(d: ListingText, x: { brand: string | null; limits: PtdLimits | null; brands: string[] }): ListingText {
  let title = d.title.replace(/\s+/g, " ").trim();
  if (x.brand && !title.toLowerCase().startsWith(x.brand.toLowerCase())) title = `${x.brand} ${title}`;
  // Amazon's 75 characters (or the schema's, if smaller); Item Highlights only where the product type has them.
  title = fit(title, titleLimit(x.limits));
  const want = x.limits?.bulletCount ?? null;
  const bullets = d.bullets.map((b) => fit(b, x.limits?.bulletMax ?? null)).filter(Boolean).slice(0, want ?? undefined);
  const highlights = x.limits?.highlightsAttr ? fit(d.highlights ?? "", highlightsLimit(x.limits)) : "";
  return { title, bullets, backend: cleanBackend(d.backend, title, x.brands, backendLimit(x.limits)), highlights };
}

const DRAFT_GROUPS = new Set(["title", "bullets", "backend", "keywords"]);

/**
 * "Draft with Scout": a new title, bullets and backend that keep the brand and facts, work the missing
 * converting terms in, and pass the checks (re-run on the draft; one more try with what failed).
 * Saved as the product's draft unless `save` is false (the MCP tool: changes nothing).
 */
export async function draftListing(asin: string, opts: { save?: boolean; force?: boolean; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const a = await auditAndStore(asin, now);
  if (!a) throw new Error("No listing content yet: refresh from Amazon first");
  const { content, limits, terms, brands, audit } = a;
  const missing = audit.coverage.filter((r) => !r.covered).map((r) => ({ term: r.term, purchases: r.purchases, clicks: r.clicks }));
  const context = {
    brand: content.brand, productType: content.productType,
    current: { title: content.title, bullets: content.bullets, description: content.description, backend: content.backend },
    limits: { titleMaxCharacters: titleLimit(limits), itemHighlights: limits?.highlightsAttr ? { maxCharacters: highlightsLimit(limits) } : null, bulletMaxCharacters: limits?.bulletMax ?? null, bullets: limits?.bulletCount ?? null, backendMaxBytes: backendLimit(limits) },
    currentHighlights: content.highlights ?? null,
    mainKeyword: audit.mainKeyword, missingConvertingTerms: missing, topTerms: terms.filter((t) => t.purchases > 0).slice(0, 15).map((t) => ({ term: t.term, purchases: t.purchases })),
    failingChecks: audit.checks.filter((c) => c.state === "fail" && DRAFT_GROUPS.has(c.group)).map((c) => ({ check: c.label, detail: c.detail })),
    brandsNotAllowedInBackend: [...brands.own, ...brands.competitors].slice(0, 200),
  };
  const instruction = (extra = "") => [
    `Rewrite this Amazon listing's title, bullets and backend search terms (product type ${content.productType ?? "unknown"}).`,
    `Title: at most ${titleLimit(limits)} characters including spaces (Amazon's rule; longer titles may be rewritten or suppressed). Starts with the brand "${content.brand ?? ""}", then the main keyword${audit.mainKeyword ? ` ("${audit.mainKeyword}")` : ""}, then what it is; no promotional words (best, free, sale, guaranteed…) and none of ! $ ? _ { } ^ ¬ ¦ ~ # < > *.`,
    limits?.highlightsAttr
      ? `Item Highlights: the key details that no longer fit the title (features, size, count, who it's for) as short phrases, not a sentence, at most ${highlightsLimit(limits)} characters, repeating no title word.`
      : "Item Highlights: leave empty (this product type has none); put the key details that no longer fit the title into the bullets.",
    `Bullets: ${limits?.bulletCount ? Math.min(5, limits.bulletCount) : 5}, each opening with the benefit in a few capitalised words and a colon, then the fact that proves it; each within the bullet limit.`,
    `Backend: words buyers search that aren't in the title (synonyms, other spellings, uses), space-separated, no brands, no ASINs, no repeats, at most ${backendLimit(limits)} bytes (Amazon's hard limit), most important first.`,
    "Work the missing converting terms in where they read naturally (title or bullets first, otherwise the backend). Keep every fact from the current listing and add none.",
    extra,
  ].filter(Boolean).join("\n");
  let run = await askModel<{ title: string; highlights?: string; bullets: string[]; backend: string; notes: string[] }>({
    feature: "listing_draft", subject: asin, context, instruction: instruction(), system: DRAFT_SYSTEM, tool: DRAFT_TOOL, force: opts.force, maxTokens: 3000, lean: true, job: "listing",
  });
  const brandsAll = [...brands.own, ...brands.competitors];
  let draft = tidyDraft({ title: run.result.title ?? "", highlights: run.result.highlights ?? "", bullets: run.result.bullets ?? [], backend: run.result.backend ?? "" }, { brand: content.brand, limits, brands: brandsAll });
  let check = auditListing({ content: withText(content, draft), limits, terms, brands, resolved: a.resolved });
  let cost = run.costGbp;
  const fails = (c: Audit) => c.checks.filter((k) => k.state === "fail" && DRAFT_GROUPS.has(k.group) && k.id !== "keywords_coverage");
  if (fails(check).length) {
    run = await askModel({
      feature: "listing_draft", subject: asin, context: { ...context, previousDraft: draft }, system: DRAFT_SYSTEM, tool: DRAFT_TOOL, force: true, maxTokens: 3000, lean: true, job: "listing",
      instruction: instruction(`Your previous draft (previousDraft) failed these checks; fix them: ${fails(check).map((k) => `${k.label}: ${k.detail}`).join(" | ")}`),
    });
    cost += run.costGbp;
    draft = tidyDraft({ title: run.result.title ?? "", highlights: run.result.highlights ?? "", bullets: run.result.bullets ?? [], backend: run.result.backend ?? "" }, { brand: content.brand, limits, brands: brandsAll });
    check = auditListing({ content: withText(content, draft), limits, terms, brands, resolved: a.resolved });
  }
  if (opts.save !== false) await saveDraft(asin, draft, { source: "scout", model: run.model, costGbp: cost });
  const current = textOf(content);
  return { asin, draft, notes: run.result.notes ?? [], audit: check, before: audit.score, changes: fieldChanges(current, draft), model: run.model, costGbp: Math.round(cost * 10000) / 10000 };
}

export async function saveDraft(asin: string, d: ListingText, meta: { source: "scout" | "edited"; model?: string | null; costGbp?: number | null } = { source: "edited" }) {
  const row = { asin, title: d.title.trim(), highlights: (d.highlights ?? "").trim() || null, bullets: d.bullets.map((b) => b.trim()).filter(Boolean), backend: d.backend.trim(), source: meta.source, updated_at: iso(new Date()), ...(meta.model !== undefined ? { model: meta.model, cost_gbp: meta.costGbp ?? null } : {}) };
  must(await db().from("listing_drafts").upsert(row, { onConflict: "asin" }), "draft");
  return row;
}

/** A listing's current text, as a draft would be compared with it. */
const textOf = (c: ListingContent): ListingText => ({ title: c.title ?? "", bullets: c.bullets, backend: c.backend ?? "", highlights: c.highlights ?? "" });

/** The text a change leaves on Amazon: the current text with the change's new values. */
export function textAfter(current: ListingText, changes: FieldChange[]): ListingText {
  const t = { ...current, bullets: [...current.bullets] };
  for (const ch of changes) {
    if (ch.field === "item_name") t.title = ch.new[0] ?? "";
    else if (ch.field === "bullet_point") t.bullets = [...ch.new];
    else if (ch.field === "generic_keyword") t.backend = ch.new.join(" ");
    else t.highlights = ch.new[0] ?? "";
  }
  return t;
}

/** A saved draft made before the 75-character title rule (or edited past it): it can't be sent until redrafted. */
export const draftOutOfDate = (d: { title: string } | null, limits: PtdLimits | null) => (d && d.title.trim().length > titleLimit(limits) ? "Out of date – title too long" : null);

/** The checks re-run on a draft (the editor calls this as you type, debounced). */
export async function checkDraft(asin: string, d: ListingText, now = new Date()) {
  const content = await storedContent(asin);
  if (!content) throw new Error("No listing content yet");
  // The same inputs as the listing's own audit (resolved issues, terms marked not relevant), so the two scores compare.
  const [limits, terms, brands, resolved, dismissed] = await Promise.all([ptdLimits(content.productType), listingTerms(asin, now), brandLists(asin, content.brand), resolutions(asin), dismissedTerms(asin)]);
  const current = textOf(content);
  return { audit: auditListing({ content: withText(content, d), limits, terms, brands, resolved, dismissed }), changes: fieldChanges(current, d) };
}

/* ===================== Send to Amazon ===================== */

export interface ListingChangeView {
  id: string; asin: string; status: string; source: string; changes: FieldChange[];
  preview: { status: string | null; issues: { code: string; message: string; severity: string }[] } | null;
  submissionId: string | null; amazonStatus: string | null; amazonIssues: { code: string; message: string; severity: string }[];
  error: string | null; undoOf: string | null; undoneBy: string | null;
  createdAt: string; submittedAt: string | null; liveAt: string | null;
  results: { before: TrafficWindow & { sqpShare: number | null } | null; after: TrafficWindow & { sqpShare: number | null } | null; note: string; afterFrom: string; afterTo: string } | null;
}

type ChangeRow = {
  id: string; asin: string; sku: string; product_type: string; changes: FieldChange[]; patch: unknown; status: string; preview: ListingChangeView["preview"]; submission_id: string | null;
  amazon_status: string | null; amazon_issues: ListingChangeView["amazonIssues"] | null; error: string | null; source: string; undo_of: string | null; undone_by: string | null;
  created_at: string; submitted_at: string | null; checked_at: string | null; live_at: string | null;
  results: Partial<Record<"before" | "after", { reportId?: string; status?: string; from: string; to: string; data?: TrafficWindow }>>;
};

const issuesOf = (r: { issues?: { code?: string; message?: string; severity?: string }[] }) => (r.issues ?? []).map((i) => ({ code: String(i.code ?? ""), message: String(i.message ?? ""), severity: String(i.severity ?? "") }));
const plusDay = (d: string, k: number) => new Date(Date.parse(`${d}T12:00:00Z`) + k * DAY).toISOString().slice(0, 10);

/** The 14 days before a change and the 14 after (UK days, the change's own day left out). */
export function resultWindows(submittedAt: string) {
  const d = ukDate(new Date(submittedAt));
  return { before: { from: plusDay(d, -RESULT_DAYS), to: plusDay(d, -1) }, after: { from: plusDay(d, 1), to: plusDay(d, RESULT_DAYS) } };
}

async function listingChanges(asin: string, now = new Date()): Promise<ListingChangeView[]> {
  const r = await db().from("listing_changes").select("*").eq("asin", asin).order("created_at", { ascending: false }).limit(30);
  const rows = (r.error ? [] : r.data ?? []) as ChangeRow[];
  if (!rows.length) return [];
  const sqp = await selectAll<{ week_start: string; impressions_asin: number | null; impressions_total: number | null }>("kw_sqp_weekly", "week_start, impressions_asin, impressions_total", ["week_start", "query"], (q) => q.eq("asin", asin)).catch(() => []);
  const weeks = sqp.map((s) => ({ ...s, week_start: day(s.week_start) }));
  void now;
  return rows.map((c) => {
    const w = c.submitted_at ? resultWindows(c.submitted_at) : null;
    const res = (k: "before" | "after") => {
      const x = c.results?.[k];
      return x?.data ? { ...x.data, sqpShare: sqpShare(weeks, x.from, x.to) } : null;
    };
    return {
      id: c.id, asin: c.asin, status: c.status, source: c.source, changes: c.changes, preview: c.preview, submissionId: c.submission_id, amazonStatus: c.amazon_status,
      amazonIssues: c.amazon_issues ?? [], error: c.error, undoOf: c.undo_of, undoneBy: c.undone_by, createdAt: c.created_at, submittedAt: c.submitted_at, liveAt: c.live_at,
      results: w ? { before: res("before"), after: res("after"), afterFrom: w.after.from, afterTo: w.after.to, note: "Ads, price, stock and Buy Box changes in the same weeks move these too: read them as a guide, not proof." } : null,
    };
  });
}

/** Whether WS may send a change for this listing: your own brand, the Apply kill switch on, a SKU and product type known. */
async function pushGuard(asin: string) {
  const content = await storedContent(asin);
  if (!content) throw new Error("No listing content yet: refresh from Amazon first");
  const scope = await scopeOf(asin, content.brand);
  if (!scope.editable) throw new Error(`WS won't change this listing. ${scope.why}`);
  const apply = await applySettings();
  if (!apply.enabled) throw new Error("The Apply kill switch is off (Rules → Ad settings → Apply): nothing is sent to Amazon");
  if (!content.sku) throw new Error("No SKU of yours for this ASIN");
  if (!content.productType) throw new Error("Amazon's product type isn't known yet: refresh from Amazon");
  return content;
}

/**
 * Step 1 of Send to Amazon: the fields that change, checked by Amazon with VALIDATION_PREVIEW (nothing
 * changes on Amazon). Stored as a "previewed" change; submitPush sends it for real.
 */
export async function previewPush(asin: string, draft: ListingText, opts: { sp?: SpApiClient | null; source?: "manual" | "mcp"; undoOf?: string | null; changes?: FieldChange[] } = {}) {
  const content = await pushGuard(asin);
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp?.config.sellerId) throw new Error(!sp ? "SP-API isn't set up" : "SPAPI_SELLER_ID isn't set");
  const current = textOf(content);
  const changes = opts.changes ?? fieldChanges(current, draft);
  if (!changes.length) throw new Error("The draft changes nothing");
  // WS's own rules first, whatever Amazon's validation preview would say: title ≤ 75, backend ≤ 249 bytes, highlights ≤ 125.
  const limits = await ptdLimits(content.productType);
  const problems = sendProblems(textAfter(current, changes), limits);
  if (problems.length) throw new Error(`Not sent: ${problems.join(" ")}`);
  const patch = buildPatch({ productType: content.productType!, marketplaceId: sp.config.marketplaceId, languageTag: content.languageTag, changes: applyOf(changes) });
  let preview: ListingChangeView["preview"] = null, error: string | null = null;
  try {
    const r = await sp.patchListingsItem(content.sku!, patch, { mode: "VALIDATION_PREVIEW" });
    preview = { status: r.status ?? null, issues: issuesOf(r) };
  } catch (e) {
    error = (e as Error).message.slice(0, 500);
    if (e instanceof SpApiError && e.body) preview = { status: "INVALID", issues: issuesOf(e.body as { issues?: [] }) };
  }
  const ok = preview?.status === "VALID" || (preview?.status === "ACCEPTED" && !preview.issues.some((i) => i.severity === "ERROR"));
  const row = must(await db().from("listing_changes").insert({
    asin, sku: content.sku, product_type: content.productType, changes, patch, status: ok ? "previewed" : "preview_invalid", preview, error,
    source: opts.source ?? "manual", undo_of: opts.undoOf ?? null,
  }).select("*").single(), "listing change") as ChangeRow;
  return { id: row.id, status: row.status, changes, preview, error, patch };
}

/** Step 2: the real patchListingsItem, only after a VALID preview of the same change in the last 30 minutes. */
export async function submitPush(changeId: string, opts: { sp?: SpApiClient | null; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const d = db();
  const c = must(await d.from("listing_changes").select("*").eq("id", changeId).maybeSingle(), "listing change") as ChangeRow | null;
  if (!c) throw new Error("That change wasn't found");
  if (c.status !== "previewed") throw new Error(c.status === "preview_invalid" ? "Amazon's validation preview found problems: fix the draft and check again" : `This change is ${c.status}: preview it again`);
  if (now.getTime() - Date.parse(c.created_at) > PREVIEW_VALID_MIN * 60_000) throw new Error(`The validation preview is over ${PREVIEW_VALID_MIN} minutes old: check with Amazon again`);
  const content = await pushGuard(c.asin);
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp?.config.sellerId) throw new Error(!sp ? "SP-API isn't set up" : "SPAPI_SELLER_ID isn't set");
  // The listing moved since the preview (another edit): don't send stale old values.
  const current = textOf(content);
  const stale = c.changes.some((ch) => JSON.stringify(fieldValues(current, ch.field)) !== JSON.stringify(ch.old));
  if (stale) throw new Error("The listing changed on Amazon since this preview: refresh and draft again");
  const problems = sendProblems(textAfter(current, c.changes), await ptdLimits(content.productType));
  if (problems.length) throw new Error(`Not sent: ${problems.join(" ")}`);
  let status = "error", submissionId: string | null = null, amazonStatus: string | null = null, issues: ListingChangeView["amazonIssues"] = [], error: string | null = null;
  try {
    const r = await sp.patchListingsItem(c.sku, c.patch);
    submissionId = r.submissionId ?? null; amazonStatus = r.status ?? null; issues = issuesOf(r);
    status = amazonStatus === "ACCEPTED" ? "accepted" : amazonStatus === "INVALID" ? "invalid" : "submitted";
  } catch (e) {
    error = (e as Error).message.slice(0, 500);
  }
  must(await d.from("listing_changes").update({ status, submission_id: submissionId, amazon_status: amazonStatus, amazon_issues: issues, error, submitted_at: iso(now), checked_at: iso(now) }).eq("id", c.id), "listing change");
  if (c.undo_of && (status === "accepted" || status === "submitted")) must(await d.from("listing_changes").update({ undone_by: c.id }).eq("id", c.undo_of), "undone");
  // The change log, one row per field (History tab).
  const logRows = c.changes.map((ch) => ({
    applied_at: iso(now), product_asin: c.asin, rule: c.undo_of ? "listing_undo" : "listing", entity_type: "listing", entity_id: c.sku, field: ch.field,
    old_value: ch.old.join(" | ").slice(0, 2000), new_value: ch.new.join(" | ").slice(0, 2000), api_status: status === "accepted" || status === "submitted" ? "applied" : "error",
    api_error: error ?? (issues.length ? issues.map((i) => `${i.code}: ${i.message}`).join("; ").slice(0, 500) : null), source: c.source, change: { listingChangeId: c.id, submissionId, amazonStatus },
  }));
  if (logRows.length) await d.from("ads_change_log").insert(logRows);
  return { id: c.id, status, submissionId, amazonStatus, issues, error };
}

/** Undo: a new change back to the old values, previewed like any other (submitPush sends it). */
export async function undoPush(changeId: string, opts: { sp?: SpApiClient | null } = {}) {
  const c = must(await db().from("listing_changes").select("*").eq("id", changeId).maybeSingle(), "listing change") as ChangeRow | null;
  if (!c) throw new Error("That change wasn't found");
  if (!["accepted", "submitted", "live"].includes(c.status)) throw new Error("Only a change Amazon accepted can be undone");
  if (c.undone_by) throw new Error("Already undone");
  const back: FieldChange[] = c.changes.map((ch) => ({ ...ch, old: ch.new, new: ch.old }));
  const target = { title: "", bullets: [] as string[], backend: "" };
  for (const u of undoOf(c.changes)) {
    if (u.field === "item_name") target.title = u.values[0] ?? "";
    if (u.field === "bullet_point") target.bullets = u.values;
    if (u.field === "generic_keyword") target.backend = u.values[0] ?? "";
  }
  return previewPush(c.asin, target, { sp: opts.sp, undoOf: c.id, changes: back });
}

export async function cancelPush(changeId: string) {
  must(await db().from("listing_changes").update({ status: "cancelled" }).eq("id", changeId).in("status", ["previewed", "preview_invalid"]), "cancel");
  return { id: changeId };
}

/** Amazon's processing: re-read the listing; the new values showing = live, an issue on the fields = invalid. */
export async function checkPushStatus(changeId: string, opts: { sp?: SpApiClient | null; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const d = db();
  const c = must(await d.from("listing_changes").select("*").eq("id", changeId).maybeSingle(), "listing change") as ChangeRow | null;
  if (!c) throw new Error("That change wasn't found");
  if (!["accepted", "submitted"].includes(c.status)) return { id: c.id, status: c.status };
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp?.config.sellerId) throw new Error("SP-API isn't set up");
  const raw = await sp.listingsItem(c.sku);
  const content = parseListingContent({ asin: c.asin, sku: c.sku, listing: raw as RawListingItem | null, catalog: null, marketplaceId: sp.config.marketplaceId });
  const now_: ListingText = { title: content.title ?? "", bullets: content.bullets, backend: content.backend ?? "" };
  const live = c.changes.every((ch) => JSON.stringify(fieldValues(now_, ch.field)) === JSON.stringify(ch.new));
  const fieldIssues = content.issues.filter((i) => i.severity === "ERROR" && i.attributes.some((a) => c.changes.some((ch) => ch.field === a)));
  const status = fieldIssues.length ? "invalid" : live ? "live" : c.status;
  // What Amazon holds now is the listing's text (so an Undo compares against it).
  if (raw) must(await d.from("listing_content").update({ title: content.title, bullets: content.bullets, backend: content.backend, issues: content.issues, fetched_at: iso(now) }).eq("asin", c.asin), "listing content");
  must(await d.from("listing_changes").update({ status, checked_at: iso(now), ...(status === "live" ? { live_at: iso(now) } : {}), ...(fieldIssues.length ? { amazon_issues: fieldIssues.map((i) => ({ code: i.code, message: i.message, severity: i.severity })) } : {}) }).eq("id", c.id), "listing change");
  return { id: c.id, status };
}

/* ===================== the watchdog: status and results ===================== */

/** Each tick: check submitted changes (until live or invalid), then ask for and read the before/after Sales and Traffic reports. */
export async function advanceListingOptimiser(opts: { sp?: SpApiClient | null; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp?.config.sellerId) return { state: "not configured" as const };
  const d = db();
  const r = await d.from("listing_changes").select("*").in("status", ["accepted", "submitted", "live"]).order("created_at", { ascending: false }).limit(20);
  if (r.error) return { state: "not configured" as const };
  const rows = (r.data ?? []) as ChangeRow[];
  let checked = 0, reports = 0;
  for (const c of rows) {
    if (c.status !== "live" && (!c.checked_at || now.getTime() - Date.parse(c.checked_at) > 10 * 60_000)) { await checkPushStatus(c.id, { sp, now }).catch(() => null); checked++; }
    if (!c.submitted_at) continue;
    const w = resultWindows(c.submitted_at);
    const results = { ...(c.results ?? {}) };
    let changed = false;
    for (const k of ["before", "after"] as const) {
      const cur = results[k];
      if (cur?.data || cur?.status === "CANCELLED" || cur?.status === "FATAL") continue;
      if (!cur?.reportId) {
        if (k === "after" && ukDate(now) <= plusDay(w.after.to, REPORT_LAG_DAYS)) continue;
        const id = await sp.createReport(SALES_TRAFFIC, new Date(`${w[k].from}T00:00:00Z`), new Date(`${w[k].to}T23:59:59Z`), { dateGranularity: "DAY", asinGranularity: "CHILD" }).catch(() => null);
        if (id) { results[k] = { reportId: id, status: "IN_QUEUE", from: w[k].from, to: w[k].to }; changed = true; reports++; }
        continue;
      }
      const g = await sp.getReport(cur.reportId).catch(() => null);
      if (!g) continue;
      if (g.status === "DONE" && g.documentId) {
        const json = await sp.reportJson(g.documentId).catch(() => null);
        if (json) { results[k] = { ...cur, status: "DONE", data: parseSalesTraffic(json, c.asin, cur.from, cur.to) }; changed = true; }
      } else if (g.status === "CANCELLED" || g.status === "FATAL") { results[k] = { from: cur.from, to: cur.to, status: g.status }; changed = true; }
    }
    if (changed) must(await d.from("listing_changes").update({ results }).eq("id", c.id), "results");
  }
  return { state: "checked" as const, checked, reports };
}
