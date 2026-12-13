import { describe, expect, it } from "vitest";
import { recentWeeks } from "./finder";
import {
  arrow, asinOption, bigAdChange, markersFor, sqpBatches, SQP_ASIN_CHARS, trackedTerms, visibilityAlerts, visibilityScore, weekOf, type VisRow,
} from "./visibility";

const asin = (i: number) => `B0${String(i).padStart(8, "0")}`;
const row = (query: string, p: Partial<VisRow> = {}): VisRow => ({ week: "2026-11-29", query, volume: 100, impressionsShare: 0, clicksShare: 0, purchasesShare: 0, impressionsAsin: 0, purchasesAsin: 0, ...p });

describe("SQP asin option: batches of at most 200 characters", () => {
  it("18 ASINs fit (197 characters), the 19th starts a new batch", () => {
    const b = sqpBatches(Array.from({ length: 19 }, (_, i) => asin(i)));
    expect(b.map((x) => x.length)).toEqual([18, 1]);
    expect(asinOption(b[0])).toHaveLength(197);
  });
  it("every batch's option is within the limit, space-separated, each ASIN once, sorted", () => {
    const list = Array.from({ length: 100 }, (_, i) => asin(99 - i));
    const b = sqpBatches([...list, list[0].toLowerCase(), "not-an-asin"]);
    expect(b.flat()).toEqual([...list].sort());
    for (const x of b) {
      expect(asinOption(x).length).toBeLessThanOrEqual(SQP_ASIN_CHARS);
      expect(asinOption(x)).toMatch(/^[A-Z0-9]{10}( [A-Z0-9]{10})*$/);
    }
    expect(b).toHaveLength(6);
    expect(sqpBatches([])).toEqual([]);
  });
});

describe("week boundary", () => {
  it("a week is asked for from the Monday after it closes: on Sunday the week just ended isn't complete yet", () => {
    // Sat 5 Dec 2026 closes the week of 29 Nov. Sunday 6 Dec: still the week before. Monday 7 Dec: 29 Nov.
    expect(recentWeeks("2026-12-06", 13)[0]).toEqual({ start: "2026-11-22", end: "2026-11-28" });
    expect(recentWeeks("2026-12-07", 13)[0]).toEqual({ start: "2026-11-29", end: "2026-12-05" });
    const ws = recentWeeks("2026-12-07", 13);
    expect(ws).toHaveLength(13);
    expect(ws.at(-1)).toEqual({ start: "2026-09-06", end: "2026-09-12" });
  });
  it("a date's Brand Analytics week starts on the Sunday before it (or that Sunday)", () => {
    expect(weekOf("2026-12-05")).toBe("2026-11-29");
    expect(weekOf("2026-11-29T23:00:00Z")).toBe("2026-11-29");
    expect(weekOf("2026-12-06")).toBe("2026-12-06");
  });
});

describe("visibility score: Σ(volume × impression share) ÷ Σ(volume)", () => {
  it("weights each term's impression share by its search volume", () => {
    // 1000 × 10% + 100 × 50% = 150 → 150 / 1100 = 13.6%
    expect(visibilityScore([{ volume: 1000, impressionsShare: 10 }, { volume: 100, impressionsShare: 50 }])).toBeCloseTo(13.636, 2);
  });
  it("a term with no share counts as 0; no volume adds nothing; none at all is null", () => {
    expect(visibilityScore([{ volume: 300, impressionsShare: 20 }, { volume: 100, impressionsShare: null }])).toBeCloseTo(15, 5);
    expect(visibilityScore([{ volume: 0, impressionsShare: 80 }, { volume: null, impressionsShare: 50 }, { volume: 100, impressionsShare: 5 }])).toBeCloseTo(5, 5);
    expect(visibilityScore([])).toBeNull();
  });
});

describe("tracked terms and arrows", () => {
  it("top 20 by volume where you had impressions, plus pins", () => {
    const week = [row("a", { volume: 50, impressionsAsin: 3 }), row("b", { volume: 900, impressionsAsin: 0 }), row("c", { volume: 400, impressionsAsin: 1 })];
    expect(trackedTerms(week, ["Pinned Term"], 20)).toEqual(["c", "a", "pinned term"]);
    expect(trackedTerms(week, [], 1)).toEqual(["c"]);
  });
  it("arrows by percentage points", () => {
    expect([arrow(5, 4), arrow(4, 5), arrow(5, 5.05), arrow(5, null), arrow(null, 5)]).toEqual(["up", "down", "same", "new", null]);
  });
});

describe("alert thresholds", () => {
  it("a pinned term's impression share down 30% or more fires; 29% doesn't; unpinned terms don't", () => {
    const prev = [row("pill box", { impressionsShare: 10 }), row("pill case", { impressionsShare: 10 }), row("dosette", { impressionsShare: 10 })];
    const cur = [row("pill box", { impressionsShare: 7 }), row("pill case", { impressionsShare: 7.1 }), row("dosette", { impressionsShare: 1 })];
    expect(visibilityAlerts(cur, prev, ["pill box", "pill case"])).toEqual([{ term: "pill box", kind: "pinned_drop", before: 10, after: 7 }]);
  });
  it("a pinned term missing from this week counts as 0", () => {
    expect(visibilityAlerts([], [row("pill box", { impressionsShare: 4 })], ["pill box"])).toEqual([{ term: "pill box", kind: "pinned_drop", before: 4, after: 0 }]);
  });
  it("a term with ≥ 1% purchase share last week that falls to 0 fires; 0.9% doesn't; still selling doesn't", () => {
    const prev = [row("a", { purchasesShare: 1 }), row("b", { purchasesShare: 0.9 }), row("c", { purchasesShare: 5 }), row("d", { purchasesShare: 2 })];
    const cur = [row("a", { purchasesShare: 0 }), row("b", { purchasesShare: 0 }), row("c", { purchasesShare: 0.5 })];
    expect(visibilityAlerts(cur, prev, [])).toEqual([
      { term: "d", kind: "purchases_lost", before: 2, after: 0 },
      { term: "a", kind: "purchases_lost", before: 1, after: 0 },
    ]);
  });
});

describe("change markers", () => {
  it("big ad changes: bid or budget ±30%, state, new; small moves aren't", () => {
    expect(bigAdChange("bid", "1.00", "1.30")).toBe(true);
    expect(bigAdChange("bid", "1.00", "0.75")).toBe(false);
    expect(bigAdChange("budget", "10", "6")).toBe(true);
    expect(bigAdChange("state", "enabled", "paused")).toBe(true);
    expect(bigAdChange("create", null, "exact")).toBe(true);
  });
  it("one marker per kind and week within the weeks shown, counted", () => {
    const m = markersFor([
      { date: "2026-12-01", kind: "listing", label: "Title changed" },
      { date: "2026-12-02T10:00:00Z", kind: "ads", label: "Bid 0.50 → 0.90" },
      { date: "2026-12-03", kind: "ads", label: "Paused" },
      { date: "2026-01-01", kind: "ads", label: "too old" },
    ], ["2026-11-22", "2026-11-29"]);
    expect(m).toEqual([
      { week: "2026-11-29", date: "2026-12-02", kind: "ads", label: "2 ad changes" },
      { week: "2026-11-29", date: "2026-12-01", kind: "listing", label: "Title changed" },
    ]);
  });
});
