import { describe, expect, it } from "vitest";
import {
  backoffMs, chunks, competitorAlerts, dash, DEFAULT_ALERT_SETTINGS, emptySnapshot, MAX_TRACKED, parseCatalogSnap, parseCompetitiveSummary, parseItemOffersV0,
  priceSeries, suggestCandidates, SUMMARY_BATCH, CATALOG_BATCH, targetAsin, weekAgoOf, type Snapshot,
} from "./competitors";

const MP = "A1F83G8C2ARO7P";
const offer = (sellerId: string, ft: "AFN" | "MFN", price: number, ship = 0, weight = 0) => ({
  sellerId, condition: "New", fulfillmentType: ft, listingPrice: { amount: price, currencyCode: "GBP" },
  shippingOptions: [{ shippingOptionType: "DEFAULT", price: { amount: ship, currencyCode: "GBP" } }],
  featuredOfferSegments: weight ? [{ customerMembership: "PRIME", segmentDetails: { glanceViewWeightPercentage: weight } }] : [],
});
// The response shape of getCompetitiveSummary's reference page (read 13 Dec 2026), in pounds.
const summary = {
  asin: "B0COMP0001", marketplaceId: MP,
  featuredBuyingOptions: [{ buyingOptionType: "New", segmentedFeaturedOffers: [offer("SELLER_A", "MFN", 12.5, 2.5, 20), offer("SELLER_B", "AFN", 13.99, 0, 80)] }],
  referencePrices: [{ name: "CompetitivePriceThreshold", price: { amount: 13, currencyCode: "GBP" } }, { name: "WasPrice", price: { amount: 16.99, currencyCode: "GBP" } }, { name: "CompetitivePrice", price: { amount: 13.99, currencyCode: "GBP" } }],
  lowestPricedOffers: [{ lowestPricedOffersInput: { itemCondition: "New", offerType: "Consumer" }, offers: [offer("SELLER_C", "MFN", 11, 3), offer("SELLER_B", "AFN", 13.99), offer("SELLER_A", "MFN", 12.5, 2.5)] }],
};
const snap = (p: Partial<Snapshot> = {}, day = "2026-12-13"): Snapshot => ({ ...emptySnapshot("B0COMP0001", day), ...p });

describe("competitors: batches and limits", () => {
  it("batches are at most 20 ASINs (Amazon's maxItems for getCompetitiveSummary and searchCatalogItems)", () => {
    expect([SUMMARY_BATCH, CATALOG_BATCH]).toEqual([20, 20]);
    const asins = Array.from({ length: 45 }, (_, i) => `B0${String(i).padStart(8, "0")}`);
    const b = chunks(asins, SUMMARY_BATCH);
    expect(b.map((x) => x.length)).toEqual([20, 20, 5]);
    expect(b.flat()).toEqual(asins);
    expect(MAX_TRACKED).toBe(10);
  });
  it("backs off 2, 4, 8… minutes after a 429, at most an hour", () => {
    expect([0, 1, 2, 3, 9].map((a) => backoffMs(a) / 60_000)).toEqual([2, 4, 8, 16, 60]);
  });
});

