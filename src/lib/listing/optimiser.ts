/**
 * Listing optimiser (Step 7.4): the listing's content as Amazon holds it, the limits Amazon sets for its
 * product type (Product Type Definitions: never hardcoded here), an itemised audit with plain-English
 * fixes and a 0–100 score, the old/new diff of a draft, and the patch sent to Amazon (and the one that
 * undoes it). Pure: the server code reads and writes.
 */
import { BACKEND_MAX_BYTES, HIGHLIGHTS_MAX_CHARS, MAIN_IMAGE_PX, TITLE_MAX_CHARS } from "../amazonLimits";
import { bytes, promoIn } from "../pl/listing";

// Amazon's listing limits live in a leaf module (pl/listing uses them too); re-exported for the optimiser's callers.
export { BACKEND_MAX_BYTES, HIGHLIGHTS_MAX_CHARS, MAIN_IMAGE_PX, TITLE_MAX_CHARS };

/* ===================== content ===================== */

export interface AmazonIssue {
  code: string; message: string; severity: "ERROR" | "WARNING" | "INFO";
  attributes: string[]; categories: string[]; enforcement: string[];
}
export interface ListingImage { variant: string; width: number | null; height: number | null; link: string | null }
export interface ListingContent {
  asin: string; sku: string | null; productType: string | null;
  title: string | null; bullets: string[]; description: string | null; backend: string | null; brand: string | null;
  /** Item Highlights (title_differentiation in Product Type Definitions): shown only with a title of 75 characters or fewer. */
  highlights?: string | null;
  /** One per image slot (MAIN, PT01…), its largest size. */
  images: ListingImage[];
  /** The main image's longest side (px). */
  mainImagePx: number | null;
  /** A+ content published (null: not known). */
  aplus: boolean | null;
  browseNode: string | null;
  issues: AmazonIssue[];
  /** The language tag Amazon stores the text under (sent back with a change). */
  languageTag: string | null;
}

type V = { value?: unknown; language_tag?: string; marketplace_id?: string };
type Attrs = Record<string, V[] | undefined>;
export interface RawListingItem {
  summaries?: { marketplaceId?: string; productType?: string; itemName?: string; mainImage?: { link?: string; height?: number; width?: number } }[];
  attributes?: Attrs;
  issues?: { code?: string; message?: string; severity?: string; attributeNames?: string[]; categories?: string[]; enforcements?: { actions?: { action?: string }[] } }[];
}
export interface RawCatalogItem {
  summaries?: { marketplaceId?: string; itemName?: string; brand?: string; browseClassification?: { displayName?: string; classificationId?: string } }[];
  attributes?: Attrs;
  images?: { marketplaceId?: string; images?: { variant?: string; link?: string; height?: number; width?: number }[] }[];
  classifications?: { marketplaceId?: string; classifications?: { displayName?: string; classificationId?: string }[] }[];
  productTypes?: { marketplaceId?: string; productType?: string }[];
}

const forMp = <T extends { marketplaceId?: string }>(list: T[] | undefined, mp: string) => list?.find((x) => !x.marketplaceId || x.marketplaceId === mp) ?? list?.[0];
const text = (vals: V[] | undefined, mp: string) => (vals ?? []).filter((v) => !v.marketplace_id || v.marketplace_id === mp).map((v) => String(v.value ?? "").trim()).filter(Boolean);
const n = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export function parseListingContent(x: { asin: string; sku: string | null; listing: RawListingItem | null; catalog: RawCatalogItem | null; marketplaceId: string; aplus?: boolean | null }): ListingContent {
  const { listing: l, catalog: c, marketplaceId: mp } = x;
  const ls = forMp(l?.summaries, mp), cs = forMp(c?.summaries, mp);
  const attrs: Attrs = { ...(c?.attributes ?? {}), ...(l?.attributes ?? {}) };
  const title = text(attrs.item_name, mp)[0] ?? ls?.itemName ?? cs?.itemName ?? null;
  // Each slot once, at its largest size.
  const slots = new Map<string, ListingImage>();
  for (const i of forMp(c?.images, mp)?.images ?? []) {
    const v = i.variant ?? "MAIN";
    const cur = slots.get(v);
    const side = Math.max(i.width ?? 0, i.height ?? 0);
    if (!cur || side > Math.max(cur.width ?? 0, cur.height ?? 0)) slots.set(v, { variant: v, width: n(i.width), height: n(i.height), link: i.link ?? null });
  }
  const images = [...slots.values()].sort((a, b) => (a.variant === "MAIN" ? -1 : b.variant === "MAIN" ? 1 : a.variant.localeCompare(b.variant)));
  const main = slots.get("MAIN");
  const cls = forMp(c?.classifications, mp)?.classifications?.[0];
  const node = cs?.browseClassification?.classificationId ? `${cs.browseClassification.displayName ?? ""} (${cs.browseClassification.classificationId})`.trim()
    : cls?.classificationId ? `${cls.displayName ?? ""} (${cls.classificationId})`.trim() : null;
  const sev = (s: string | undefined): AmazonIssue["severity"] => (s === "ERROR" ? "ERROR" : s === "WARNING" ? "WARNING" : "INFO");
  return {
    asin: x.asin, sku: x.sku, productType: ls?.productType ?? forMp(c?.productTypes, mp)?.productType ?? null,
    title, bullets: text(attrs.bullet_point, mp), description: text(attrs.product_description, mp)[0] ?? null,
    backend: text(attrs.generic_keyword, mp).join(" ") || null,
    highlights: text(attrs[HIGHLIGHTS_ATTR], mp)[0] ?? null,
    brand: text(attrs.brand, mp)[0] ?? cs?.brand ?? null,
    images, mainImagePx: main ? Math.max(main.width ?? 0, main.height ?? 0) || null : null,
    aplus: x.aplus ?? null, browseNode: node,
    issues: (l?.issues ?? []).map((i) => ({
      code: String(i.code ?? ""), message: String(i.message ?? "").trim(), severity: sev(i.severity),
      attributes: i.attributeNames ?? [], categories: i.categories ?? [], enforcement: (i.enforcements?.actions ?? []).map((a) => String(a.action ?? "")).filter(Boolean),
    })),
    languageTag: (attrs.item_name ?? []).find((v) => v.language_tag)?.language_tag ?? null,
  };
}

