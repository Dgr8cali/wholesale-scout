import { beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("server-only", () => ({}));
const lo = vi.hoisted(() => ({
  terms: [] as { term: string; purchases: number; clicks: number }[],
  dismissed: [] as { term: string; reason: string }[],
  content: { title: "MTIMEDCARE Weekly Pill Organiser", highlights: null, bullets: ["Large compartments"], backend: "medication box" } as Record<string, unknown> | null,
}));
vi.mock("./listingOptimiser", () => ({
  listingTerms: vi.fn(async () => lo.terms),
  storedContent: vi.fn(async () => lo.content),
  dismissedTerms: vi.fn(async () => lo.dismissed),
  dismissTerm: vi.fn(async (_a: string, term: string, reason: string) => { lo.dismissed.push({ term, reason }); }),
}));
const q = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("./adsKeywords", () => ({ queueExact: vi.fn(async (...a: unknown[]) => { q.calls.push(a); return { done: 1, skipped: [] }; }) }));
import { addOpportunityProposals, checkDefence, defenceFacts, dismissOpportunity, keywordOpportunities, reverseAsinView } from "./reverseAsin";

const ME = "B0H9ZKYYHZ", C1 = "B0B5S2B5DW", C2 = "B08T6QJ44H";
const W = "2026-11-29", P = "2026-11-22";
const tt = (week: string, term: string, rank: number, asin: string, conv = 0.05, freq = 100) =>
  ({ week_start: week, search_term: term, frequency_rank: freq, click_rank: rank, clicked_asin: asin, clicked_title: null, click_share: 0.2, conversion_share: conv });

let db: FakeDb;
beforeEach(() => {
  q.calls = []; lo.dismissed = []; lo.terms = [];
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_products = [{ asin: ME, title: "Pill organiser" }];
  db.tables.ads_campaigns = [{ id: "c1", asin: ME, asins: null, archived: false }];
  db.tables.ads_keywords = [{ keyword_id: "k1", campaign: "c1", keyword_text: "pill case", match_type: "exact", state: "enabled" }];
  db.tables.competitor_tracked = [{ asin: ME, competitor_asin: C1 }];
  db.tables.kw_defence_alerts = [];
  db.tables.kw_top_terms = [
    tt(W, "pill box", 1, C1, 0.3, 40), tt(W, "pill box", 2, ME, 0.1, 40),
    tt(W, "pill case", 1, C1, 0.4, 20), // you target it
    tt(W, "medication box", 2, C1, 0.2, 30), // in your backend
    tt(W, "pill dispenser 14 day", 1, C1, 0.25, 90),
    tt(P, "pill box", 2, C1, 0.2, 45), tt(P, "pill box", 1, ME, 0.2, 45),
  ];
});

describe("Reverse ASIN view", () => {
  it("a competitor's top-3 terms in the newest week, compared with your product; read-only", async () => {
    const v = await reverseAsinView(C1, ME);
    expect(v.week).toBe(W);
    expect(v.prevWeek).toBe(P);
    expect(v.note).toBe("Amazon's top-3 clicked products only. Positions below 3 and ad-only wins aren't shown.");
    expect(v.items.map((i) => i.term)).toEqual(["pill case", "medication box", "pill box", "pill dispenser 14 day"]);
    expect(v.items.find((i) => i.term === "pill box")).toMatchObject({ change: "up", mine: [{ asin: ME, clickRank: 2 }], targeted: [] });
    expect(v.items.find((i) => i.term === "pill case")).toMatchObject({ targeted: ["exact"] });
    expect(v.items.find((i) => i.term === "medication box")!.listing).toMatchObject({ backend: true });
    expect(q.calls).toEqual([]);
  });

  it("refuses what isn't an ASIN", async () => {
    await expect(reverseAsinView("pill box")).rejects.toThrow(/isn't an ASIN/);
  });
});

describe("opportunities", () => {
  it("tracked competitors' ≥10% terms you neither target nor list; dismissed terms respected; actions go through Propose and the shared list", async () => {
    const o = await keywordOpportunities(ME);
    expect(o.items.map((x) => x.term)).toEqual(["pill box", "pill dispenser 14 day"]);
    // pill box: in your title ("Pill Organiser" lacks "box")? The title has "Pill" but not "Box", so it is an opportunity; you rank #2.
    expect(o.items[0]).toMatchObject({ myRank: 2 });
    await dismissOpportunity(ME, "Pill Dispenser 14 Day", "14-day; this is a 7-day box");
    expect(lo.dismissed).toEqual([{ term: "pill dispenser 14 day", reason: "14-day; this is a 7-day box" }]);
    expect((await keywordOpportunities(ME)).items.map((x) => x.term)).toEqual(["pill box"]);
    await addOpportunityProposals(ME, ["pill box"]);
    expect(q.calls).toEqual([[ME, ["pill box"], { origin: "reverse_asin" }]]);
  });

  it("no competitors tracked: none", async () => {
    db.tables.competitor_tracked = [];
    expect((await keywordOpportunities(ME)).items).toEqual([]);
  });
});

describe("defence alerts", () => {
  it("week on week on the top converting terms: once each, on Today grouped per product", async () => {
    lo.terms = [{ term: "pill box", purchases: 5, clicks: 50 }, { term: "dog lead", purchases: 0, clicks: 3 }];
    db.tables.kw_top_terms.push(tt(W, "pill box", 3, C2), tt(P, "pill box", 3, "B0SOMEONE1"));
    // Rank 1 → 2 is still in the top 3: no "dropped". C2 is new in the top 3.
    expect(await checkDefence(W)).toBe(1);
    expect(db.tables.kw_defence_alerts).toEqual([expect.objectContaining({ asin: ME, week_start: W, term: "pill box", kind: "entered", competitor_asin: C2 })]);
    // Stored again (the same week read twice): no duplicate.
    await checkDefence(W);
    expect(db.tables.kw_defence_alerts).toHaveLength(1);
    const f = await defenceFacts(new Date("2026-12-08T09:00:00Z"));
    expect(f).toEqual([expect.objectContaining({ asin: ME, count: 1, summary: expect.stringContaining('1 competitor newly in the top 3 ("pill box")') })]);
  });

  it("you dropping out of the top 3", async () => {
    lo.terms = [{ term: "pill box", purchases: 5, clicks: 50 }];
    db.tables.kw_top_terms = db.tables.kw_top_terms.filter((r) => !(r.week_start === W && r.clicked_asin === ME));
    await checkDefence(W);
    expect(db.tables.kw_defence_alerts).toEqual([expect.objectContaining({ kind: "dropped", competitor_asin: "", before: "#1", after: "out of the top 3" })]);
  });

  it("an older week stored during the backfill raises nothing; neither does a newest week with no week before", async () => {
    lo.terms = [{ term: "pill box", purchases: 5, clicks: 50 }];
    db.tables.kw_top_terms.push(tt("2026-11-15", "pill box", 1, C2));
    expect(await checkDefence("2026-11-15")).toBe(0);
    db.tables.kw_top_terms = db.tables.kw_top_terms.filter((r) => r.week_start === W);
    expect(await checkDefence(W)).toBe(0);
  });
});