describe("competitors: parsing Amazon's answers", () => {
  it("getCompetitiveSummary: the featured offer seen by the most glance views, lowest FBA and FBM, Was price, offers", () => {
    expect(parseCompetitiveSummary(summary)).toEqual({
      featuredPrice: 13.99, featuredSeller: "SELLER_B", featuredFulfilment: "FBA", lowestPrice: 13.99, lowestFba: 13.99, lowestFbm: 14,
      offers: 3, offersCapped: false, wasPrice: 16.99, competitivePrice: 13.99, inStock: true, price: 13.99,
    });
  });
  it("no offers at all is out of stock; missing reference prices are null, not guessed", () => {
    const p = parseCompetitiveSummary({ asin: "B0COMP0001", featuredBuyingOptions: [], lowestPricedOffers: [{ lowestPricedOffersInput: { itemCondition: "New" }, offers: [] }] });
    expect(p).toMatchObject({ inStock: false, price: null, wasPrice: null, offers: 0, featuredSeller: null });
  });
  it("20 offers returned reads as 20+ (Amazon returns no more and no total)", () => {
    const many = { lowestPricedOffers: [{ lowestPricedOffersInput: { itemCondition: "New" }, offers: Array.from({ length: 20 }, (_, i) => offer(`S${i}`, "MFN", 10 + i)) }] };
    expect(parseCompetitiveSummary(many)).toMatchObject({ offers: 20, offersCapped: true });
  });
  it("v0 getItemOffers (fallback): Buy Box winner, total offers; no Was price in v0", () => {
    const v0 = { Summary: { TotalOfferCount: 4 }, Offers: [
      { SellerId: "X", IsFulfilledByAmazon: true, IsBuyBoxWinner: true, ListingPrice: { Amount: 9.99 }, Shipping: { Amount: 0 } },
      { SellerId: "Y", IsFulfilledByAmazon: false, IsBuyBoxWinner: false, ListingPrice: { Amount: 8 }, Shipping: { Amount: 1.5 } },
    ] };
    expect(parseItemOffersV0(v0)).toMatchObject({ featuredPrice: 9.99, featuredSeller: "X", featuredFulfilment: "FBA", lowestPrice: 9.5, lowestFbm: 9.5, offers: 4, wasPrice: null, inStock: true });
  });
  it("catalog: title, brand, the largest MAIN image, ranks per category, variations", () => {
    const raw = {
      asin: "B0COMP0001",
      summaries: [{ marketplaceId: MP, itemName: "Weekly Pill Organiser 7 Day", brand: "Rival" }],
      images: [{ marketplaceId: MP, images: [{ variant: "MAIN", link: "https://m.media-amazon.com/images/I/small.jpg", height: 75, width: 75 }, { variant: "MAIN", link: "https://m.media-amazon.com/images/I/big.jpg", height: 1500, width: 1500 }] }],
      salesRanks: [{ marketplaceId: MP, classificationRanks: [{ title: "Pill Boxes", rank: 42 }], displayGroupRanks: [{ title: "Health & Personal Care", rank: 3100 }] }],
      relationships: [{ marketplaceId: MP, relationships: [{ type: "VARIATION", childAsins: ["B0A", "B0B", "B0C"] }] }],
    };
    expect(parseCatalogSnap(raw, MP)).toEqual({
      asin: "B0COMP0001", title: "Weekly Pill Organiser 7 Day", brand: "Rival", image: "https://m.media-amazon.com/images/I/big.jpg",
      ranks: [{ category: "Pill Boxes", rank: 42 }, { category: "Health & Personal Care", rank: 3100 }], mainRank: 42, variations: 3,
    });
    expect(parseCatalogSnap({ asin: "B0X" }, MP)).toMatchObject({ title: null, mainRank: null, variations: null, ranks: [] });
  });
});

describe("competitors: alerts, each threshold", () => {
  const S = DEFAULT_ALERT_SETTINGS;
  const kinds = (cur: Snapshot, prev: Snapshot | null, week: Snapshot | null = null, s = S) => competitorAlerts(cur, prev, week, s).map((a) => a.kind);
  it("price change at 5% (editable), with before → after", () => {
    expect(kinds(snap({ price: 10.5 }), snap({ price: 10 }, "2026-12-12"))).toEqual(["price_up"]);
    expect(kinds(snap({ price: 10.49 }), snap({ price: 10 }, "2026-12-12"))).toEqual([]);
    expect(competitorAlerts(snap({ price: 9 }), snap({ price: 10 }, "2026-12-12"), null)[0]).toMatchObject({ kind: "price_down", before: "£10.00", after: "£9.00", detail: "-10.0%" });
    expect(kinds(snap({ price: 10.3 }), snap({ price: 10 }, "2026-12-12"), null, { ...S, priceChangePct: 3 })).toEqual(["price_up"]);
  });
  it("coupon and deal started or ended; unknown on either side raises nothing", () => {
    expect(kinds(snap({ coupon: true }), snap({ coupon: false }, "2026-12-12"))).toEqual(["coupon_started"]);
    expect(kinds(snap({ deal: false }), snap({ deal: true }, "2026-12-12"))).toEqual(["deal_ended"]);
    expect(kinds(snap({ coupon: true }), snap({ coupon: null }, "2026-12-12"))).toEqual([]);
  });
  it("out of stock and back in stock", () => {
    expect(kinds(snap({ inStock: false, offers: 0 }), snap({ inStock: true, offers: 3 }, "2026-12-12"))).toEqual(["out_of_stock"]);
    expect(kinds(snap({ inStock: true, offers: 1 }), snap({ inStock: false, offers: 0 }, "2026-12-12"))).toEqual(["back_in_stock"]);
  });
  it("BSR moved 30% or more over 7 days", () => {
    expect(kinds(snap({ mainRank: 1300 }), null, snap({ mainRank: 1000 }, "2026-12-06"))).toEqual(["bsr_move"]);
    expect(kinds(snap({ mainRank: 1290 }), null, snap({ mainRank: 1000 }, "2026-12-06"))).toEqual([]);
    expect(competitorAlerts(snap({ mainRank: 600 }), null, snap({ mainRank: 1000 }, "2026-12-06"))[0].detail).toMatch(/-40% over 7 days \(selling more\)/);
  });
  it("reviews up 10 or more in 7 days; rating changed by 0.2 or more", () => {
    expect(kinds(snap({ reviews: 110 }), null, snap({ reviews: 100 }, "2026-12-06"))).toEqual(["review_jump"]);
    expect(kinds(snap({ reviews: 109 }), null, snap({ reviews: 100 }, "2026-12-06"))).toEqual([]);
    expect(kinds(snap({ rating: 4.3 }), null, snap({ rating: 4.5 }, "2026-12-06"))).toEqual(["rating_change"]);
    expect(kinds(snap({ rating: 4.4 }), null, snap({ rating: 4.5 }, "2026-12-06"))).toEqual([]);
  });
  it("title or main image changed (the same image at another size isn't a change)", () => {
    expect(kinds(snap({ title: "New title" }), snap({ title: "Old title" }, "2026-12-12"))).toEqual(["title_change"]);
    expect(kinds(snap({ image: "https://m.media-amazon.com/images/I/abc.jpg" }), snap({ image: "https://m.media-amazon.com/images/I/abc._SL500_.jpg" }, "2026-12-12"))).toEqual([]);
    expect(kinds(snap({ image: "https://m.media-amazon.com/images/I/xyz.jpg" }), snap({ image: "https://m.media-amazon.com/images/I/abc.jpg" }, "2026-12-12"))).toEqual(["image_change"]);
  });
  it("the week-ago snapshot is the one nearest 7 days back, 6 to 10 days", () => {
    const xs = [snap({}, "2026-12-12"), snap({}, "2026-12-07"), snap({}, "2026-12-05"), snap({}, "2026-12-01")];
    expect(weekAgoOf(xs, "2026-12-13")!.day).toBe("2026-12-07");
    expect(weekAgoOf([snap({}, "2026-12-12")], "2026-12-13")).toBeNull();
  });
});