/* ===================== Amazon's limits (Product Type Definitions) ===================== */

export interface PtdLimits {
  productType: string;
  titleMax: number | null; bulletMax: number | null; bulletCount: number | null;
  backendBytes: number | null; descriptionMax: number | null;
  /** The Item Highlights attribute when the product type has it (title_differentiation), and its schema maximum. */
  highlightsAttr?: string | null; highlightsMax?: number | null;
}

/** Item Highlights' attribute name in Product Type Definitions (read 13 Dec 2026 for PERSONAL_PILL_DISPENSER and ANIMAL_HARNESS: "Item Highlight", maxLength 125). */
export const HIGHLIGHTS_ATTR = "title_differentiation";

type SchemaProp = { maxItems?: number; maxUniqueItems?: number; items?: { properties?: { value?: { maxLength?: number; maxUtf8ByteLength?: number } } } };

/** The limits in a product type's JSON Schema (the `schema.link` document getDefinitionsProductType points to). */
export function parsePtdLimits(productType: string, schema: unknown): PtdLimits {
  const props = ((schema ?? {}) as { properties?: Record<string, SchemaProp> }).properties ?? {};
  const value = (k: string) => props[k]?.items?.properties?.value;
  const max = (k: string) => n(value(k)?.maxLength ?? value(k)?.maxUtf8ByteLength);
  return {
    productType,
    titleMax: max("item_name"),
    bulletMax: max("bullet_point"),
    bulletCount: n(props.bullet_point?.maxItems ?? props.bullet_point?.maxUniqueItems),
    backendBytes: n(value("generic_keyword")?.maxUtf8ByteLength ?? value("generic_keyword")?.maxLength),
    descriptionMax: max("product_description"),
    highlightsAttr: props[HIGHLIGHTS_ATTR] ? HIGHLIGHTS_ATTR : null,
    highlightsMax: props[HIGHLIGHTS_ATTR] ? max(HIGHLIGHTS_ATTR) : null,
  };
}

/* ===================== the audit ===================== */

export type CheckGroup = "title" | "bullets" | "backend" | "images" | "keywords" | "issues";
export const GROUP_LABEL: Record<CheckGroup, string> = { title: "Title", bullets: "Bullets", backend: "Backend search terms", images: "Images", keywords: "Keyword coverage", issues: "Amazon's listing issues" };
/** Points per group (100 in all). A group with nothing decided (a limit unknown) is left out and the rest scaled up. */
export const GROUP_WEIGHT: Record<CheckGroup, number> = { title: 20, bullets: 20, backend: 15, images: 15, keywords: 15, issues: 15 };

export interface AuditCheck {
  id: string; group: CheckGroup; label: string;
  /** unknown: Amazon's limit or the data isn't there yet (not scored). */
  state: "pass" | "fail" | "unknown";
  level: "error" | "warn";
  detail: string; fix: string;
  /** Part credit, 0–1 (keyword coverage: terms covered ÷ terms checked). Without it a pass is 1 and a fail 0. */
  share?: number;
  /** Shown but not scored: it repeats what another check already counts. */
  info?: true;
}
export interface TermStat { term: string; impressions: number; clicks: number; purchases: number; sources: ("ads" | "sqp")[] }
export interface CoverageRow extends TermStat { inTitle: boolean; inBullets: boolean; inBackend: boolean; covered: boolean }
/** A converting term marked "Not relevant to this product": left out of coverage and Scout's drafts until restored. */
export interface DismissedTerm { term: string; reason: string; dismissedAt: string }
export interface Audit {
  score: number; checks: AuditCheck[];
  groups: { group: CheckGroup; label: string; score: number; max: number; decided: boolean }[];
  coverage: CoverageRow[]; mainKeyword: string | null;
  dismissed?: DismissedTerm[];
}
export interface AuditInput {
  content: Pick<ListingContent, "title" | "bullets" | "backend" | "brand" | "images" | "mainImagePx" | "issues"> & { highlights?: string | null };
  /** Amazon issue codes marked "Resolved – stale": left out of the score and Today until Amazon reports them again. */
  resolved?: { code: string; resolvedAt: string }[];
  limits: PtdLimits | null;
  terms: TermStat[];
  /** Brand names that must stay out of the backend: yours and competitors'. */
  brands: { own: string[]; competitors: string[] };
  /** Terms marked "Not relevant to this product". */
  dismissed?: DismissedTerm[];
}

