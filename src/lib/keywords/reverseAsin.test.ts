import { describe, expect, it } from "vitest";
import { TopTermsScanner } from "./finder";
import {
  assertWeek, defenceAlerts, inListing, opportunities, reverseAsin, targetingMap, topTermsWeeks, TOP_TERMS_WEEKS, inTopTermsWindow, type TopRow,
} from "./reverseAsin";

const ME = "B0H9ZKYYHZ", C1 = "B0B5S2B5DW", C2 = "B08T6QJ44H", X = "B0018LMGZM";
const W = "2026-11-29", P = "2026-11-22";
const row = (week: string, term: string, clickRank: number, asin: string, conv: number | null = 0.05, click: number | null = 0.1, freq: number | null = 1000): TopRow =>
  ({ week, term, frequencyRank: freq, clickRank, asin, clickShare: click, conversionShare: conv });

describe("Brand Analytics weeks (Step 7.7)", () => {
  it("a WEEK report is one Sunday to Saturday week", () => {
    expect(() => assertWeek("2026-11-29", "2026-12-05")).not.toThrow();
    expect(() => assertWeek("2026-11-30", "2026-12-06")).toThrow(/starts on a Sunday/);
    expect(() => assertWeek("2026-11-29", "2026-12-04")).toThrow(/ends on a Saturday/);
    expect(() => assertWeek("2026-11-22", "2026-12-05")).toThrow(/one Sunday to Saturday week/);
    expect(() => assertWeek("29/11/2026", "2026-12-05")).toThrow(/Not a date/);
  });

  it("the latest closed week is due from the Monday after it (Step 7.8); 12 weeks, newest first, all valid", () => {
    // Sunday 6 Dec 2026: the week of 29 Nov (to Sat 5 Dec) isn't due yet (Amazon gave FATAL that Sunday).
    expect(topTermsWeeks("2026-12-06")[0]).toEqual({ start: "2026-11-22", end: "2026-11-28" });
    expect(topTermsWeeks("2026-12-07")[0]).toEqual({ start: "2026-11-29", end: "2026-12-05" });
    // Saturday 5 Dec: that week hasn't closed.
    expect(topTermsWeeks("2026-12-05")[0]).toEqual({ start: "2026-11-22", end: "2026-11-28" });
    // Wednesday 9 Dec.
    const ws = topTermsWeeks("2026-12-09");
    expect(ws).toHaveLength(TOP_TERMS_WEEKS);
    expect(ws[0]).toEqual({ start: "2026-11-29", end: "2026-12-05" });
    expect(ws[11]).toEqual({ start: "2026-09-13", end: "2026-09-19" });
    for (const w of ws) expect(() => assertWeek(w.start, w.end)).not.toThrow();
  });

  it("asked for and read only from 02:00 to 05:00 UK", () => {
    expect([119, 120, 299, 300, 8 * 60].map(inTopTermsWindow)).toEqual([false, true, true, false, false]);
  });
});

