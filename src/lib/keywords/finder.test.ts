import { describe, expect, it } from "vitest";
import {
  buildFinder, isAsinTerm, lastCompleteWeek, keywordReaches, markKeyword, negativeBlocks, parseKeywordRecs, tooBroad, parseSqp, recentWeeks, termWindows, TopTermsScanner, type TermFact,
} from "./finder";

describe("Brand Analytics weeks", () => {
  it("is the last Sunday–Saturday week ended at least two days ago", () => {
    // Saturday 12 Dec 2026: the week ending today isn't complete; nor is it published.
    expect(lastCompleteWeek("2026-12-12")).toEqual({ start: "2026-11-29", end: "2026-12-05" });
    // Monday 7 Dec: Saturday 5 Dec is two days back.
    expect(lastCompleteWeek("2026-12-07")).toEqual({ start: "2026-11-29", end: "2026-12-05" });
    // Sunday 6 Dec: only one day after, so the week before.
    expect(lastCompleteWeek("2026-12-06")).toEqual({ start: "2026-11-22", end: "2026-11-28" });
  });
  it("lists recent weeks newest first", () => {
    expect(recentWeeks("2026-12-12", 3).map((w) => w.start)).toEqual(["2026-11-29", "2026-11-22", "2026-11-15"]);
  });
});

// The layout Amazon returned for B0H9ZKYYHZ (week of 29 Nov 2026), one row.
const SQP = {
  reportSpecification: { reportType: "GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT", reportOptions: { asin: "B0H9ZKYYHZ", reportPeriod: "WEEK" }, dataStartTime: "2026-11-29", dataEndTime: "2026-12-05" },
  dataByAsin: [
    {
      startDate: "2026-11-29", endDate: "2026-12-05", asin: "B0H9ZKYYHZ",
      searchQueryData: { searchQuery: "tablet dispenser 3x day", searchQueryScore: 39, searchQueryVolume: 6 },
      impressionData: { totalQueryImpressionCount: 122, asinImpressionCount: 5, asinImpressionShare: 4.1 },
      clickData: { totalClickCount: 4, totalClickRate: 66.67, asinClickCount: 1, asinClickShare: 25, totalMedianClickPrice: { amount: 6.99, currencyCode: "GBP" }, asinMedianClickPrice: { amount: 6.99, currencyCode: "GBP" } },
      cartAddData: { totalCartAddCount: 0, totalCartAddRate: 0, asinCartAddCount: 0, asinCartAddShare: null },
      purchaseData: { totalPurchaseCount: 0, totalPurchaseRate: 0, asinPurchaseCount: 0, asinPurchaseShare: null },
    },
    { startDate: "2026-11-29", asin: "B0H9ZKYYHZ", searchQueryData: { searchQuery: "" } },
  ],
};

describe("Search Query Performance", () => {
  it("reads the query, volume and each funnel step in total and for the ASIN", () => {
    const [r, ...rest] = parseSqp(SQP);
    expect(rest).toEqual([]);
    expect(r).toMatchObject({
      asin: "B0H9ZKYYHZ", weekStart: "2026-11-29", weekEnd: "2026-12-05", query: "tablet dispenser 3x day", queryScore: 39, volume: 6,
      impressionsTotal: 122, impressionsAsin: 5, impressionsShare: 4.1, clicksTotal: 4, clicksAsin: 1, clicksShare: 25,
      cartAddsTotal: 0, cartAddsShare: null, purchasesTotal: 0, purchasesShare: null, medianPrice: 6.99,
    });
  });
  it("is empty for anything else", () => {
    expect(parseSqp(null)).toEqual([]);
    expect(parseSqp({ dataByAsin: "x" })).toEqual([]);
  });
});

const topRow = (term: string, rank: number, asin: string, name = "Item") =>
  JSON.stringify({ departmentName: "Amazon.co.uk", searchTerm: term, searchFrequencyRank: 1234, clickedAsin: asin, clickedItemName: name, clickShareRank: rank, clickShare: 0.2, conversionShare: 0.1 });