/** The same term however it's spaced or cased. */
export const termKey = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
/** The search terms left after the ones marked not relevant. */
export function relevantTerms<T extends { term: string }>(terms: T[], dismissed: { term: string }[] | undefined): T[] {
  const out = new Set((dismissed ?? []).map((d) => termKey(d.term)));
  return out.size ? terms.filter((t) => !out.has(termKey(t.term))) : terms;
}

/** The bullets Amazon shows. */
export const BULLETS_WANTED = 5;
/** Images: at least this many, the main one at least this many pixels on its longest side (zoom). */
export const IMAGES_WANTED = 7;
/** Top converting terms checked for coverage. */
export const COVERAGE_TERMS = 10;

/** The limits that apply: Amazon's rule, or the product type's schema when that's smaller. */
const smaller = (rule: number, schema: number | null | undefined) => (schema != null && schema < rule ? schema : rule);
export const titleLimit = (L: PtdLimits | null) => smaller(TITLE_MAX_CHARS, L?.titleMax);
export const highlightsLimit = (L: PtdLimits | null) => smaller(HIGHLIGHTS_MAX_CHARS, L?.highlightsMax);
export const backendLimit = (L: PtdLimits | null) => smaller(BACKEND_MAX_BYTES, L?.backendBytes);

/** Characters Amazon's title policy doesn't allow (outside the brand name). */
export const TITLE_BANNED_CHARS = ["!", "$", "?", "_", "{", "}", "^", "¬", "¦", "~", "#", "<", ">", "*"];
/** Bullet openings that describe a spec, not what the buyer gets from it. */
const SPEC_OPENERS = ["material", "materials", "size", "sizes", "dimension", "dimensions", "specification", "specifications", "spec", "specs", "package", "packaging", "includes", "included", "contents", "content", "weight", "colour", "color", "what's in the box", "what you get", "item", "product", "note", "warning", "model"];
const STOP = new Set(["a", "an", "and", "the", "for", "of", "to", "in", "on", "with", "by", "or", "at", "as", "is", "it", "from", "your", "you", "our", "x"]);