describe("top-3 mapping", () => {
  const listing = { title: "MTIMEDCARE Weekly Pill Organiser Box 7 Day", highlights: "3 times a day", bullets: ["Large compartments for tablets"], backend: "medication box dispenser" };
  const rows = [
    row(W, "pill box", 1, C1, 0.2, 0.3, 50), row(W, "pill box", 2, ME, 0.1, 0.2, 50), row(W, "pill box", 3, X, 0.05, 0.1, 50),
    row(W, "tablet dispenser", 2, C1, 0.12, 0.15, 900),
    row(W, "medication box", 3, C1, 0.04, 0.05, 400),
    row(P, "pill box", 2, C1, 0.15, 0.25, 60), row(P, "medication box", 3, C1, 0.04, 0.05, 420),
  ];
  const targeted = targetingMap([{ text: "Pill Box", matchType: "EXACT", state: "enabled" }, { text: "pill box", matchType: "phrase", state: "enabled" }, { text: "medication box", matchType: "exact", state: "paused" }]);

  it("every term the ASIN is top 3 for, most searched first, with week on week, your rank, targeting and listing", () => {
    const r = reverseAsin(rows, C1, { own: new Set([ME]), targeted, listing });
    expect(r.week).toBe(W);
    expect(r.prevWeek).toBe(P);
    expect(r.items.map((i) => i.term)).toEqual(["pill box", "medication box", "tablet dispenser"]);
    const pb = r.items[0];
    expect(pb).toMatchObject({ clickRank: 1, change: "up", lastWeek: { clickRank: 2 }, mine: [{ asin: ME, clickRank: 2 }], targeted: ["exact", "phrase"], listing: { title: true, any: true } });
    expect(pb.clickShareChange).toBeCloseTo(0.05);
    expect(r.items[1]).toMatchObject({ term: "medication box", change: "same", mine: [], targeted: [], listing: { title: false, backend: true, any: true } });
    expect(r.items[2]).toMatchObject({ term: "tablet dispenser", change: "new", listing: { any: false } });
  });

  it("without a week before, change is unknown; another ASIN's rows aren't its", () => {
    const r = reverseAsin(rows.filter((x) => x.week === W), X, { own: new Set([ME]), targeted: null, listing: null });
    expect(r.items).toEqual([expect.objectContaining({ term: "pill box", clickRank: 3, change: "unknown", targeted: null, listing: null })]);
  });

  it("with the weeks given, an ASIN missing from the newest week shows nothing (not last week's terms)", () => {
    const r = reverseAsin(rows.filter((x) => x.week === P), C1, { own: new Set(), targeted: null, listing: null, weeks: { week: W, prev: P } });
    expect(r.items).toEqual([]);
  });

  it("listing check looks at title, Item Highlights, bullets and backend", () => {
    expect(inListing(listing, "3 times")).toMatchObject({ highlights: true, any: true });
    expect(inListing(listing, "tablets compartments")).toMatchObject({ bullets: true });
    expect(inListing(null, "x")).toBeNull();
  });
});

describe("opportunities", () => {
  const listing = { title: "Weekly Pill Organiser", bullets: [], backend: "" };
  const base = { asin: ME, competitors: new Set([C1, C2]), targeted: targetingMap([{ text: "pill case", matchType: "broad", state: "enabled" }]), listing, dismissed: [] as { term: string }[] };
  const rows = [
    row(W, "pill dispenser 14 day", 1, C1, 0.3, 0.4, 500),
    row(W, "tablet box", 1, C2, 0.1, 0.2, 200), // exactly 10%: in
    row(W, "tablet box", 2, ME, 0.05, 0.1, 200),
    row(W, "vitamin box", 1, C1, 0.099, 0.2, 100), // under 10%
    row(W, "pill case", 1, C1, 0.5, 0.5, 50), // targeted
    row(W, "weekly organiser", 1, C2, 0.4, 0.5, 10), // in the title
    row(W, "daily pills", 1, X, 0.6, 0.5, 5), // not a tracked competitor
    row(P, "old term", 1, C1, 0.9, 0.9, 1), // an older week
  ];

  it("≥ 10% conversion by a tracked competitor, not targeted, not in the listing; most searched first", () => {
    const r = opportunities(rows, base);
    expect(r.week).toBe(W);
    expect(r.items.map((o) => o.term)).toEqual(["tablet box", "pill dispenser 14 day"]);
    expect(r.items[0]).toMatchObject({ myRank: 2, competitors: [{ asin: C2, conversionShare: 0.1 }] });
  });

  it("terms marked not relevant (the listing optimiser's list) are left out", () => {
    const r = opportunities(rows, { ...base, dismissed: [{ term: "Pill  Dispenser 14 day" }] });
    expect(r.items.map((o) => o.term)).toEqual(["tablet box"]);
  });

  it("no competitors tracked: nothing", () => {
    expect(opportunities(rows, { ...base, competitors: new Set() }).items).toEqual([]);
  });
});