describe("competitors: suggestions", () => {
  it("from product targets and Top Search Terms clicks, best first; own, tracked and turned-down ASINs left out", () => {
    const c = suggestCandidates({
      exclude: new Set(["B0OWN00001", "B0REJECTED"]),
      targets: [{ asin: "B0TARGET01", clicks: 40, orders: 3, campaign: "PT rivals" }, { asin: "B0OWN00001", clicks: 99, orders: 9, campaign: "PT" }, { asin: "B0BOTH0001", clicks: 5, orders: 0, campaign: "PT rivals" }],
      clicked: [{ asin: "B0BOTH0001", term: "pill organiser 7 day", clickShare: 0.21, rank: 1 }, { asin: "B0REJECTED", term: "pill box", clickShare: 0.1, rank: 2 }, { asin: "B0CLICK001", term: "pill box", clickShare: 0.08, rank: 3 }],
    });
    expect(c.map((x) => x.asin)).toEqual(["B0BOTH0001", "B0TARGET01", "B0CLICK001"]);
    expect(c[0].sources).toEqual(["product_targeting", "search_term_clicks"]);
    expect(c[0].evidence).toContain('#1 clicked on "pill organiser 7 day" (21.0% of clicks)');
  });
  it("reads the ASIN out of a product target's expression", () => {
    expect([targetAsin('asin="B0TARGET01"'), targetAsin("ASIN_SAME_AS: b0target01"), targetAsin('category="123"')]).toEqual(["B0TARGET01", "B0TARGET01", null]);
  });
});

describe("competitors: the comparison", () => {
  it("90-day price series: stored snapshots, Keepa's history before them", () => {
    const keepa: [number, number][] = [[Date.parse("2026-09-20T10:00:00Z"), 11], [Date.parse("2026-12-10T10:00:00Z"), 12], [Date.parse("2026-08-01T10:00:00Z"), 99]];
    expect(priceSeries([{ day: "2026-12-10", price: 12.5 }, { day: "2026-12-13", price: 13 }, { day: "2026-12-12", price: null }], keepa, "2026-12-13")).toEqual([
      { day: "2026-09-20", price: 11 }, { day: "2026-12-10", price: 12.5 }, { day: "2026-12-13", price: 13 },
    ]);
  });
  it("a missing Keepa field shows —, never a guess", () => {
    const s = snap({ price: 12 });
    expect([dash(s.rating), dash(s.reviews), dash(s.monthlySold), dash(s.price, (n) => `£${n.toFixed(2)}`)]).toEqual(["—", "—", "—", "£12.00"]);
  });
});