export const words = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").trim().split(" ").filter(Boolean);
const stem = (w: string) => w.replace(/'s$/, "").replace(/(ies)$/, "y").replace(/(es|s)$/, "");
const same = (a: string, b: string) => a === b || stem(a) === stem(b);
const has = (hay: string[], w: string) => hay.some((h) => same(h, w));
const termWords = (t: string) => words(t).filter((w) => !STOP.has(w));
const ASIN_RE = /\bB0[A-Z0-9]{8}\b/gi;
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** Whether every word of the term (stop words aside) is in the text, in any order. */
export function covers(textWords: string[], term: string): boolean {
  const tw = termWords(term);
  return tw.length > 0 && tw.every((w) => has(textWords, w));
}

/** The term most worth leading with: most purchases, then clicks. */
export function mainKeyword(terms: TermStat[]): string | null {
  return [...terms].filter((t) => t.purchases > 0 || t.clicks > 0).sort((a, b) => b.purchases - a.purchases || b.clicks - a.clicks || b.impressions - a.impressions)[0]?.term ?? null;
}

/** The top converting terms (a purchase in the window), with where each is covered. */
export function keywordCoverage(c: AuditInput["content"], terms: TermStat[]): CoverageRow[] {
  const t = words(c.title), b = words(c.bullets.join(" ")), k = words(c.backend);
  const all = [...t, ...b, ...k];
  return [...terms].filter((x) => x.purchases > 0).sort((a, b2) => b2.purchases - a.purchases || b2.clicks - a.clicks).slice(0, COVERAGE_TERMS)
    .map((x) => ({ ...x, inTitle: covers(t, x.term), inBullets: covers(b, x.term), inBackend: covers(k, x.term), covered: covers(all, x.term) }));
}

/** Brand names (yours or competitors') found in the text as whole phrases. */
export function brandsIn(textValue: string, brands: string[]): string[] {
  const tw = words(textValue);
  return [...new Set(brands.filter((br) => {
    const bw = words(br);
    if (!bw.length) return false;
    for (let i = 0; i + bw.length <= tw.length; i++) if (bw.every((w, j) => tw[i + j] === w)) return true;
    return false;
  }))];
}

export function auditListing(input: AuditInput): Audit {
  // Terms marked not relevant count nowhere: not in coverage, not as the main keyword.
  const x = { ...input, terms: relevantTerms(input.terms, input.dismissed) };
  const { content: c, limits: L } = x;
  const checks: AuditCheck[] = [];
  const add = (ch: AuditCheck) => checks.push(ch);
  const title = c.title ?? "";
  const brand = c.brand ?? "";
  const main = mainKeyword(x.terms);

  // Title
  if (!title) add({ id: "title_present", group: "title", label: "Title", state: "fail", level: "error", detail: "The listing has no title.", fix: "Add a title: brand, the main search term, then what it is and the key detail (size, count, use)." });
  else {
    // Amazon's 75 applies whatever the schema says; a smaller schema limit would win.
    const max = titleLimit(L);
    if (title.length > max) add({ id: "title_length", group: "title", label: "Title length", state: "fail", level: "error",
      detail: `${title.length} characters, over Amazon's ${max}${max === TITLE_MAX_CHARS ? " (the title rule since 27 Jul 2026)" : ` for ${L?.productType}`}: Amazon may rewrite or suppress it.`,
      fix: `Cut it to ${max} characters or fewer: brand and main search term first, the rest into ${L?.highlightsAttr ? "Item Highlights" : "the bullets"}.` });
    else if (title.length < max / 2) add({ id: "title_length", group: "title", label: "Title length", state: "fail", level: "warn", detail: `${title.length} of ${max} characters: under half what Amazon allows.`, fix: "Use the room: add the main search term buyers use and the key detail (size, count, who it's for)." });
    else add({ id: "title_length", group: "title", label: "Title length", state: "pass", level: "warn", detail: `${title.length} of ${max} characters.`, fix: "" });

    if (!main) add({ id: "title_keyword", group: "title", label: "Main keyword in the title", state: "unknown", level: "warn", detail: "No search term with clicks or purchases for this product in the last 90 days.", fix: "Once ads or Brand Analytics show what buyers search, lead the title with the best term." });
    else {
      const ok = covers(words(title.slice(0, max)), main);
      add({ id: "title_keyword", group: "title", label: "Main keyword in the title", state: ok ? "pass" : "fail", level: "error",
        detail: ok ? `"${main}" is in the first ${max} characters.` : `"${main}" (your top converting search term) isn't in the first ${max} characters of the title.`,
        fix: ok ? "" : `Put "${main}" right after the brand name.` });
    }
    if (L?.highlightsAttr) {
      const h = (c.highlights ?? "").trim(), hmax = highlightsLimit(L);
      const tw = words(title);
      const repeats = [...new Set(words(h).filter((w) => !STOP.has(w) && has(tw, w)))];
      add({ id: "highlights", group: "title", label: "Item highlights", state: !h || h.length > hmax || repeats.length ? "fail" : "pass", level: h.length > hmax ? "error" : "warn",
        detail: !h ? `No Item Highlights: a searchable line shown with titles of ${TITLE_MAX_CHARS} characters or fewer.` : h.length > hmax ? `${h.length} characters, over Amazon's ${hmax}.` : repeats.length ? `Repeats title words: ${repeats.slice(0, 8).join(", ")}.` : `${h.length} of ${hmax} characters, nothing repeated from the title.`,
        fix: !h ? `Add Item Highlights (up to ${hmax} characters): the features and benefits that don't fit the title.` : h.length > hmax ? `Cut it to ${hmax} characters.` : repeats.length ? `Drop ${repeats.slice(0, 8).join(", ")}: the title already says them.` : "" });
    }
    const outsideBrand = brand ? title.split(brand).join(" ") : title;
    const banned = TITLE_BANNED_CHARS.filter((ch) => outsideBrand.includes(ch));
    add({ id: "title_chars", group: "title", label: "No banned characters", state: banned.length ? "fail" : "pass", level: "error",
      detail: banned.length ? `The title uses ${banned.map((b) => `"${b}"`).join(", ")}, which Amazon's title policy doesn't allow outside a brand name.` : "No characters Amazon's title policy bans.",
      fix: banned.length ? `Remove ${banned.map((b) => `"${b}"`).join(", ")} (use words or a comma instead).` : "" });
    const promo = promoIn(title);
    add({ id: "title_promo", group: "title", label: "No promotional words", state: promo.length ? "fail" : "pass", level: "error",
      detail: promo.length ? `Promotional wording: ${promo.map((p) => `"${p}"`).join(", ")}. Amazon can suppress a listing for it.` : "No promotional claims.",
      fix: promo.length ? `Take out ${promo.map((p) => `"${p}"`).join(", ")}; say what the product is or does instead.` : "" });
  }

  // Bullets
  const want = L?.bulletCount != null ? Math.min(BULLETS_WANTED, L.bulletCount) : BULLETS_WANTED;
  add({ id: "bullets_count", group: "bullets", label: `${want} bullets`, state: c.bullets.length >= want ? "pass" : "fail", level: "error",
    detail: `${plural(c.bullets.length, "bullet")}${c.bullets.length >= want ? "." : `: Amazon shows ${want}.`}`,
    fix: c.bullets.length >= want ? "" : `Write ${plural(want - c.bullets.length, "more bullet")}: each a benefit, then the fact that backs it.` });
  if (c.bullets.length) {
    if (L?.bulletMax == null) add({ id: "bullets_length", group: "bullets", label: "Bullet length", state: "unknown", level: "warn", detail: "Amazon's bullet limit for this product type isn't read yet.", fix: "Refresh from Amazon to read the limit for this product type." });
    else {
      const over = c.bullets.map((b, i) => ({ i, len: b.length })).filter((b) => b.len > L.bulletMax!);
      add({ id: "bullets_length", group: "bullets", label: "Bullet length", state: over.length ? "fail" : "pass", level: "error",
        detail: over.length ? `${over.map((o) => `Bullet ${o.i + 1} is ${o.len}`).join(", ")} characters, over Amazon's ${L.bulletMax} for ${L.productType}.` : `Every bullet is within Amazon's ${L.bulletMax} characters (${L.productType}).`,
        fix: over.length ? `Shorten ${over.map((o) => `bullet ${o.i + 1}`).join(", ")} to ${L.bulletMax} characters: one benefit and its proof each.` : "" });
    }
    const brandWords = words(brand);
    const notBenefit = c.bullets.map((b, i) => ({ i, b })).filter(({ b }) => {
      const head = b.split(/[:–—-]/)[0].trim().toLowerCase();
      const first = words(b)[0] ?? "";
      return /^\d/.test(b.trim()) || SPEC_OPENERS.some((o) => head === o || head.startsWith(`${o} `)) || (brandWords.length > 0 && brandWords.every((w, j) => words(b)[j] === w)) || first === "this";
    });
    add({ id: "bullets_benefit", group: "bullets", label: "Each bullet starts with a benefit", state: notBenefit.length ? "fail" : "pass", level: "warn",
      detail: notBenefit.length ? `${notBenefit.map((x) => `Bullet ${x.i + 1}`).join(", ")} open${notBenefit.length === 1 ? "s" : ""} with a spec or the brand ("${notBenefit[0].b.slice(0, 40)}…"), not what the buyer gets.` : "Every bullet leads with a benefit.",
      fix: notBenefit.length ? "Open each bullet with the outcome in a few words (e.g. \"STAYS SECURE ON EVERY JOURNEY:\"), then the spec that proves it." : "" });
    const promo = [...new Set(c.bullets.flatMap((b) => promoIn(b)))];
    if (promo.length) add({ id: "bullets_promo", group: "bullets", label: "No promotional words", state: "fail", level: "error", detail: `Promotional wording in the bullets: ${promo.map((p) => `"${p}"`).join(", ")}.`, fix: `Take out ${promo.map((p) => `"${p}"`).join(", ")}.` });
  }

  // Backend search terms
  const backend = c.backend ?? "";
  if (!backend) add({ id: "backend_present", group: "backend", label: "Backend search terms", state: "fail", level: "error", detail: "No backend search terms (generic_keyword).", fix: "Add the search terms buyers use that aren't in the title or bullets: synonyms, other spellings, uses." });
  else {
    const b = bytes(backend);
    const lim = backendLimit(L);
    add({ id: "backend_bytes", group: "backend", label: "Backend size", state: b > lim ? "fail" : "pass", level: "error",
      detail: b > lim ? `${b} bytes, over Amazon's ${lim}: over it the whole field can be ignored.` : `${b} of ${lim} bytes.`,
      fix: b > lim ? `Cut it to ${lim} bytes: most important terms first; drop words already in the title and repeats.` : "" });
    const tw = words(title);
    const repeats = [...new Set(words(backend).filter((w) => !STOP.has(w) && has(tw, w)))];
    add({ id: "backend_repeats", group: "backend", label: "No title words repeated", state: repeats.length ? "fail" : "pass", level: "warn",
      detail: repeats.length ? `${plural(repeats.length, "word")} already in the title: ${repeats.slice(0, 12).join(", ")}${repeats.length > 12 ? "…" : ""}. Amazon indexes the title already.` : "Nothing repeats the title.",
      fix: repeats.length ? `Remove ${repeats.slice(0, 12).join(", ")} and use the bytes for new terms.` : "" });
    const asins = [...new Set(backend.match(ASIN_RE) ?? [])];
    add({ id: "backend_asins", group: "backend", label: "No ASINs", state: asins.length ? "fail" : "pass", level: "error",
      detail: asins.length ? `ASINs in the backend: ${asins.join(", ")}. Amazon doesn't allow them.` : "No ASINs.", fix: asins.length ? `Remove ${asins.join(", ")}.` : "" });
    const own = brandsIn(backend, x.brands.own), comp = brandsIn(backend, x.brands.competitors);
    add({ id: "backend_brands", group: "backend", label: "No brand names", state: own.length || comp.length ? "fail" : "pass", level: "error",
      detail: own.length || comp.length ? `Brand names in the backend: ${[...own, ...comp].join(", ")}${comp.length ? " (other brands' names break Amazon's rules)" : " (your brand is indexed already)"}.` : "No brand names, yours or others'.",
      fix: own.length || comp.length ? `Remove ${[...own, ...comp].join(", ")}.` : "" });
  }

  // Images
  const count = c.images.length;
  add({ id: "images_count", group: "images", label: `${IMAGES_WANTED}+ images`, state: count >= IMAGES_WANTED ? "pass" : "fail", level: "warn",
    detail: `${plural(count, "image")} on the listing${count >= IMAGES_WANTED ? "." : `: ${IMAGES_WANTED} or more fill the gallery.`}`,
    fix: count >= IMAGES_WANTED ? "" : `Upload ${plural(IMAGES_WANTED - count, "more image")} in Seller Central: in use, size against something familiar, what's in the box, the key benefit as a graphic.` });
  add({ id: "images_main", group: "images", label: `Main image ${MAIN_IMAGE_PX}px+`, state: c.mainImagePx == null ? "unknown" : c.mainImagePx >= MAIN_IMAGE_PX ? "pass" : "fail", level: "error",
    detail: c.mainImagePx == null ? "The main image's size isn't known." : `The main image's longest side is ${c.mainImagePx}px${c.mainImagePx >= MAIN_IMAGE_PX ? "." : `: under ${MAIN_IMAGE_PX}px, zoom doesn't work.`}`,
    fix: c.mainImagePx != null && c.mainImagePx < MAIN_IMAGE_PX ? `Upload a main image at least ${MAIN_IMAGE_PX}px on its longest side (pure white background, the product filling most of the frame).` : "" });
  // Issues marked "Resolved – stale" stop counting (shown as resolved) until Amazon reports them again after a refresh.
  const resolvedAt = new Map((x.resolved ?? []).map((r) => [r.code, r.resolvedAt]));
  const open = c.issues.filter((i) => !resolvedAt.has(i.code));
  const imageIssues = open.filter(isImageIssue);
  // Informational: an image issue is one of Amazon's listing issues and is scored there, once.
  add({ id: "images_issues", group: "images", label: "No image issues from Amazon", state: imageIssues.length ? "fail" : "pass", level: "error", info: true,
    detail: imageIssues.length ? `${imageIssues.map((i) => `${i.code}: ${i.message}`).join(" ")} (Counted once, under Amazon's listing issues.)` : "Amazon reports no image issues.",
    fix: imageIssues.length ? "Upload a replacement for the image Amazon names in Seller Central (Manage inventory → Edit → Images)." : "" });

  // Keyword coverage
  const coverage = keywordCoverage(c, x.terms);
  const missing = coverage.filter((r) => !r.covered);
  add({ id: "keywords_coverage", group: "keywords", label: "Converting search terms covered", state: coverage.length ? (missing.length ? "fail" : "pass") : "unknown", level: "warn",
    // Proportional: 7 of 10 covered earns 70% of the group, not nothing.
    share: coverage.length ? (coverage.length - missing.length) / coverage.length : undefined,
    detail: !coverage.length ? "No search term with a purchase in the last 90 days (ads or Brand Analytics)." : missing.length ? `${plural(missing.length, "converting term")} of ${coverage.length} missing from the title, bullets and backend: ${missing.map((m) => `"${m.term}"`).join(", ")}.` : `All ${coverage.length} top converting terms are in the title, bullets or backend.`,
    fix: missing.length ? `Work ${missing.slice(0, 5).map((m) => `"${m.term}"`).join(", ")} into the title or bullets where they read naturally, the rest into the backend.` : "" });

  // Amazon's listing issues
  const listed = open.filter((i) => i.severity !== "INFO");
  for (const i of c.issues.filter((k) => k.severity !== "INFO" && resolvedAt.has(k.code))) add({
    id: `resolved_${i.code}`, group: "issues", label: `${i.code}: resolved – stale`, state: "pass", level: "warn",
    detail: `Marked resolved – stale on ${String(resolvedAt.get(i.code)).slice(0, 10)} (every live image checked). If Amazon still reports it after the next refresh, it comes back. Amazon's text: ${i.message}`, fix: "" });
  if (!listed.length && !resolvedAt.size) add({ id: "issues_none", group: "issues", label: "No listing issues", state: "pass", level: "error", detail: "Amazon reports no errors or warnings on the listing.", fix: "" });
  for (const i of listed) add({
    id: `issue_${i.code}`, group: "issues", label: `${i.severity === "ERROR" ? "Error" : "Warning"} ${i.code}${i.attributes.length ? ` (${i.attributes.join(", ")})` : ""}`, state: "fail", level: i.severity === "ERROR" ? "error" : "warn",
    detail: `${i.message}${i.enforcement.length ? ` Amazon is enforcing: ${i.enforcement.join(", ").toLowerCase().replace(/_/g, " ")}.` : ""}`,
    fix: i.message || "Open the listing in Seller Central and fix what Amazon names.",
  });

  // Score: each group's share of its decided checks (an error counts double), scaled over the groups decided.
  const groups = (Object.keys(GROUP_WEIGHT) as CheckGroup[]).map((g) => {
    const decided = checks.filter((k) => k.group === g && k.state !== "unknown" && !k.info);
    const w = (k: AuditCheck) => (k.level === "error" ? 2 : 1);
    const total = decided.reduce((a, k) => a + w(k), 0);
    const got = decided.reduce((a, k) => a + w(k) * (k.share ?? (k.state === "pass" ? 1 : 0)), 0);
    // An Amazon error on the listing empties the issues group.
    const share = g === "issues" && listed.some((i) => i.severity === "ERROR") ? 0 : total ? got / total : 0;
    return { group: g, label: GROUP_LABEL[g], decided: total > 0, share, max: GROUP_WEIGHT[g] };
  });
  const decidedMax = groups.filter((g) => g.decided).reduce((a, g) => a + g.max, 0);
  const raw = groups.filter((g) => g.decided).reduce((a, g) => a + g.share * g.max, 0);
  const score = decidedMax ? Math.round((raw / decidedMax) * 100) : 0;
  return {
    score, checks, coverage, mainKeyword: main, dismissed: input.dismissed ?? [],
    groups: groups.map((g) => ({ group: g.group, label: g.label, max: g.max, decided: g.decided, score: Math.round(g.share * g.max * 10) / 10 })),
  };
}

export const isImageIssue = (i: AmazonIssue) => i.attributes.some((a) => /image/i.test(a)) || i.categories.some((k) => /image/i.test(k)) || /\bimage\b/i.test(i.message);

/** The fixes worth doing first: Amazon's errors, then failed errors, then warnings (in check order). */
export function topFixes(a: Audit, k = 3): AuditCheck[] {
  // Amazon's own image issue already says it: the images group's echo of it would take a second slot.
  const amazonIssue = a.checks.some((c) => c.state === "fail" && c.id.startsWith("issue_"));
  const failed = a.checks.filter((c) => c.state === "fail" && c.fix && !(amazonIssue && c.info));
  const rank = (c: AuditCheck) => (c.group === "issues" && c.level === "error" ? 0 : c.level === "error" ? 1 : 2);
  return [...failed].sort((x, y) => rank(x) - rank(y)).slice(0, k);
}

/* ===================== drafts, diff, the patch ===================== */

export type EditField = "item_name" | "bullet_point" | "generic_keyword" | "title_differentiation";
export const EDIT_FIELD_LABEL: Record<EditField, string> = { item_name: "Title", bullet_point: "Bullets", generic_keyword: "Backend search terms", title_differentiation: "Item highlights" };
export interface ListingText { title: string; bullets: string[]; backend: string; highlights?: string }
export interface FieldChange { field: EditField; label: string; old: string[]; new: string[] }

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const asList = (t: ListingText, f: EditField) => (f === "item_name" ? [clean(t.title)] : f === "bullet_point" ? t.bullets.map(clean).filter(Boolean)
  : f === "title_differentiation" ? [clean(t.highlights ?? "")].filter(Boolean) : [clean(t.backend)]);

/** A field's values as Amazon stores them (bullets one per value). */
export const fieldValues = (t: ListingText, f: EditField) => asList(t, f);

/** The fields a draft changes (only those), old and new. */
export function fieldChanges(current: ListingText, draft: ListingText): FieldChange[] {
  return (["item_name", "title_differentiation", "bullet_point", "generic_keyword"] as EditField[]).flatMap((f) => {
    const o = asList(current, f), nw = asList(draft, f);
    return JSON.stringify(o) === JSON.stringify(nw) ? [] : [{ field: f, label: EDIT_FIELD_LABEL[f], old: o, new: nw }];
  });
}

export interface DiffPart { text: string; kind: "same" | "add" | "del" }
/** Word-level diff (longest common subsequence), for the side-by-side view. */
export function wordDiff(a: string, b: string): DiffPart[] {
  const x = a.split(/(\s+)/).filter(Boolean), y = b.split(/(\s+)/).filter(Boolean);
  const dp = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => { const last = out.at(-1); if (last?.kind === kind) last.text += text; else out.push({ text, kind }); };
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { push(x[i], "same"); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) push(x[i++], "del");
    else push(y[j++], "add");
  }
  while (i < x.length) push(x[i++], "del");
  while (j < y.length) push(y[j++], "add");
  return out;
}

