/**
 * Competitor tracker (Step 7.5): which ASINs to watch for each of your products, the daily snapshot read from Amazon
 * (Product Pricing getCompetitiveSummary, Catalog Items) and Keepa, the change alerts between snapshots, and the
 * candidates WS suggests for you to approve. Pure: no database, no network. Read-only on Amazon: nothing here writes.
 *
 * A figure Amazon or Keepa didn't give is null and shows "—"; nothing is estimated.
 */

/** Tracked competitors per product. */
export const MAX_TRACKED = 10;
/** ASINs per getCompetitiveSummary request (Amazon's maxItems). @amazon-rule api.pricing-competitive-summary */
export const SUMMARY_BATCH = 20;
/** ASINs per searchCatalogItems request (identifiers, up to 20). @amazon-rule api.catalog-items */
export const CATALOG_BATCH = 20;
/** Days of price history in the comparison's sparklines. */
export const SPARK_DAYS = 90;

export const ASIN_RE = /^B0[A-Z0-9]{8}$|^[0-9]{9}[0-9X]$/;
export const isAsin = (s: string) => ASIN_RE.test(s);

/** Split into requests of at most n. */
export function chunks<T>(xs: T[], n: number): T[][] {
  if (n < 1) throw new Error("chunk size must be at least 1");
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** After a 429: wait 2, 4, 8… minutes, at most an hour, before the next batch. */
export const backoffMs = (attempt: number) => Math.min(60, 2 * 2 ** Math.max(0, attempt)) * 60_000;

/* ===================== the snapshot ===================== */

export interface Rank { category: string; rank: number }
export interface Snapshot {
  asin: string;
  /** UK day it's for (one a day: a second run the same day replaces it). */
  day: string;
  /** The featured offer (Buy Box) price including delivery, else the lowest offer's. */
  price: number | null;
  featuredPrice: number | null;
  featuredSeller: string | null;
  featuredFulfilment: "FBA" | "FBM" | null;
  lowestPrice: number | null;
  lowestFba: number | null;
  lowestFbm: number | null;
  /** New offers Amazon returned (up to 20: offersCapped when it hit 20, so "20+"). */
  offers: number | null;
  offersCapped: boolean;
  wasPrice: number | null;
  competitivePrice: number | null;
  /** No offers at all: out of stock. null when the pricing call failed. */
  inStock: boolean | null;
  title: string | null;
  image: string | null;
  brand: string | null;
  ranks: Rank[];
  /** The most specific category's rank (the first classification rank), else the display group's. */
  mainRank: number | null;
  variations: number | null;
  rating: number | null;
  reviews: number | null;
  coupon: boolean | null;
  deal: boolean | null;
  monthlySold: number | null;
  /** Which pricing call it came from: the batch, or the v0 fallback for an ASIN the batch failed on. */
  pricingSource: "competitive_summary" | "item_offers_v0" | null;
}

export const emptySnapshot = (asin: string, day: string): Snapshot => ({
  asin, day, price: null, featuredPrice: null, featuredSeller: null, featuredFulfilment: null, lowestPrice: null, lowestFba: null, lowestFbm: null,
  offers: null, offersCapped: false, wasPrice: null, competitivePrice: null, inStock: null, title: null, image: null, brand: null, ranks: [], mainRank: null,
  variations: null, rating: null, reviews: null, coupon: null, deal: null, monthlySold: null, pricingSource: null,
});

type Money = { amount?: number; currencyCode?: string } | null | undefined;
const amt = (m: Money) => (m && typeof m.amount === "number" && Number.isFinite(m.amount) ? m.amount : null);
const r2 = (n: number) => Math.round(n * 100) / 100;
interface SummaryOffer {
  sellerId?: string; fulfillmentType?: "AFN" | "MFN"; listingPrice?: Money;
  shippingOptions?: { shippingOptionType?: string; price?: Money }[];
  featuredOfferSegments?: { segmentDetails?: { glanceViewWeightPercentage?: number } }[];
}
const landed = (o: SummaryOffer) => {
  const p = amt(o.listingPrice);
  if (p == null) return null;
  const ship = amt(o.shippingOptions?.find((s) => s.shippingOptionType === "DEFAULT")?.price) ?? 0;
  return r2(p + ship);
};
const fulfil = (t: string | undefined) => (t === "AFN" ? "FBA" : t === "MFN" ? "FBM" : null);
const minOf = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null); return v.length ? Math.min(...v) : null; };