describe("Top Search Terms, read as a stream", () => {
  const doc = `{"reportSpecification":{"reportType":"GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT","reportOptions":{"reportPeriod":"WEEK"}},"dataByDepartmentAndSearchTerm":[${[
    topRow("pill box", 1, "B000000001", "Pill box {7 day} \"XL\""),
    topRow("pill box", 2, "B0H9ZKYYHZ"),
    topRow("pill box", 3, "B000000003", "back\\slash }"),
    topRow("dog lead", 1, "B000000004"),
    topRow("Pill Organiser", 1, "B000000005"),
  ].join(",")}]}`;

  it("keeps only the wanted terms, whatever the chunk boundaries, braces or escapes in titles", () => {
    for (const size of [1, 7, 64, doc.length]) {
      const s = new TopTermsScanner(new Set(["pill box", "pill organiser"]));
      for (let i = 0; i < doc.length; i += size) s.push(doc.slice(i, i + size));
      expect(s.scanned).toBe(5);
      expect(s.rows.map((r) => `${r.searchTerm}#${r.clickRank} ${r.asin}`)).toEqual(["pill box#1 B000000001", "pill box#2 B0H9ZKYYHZ", "pill box#3 B000000003", "pill organiser#1 B000000005"]);
      expect(s.rows[0].title).toBe('Pill box {7 day} "XL"');
      expect(s.rows[2].title).toBe("back\\slash }");
      expect(s.rows[0]).toMatchObject({ frequencyRank: 1234, clickShare: 0.2, conversionShare: 0.1 });
    }
  });
});

describe("Amazon Ads keyword recommendations", () => {
  it("reads v5's keywordTargetList, one row per match type, the bid the median suggestion", () => {
    const recs = parseKeywordRecs({
      keywordTargetList: [
        { keyword: "pill organiser", searchTermImpressionShare: 12.5, searchTermImpressionRank: 3, bidInfo: [
          { matchType: "EXACT", rank: 1, bid: 0.9, suggestedBid: { rangeStart: 0.6, rangeMedian: 0.85, rangeEnd: 1.2 } },
          { matchType: "PHRASE", rank: 4, bid: 0.7 },
        ] },
        { keyword: "", bidInfo: [] },
      ],
    });
    expect(recs).toEqual([
      { keyword: "pill organiser", matchType: "exact", rank: 1, bid: 0.85, bidLow: 0.6, bidHigh: 1.2, impressionShare: 12.5, impressionRank: 3 },
      { keyword: "pill organiser", matchType: "phrase", rank: 4, bid: 0.7, bidLow: null, bidHigh: null, impressionShare: 12.5, impressionRank: 3 },
    ]);
  });
  it("reads a flat list too, and pence when asked", () => {
    expect(parseKeywordRecs([{ keyword: "pill box", matchType: "broad", rank: 2, bid: 75 }], { minorUnits: true })).toEqual([
      { keyword: "pill box", matchType: "broad", rank: 2, bid: 0.75, bidLow: null, bidHigh: null, impressionShare: null, impressionRank: null },
    ]);
    expect(parseKeywordRecs({ nothing: true })).toEqual([]);
  });
});

const fact = (term: string, from: string, to: string, clicks: number, cost: number, orders: number, sales: number, source: "api" | "import"): TermFact =>
  ({ term, dateFrom: from, dateTo: to, impressions: clicks * 10, clicks, cost, orders, sales, source });

describe("search terms over 7, 30 and 60 days", () => {
  // Today 12 Dec: windows end 11 Dec. API daily rows from 17 Nov; an import over 20 Oct – 15 Nov.
  const facts = [
    fact("Pill Box", "2026-12-10", "2026-12-10", 2, 1, 1, 8, "api"),
    fact("pill box", "2026-11-20", "2026-11-20", 3, 1.5, 0, 0, "api"),
    fact("pill box", "2026-10-20", "2026-11-15", 10, 5, 2, 16, "import"),
    // An import overlapping the API's days isn't counted (the API's days are).
    fact("pill box", "2026-11-10", "2026-11-22", 99, 99, 9, 99, "import"),
    fact("b0h9zkyyhz", "2026-12-10", "2026-12-10", 5, 2, 0, 0, "api"),
    fact("dog lead", "2026-12-11", "2026-12-11", 1, 0.4, 0, 0, "api"),
  ];
  const { byTerm, coverage } = termWindows(facts, "2026-12-12");
  it("sums each term's days by window, the import only where it fits and comes before the API's days", () => {
    expect(byTerm.get("pill box")![7]).toEqual({ impressions: 20, clicks: 2, orders: 1, cost: 1, sales: 8, acos: 0.125 });
    expect(byTerm.get("pill box")![30]).toMatchObject({ clicks: 5, orders: 1, cost: 2.5 });
    expect(byTerm.get("pill box")![60]).toMatchObject({ clicks: 15, orders: 3, cost: 7.5, sales: 24 });
    expect(byTerm.get("dog lead")![7].acos).toBe(Infinity);
  });
  it("leaves product-targeting terms (ASINs) out", () => {
    expect(byTerm.has("b0h9zkyyhz")).toBe(false);
    expect(isAsinTerm("B0H9ZKYYHZ")).toBe(true);
    expect(isAsinTerm("b0 pill box")).toBe(false);
  });
  it("says where each window's data starts", () => {
    expect(coverage[7]).toEqual({ from: "2026-12-05", to: "2026-12-11", covered: "2026-12-10" });
    expect(coverage[60]).toEqual({ from: "2026-10-13", to: "2026-12-11", covered: "2026-10-20" });
  });
});