export interface PatchBody { productType: string; patches: { op: "replace" | "delete"; path: string; value?: { value: string; language_tag?: string; marketplace_id: string }[] }[] }

/** patchListingsItem's body: one replace per changed field, with the language tag and marketplace Amazon stores it under. */
export function buildPatch(x: { productType: string; marketplaceId: string; languageTag: string | null; changes: { field: EditField; values: string[] }[] }): PatchBody {
  return {
    productType: x.productType,
    // A field emptied (e.g. Undo of Item Highlights that weren't there before) is deleted, not replaced with nothing.
    patches: x.changes.map((c) => (c.values.length ? {
      op: "replace" as const, path: `/attributes/${c.field}`,
      value: c.values.map((v) => ({ value: v, ...(x.languageTag ? { language_tag: x.languageTag } : {}), marketplace_id: x.marketplaceId })),
    } : { op: "delete" as const, path: `/attributes/${c.field}` })),
  };
}

/** The changes that undo a change: each field back to its old values. */
export const undoOf = (changes: FieldChange[]) => changes.map((c) => ({ field: c.field, values: c.old }));
export const applyOf = (changes: FieldChange[]) => changes.map((c) => ({ field: c.field, values: c.new }));

/** A draft read as content, for re-running the checks on it. */
export function withText<T extends AuditInput["content"]>(c: T, t: ListingText): T {
  return { ...c, title: t.title, bullets: t.bullets.map(clean).filter(Boolean), backend: t.backend, highlights: t.highlights ?? null };
}

