import { describe, expect, it } from "vitest";
import { BA_UNAVAILABLE, marketShare, tosScale, weekOf, weeklyTos, type MarketInput, type SqpWeek } from "./marketShare";

// Sunday-start weeks, oldest → newest; W4 is the latest.
const W = ["2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"];
const W4 = W[3], W3 = W[2];
const sqp = (week: string, query: string, p: Partial<SqpWeek> = {}): SqpWeek => ({
  week, query, volume: 1000, impressionsShare: 20, clicksShare: 10, purchasesShare: 12, clicksAsin: 10, clicksTotal: 200, purchasesAsin: 2, purchasesTotal: 20, ...p,
});
const base = (p: Partial<MarketInput> = {}): MarketInput => ({
  weeks: W, hasBrandAnalytics: true, sqp: [], paid: [], paidWeeks: W, top: new Map(), tos: [], adTerms: [], keywords: [], minShare: 1, minPurchaseShare: 10, ...p,
});
const every = (query: string, p: Partial<SqpWeek> = {}) => W.map((w) => sqp(w, query, p));

describe("market share: merge per normalised search term (Step 7.9)", () => {
  it("merges paid share, Brand Analytics, Top Search Terms and keywords under one normalised term", () => {
    const r = marketShare(base({
      sqp: every("Pill Box!", { impressionsShare: 30 }),
      paid: [{ week: W4, term: "pill-box", share: 12.5, rank: 3 }, { week: W3, term: "PILL BOX", share: 10, rank: 4 }],
      top: new Map([["pill box", { week: W4, rows: [{ rank: 2, asin: "B0MINE0001", clickShare: 8, conversionShare: 9, own: true }, { rank: 1, asin: "B0OTHER001", clickShare: 20, conversionShare: 25, own: false }] }]]),
      keywords: [{ keywordId: "k1", term: "Pill Box", matchType: "EXACT", bid: 0.8, campaign: "c1" }],
    }));
    expect(r.terms).toHaveLength(1);
    const t = r.terms[0];
    expect(t.term).toBe("pill box");
    expect(t.paid).toMatchObject({ share: 12.5, rank: 3, prevShare: 10 });
    expect(t.total).toMatchObject({ impressions: 30, clicks: 10, purchases: 12 });
    expect(t.organic).toBe(17.5);
    expect(t.top3!.map((x) => x.rank)).toEqual([1, 2]);
    expect(t.mineInTop3).toBe(true);
    expect(t.ads).toEqual([{ matchType: "exact", bid: 0.8 }]);
  });

  it("a stored week without the term means 0% paid; a week not stored means unknown", () => {
    const r = marketShare(base({ sqp: every("pill case"), paid: [], paidWeeks: [W4] }));
    expect(r.terms[0].paid.share).toBe(0);
    expect(r.terms[0].paid.prevShare).toBeNull();
    expect(r.terms[0].paid.series).toEqual([null, null, null, 0]);
  });

  it("summary: shares weighted by searches; a 13-week trend with gaps where nothing is stored", () => {
    const r = marketShare(base({
      sqp: [...every("a", { volume: 300, impressionsShare: 10 }), ...every("b", { volume: 100, impressionsShare: 30 })],
      paid: [{ week: W4, term: "a", share: 20, rank: 1 }, { week: W4, term: "b", share: 0, rank: null }], paidWeeks: [W4],
    }));
    expect(r.summary.week).toBe(W4);
    expect(r.summary.weightedPaid).toBe(15); // (20×300 + 0×100) / 400
    expect(r.summary.weightedTotal).toBe(15); // (10×300 + 30×100) / 400
    expect(r.summary.trend.map((p) => p.paid)).toEqual([null, null, null, 15]);
  });
});

