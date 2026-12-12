/**
 * Listing guard (Step 6.6), the pure part: a listing's state from SP-API Listings Items (your
 * listing: status, issues, price, last updated) and Catalog Items (what shoppers see: title, brand,
 * main image, bullets, category), and the alerts a new state raises against the previous one.
 */
import type { GuardKind } from "./kinds";

export type Severity = "ERROR" | "WARNING" | "INFO";
export interface Issue { code: string; message: string; severity: Severity; enforcement: string[] }

export interface GuardSnapshot {
  asin: string;
  sku: string | null;
  checkedAt: string;
  /** From your listing (null when there's no SKU or it couldn't be read). */
  status: string[] | null;
  issues: Issue[];
  price: number | null;
  /** Your listing's lastUpdatedDate: moves when you (or a feed of yours) change it. */
  listingUpdatedAt: string | null;
  /** From the catalog. */
  title: string | null;
  brand: string | null;
  mainImage: string | null;
  bullets: string[];
  category: string | null;
}

type V = { value?: unknown; marketplace_id?: string; language_tag?: string }[] | undefined;
const first = (a: V) => (a?.[0]?.value == null ? null : String(a[0].value));

export interface RawListing {
  sku?: string;
  summaries?: { marketplaceId?: string; asin?: string; status?: string[]; itemName?: string; lastUpdatedDate?: string; mainImage?: { link?: string } }[];
  attributes?: Record<string, V> & { purchasable_offer?: { our_price?: { schedule?: { value_with_tax?: number }[] }[] }[] };
  issues?: { code?: string; message?: string; severity?: string; enforcements?: { actions?: { action?: string }[] } }[];
  offers?: { offerType?: string; price?: { amount?: number | string; listingPrice?: { amount?: number | string } } }[];
}
export interface RawCatalog {
  summaries?: { marketplaceId?: string; itemName?: string; brand?: string; browseClassification?: { displayName?: string; classificationId?: string } }[];
  attributes?: Record<string, V>;
  images?: { marketplaceId?: string; images?: { variant?: string; link?: string; height?: number }[] }[];
  classifications?: { marketplaceId?: string; classifications?: { displayName?: string; classificationId?: string }[] }[];
}

const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function parseGuard(x: { asin: string; sku: string | null; checkedAt: string; listing: RawListing | null; catalog: RawCatalog | null; marketplaceId: string }): GuardSnapshot {
  const { listing: l, catalog: c, marketplaceId: mp } = x;
  const ls = l?.summaries?.find((s) => !s.marketplaceId || s.marketplaceId === mp) ?? l?.summaries?.[0];
  const cs = c?.summaries?.find((s) => !s.marketplaceId || s.marketplaceId === mp) ?? c?.summaries?.[0];
  const imgs = (c?.images?.find((i) => !i.marketplaceId || i.marketplaceId === mp) ?? c?.images?.[0])?.images ?? [];
  const main = imgs.filter((i) => i.variant === "MAIN").sort((a, b) => (b.height ?? 0) - (a.height ?? 0))[0]?.link ?? null;
  const cls = (c?.classifications?.find((k) => !k.marketplaceId || k.marketplaceId === mp) ?? c?.classifications?.[0])?.classifications?.[0];
  const cat = cs?.browseClassification?.displayName ? `${cs.browseClassification.displayName}${cs.browseClassification.classificationId ? ` (${cs.browseClassification.classificationId})` : ""}`
    : cls?.displayName ? `${cls.displayName}${cls.classificationId ? ` (${cls.classificationId})` : ""}` : null;
  const bulletsOf = (attrs: Record<string, V> | undefined) => (attrs?.bullet_point ?? []).filter((b) => !b.marketplace_id || b.marketplace_id === mp).map((b) => String(b.value ?? "").trim()).filter(Boolean);
  const offerPrice = l?.offers?.filter((o) => !o.offerType || o.offerType === "B2C").map((o) => num(o.price?.amount ?? o.price?.listingPrice?.amount)).find((p) => p != null) ?? null;
  const attrPrice = num(l?.attributes?.purchasable_offer?.[0]?.our_price?.[0]?.schedule?.[0]?.value_with_tax);
  return {
    asin: x.asin, sku: x.sku, checkedAt: x.checkedAt,
    status: l ? ls?.status ?? [] : null,
    issues: (l?.issues ?? []).map((i) => ({
      code: String(i.code ?? ""), message: String(i.message ?? "").slice(0, 500),
      severity: (["ERROR", "WARNING", "INFO"].includes(String(i.severity)) ? i.severity : "INFO") as Severity,
      enforcement: (i.enforcements?.actions ?? []).map((a) => String(a.action ?? "")).filter(Boolean),
    })),
    price: l ? offerPrice ?? attrPrice : null,
    listingUpdatedAt: ls?.lastUpdatedDate ?? null,
    title: cs?.itemName ?? first(c?.attributes?.item_name) ?? ls?.itemName ?? null,
    brand: cs?.brand ?? first(c?.attributes?.brand) ?? null,
    mainImage: main ?? ls?.mainImage?.link ?? null,
    bullets: bulletsOf(c?.attributes).length ? bulletsOf(c?.attributes) : bulletsOf(l?.attributes),
    category: cat,
  };
}