/**
 * Why Send to Amazon refuses this text, whatever Amazon's validation preview says: a title over 75 characters,
 * backend terms over 249 bytes, Item Highlights over 125 or on a product type without them. Empty: it may go.
 */
export function sendProblems(t: ListingText, L: PtdLimits | null): string[] {
  const out: string[] = [];
  const title = clean(t.title), backend = clean(t.backend), hl = clean(t.highlights ?? "");
  if (title.length > titleLimit(L)) out.push(`The title is ${title.length} characters: Amazon allows ${titleLimit(L)} (it may rewrite or suppress a longer one). Redraft it first.`);
  if (bytes(backend) > backendLimit(L)) out.push(`The backend search terms are ${bytes(backend)} bytes: Amazon's limit is ${backendLimit(L)}.`);
  if (hl && !L?.highlightsAttr) out.push(`This product type has no Item Highlights attribute (${HIGHLIGHTS_ATTR}): put those details in the bullets.`);
  else if (hl.length > highlightsLimit(L)) out.push(`Item Highlights are ${hl.length} characters: Amazon allows ${highlightsLimit(L)}.`);
  return out;
}

/* ===================== who may edit ===================== */

export const brandKey = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Edits only for your own brand (on My brands and typed Own brand); wholesale listings get the audit read-only. */
export function listingScope(x: { type: "own_brand" | "wholesale"; brand: string | null; myBrands: string[] }): { editable: boolean; why: string } {
  const mine = x.myBrands.map(brandKey).filter(Boolean);
  const onList = !!x.brand && mine.includes(brandKey(x.brand));
  if (x.type !== "own_brand") return { editable: false, why: `A wholesale listing: only the brand owner can change its content${x.brand ? ` (${x.brand})` : ""}. The audit is read-only.` };
  if (!x.brand) return { editable: false, why: "The listing's brand isn't known yet: refresh from Amazon." };
  if (!onList) return { editable: false, why: `The listing's brand "${x.brand}" isn't on Settings → Business → My brands, so WS won't change it.` };
  return { editable: true, why: `Your brand (${x.brand}).` };
}