/**
 * One ASIN's getCompetitiveSummary body. The featured offer is the segmented offer shown to the most glance views
 * (Prime and non-Prime shoppers can see different ones). Amazon returns up to 20 lowest offers and no total count.
 */
export function parseCompetitiveSummary(body: unknown): Pick<Snapshot, "featuredPrice" | "featuredSeller" | "featuredFulfilment" | "lowestPrice" | "lowestFba" | "lowestFbm" | "offers" | "offersCapped" | "wasPrice" | "competitivePrice" | "inStock" | "price"> {
  const b = (body ?? {}) as {
    featuredBuyingOptions?: { buyingOptionType?: string; segmentedFeaturedOffers?: SummaryOffer[] }[];
    lowestPricedOffers?: { lowestPricedOffersInput?: { itemCondition?: string }; offers?: SummaryOffer[] }[];
    referencePrices?: { name?: string; price?: Money }[];
  };
  const featuredList = (b.featuredBuyingOptions ?? []).filter((f) => !f.buyingOptionType || f.buyingOptionType === "New").flatMap((f) => f.segmentedFeaturedOffers ?? []);
  const weight = (o: SummaryOffer) => (o.featuredOfferSegments ?? []).reduce((a, s) => a + (s.segmentDetails?.glanceViewWeightPercentage ?? 0), 0);
  const featured = [...featuredList].sort((x, y) => weight(y) - weight(x))[0] ?? null;
  const offers = (b.lowestPricedOffers ?? []).filter((l) => (l.lowestPricedOffersInput?.itemCondition ?? "New") === "New").flatMap((l) => l.offers ?? []);
  const ref = (name: string) => amt(b.referencePrices?.find((r) => r.name === name)?.price);
  const featuredPrice = featured ? landed(featured) : null;
  const lowestPrice = minOf(offers.map(landed));
  const anyOffer = offers.length > 0 || featured != null;
  return {
    featuredPrice, featuredSeller: featured?.sellerId ?? null, featuredFulfilment: featured ? fulfil(featured.fulfillmentType) : null,
    lowestPrice, lowestFba: minOf(offers.filter((o) => o.fulfillmentType === "AFN").map(landed)), lowestFbm: minOf(offers.filter((o) => o.fulfillmentType === "MFN").map(landed)),
    offers: offers.length, offersCapped: offers.length >= 20, wasPrice: ref("WasPrice"), competitivePrice: ref("CompetitivePrice"),
    inStock: anyOffer, price: featuredPrice ?? lowestPrice,
  };
}

/** The v0 getItemOffers payload, for the fallback: the same fields where v0 has them (no WasPrice in v0). */
export function parseItemOffersV0(payload: unknown): ReturnType<typeof parseCompetitiveSummary> {
  const p = (payload ?? {}) as {
    Summary?: { TotalOfferCount?: number };
    Offers?: { SellerId?: string; IsFulfilledByAmazon?: boolean; IsBuyBoxWinner?: boolean; ListingPrice?: { Amount?: number }; Shipping?: { Amount?: number } }[];
  };
  const offers = p.Offers ?? [];
  const price = (o: (typeof offers)[number]) => (typeof o.ListingPrice?.Amount === "number" ? r2(o.ListingPrice.Amount + (o.Shipping?.Amount ?? 0)) : null);
  const bb = offers.find((o) => o.IsBuyBoxWinner) ?? null;
  const total = typeof p.Summary?.TotalOfferCount === "number" ? p.Summary.TotalOfferCount : offers.length;
  const featuredPrice = bb ? price(bb) : null, lowestPrice = minOf(offers.map(price));
  return {
    featuredPrice, featuredSeller: bb?.SellerId ?? null, featuredFulfilment: bb ? (bb.IsFulfilledByAmazon ? "FBA" : "FBM") : null,
    lowestPrice, lowestFba: minOf(offers.filter((o) => o.IsFulfilledByAmazon).map(price)), lowestFbm: minOf(offers.filter((o) => o.IsFulfilledByAmazon === false).map(price)),
    offers: total, offersCapped: false, wasPrice: null, competitivePrice: null, inStock: total > 0, price: featuredPrice ?? lowestPrice,
  };
}

