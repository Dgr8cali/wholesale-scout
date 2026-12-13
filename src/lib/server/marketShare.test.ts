import { beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ notes: [] as string[], queued: [] as unknown[] }));
vi.mock("./notify", () => ({ notifySystem: vi.fn(async (_k: string, subject: string) => { h.notes.push(subject); }) }));
vi.mock("./adsConnection", () => ({
  connectionStatus: vi.fn(async () => ({ connected: true, profileId: "222", needsReconnect: false })),
  adsSession: vi.fn(async () => ({ env: { clientId: "cid", clientSecret: "s", redirectUri: "x" }, token: "tok-secret", profileId: "222" })),
  markNeedsReconnect: vi.fn(),
}));
vi.mock("./adsRules", () => ({ rulesConfig: vi.fn(async () => ({ vis_strong: { thresholds: { minAvgShare: 1, minPurchaseShare: 10 } } })) }));
vi.mock("./adsApply", () => ({ applySettings: vi.fn(async () => ({})), limitsFrom: () => () => ({ floor: 0.1, ceiling: 3, maxMovePct: 50 }) }));
vi.mock("./adsKeywords", () => ({ queueExact: vi.fn(async (...a: unknown[]) => { h.queued.push(a); return { done: 1, skipped: [] }; }) }));
vi.mock("../ads/apply", async (orig) => ({ ...(await orig<typeof import("../ads/apply")>()), limitBid: (_from: number, to: number) => ({ bid: to, note: null }) }));
import { advanceImpressionShare, marketShareView, proposeUnderExposed } from "./marketShare";

const ME = "B0H9ZKYYHZ";
const NOW = new Date("2026-12-14T09:00:00Z"); // Monday: the latest complete week is 6–12 Dec
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

let db: FakeDb;
beforeEach(() => {
  h.notes = []; h.queued = [];
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, ads_account_id: null }];
  db.tables.ads_share_reports = [];
  db.tables.ads_search_term_share = [];
  db.tables.ads_products = [{ asin: ME, title: "Pill organiser" }];
  db.tables.ads_campaigns = [{ id: "c1", name: "Pill exact", asin: ME, asins: null, archived: false, campaign_id: "AMZ1", state: "enabled" }];
  db.tables.ads_keywords = [{ keyword_id: "k1", campaign: "c1", ad_group_id: "AG1", keyword_text: "pill case", match_type: "EXACT", state: "enabled", bid: 0.5 }];
  db.tables.ads_campaign_daily = [];
  db.tables.ads_search_terms = [];
  db.tables.kw_sqp_weekly = [];
  db.tables.kw_reports = [];
  db.tables.kw_top_terms = [];
  db.tables.ads_proposals = [];
});

describe("weekly impression share pull (Ads API v1, read-only)", () => {
  it("finds the account, asks for the newest complete week, then stores the shares as % per normalised term", async () => {
    const calls: string[] = [];
    const answers = [
      json({ advertiserAccounts: [{ advertiserAccountId: "amzn1.ads-account.g.eu", alternateIds: [{ countryCode: "GB", profileId: "222" }] }] }),
      json({ success: [{ report: { reportId: "r1", status: "PENDING" } }] }),
      json({ success: [{ report: { status: "COMPLETED", completedReportParts: [{ url: "https://s3.example/p1" }] } }] }),
      json([{ "searchTerm.value": "Pill Case", "metric.impressionShare": 0.031, "metric.impressionShareRank": 6 }, { "searchTerm.value": "pill box", "metric.impressionShare": 0.25, "metric.impressionShareRank": 1 }]),
    ];
    const f = (async (url: string) => { calls.push(url); return answers.shift()!; }) as unknown as typeof fetch;

    expect(await advanceImpressionShare({ f, now: NOW })).toMatchObject({ state: "ok", requested: "2026-12-06" });
    expect(db.tables.ads_connection[0].ads_account_id).toBe("amzn1.ads-account.g.eu");
    expect(db.tables.ads_share_reports).toMatchObject([{ report_id: "r1", week_start: "2026-12-06", week_end: "2026-12-12", status: "pending" }]);
    // One at a time: nothing new is asked for while it's pending, and it isn't checked before it's due.
    expect(await advanceImpressionShare({ f, now: NOW })).toMatchObject({ state: "waiting" });

    expect(await advanceImpressionShare({ f, now: new Date(NOW.getTime() + 61_000) })).toMatchObject({ polled: "done" });
    expect(db.tables.ads_share_reports[0]).toMatchObject({ status: "done", rows: 2, scale: "fraction" });
    expect(db.tables.ads_search_term_share.map((r) => [r.search_term, r.impression_share, r.impression_rank])).toEqual([["pill case", 3.1, 6], ["pill box", 25, 1]]);
    expect(calls.slice(0, 3).every((u) => u.startsWith("https://advertising-api-eu.amazon.com/adsApi/v1/"))).toBe(true);
    for (const u of calls) expect(u).not.toMatch(/amazon\.co\.uk|\/s\?k=|field-keywords/);
  });

  it("a refused request is recorded against the week, with no token in it, and asked again a day later", async () => {
    db.tables.ads_connection[0].ads_account_id = "acc";
    const f = (async () => new Response(JSON.stringify({ message: "Access denied tok-secret" }), { status: 403 })) as unknown as typeof fetch;
    expect(await advanceImpressionShare({ f, now: NOW })).toMatchObject({ state: "error" });
    expect(db.tables.ads_share_reports[0]).toMatchObject({ status: "failed", week_start: "2026-12-06" });
    expect(String(db.tables.ads_share_reports[0].error)).not.toContain("tok-secret");
    // The next week down is tried on the next tick; the refused one waits a day.
    await advanceImpressionShare({ f, now: new Date(NOW.getTime() + 60_000) });
    expect(db.tables.ads_share_reports.map((r) => r.week_start)).toEqual(["2026-12-06", "2026-11-29"]);
  });
});