describe("marks", () => {
  const keywords = [
    { text: "pill box", matchType: "Exact", state: "enabled" },
    { text: "Pill Box", matchType: "Broad", state: "enabled" },
    { text: "pill case", matchType: "phrase", state: "paused" },
  ];
  const negatives = [{ text: "dog", matchType: "Negative phrase" }, { text: "free pills", matchType: "Negative exact" }];
  const x = { keywords, negatives, harvested: new Set(["weekly pill box"]) };
  it("targeted with its live match types; paused ones don't count", () => {
    expect(markKeyword("pill box", x)).toEqual({ mark: "targeted", matchTypes: ["exact", "broad"], negatived: false });
    expect(markKeyword("pill case", x).mark).toBe("new");
  });
  it("negative: a negative exact on it or a negative phrase inside it", () => {
    expect(markKeyword("free pills", x).mark).toBe("negative");
    expect(markKeyword("dog pill box", x).mark).toBe("negative");
    expect(markKeyword("doggy box", x).mark).toBe("new");
  });
  it("harvested when queued but not live yet", () => {
    expect(markKeyword("weekly pill box", x).mark).toBe("harvested");
  });
});

describe("the finder's rows", () => {
  it("merges the three sources by keyword, with marks, recommendations, SQP and the top clicked", () => {
    const { byTerm } = termWindows([fact("pill box", "2026-12-10", "2026-12-10", 2, 1, 1, 8, "api")], "2026-12-12");
    const rows = buildFinder({
      terms: byTerm,
      recs: [{ keyword: "Pill Box", matchType: "phrase", rank: 5, bid: 0.5, bidLow: null, bidHigh: null, impressionShare: null, impressionRank: null },
        { keyword: "pill box", matchType: "exact", rank: 2, bid: 0.8, bidLow: 0.5, bidHigh: 1, impressionShare: null, impressionRank: null },
        { keyword: "pill organiser", matchType: "exact", rank: 1, bid: 0.9, bidLow: null, bidHigh: null, impressionShare: null, impressionRank: null }],
      sqp: [...parseSqp(SQP), { ...parseSqp(SQP)[0], weekStart: "2026-11-22", volume: 3 }, { ...parseSqp(SQP)[0], query: "pill box", volume: 240 }],
      top: [{ searchTerm: "pill box", frequencyRank: 10, clickRank: 2, asin: "B0H9ZKYYHZ", title: null, clickShare: 0.1, conversionShare: 0 },
        { searchTerm: "pill box", frequencyRank: 10, clickRank: 1, asin: "B000000001", title: "Other", clickShare: 0.3, conversionShare: 0.4 }],
      ownAsins: new Set(["B0H9ZKYYHZ"]),
      keywords: [{ text: "pill box", matchType: "exact", state: "enabled" }], negatives: [], harvested: new Set(),
    });
    // Searches, orders, clicks and Amazon's rank: the rank-1 recommendation outranks a query of 6 searches.
    expect(rows.map((r) => r.norm)).toEqual(["pill box", "pill organiser", "tablet dispenser 3x day"]);
    const box = rows[0];
    expect(box.sources).toEqual(["search_terms", "recommendation", "sqp"]);
    expect(box.mark).toBe("targeted");
    expect(box.rec).toMatchObject({ rank: 2, bid: 0.8, matchType: "exact" });
    expect(box.sqp?.volume).toBe(240);
    expect(box.top.map((t) => [t.rank, t.asin, t.own])).toEqual([[1, "B000000001", false], [2, "B0H9ZKYYHZ", true]]);
    // The latest week's SQP wins for a query seen in two.
    expect(rows[2].sqp).toMatchObject({ week: "2026-11-29", volume: 6 });
    expect(rows[1]).toMatchObject({ mark: "new", sources: ["recommendation"], ads: null, sqp: null });
  });
});


