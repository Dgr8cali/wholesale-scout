import { beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("server-only", () => ({}));
vi.mock("./listingOptimiser", () => ({
  storedContent: vi.fn(async () => ({ title: "MTIMEDCARE Weekly Pill Organiser Box", highlights: null, bullets: ["Large compartments"], backend: "medication dispenser" })),
}));
const sent = vi.hoisted(() => ({ calls: [] as { kind: string; subject: string; text: string; key?: string }[], state: "off" as string }));
vi.mock("./notify", () => ({
  notify: vi.fn(async (kind: string, msg: { subject: string; text: string }, o: { dedupeKey?: string }) => { sent.calls.push({ kind, subject: msg.subject, text: msg.text, key: o.dedupeKey }); return { state: sent.state }; }),
}));
import { checkVisibility, sendVisibilityDigest, setPin, visibilityFacts, visibilityView, VISIBILITY_LABEL } from "./visibility";

const ME = "B0H9ZKYYHZ";
// Monday 14 Dec 2026: the latest complete week is 6–12 Dec, the one before 29 Nov.
const NOW = new Date("2026-12-14T09:00:00Z");
const W = "2026-12-06", P = "2026-11-29";
const sqp = (week: string, query: string, volume: number, imp: number, pur = 0, impAsin = imp > 0 ? 5 : 0) =>
  ({ asin: ME, week_start: week, query, volume, impressions_asin: impAsin, impressions_share: imp, clicks_share: imp / 2, purchases_asin: pur > 0 ? 1 : 0, purchases_share: pur });
const report = (id: string, week: string) => ({ report_id: id, kind: "sqp", asin: ME, asins: [ME], asin_rows: { [ME]: 3 }, week_start: week, status: "DONE", requested_at: NOW.toISOString() });

let db: FakeDb;
beforeEach(() => {
  sent.calls = []; sent.state = "off";
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_products = [{ asin: ME, title: "Pill organiser" }];
  db.tables.ads_campaigns = [{ id: "c1", asin: ME, asins: null, archived: false }];
  db.tables.ads_keywords = [
    { keyword_id: "k1", campaign: "c1", keyword_text: "Pill Box", match_type: "EXACT", state: "enabled", bid: 0.85 },
    { keyword_id: "k2", campaign: "c1", keyword_text: "pill box", match_type: "PHRASE", state: "paused", bid: 0.4 },
  ];
  db.tables.kw_sqp_weekly = [
    sqp(W, "pill box", 1000, 10, 2), sqp(W, "pill organiser", 100, 50, 0), sqp(W, "weekly pill case", 5000, 0, 0),
    sqp(P, "pill box", 1000, 12, 3), sqp(P, "pill organiser", 100, 40, 1.5),
  ];
  db.tables.kw_reports = [report("a", W), report("b", P)];
  db.tables.kw_visibility_pins = [];
  db.tables.kw_visibility_alerts = [];
  db.tables.kw_finder_state = [{ id: 1 }];
  db.tables.listing_changes = [{ asin: ME, status: "live", changes: [{ field: "title", label: "Title" }], created_at: "2026-12-01T10:00:00Z", submitted_at: "2026-12-01T10:00:00Z", live_at: "2026-12-02T08:00:00Z" }];
  db.tables.ads_change_log = [
    { product_asin: ME, applied_at: "2026-12-08T09:00:00Z", entity_type: "keywords", field: "bid", old_value: "0.50", new_value: "0.85", api_status: "applied", undo_of: null },
    { product_asin: ME, applied_at: "2026-12-09T09:00:00Z", entity_type: "keywords", field: "bid", old_value: "0.85", new_value: "0.90", api_status: "applied", undo_of: null },
  ];
});

describe("visibility view (Step 7.8)", () => {
  it("tracked terms (top by volume with impressions, plus pins), shares, arrows, score, listing, ads and markers", async () => {
    await setPin(ME, "Dosette Box", true, NOW);
    const v = await visibilityView(ME, NOW);
    expect(v.label).toBe(VISIBILITY_LABEL);
    expect(v.label).toBe("Amazon doesn't share organic rank. This is your share of search impressions, clicks and purchases from Brand Analytics.");
    expect(v).toMatchObject({ week: W, prevWeek: P });
    expect(v.weeks).toHaveLength(13);
    // "weekly pill case" had no impressions: not tracked. The pin is.
    expect(v.terms.map((t) => t.term)).toEqual(["pill box", "pill organiser", "dosette box"]);
    const box = v.terms[0];
    expect(box).toMatchObject({ volume: 1000, impressionsShare: 10, purchasesShare: 2, arrows: { impressions: "down", purchases: "down" } });
    expect(box.listing).toMatchObject({ title: true, any: true });
    // Live keywords only (the paused phrase isn't), match type and bid.
    expect(box.ads).toEqual([{ matchType: "exact", bid: 0.85 }]);
    expect(v.terms[1].arrows.impressions).toBe("up");
    expect(v.terms[2]).toMatchObject({ pinned: true, volume: null, impressionsShare: null });
    // Score: (1000 × 10 + 100 × 50) / 1100 = 13.64%; the week before (1000 × 12 + 100 × 40) / 1100 = 14.55%.
    expect(v.score).toBeCloseTo(13.636, 2);
    expect(v.scoreArrow).toBe("down");
    expect(v.scores.find((s) => s.week === P)!.score).toBeCloseTo(14.545, 2);
    // The listing change (live 2 Dec) in the week of 29 Nov; one big ad change (0.50 → 0.85) in the week of 6 Dec, the small one left out.
    expect(v.markers).toEqual([
      { week: P, date: "2026-12-02", kind: "listing", label: "Listing: Title" },
      { week: W, date: "2026-12-08", kind: "ads", label: "Ads: bid 0.50 → 0.85" },
    ]);
    expect(v.topOfSearch).toMatch(/no top-of-search impression share/);
  });
});

describe("visibility alerts", () => {
  it("pinned term down 30%+ and purchase share ≥ 1% down to 0, for the latest week; once each", async () => {
    db.tables.kw_visibility_pins = [{ asin: ME, term: "pill box" }];
    db.tables.kw_sqp_weekly = [
      sqp(W, "pill box", 1000, 6, 1), sqp(W, "pill organiser", 100, 50, 0),
      sqp(P, "pill box", 1000, 10, 3), sqp(P, "pill organiser", 100, 40, 1.5),
    ];
    expect(await checkVisibility(W, NOW)).toBe(2);
    expect(await checkVisibility(W, NOW)).toBe(2); // upserted, not doubled
    expect(db.tables.kw_visibility_alerts.map((a) => `${a.term} ${a.kind} ${a.before}→${a.after}`).sort()).toEqual(["pill box pinned_drop 10→6", "pill organiser purchases_lost 1.5→0"]);
    const facts = await visibilityFacts(NOW);
    expect(facts).toEqual([{ asin: ME, title: "Pill organiser", count: 2, summary: expect.stringMatching(/impression share down 30% or more on 1 pinned term \("pill box"\); purchase share down to 0 on 1 term \("pill organiser"\)/) }]);
  });

  it("no alerts from a backfill week or a week whose week before isn't covered", async () => {
    expect(await checkVisibility("2026-10-04", NOW)).toBe(0);
    db.tables.kw_reports = [report("a", W)];
    expect(await checkVisibility(W, NOW)).toBe(0);
  });
});

describe("the weekly Visibility digest", () => {
  it("once a week; off by default (nothing sent, the week remembered); terms and scores only", async () => {
    expect(await sendVisibilityDigest(W, NOW)).toBe("off");
    expect(sent.calls).toHaveLength(1);
    expect(sent.calls[0]).toMatchObject({ kind: "visibility", key: `visibility:${W}` });
    expect(sent.calls[0].subject).toBe(`Visibility, week of ${W}`);
    expect(sent.calls[0].text).toMatch(/Pill organiser \(B0H9ZKYYHZ\): visibility score 13\.6% \(week before 14\.5%\)/);
    expect(db.tables.kw_finder_state[0].visibility_digest_week).toBe(W);
    expect(await sendVisibilityDigest(W, NOW)).toBeNull();
    expect(sent.calls).toHaveLength(1);
  });

  it("switched on: alerts go in and are marked emailed", async () => {
    sent.state = "sent";
    db.tables.kw_visibility_alerts = [{ id: 1, asin: ME, week_start: W, term: "pill organiser", kind: "purchases_lost", before: 1.5, after: 0, seen_at: null, emailed_at: null }];
    expect(await sendVisibilityDigest(W, NOW)).toBe("sent");
    expect(sent.calls[0].subject).toBe(`Visibility, week of ${W}: 1 alert`);
    expect(sent.calls[0].text).toContain('purchase share on "pill organiser" fell from 1.5% to 0');
    expect(db.tables.kw_visibility_alerts[0].emailed_at).toBeTruthy();
  });
});