describe("market share insights", () => {
  it("Ads carry you: high paid share, low organic (Brand Analytics minus paid)", () => {
    const r = marketShare(base({ sqp: every("pill box", { impressionsShare: 14 }), paid: W.map((w) => ({ week: w, term: "pill box", share: 12, rank: 1 })) }));
    expect(r.insights.map((i) => i.kind)).toEqual(["ads_carry"]);
    expect(r.insights[0].text).toMatch(/listing and SEO/);
    expect(r.insights[0].action).toBeNull();
  });

  it("Organic strong, ads redundant: high purchase share and paid share on a term bid on exact", () => {
    const input = base({
      sqp: every("pill box", { impressionsShare: 40, purchasesShare: 15 }), paid: W.map((w) => ({ week: w, term: "pill box", share: 20, rank: 1 })),
      keywords: [{ keywordId: "k1", term: "pill box", matchType: "EXACT", bid: 1, campaign: "c" }],
    });
    expect(marketShare(input).insights.map((i) => i.kind)).toEqual(["organic_strong"]);
    expect(marketShare(input).insights[0].text).toMatch(/Strong organic visibility/);
    // Broad only: not this insight (the rule acts on exact).
    expect(marketShare({ ...input, keywords: [{ ...input.keywords[0], matchType: "BROAD" }] }).insights).toEqual([]);
  });

  it("Under-exposed winner: conversion ≥ the search's but paid share under 5% → a bid proposal you raise", () => {
    const r = marketShare(base({ sqp: every("pill case", { clicksAsin: 5, purchasesAsin: 1, clicksTotal: 100, purchasesTotal: 10 }), paid: W.map((w) => ({ week: w, term: "pill case", share: 2, rank: 9 })) }));
    expect(r.insights.map((i) => i.kind)).toEqual(["under_exposed"]);
    expect(r.insights[0].action).toBe("propose_bid");
    expect(r.insights[0].text).toMatch(/nothing changes on Amazon until you approve/);
    // Converting below the search: nothing.
    expect(marketShare(base({ sqp: every("pill case", { clicksAsin: 5, purchasesAsin: 0 }), paid: [] })).insights).toEqual([]);
    // Too few clicks to judge conversion: nothing.
    expect(marketShare(base({ sqp: every("pill case", { clicksAsin: 2, purchasesAsin: 1 }), paid: [] })).insights).toEqual([]);
  });

  it("Losing the top slot: a campaign's top-of-search share down ≥ 20 points week on week", () => {
    const tos = [
      { campaign: "c1", name: "Pill exact", week: W3, share: 55, impressions: 500 }, { campaign: "c1", name: "Pill exact", week: W4, share: 30, impressions: 400 },
      { campaign: "c2", name: "Pill broad", week: W3, share: 40, impressions: 500 }, { campaign: "c2", name: "Pill broad", week: W4, share: 25, impressions: 400 },
    ];
    const r = marketShare(base({ sqp: every("x", { impressionsShare: 0.5 }), tos }));
    expect(r.insights.filter((i) => i.kind === "losing_top").map((i) => i.campaign)).toEqual(["Pill exact"]);
    expect(r.insights.find((i) => i.kind === "losing_top")!.text).toMatch(/55\.0% → 30\.0%/);
  });

  it("minimum-share guard (shared with the visibility rules): nothing fires on a term under it", () => {
    const tiny = base({ sqp: every("pill box", { impressionsShare: 0.8, clicksAsin: 5, purchasesAsin: 1, clicksTotal: 100, purchasesTotal: 10 }), paid: W.map((w) => ({ week: w, term: "pill box", share: 0.5, rank: 20 })) });
    const r = marketShare(tiny);
    expect(r.insights).toEqual([]);
    expect(r.guarded[0]).toMatch(/"pill box": share too small to act on .*under 1%/);
    // The setting lowered: the same term fires.
    expect(marketShare({ ...tiny, minShare: 0.5 }).insights.map((i) => i.kind)).toEqual(["under_exposed"]);
    // Losing the top slot is guarded on the week before's share.
    const tos = [{ campaign: "c", name: "C", week: W3, share: 0.6, impressions: 10 }, { campaign: "c", name: "C", week: W4, share: 0, impressions: 10 }];
    expect(marketShare(base({ tos, minShare: 1 })).guarded.some((g) => /C: top-of-search share 0\.60%/.test(g))).toBe(true);
  });
});

describe("no Brand Analytics (no Brand Registry): paid share only", () => {
  it("shows paid share and rank, no total share, top 3 or organic; weighs by ad impressions; Brand Analytics insights don't fire", () => {
    const r = marketShare(base({
      hasBrandAnalytics: false, sqp: [],
      paid: W.map((w) => ({ week: w, term: "pill box", share: 30, rank: 1 })),
      adTerms: [{ week: W4, term: "pill box", campaign: "c1", impressions: 50, clicks: 2, orders: 0 }],
      top: new Map([["pill box", { week: W4, rows: [{ rank: 1, asin: "B0X", clickShare: 1, conversionShare: 1, own: false }] }]]),
    }));
    const t = r.terms[0];
    expect(t.paid.share).toBe(30);
    expect(t.total).toBeNull();
    expect(t.organic).toBeNull();
    expect(t.top3).toBeNull();
    expect(t.conversion).toBeNull();
    expect(r.summary.weightedPaid).toBe(30);
    expect(r.summary.weightedTotal).toBeNull();
    expect(r.summary.weights).toMatch(/ad impressions/);
    expect(r.insights).toEqual([]);
    expect(BA_UNAVAILABLE).toBe("Brand Analytics unavailable for this brand – needs Brand Registry");
  });
});