/* ===================== results ===================== */

export interface TrafficWindow { from: string; to: string; sessions: number | null; pageViews: number | null; units: number | null; conversion: number | null; buyBoxPct: number | null }

/** One ASIN's row in a Sales and Traffic report (aggregated over the report's dates). */
export function parseSalesTraffic(json: unknown, asin: string, from: string, to: string): TrafficWindow {
  const rows = ((json ?? {}) as { salesAndTrafficByAsin?: { childAsin?: string; parentAsin?: string; salesByAsin?: { unitsOrdered?: number }; trafficByAsin?: { sessions?: number; pageViews?: number; unitSessionPercentage?: number; buyBoxPercentage?: number } }[] }).salesAndTrafficByAsin ?? [];
  const r = rows.filter((x) => x.childAsin === asin || (!x.childAsin && x.parentAsin === asin));
  if (!r.length) return { from, to, sessions: 0, pageViews: 0, units: 0, conversion: null, buyBoxPct: null };
  const sum = (f: (x: (typeof r)[number]) => number | undefined) => r.reduce((a, x) => a + Number(f(x) ?? 0), 0);
  const sessions = sum((x) => x.trafficByAsin?.sessions), units = sum((x) => x.salesByAsin?.unitsOrdered);
  return {
    from, to, sessions, pageViews: sum((x) => x.trafficByAsin?.pageViews), units,
    conversion: sessions ? Math.round((units / sessions) * 1000) / 10 : null,
    buyBoxPct: r[0].trafficByAsin?.buyBoxPercentage ?? null,
  };
}