describe("market share view", () => {
  it("no Brand Analytics for the brand: paid share only, with the Brand Registry note", async () => {
    db.tables.ads_share_reports = [{ report_id: "r1", week_start: "2026-12-06", week_end: "2026-12-12", account_id: "a", status: "done", requested_at: NOW.toISOString(), next_check_at: NOW.toISOString(), attempts: 0, scale: "fraction" }];
    db.tables.ads_search_term_share = [{ week_start: "2026-12-06", search_term: "pill case", impression_share: 3.1, impression_rank: 6 }];
    const v = await marketShareView(ME, NOW);
    expect(v.brandAnalytics.available).toBe(false);
    expect(v.brandAnalytics.note).toMatch(/^Brand Analytics unavailable for this brand – needs Brand Registry/);
    expect(v.terms).toHaveLength(1);
    expect(v.terms[0]).toMatchObject({ term: "pill case", paid: { share: 3.1, rank: 6 }, total: null, top3: null });
  });
});

describe("Under-exposed winner → a proposal you raise (Propose mode only)", () => {
  const winner = () => {
    const weeks = ["2026-11-15", "2026-11-22", "2026-11-29", "2026-12-06"];
    db.tables.kw_sqp_weekly = weeks.map((w) => ({ asin: ME, week_start: w, query: "pill case", volume: 800, impressions_share: 6, clicks_share: 5, purchases_share: 8, clicks_asin: 5, clicks_total: 100, purchases_asin: 1, purchases_total: 10 }));
    db.tables.ads_share_reports = weeks.map((w, i) => ({ report_id: `r${i}`, week_start: w, week_end: w, account_id: "a", status: "done", requested_at: NOW.toISOString(), next_check_at: NOW.toISOString(), attempts: 0 }));
    db.tables.ads_search_term_share = weeks.map((w) => ({ week_start: w, search_term: "pill case", impression_share: 2, impression_rank: 9 }));
  };

  it("raises an open bid proposal in the Market share group: never approved, never applied", async () => {
    winner();
    const v = await marketShareView(ME, NOW);
    expect(v.insights.map((i) => i.kind)).toEqual(["under_exposed"]);
    expect(db.tables.ads_proposals).toHaveLength(0); // the view alone proposes nothing
    expect(await proposeUnderExposed(ME, "Pill Case", NOW)).toEqual({ done: 1, skipped: [] });
    expect(db.tables.ads_proposals).toMatchObject([{ status: "open", grp: "Market share", rule: "bid_up", proposed_value: "£0.58", decided_at: null }]);
    // Twice: not proposed again.
    expect((await proposeUnderExposed(ME, "pill case", NOW)).skipped[0]).toMatch(/already proposed/);
  });

  it("refuses a term that isn't an under-exposed winner this week", async () => {
    await expect(proposeUnderExposed(ME, "pill case", NOW)).rejects.toThrow(/isn't an under-exposed winner/);
    expect(db.tables.ads_proposals).toHaveLength(0);
  });
});