/** A catalog item (searchCatalogItems with summaries, images, salesRanks, relationships) for the marketplace. */
export function parseCatalogSnap(raw: unknown, marketplaceId: string): Pick<Snapshot, "title" | "image" | "brand" | "ranks" | "mainRank" | "variations"> & { asin: string | null } {
  const r = (raw ?? {}) as {
    asin?: string;
    summaries?: { marketplaceId?: string; itemName?: string; brand?: string }[];
    images?: { marketplaceId?: string; images?: { variant?: string; link?: string; height?: number; width?: number }[] }[];
    salesRanks?: { marketplaceId?: string; classificationRanks?: { title?: string; rank?: number }[]; displayGroupRanks?: { title?: string; rank?: number }[] }[];
    relationships?: { marketplaceId?: string; relationships?: { type?: string; childAsins?: string[] }[] }[];
  };
  const mine = <T extends { marketplaceId?: string }>(xs: T[] | undefined) => xs?.find((x) => x.marketplaceId === marketplaceId) ?? xs?.[0];
  const sum = mine(r.summaries);
  const mains = (mine(r.images)?.images ?? []).filter((i) => i.variant === "MAIN" && i.link).sort((a, b) => (b.height ?? 0) * (b.width ?? 0) - (a.height ?? 0) * (a.width ?? 0));
  const sr = mine(r.salesRanks);
  const cls = (sr?.classificationRanks ?? []).filter((x) => typeof x.rank === "number").map((x) => ({ category: x.title ?? "?", rank: x.rank! }));
  const grp = (sr?.displayGroupRanks ?? []).filter((x) => typeof x.rank === "number").map((x) => ({ category: x.title ?? "?", rank: x.rank! }));
  const children = (mine(r.relationships)?.relationships ?? []).filter((x) => x.type === "VARIATION").flatMap((x) => x.childAsins ?? []);
  return {
    asin: r.asin ?? null, title: sum?.itemName ?? null, brand: sum?.brand ?? null, image: mains[0]?.link ?? null,
    ranks: [...cls, ...grp], mainRank: cls[0]?.rank ?? grp[0]?.rank ?? null, variations: children.length ? children.length : null,
  };
}

/* ===================== alerts ===================== */

export interface AlertSettings { priceChangePct: number; bsrMovePct: number; reviewJump: number; ratingChange: number }
export const DEFAULT_ALERT_SETTINGS: AlertSettings = { priceChangePct: 5, bsrMovePct: 30, reviewJump: 10, ratingChange: 0.2 };

export type AlertKind = "price_up" | "price_down" | "coupon_started" | "coupon_ended" | "deal_started" | "deal_ended" | "out_of_stock" | "back_in_stock"
  | "bsr_move" | "review_jump" | "rating_change" | "title_change" | "image_change";
export const ALERT_LABEL: Record<AlertKind, string> = {
  price_up: "Price up", price_down: "Price down", coupon_started: "Coupon started", coupon_ended: "Coupon ended", deal_started: "Deal started", deal_ended: "Deal ended",
  out_of_stock: "Out of stock", back_in_stock: "Back in stock", bsr_move: "Best Sellers Rank moved", review_jump: "Reviews jumped", rating_change: "Rating changed",
  title_change: "Title changed", image_change: "Main image changed",
};
/** Alerts that can be an opening for your ads (WS only suggests: no bid changes from competitor events). */
export const OPPORTUNITY: AlertKind[] = ["out_of_stock", "price_up"];

export interface Alert { asin: string; day: string; kind: AlertKind; before: string; after: string; detail: string }

const gbp = (n: number) => `£${n.toFixed(2)}`;
const pct = (a: number, b: number) => ((b - a) / a) * 100;
const signed = (n: number, dp = 1) => `${n >= 0 ? "+" : ""}${n.toFixed(dp)}`;