describe("Too broad? negatives that block buyers", () => {
  it("a negative exact blocks only its own search; a negative phrase any search with its words in order", () => {
    expect(negativeBlocks({ text: "Pill Box", matchType: "Negative exact" }, "pill box")).toBe(true);
    expect(negativeBlocks({ text: "pill box", matchType: "negativeExact" }, "weekly pill box")).toBe(false);
    expect(negativeBlocks({ text: "dispenser", matchType: "Negative phrase" }, "pill dispenser 14 day")).toBe(true);
    expect(negativeBlocks({ text: "14 day", matchType: "Negative phrase" }, "day 14 pill")).toBe(false);
    expect(negativeBlocks({ text: "pill", matchType: "Negative phrase" }, "pills")).toBe(false);
  });

  it("lists each negative with the searches it blocks that had SQP purchases or ad orders; lost ones first, routing ones after", () => {
    const out = tooBroad(
      [
        { text: "dispenser", matchType: "Negative phrase", campaign: "Broad", level: "campaign" },
        { text: "dispenser", matchType: "Negative phrase", campaign: "Auto", level: "campaign" },
        { text: "free", matchType: "Negative phrase", campaign: "Auto", level: "campaign" },
        { text: "pill box xl", matchType: "Negative exact", campaign: "Broad", level: "ad group" },
      ],
      [
        { query: "pill dispenser 14 day", purchasesTotal: 3, purchasesAsin: 1, weekStart: "2026-11-29" },
        { query: "pill dispenser 14 day", purchasesTotal: 2, purchasesAsin: 0, weekStart: "2026-11-22" },
        { query: "tablet dispenser", purchasesTotal: 0, purchasesAsin: 0, weekStart: "2026-11-29" },
        { query: "pill box xl", purchasesTotal: 1, purchasesAsin: null, weekStart: "2026-11-29" },
      ],
      [{ term: "automatic pill dispenser", orders: 1 }, { term: "free pill box", orders: 0 }],
      [
        // The routing: pill box xl is an exact keyword in the Exact campaign, negatived in Broad.
        { text: "pill box xl", matchType: "Exact", campaign: "Exact", state: "enabled" },
        // In a campaign that has the negative: doesn't reach.
        { text: "pill dispenser", matchType: "Phrase", campaign: "Broad", state: "enabled" },
        // Paused: doesn't reach.
        { text: "automatic pill dispenser", matchType: "Exact", campaign: "Exact", state: "paused" },
      ],
    );
    expect(out).toEqual([
      { negative: "dispenser", matchType: "phrase", campaigns: ["Auto", "Broad"], lost: 2, blocked: [
        { search: "automatic pill dispenser", sqpPurchases: 0, sqpMine: 0, sqpWeeks: 0, adOrders: 1, reachedBy: null },
        { search: "pill dispenser 14 day", sqpPurchases: 5, sqpMine: 1, sqpWeeks: 2, adOrders: 0, reachedBy: null },
      ] },
      { negative: "pill box xl", matchType: "exact", campaigns: ["Broad"], lost: 0, blocked: [{ search: "pill box xl", sqpPurchases: 1, sqpMine: 0, sqpWeeks: 1, adOrders: 0, reachedBy: 'exact "pill box xl" in Exact' }] },
    ]);
  });

  it("a keyword reaches a search by its match type", () => {
    expect(keywordReaches({ text: "pill box", matchType: "Exact" }, "pill box")).toBe(true);
    expect(keywordReaches({ text: "pill box", matchType: "Exact" }, "pill box xl")).toBe(false);
    expect(keywordReaches({ text: "pill box", matchType: "Phrase" }, "weekly pill box xl")).toBe(true);
    expect(keywordReaches({ text: "pill box", matchType: "Phrase" }, "box pill")).toBe(false);
    expect(keywordReaches({ text: "pill box", matchType: "Broad" }, "box for my pill")).toBe(true);
  });
});