const SUPPRESSING = ["LISTING_SUPPRESSED", "SEARCH_SUPPRESSED", "ATTRIBUTE_SUPPRESSED", "CATALOG_ITEM_REMOVED"];
/** Not buyable, or Amazon enforcing a suppression. */
export function suppressedOf(s: GuardSnapshot): string | null {
  if (!s.status) return null;
  const enforced = [...new Set(s.issues.flatMap((i) => i.enforcement.filter((a) => SUPPRESSING.includes(a))))];
  if (enforced.length) return `Amazon is enforcing ${enforced.join(", ").toLowerCase().replace(/_/g, " ")}`;
  if (!s.status.includes("BUYABLE")) return s.status.length ? `Status is ${s.status.join(", ")}: not buyable` : "The listing has no status: inactive";
  return null;
}

export interface GuardAlert { kind: GuardKind; detail: string; before: string | null; after: string | null; notByMe: boolean | null; key?: string }
export interface GuardOpen { id: string; kind: GuardKind; key: string | null }
export interface GuardEvaluation { alerts: GuardAlert[]; resolve: string[] }

const clip = (s: string | null, n = 300) => (s == null ? null : s.length > n ? `${s.slice(0, n)}…` : s);
const errCodes = (s: GuardSnapshot) => [...new Set(s.issues.filter((i) => i.severity === "ERROR").map((i) => i.code))].sort();

/**
 * Alerts for a new check against the previous one. Content changes are "not by me" when your own
 * listing wasn't updated between the two checks (Amazon doesn't say who edited a listing).
 */
export function evaluateGuard(x: { type: "own_brand" | "wholesale"; current: GuardSnapshot; previous: GuardSnapshot | null; open: GuardOpen[] }): GuardEvaluation {
  const { current: cur, previous: prev } = x;
  const out: GuardEvaluation = { alerts: [], resolve: [] };
  const openOf = (kind: GuardKind) => x.open.filter((a) => a.kind === kind);

  // Errors: one alert per new set of error codes, open until none are left.
  const errs = errCodes(cur);
  const openIssue = openOf("listing_issue");
  if (cur.status) {
    if (errs.length && !openIssue.some((a) => a.key === errs.join(","))) {
      for (const a of openIssue) out.resolve.push(a.id);
      const msgs = cur.issues.filter((i) => i.severity === "ERROR").map((i) => `${i.code}: ${i.message}`);
      out.alerts.push({ kind: "listing_issue", key: errs.join(","), before: null, after: null, notByMe: null, detail: `Amazon reports ${errs.length} error${errs.length === 1 ? "" : "s"} on the listing: ${msgs.join(" | ").slice(0, 600)}` });
    } else if (!errs.length) for (const a of openIssue) out.resolve.push(a.id);
  }

  const supp = suppressedOf(cur);
  const openSupp = openOf("listing_suppressed");
  if (supp && !openSupp.length) out.alerts.push({ kind: "listing_suppressed", before: null, after: null, notByMe: null, detail: `${supp}. Shoppers may not be able to buy it.` });
  else if (!supp && cur.status) for (const a of openSupp) out.resolve.push(a.id);

  const missing = !!cur.status && cur.price == null;
  const openPrice = openOf("listing_price_missing");
  if (missing && !openPrice.length) out.alerts.push({ kind: "listing_price_missing", before: null, after: null, notByMe: null, detail: "Your listing has no price: the offer can't win the Buy Box or be bought until one is set." });
  else if (!missing && cur.status) for (const a of openPrice) out.resolve.push(a.id);

  if (!prev) return out;
  const status = (s: string[] | null) => (s == null ? null : [...s].sort().join(", ") || "none");
  if (cur.status && prev.status && status(cur.status) !== status(prev.status)) {
    out.alerts.push({ kind: "listing_status", before: status(prev.status), after: status(cur.status), notByMe: null, detail: `Listing status changed from ${status(prev.status)} to ${status(cur.status)}.` });
  }
  // Content: compared only when both checks read it.
  const notByMe = cur.listingUpdatedAt != null && prev.listingUpdatedAt != null ? cur.listingUpdatedAt === prev.listingUpdatedAt : null;
  const who = notByMe ? " Your listing wasn't updated between the checks, so this didn't come from your Seller Central edits." : "";
  const change = (kind: GuardKind, label: string, a: string | null, b: string | null) => {
    if (a == null || b == null || a === b) return;
    // Own brand: a change that isn't yours is the hijacker risk, so it leads.
    const lead = x.type === "own_brand" && notByMe ? "Changed, not by you: " : "";
    out.alerts.push({ kind, before: clip(a, 2000), after: clip(b, 2000), notByMe, detail: `${lead}${label} changed.${who}\nBefore: ${clip(a)}\nAfter: ${clip(b)}` });
  };
  change("listing_title", "The title", prev.title, cur.title);
  change("listing_brand", "The brand", prev.brand, cur.brand);
  change("listing_image", "The main image", prev.mainImage, cur.mainImage);
  if (prev.bullets.length && cur.bullets.length) change("listing_bullets", "The bullet points", prev.bullets.join("\n"), cur.bullets.join("\n"));
  change("listing_category", "The category", prev.category, cur.category);
  return out;
}