/**
 * What changed: `prev` is the latest snapshot before today's, `weekAgo` the one about 7 days back (BSR, reviews, rating).
 * Only two known values are compared: a figure missing either side raises nothing.
 */
export function competitorAlerts(cur: Snapshot, prev: Snapshot | null, weekAgo: Snapshot | null, s: AlertSettings = DEFAULT_ALERT_SETTINGS): Alert[] {
  const out: Alert[] = [];
  const add = (kind: AlertKind, before: string, after: string, detail = "") => out.push({ asin: cur.asin, day: cur.day, kind, before, after, detail });
  if (prev) {
    if (prev.price != null && cur.price != null && prev.price > 0) {
      const p = pct(prev.price, cur.price);
      if (Math.abs(p) >= s.priceChangePct) add(p > 0 ? "price_up" : "price_down", gbp(prev.price), gbp(cur.price), `${signed(p)}%`);
    }
    const flip = (a: boolean | null, b: boolean | null, on: AlertKind, off: AlertKind) => {
      if (a != null && b != null && a !== b) add(b ? on : off, a ? "yes" : "no", b ? "yes" : "no");
    };
    flip(prev.coupon, cur.coupon, "coupon_started", "coupon_ended");
    flip(prev.deal, cur.deal, "deal_started", "deal_ended");
    if (prev.inStock != null && cur.inStock != null && prev.inStock !== cur.inStock) {
      add(cur.inStock ? "back_in_stock" : "out_of_stock", prev.inStock ? `in stock (${prev.offers ?? "?"} offers)` : "out of stock", cur.inStock ? `in stock (${cur.offers ?? "?"} offers)` : "out of stock");
    }
    if (prev.title && cur.title && prev.title.trim() !== cur.title.trim()) add("title_change", prev.title, cur.title);
    if (prev.image && cur.image && imageId(prev.image) !== imageId(cur.image)) add("image_change", prev.image, cur.image);
  }
  if (weekAgo) {
    if (weekAgo.mainRank != null && cur.mainRank != null && weekAgo.mainRank > 0) {
      const p = pct(weekAgo.mainRank, cur.mainRank);
      if (Math.abs(p) >= s.bsrMovePct) add("bsr_move", `#${weekAgo.mainRank.toLocaleString("en-GB")}`, `#${cur.mainRank.toLocaleString("en-GB")}`, `${signed(p, 0)}% over 7 days (${p < 0 ? "selling more" : "selling less"})`);
    }
    if (weekAgo.reviews != null && cur.reviews != null && cur.reviews - weekAgo.reviews >= s.reviewJump) add("review_jump", String(weekAgo.reviews), String(cur.reviews), `+${cur.reviews - weekAgo.reviews} in 7 days`);
    if (weekAgo.rating != null && cur.rating != null && Math.abs(cur.rating - weekAgo.rating) >= s.ratingChange - 1e-9) add("rating_change", weekAgo.rating.toFixed(1), cur.rating.toFixed(1), `${signed(cur.rating - weekAgo.rating)} in 7 days`);
  }
  return out;
}

/** The same picture at another size is the same picture: compare Amazon's image id only. */
const imageId = (url: string) => url.match(/\/images\/I\/([^._/]+)/)?.[1] ?? url;

/** The snapshot closest to 7 days before `day`, 6 to 10 days back; null when there's none. */
export function weekAgoOf(snaps: Snapshot[], day: string): Snapshot | null {
  const t = Date.parse(`${day}T12:00:00Z`);
  const inRange = snaps.filter((x) => { const d = (t - Date.parse(`${x.day}T12:00:00Z`)) / 86_400_000; return d >= 6 && d <= 10; });
  return inRange.sort((a, b) => Math.abs(7 - (t - Date.parse(`${a.day}T12:00:00Z`)) / 86_400_000) - Math.abs(7 - (t - Date.parse(`${b.day}T12:00:00Z`)) / 86_400_000))[0] ?? null;
}

/* ===================== candidates ===================== */