/** Brand Analytics impression share over the weeks starting in a window: this ASIN's impressions ÷ all, summed. */
export function sqpShare(rows: { week_start: string; impressions_asin: number | null; impressions_total: number | null }[], from: string, to: string): number | null {
  const inWin = rows.filter((r) => r.week_start >= from && r.week_start <= to);
  const total = inWin.reduce((a, r) => a + Number(r.impressions_total ?? 0), 0);
  return total ? Math.round((inWin.reduce((a, r) => a + Number(r.impressions_asin ?? 0), 0) / total) * 10000) / 100 : null;
}

/* ===================== search terms (ads + Brand Analytics) ===================== */

const plusDays = (day: string, k: number) => new Date(Date.parse(`${day}T12:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);
export const normTermText = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Per search term over the last `days` days (ending yesterday): ad search terms (daily API rows by day;
 * an imported range only when it sits inside the window and ends before the API's first day, so nothing
 * counts twice) and Brand Analytics' Search Query Performance for this ASIN (weeks starting inside it).
 * Impressions, clicks and purchases are summed across the two; ASIN searches are left out.
 */
export function termStats(x: {
  ads: { term: string; dateFrom: string; dateTo: string; impressions: number | null; clicks: number; orders: number; source: "api" | "import" }[];
  sqp: { query: string; week_start: string; impressions_asin: number | null; clicks_asin: number | null; purchases_asin: number | null }[];
  today: string; days: number;
}): TermStat[] {
  const to = plusDays(x.today, -1), from = plusDays(to, -(x.days - 1));
  const apiFrom = x.ads.filter((f) => f.source === "api").map((f) => f.dateFrom).sort()[0] ?? null;
  const out = new Map<string, TermStat>();
  const rec = (t: string, src: "ads" | "sqp") => {
    const k = normTermText(t);
    if (!k || /^b0[a-z0-9]{8}$/i.test(k)) return null;
    const r = out.get(k) ?? { term: k, impressions: 0, clicks: 0, purchases: 0, sources: [] };
    if (!r.sources.includes(src)) r.sources.push(src);
    out.set(k, r);
    return r;
  };
  for (const f of x.ads) {
    if (!(f.dateFrom >= from && f.dateTo <= to && (f.source === "api" || !apiFrom || f.dateTo < apiFrom))) continue;
    const r = rec(f.term, "ads");
    if (r) { r.impressions += f.impressions ?? 0; r.clicks += f.clicks; r.purchases += f.orders; }
  }
  for (const s of x.sqp) {
    if (s.week_start < from || s.week_start > to) continue;
    const r = rec(s.query, "sqp");
    if (r) { r.impressions += Number(s.impressions_asin ?? 0); r.clicks += Number(s.clicks_asin ?? 0); r.purchases += Number(s.purchases_asin ?? 0); }
  }
  return [...out.values()].sort((a, b) => b.purchases - a.purchases || b.clicks - a.clicks || b.impressions - a.impressions);
}