describe("top-of-search per campaign and week", () => {
  it("fractions (all ≤ 1) read ×100; days weighted by impressions; weeks start on Sunday", () => {
    expect(tosScale([0.2, 0.9, null])).toBe("fraction");
    expect(tosScale([0.2, 45])).toBe("percent");
    expect(weekOf("2026-12-05")).toBe("2026-11-29");
    expect(weekOf("2026-11-29")).toBe("2026-11-29");
    const w = weeklyTos([
      { campaign: "c", name: "C", date: "2026-11-30", impressions: 300, tos: 0.5 },
      { campaign: "c", name: "C", date: "2026-12-01", impressions: 100, tos: 0.1 },
      { campaign: "c", name: "C", date: "2026-12-02", impressions: 0, tos: null },
    ]);
    expect(w).toEqual([{ campaign: "c", name: "C", week: "2026-11-29", share: 40, impressions: 400 }]);
  });
});

describe("market share: ranking and product targets (Step 7.9a)", () => {
  const ad = (term: string, impressions: number, week = W4) => ({ week, term, campaign: "c1", impressions, clicks: 0, orders: 0 });
  it("ranks by the product's ad impressions, then by searches, not by raw share", () => {
    const r = marketShare(base({
      hasBrandAnalytics: false,
      adTerms: [ad("pill box", 900), ad("tablet sorter 7 day", 3), ad("pill organiser", 40)],
      paid: [{ week: W4, term: "tablet sorter 7 day", share: 100, rank: 1 }, { week: W4, term: "pill box", share: 12, rank: 3 }, { week: W4, term: "pill organiser", share: 30, rank: 2 }],
    }));
    expect(r.terms.map((t) => t.term)).toEqual(["pill box", "pill organiser", "tablet sorter 7 day"]);
    // With no ad impressions on either, Brand Analytics' search volume decides.
    const v = marketShare(base({ sqp: [...every("pill case", { volume: 50 }), ...every("pill box", { volume: 5000 })] }));
    expect(v.terms.map((t) => t.term)).toEqual(["pill box", "pill case"]);
  });

  it("ASINs matched by product targeting are listed apart, not as search terms, and stay out of the summary", () => {
    const r = marketShare(base({
      hasBrandAnalytics: false,
      adTerms: [ad("b0dp2fbh4v", 500), ad("pill box", 100)],
      paid: [{ week: W4, term: "B0DP2FBH4V", share: 100, rank: 1 }, { week: W4, term: "pill box", share: 10, rank: 2 }],
    }));
    expect(r.terms.map((t) => t.term)).toEqual(["pill box"]);
    expect(r.productTargets.map((t) => [t.term, t.paid.share, t.adImpressions])).toEqual([["b0dp2fbh4v", 100, 500]]);
    expect(r.summary.weightedPaid).toBe(10);
  });
});

describe("market share: one row per normalised term (Step 7.9a)", () => {
  it("copies differing only in case, spacing, NFKC or zero-width characters merge; \"seatbelts\" stays its own search", () => {
    const ad = (term: string, impressions: number) => ({ week: W4, term, campaign: "c1", impressions, clicks: 0, orders: 0 });
    const r = marketShare(base({
      hasBrandAnalytics: false,
      adTerms: [ad("dog seat belts for cars uk", 300), ad("Dog Seat Belts for cars UK ", 91), ad("dog seat​ belts for cars uk", 0), ad("dog seatbelts for cars uk", 27)],
      paid: [{ week: W4, term: "ｄｏｇ seat belts for cars uk", share: 2, rank: 9 }],
    }));
    expect(r.terms.map((t) => [t.term, t.adImpressions, t.paid.share])).toEqual([["dog seat belts for cars uk", 391, 2], ["dog seatbelts for cars uk", 27, 0]]);
  });
});