export type CandidateSource = "product_targeting" | "search_term_clicks" | "keepa_related";
export const SOURCE_LABEL: Record<CandidateSource, string> = {
  product_targeting: "In your product-targeting campaigns",
  search_term_clicks: "Wins clicks on your top search terms (Brand Analytics)",
  keepa_related: "Keepa related products",
};
export interface Candidate { asin: string; sources: CandidateSource[]; evidence: string[]; score: number }

/**
 * ASINs worth tracking for one product, best first: those your product-targeting ads target (by clicks), and those
 * Amazon's Top Search Terms show winning clicks on your top converting search terms. Your own ASINs, the ones already
 * tracked and the ones you turned down are left out.
 */
export function suggestCandidates(x: {
  exclude: Set<string>;
  targets: { asin: string; clicks: number; orders: number; campaign: string }[];
  clicked: { asin: string; term: string; clickShare: number | null; rank: number }[];
  related?: string[];
  limit?: number;
}): Candidate[] {
  const by = new Map<string, Candidate>();
  const get = (asin: string) => { let c = by.get(asin); if (!c) by.set(asin, (c = { asin, sources: [], evidence: [], score: 0 })); return c; };
  const src = (c: Candidate, s: CandidateSource) => { if (!c.sources.includes(s)) c.sources.push(s); };
  for (const t of x.targets) {
    const a = t.asin.toUpperCase();
    if (!isAsin(a) || x.exclude.has(a)) continue;
    const c = get(a); src(c, "product_targeting");
    c.evidence.push(`Targeted in "${t.campaign}": ${t.clicks} clicks, ${t.orders} orders`);
    c.score += 10 + t.clicks + 5 * t.orders;
  }
  for (const k of x.clicked) {
    const a = k.asin.toUpperCase();
    if (!isAsin(a) || x.exclude.has(a)) continue;
    const c = get(a); src(c, "search_term_clicks");
    c.evidence.push(`#${k.rank} clicked on "${k.term}"${k.clickShare != null ? ` (${(k.clickShare * (k.clickShare <= 1 ? 100 : 1)).toFixed(1)}% of clicks)` : ""}`);
    c.score += 20 + (4 - k.rank) * 5;
  }
  for (const r of x.related ?? []) {
    const a = r.toUpperCase();
    if (!isAsin(a) || x.exclude.has(a)) continue;
    const c = get(a); src(c, "keepa_related"); c.evidence.push("Keepa lists it as related"); c.score += 5;
  }
  for (const c of by.values()) c.evidence = [...new Set(c.evidence)].slice(0, 5);
  return [...by.values()].sort((a, b) => b.sources.length - a.sources.length || b.score - a.score || a.asin.localeCompare(b.asin)).slice(0, x.limit ?? 15);
}

/** `asin="B0…"` (or ASIN_SAME_AS) in a product target's expression. */
export function targetAsin(expression: string | null | undefined): string | null {
  const m = (expression ?? "").match(/asin(?:[_-]same[_-]as)?\s*[=:]\s*"?([A-Z0-9]{10})"?/i);
  return m ? m[1].toUpperCase() : null;
}

/* ===================== the comparison ===================== */

/** Daily prices for the sparkline, last `days` days: stored snapshots, with Keepa's history filling days before them. */
export function priceSeries(snaps: { day: string; price: number | null }[], keepa: [number, number][] | null, today: string, days = SPARK_DAYS): { day: string; price: number }[] {
  const from = new Date(Date.parse(`${today}T12:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const byDay = new Map<string, number>();
  // Keepa first, then stored snapshots win on the days both have.
  for (const [t, v] of keepa ?? []) {
    if (!(v > 0)) continue;
    const d = new Date(t).toISOString().slice(0, 10);
    if (d >= from && d <= today) byDay.set(d, v);
  }
  for (const s of snaps) if (s.price != null && s.day >= from && s.day <= today) byDay.set(s.day, s.price);
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, price]) => ({ day, price }));
}

/** "—" for anything Amazon or Keepa didn't give. */
export const dash = (v: string | number | null | undefined, f: (n: number) => string = String) => (v == null || v === "" ? "—" : typeof v === "number" ? f(v) : v);