describe("defence alerts", () => {
  const terms = ["pill box", "pill organiser", "new term"];
  it("a non-own ASIN newly in the top 3, and the product dropping out; own ASINs and terms with no baseline raise nothing", () => {
    const prev = [row(P, "pill box", 1, ME), row(P, "pill box", 2, C1), row(P, "pill box", 3, X), row(P, "pill organiser", 1, C1), row(P, "pill organiser", 2, ME)];
    const cur = [row(W, "pill box", 1, C1), row(W, "pill box", 2, C2, 0.1, 0.22), row(W, "pill box", 3, X),
      row(W, "pill organiser", 1, C1), row(W, "pill organiser", 2, ME), row(W, "pill organiser", 3, "B0OWNOTHER"),
      row(W, "new term", 1, C2)];
    const a = defenceAlerts(cur, prev, { asin: ME, own: new Set([ME, "B0OWNOTHER"]), terms });
    expect(a).toEqual([
      { term: "pill box", kind: "entered", competitor: C2, before: "not in the top 3", after: "#2 (22.0% of clicks)" },
      { term: "pill box", kind: "dropped", competitor: null, before: "#1", after: "out of the top 3" },
    ]);
  });
});

/** A Top Search Terms file generated a chunk at a time: never built whole. */
function* bigReport(rows: number, chunkChars = 64 * 1024): Generator<string> {
  let buf = '{"reportSpecification":{"reportType":"GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT","reportOptions":{"reportPeriod":"WEEK"}},"dataByDepartmentAndSearchTerm":[';
  for (let i = 0; i < rows; i++) {
    const term = i % 50_000 === 7 ? "pill box" : `term number ${i} {with "braces"}`;
    const asin = i % 70_000 === 11 ? C1 : `B0X${String(i % 9_999_999).padStart(7, "0")}`;
    buf += `${i ? "," : ""}{"departmentName":"Amazon.co.uk","searchTerm":${JSON.stringify(term)},"searchFrequencyRank":${i + 1},"clickedAsin":"${asin}","clickShareRank":${(i % 3) + 1},"clickShare":0.1234,"conversionShare":0.05}`;
    if (buf.length >= chunkChars) { yield buf; buf = ""; }
  }
  yield `${buf}]}`;
}

describe("streamed Top Search Terms (Step 7.7)", () => {
  it("a file far larger than the memory budget is read a chunk at a time and cut to the wanted terms and ASINs", () => {
    const BUDGET = 512 * 1024; // the most text the scan may hold at once
    const s = new TopTermsScanner(new Set(["pill box"]), new Set([C1]));
    for (const chunk of bigReport(300_000)) s.push(chunk);
    expect(s.chars).toBeGreaterThan(40 * BUDGET); // ~45 MB read
    expect(s.maxBuffered).toBeLessThan(BUDGET);
    expect(s.scanned).toBe(300_000);
    // 6 rows for "pill box" (i % 50000 === 7) and 5 for the tracked ASIN (i % 70000 === 11); none is both.
    expect(s.rows.filter((r) => r.searchTerm === "pill box")).toHaveLength(6);
    expect(s.rows.filter((r) => r.asin === C1)).toHaveLength(5);
    expect(s.rows).toHaveLength(11);
    expect(s.rows.find((r) => r.asin === C1)).toMatchObject({ clickShare: 0.1234, conversionShare: 0.05 });
  });

  it("without wanted ASINs it keeps only the wanted terms, as before", () => {
    const s = new TopTermsScanner(new Set(["pill box"]));
    for (const chunk of bigReport(100_001)) s.push(chunk);
    expect(s.rows.every((r) => r.searchTerm === "pill box")).toBe(true);
    expect(s.rows).toHaveLength(2); // i = 7 and 50007
  });
});
