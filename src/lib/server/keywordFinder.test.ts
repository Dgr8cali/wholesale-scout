import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpApiError, type SpApiClient } from "../spapi/client";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

const recs = vi.hoisted(() => ({ calls: [] as string[], fail: null as string | null }));
vi.mock("../adsapi/recommendations", () => ({
  keywordRecommendations: vi.fn(async (_ctx: unknown, asin: string) => {
    recs.calls.push(asin);
    if (recs.fail) throw new Error(recs.fail);
    return [{ keyword: "pill organiser", matchType: "exact", rank: 1, bid: 0.85, bidLow: 0.6, bidHigh: 1.2, impressionShare: null, impressionRank: null }];
  }),
}));
import { advanceKeywordFinder, keywordFinder, needsReport, nextTryAt } from "./keywordFinder";

const A = "B0H9ZKYYHZ", B = "B0HM8FBX3T";
// Saturday 12 Dec 2026, 09:00 UK: the latest complete week is 29 Nov – 5 Dec.
const NOW = new Date("2026-12-12T09:00:00Z");
// The same day at 02:30 UK: inside the Top Search Terms window (02:00–05:00).
const NIGHT = new Date("2026-12-12T02:30:00Z");
const nightLater = (min: number) => new Date(NIGHT.getTime() + min * 60_000);
const BOTH = `${A} ${B}`;
/** Every SQP week (13) already settled for these ASINs, one report each. */
const sqpSettled = (asins: string[], at: Date) => Array.from({ length: 13 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 10, 29 - 7 * i)).toISOString().slice(0, 10);
  return { report_id: `old${i}`, kind: "sqp", asin: asins.join(" "), asins, week_start: d, status: "DONE", requested_at: at.toISOString(), checked_at: at.toISOString() };
});
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

const sqpDoc = (asin: string, week: string, queries: [string, number][]) => ({
  dataByAsin: queries.map(([q, v]) => ({
    startDate: week, endDate: week, asin, searchQueryData: { searchQuery: q, searchQueryScore: 1, searchQueryVolume: v },
    impressionData: { totalQueryImpressionCount: 100, asinImpressionCount: 5, asinImpressionShare: 5 },
    clickData: { totalClickCount: 10, asinClickCount: 1, asinClickShare: 10 }, cartAddData: {}, purchaseData: {},
  })),
});

/** A mocked SP-API: createReport hands out ids; getReport answers what the test set; documents per id. */
function fakeSp() {
  const created: { type: string; start: string; end: string; options?: Record<string, string> }[] = [];
  const status = new Map<string, { status: string; documentId: string | null }>();
  const docs = new Map<string, unknown>();
  const streams = new Map<string, string>();
  const sp = {
    createReport: vi.fn(async (type: string, start: Date, end: Date, options?: Record<string, string>) => {
      created.push({ type, start: start.toISOString(), end: end.toISOString(), options });
      const id = `r${created.length}`;
      status.set(id, { status: "IN_QUEUE", documentId: null });
      return id;
    }),
    getReport: vi.fn(async (id: string) => status.get(id)!),
    reportJson: vi.fn(async (doc: string) => docs.get(doc)),
    reportStream: vi.fn(async (doc: string, on: (t: string) => void) => { const s = streams.get(doc)!; for (let i = 0; i < s.length; i += 50) on(s.slice(i, i + 50)); return s.length; }),
  };
  return { sp: sp as unknown as SpApiClient, raw: sp, created, status, docs, streams };
}

const noAds = async () => null;
const ads = async () => ({ env: { clientId: "c", clientSecret: "s", redirectUri: "r" }, token: "t", profileId: "p" });

let db: FakeDb;
beforeEach(() => {
  recs.calls = []; recs.fail = null;
  db = new FakeDb();
  __setDbForTests(db);
  for (const t of ["kw_finder_state", "kw_reports", "kw_sqp_weekly", "kw_top_terms", "kw_recommendations", "ads_search_terms", "ads_proposals", "ads_keywords", "ads_negative_keywords", "amazon_job_status"]) db.tables[t] = [];
  db.tables.ads_products = [{ asin: A, title: "Pill organiser" }, { asin: B, title: "Dog seat belt" }];
});

describe("keyword finder: Brand Analytics pulls", () => {
  it("asks for one SQP report a tick, newest week first, your own ASINs together in one asin option; a whole Sunday–Saturday week", async () => {
    const f = fakeSp();
    const t1 = await advanceKeywordFinder({ now: NOW, sp: f.sp, ads: noAds });
    expect(t1).toMatchObject({ state: "done", requested: `sqp ${BOTH} 2026-11-29` });
    expect(f.created[0]).toEqual({ type: "GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT", start: "2026-11-29T00:00:00.000Z", end: "2026-12-05T23:59:59.000Z", options: { reportPeriod: "WEEK", asin: BOTH } });
    expect(db.tables.kw_reports[0]).toMatchObject({ asin: BOTH, asins: [A, B] });
    const t2 = await advanceKeywordFinder({ now: later(5), sp: f.sp, ads: noAds });
    expect(t2.requested).toBe(`sqp ${BOTH} 2026-11-22`);
    expect(f.created).toHaveLength(2);
  });

  it("13 weeks back; more ASINs than fit in 200 characters go in several requests", async () => {
    const f = fakeSp();
    db.tables.ads_products = Array.from({ length: 20 }, (_, i) => ({ asin: `B0${String(i).padStart(8, "0")}`, title: null }));
    const asked: string[] = [];
    for (let i = 0; i < 30; i++) {
      const t = await advanceKeywordFinder({ now: later(i * 5), sp: f.sp, ads: noAds });
      if (t.requested) asked.push(t.requested);
    }
    const opts = f.created.map((c) => c.options!.asin);
    for (const o of opts) expect(o.length).toBeLessThanOrEqual(200);
    expect(opts.slice(0, 2).map((o) => o.split(" ").length)).toEqual([18, 2]);
    expect(new Set(f.created.map((c) => c.start.slice(0, 10))).size).toBe(13);
    expect(f.created.at(-1)!.start.slice(0, 10)).toBe("2026-09-06");
    expect(asked).toHaveLength(26);
  });

  it("stores a finished SQP report's rows; an empty week is noted and not asked for again", async () => {
    const f = fakeSp();
    await advanceKeywordFinder({ now: NOW, sp: f.sp, ads: noAds }); // r1: A and B, latest week
    await advanceKeywordFinder({ now: later(5), sp: f.sp, ads: noAds }); // r2: A and B, the week before
    f.status.set("r1", { status: "DONE", documentId: "d1" });
    f.docs.set("d1", sqpDoc(A, "2026-11-29", [["pill box", 240], ["pill organiser", 90]]));
    f.status.set("r2", { status: "CANCELLED", documentId: null });
    const t = await advanceKeywordFinder({ now: later(10), sp: f.sp, ads: noAds });
    expect(t.polled).toBe(2);
    expect(db.tables.kw_sqp_weekly.map((r) => `${r.asin} ${r.query} ${r.volume}`)).toEqual([`${A} pill box 240`, `${A} pill organiser 90`]);
    const rep = Object.fromEntries(db.tables.kw_reports.map((r) => [r.report_id, r]));
    // Rows per ASIN: B had none that week.
    expect(rep.r1).toMatchObject({ status: "DONE", rows: 2, asin_rows: { [A]: 2, [B]: 0 } });
    expect(rep.r2).toMatchObject({ status: "CANCELLED", error: "Amazon had no data for this week" });
    // The week before (older than the latest) isn't asked for again.
    expect(f.created.filter((c) => c.start.startsWith("2026-11-22"))).toHaveLength(1);
  });

  it("checks an open report at most once a minute", async () => {
    const f = fakeSp();
    await advanceKeywordFinder({ now: NOW, sp: f.sp, ads: noAds });
    const t = await advanceKeywordFinder({ now: new Date(NOW.getTime() + 30_000), sp: f.sp, ads: noAds });
    expect(t.polled).toBe(0);
  });

  it("then Top Search Terms for the latest week, read in the background and cut down to the terms that matter", async () => {
    const f = fakeSp();
    db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
    db.tables.ads_search_terms = [{ id: "s1", term: "Dosette Box", campaign: "c" }, { id: "s2", term: "b0aaaaaaaa", campaign: "c" }];
    // Every SQP week already settled. (Amazon repeats some rows: "pill box" #1 comes twice, the first is kept.)
    db.tables.kw_reports = sqpSettled([A], NIGHT);
    db.tables.kw_sqp_weekly = [{ asin: A, week_start: "2026-11-29", query: "pill box" }];
    // Not by day: the Search Terms file is asked for only from 02:00 to 05:00 UK.
    expect((await advanceKeywordFinder({ now: NOW, sp: f.sp, ads: noAds })).requested).toBeNull();
    const t1 = await advanceKeywordFinder({ now: NIGHT, sp: f.sp, ads: noAds });
    expect(t1.requested).toBe("top_terms 2026-11-29");
    expect(f.created[0]).toMatchObject({ type: "GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT", options: { reportPeriod: "WEEK" } });
    f.status.set("r1", { status: "DONE", documentId: "big" });
    const row = (term: string, rank: number, asin: string) => JSON.stringify({ departmentName: "Amazon.co.uk", searchTerm: term, searchFrequencyRank: 9, clickedAsin: asin, clickedItemName: "x", clickShareRank: rank, clickShare: 0.3, conversionShare: 0.2 });
    f.streams.set("big", `{"reportSpecification":{},"dataByDepartmentAndSearchTerm":[${[row("pill box", 1, "B000000001"), row("dosette box", 1, A), row("cat flap", 1, "B000000002"), row("pill box", 1, "B000000009")].join(",")}]}`);
    const jobs: Promise<unknown>[] = [];
    await advanceKeywordFinder({ now: nightLater(5), sp: f.sp, ads: noAds, background: (p) => jobs.push(p) });
    expect(jobs).toHaveLength(1); // read in the background
    await Promise.all(jobs);
    // The read's peak memory, CPU and wall time are kept.
    expect(db.tables.kw_reports.find((r) => r.report_id === "r1")).toMatchObject({ status: "DONE", rows: 2, peak_rss_mb: expect.any(Number), cpu_ms: expect.any(Number), wall_ms: expect.any(Number), paused_ms: expect.any(Number) });
    expect(db.tables.kw_top_terms.map((r) => `${r.search_term} ${r.clicked_asin}`).sort()).toEqual([`dosette box ${A}`, "pill box B000000001"]);
  });

  it("records Amazon's refusal (no Brand Registry) and carries on with recommendations", async () => {
    const f = fakeSp();
    f.raw.createReport.mockRejectedValueOnce(new Error("SP-API createReport 403: Access to requested resource is denied."));
    const t = await advanceKeywordFinder({ now: NOW, sp: f.sp, ads });
    expect(t).toMatchObject({ state: "error", error: "SP-API createReport 403: Access to requested resource is denied." });
    expect(db.tables.kw_finder_state[0]).toMatchObject({ ba_error: "SP-API createReport 403: Access to requested resource is denied.", lease_until: null });
    expect(recs.calls).toEqual([A]);
  });

  it("does nothing while another tick holds the lease", async () => {
    db.tables.kw_finder_state = [{ id: 1, lease_until: later(2).toISOString() }];
    expect(await advanceKeywordFinder({ now: NOW, sp: fakeSp().sp, ads: noAds })).toEqual({ state: "busy" });
  });
});

describe("keyword finder: Amazon Ads recommendations", () => {
  it("one product a tick, then not again for a week; stored, replacing the old", async () => {
    db.tables.kw_recommendations = [{ asin: A, keyword: "stale", match_type: "broad" }];
    const t1 = await advanceKeywordFinder({ now: NOW, sp: null, ads });
    expect(t1.recs).toBe(`${A}: 1`);
    expect(db.tables.kw_recommendations.map((r) => `${r.asin} ${r.keyword} ${r.bid}`)).toEqual([`${A} pill organiser 0.85`]);
    await advanceKeywordFinder({ now: later(5), sp: null, ads });
    await advanceKeywordFinder({ now: later(10), sp: null, ads });
    expect(recs.calls).toEqual([A, B]);
    await advanceKeywordFinder({ now: new Date(NOW.getTime() + 7 * 86_400_000 + 60_000), sp: null, ads });
    expect(recs.calls).toEqual([A, B, A]);
  });

  it("an error is noted and the product waits a week rather than every tick", async () => {
    recs.fail = "Amazon 403: Forbidden";
    await advanceKeywordFinder({ now: NOW, sp: null, ads });
    expect(db.tables.kw_finder_state[0].recs_error).toBe(`${A}: Amazon 403: Forbidden`);
    await advanceKeywordFinder({ now: later(5), sp: null, ads });
    expect(recs.calls).toEqual([A, B]);
  });

  it("nothing when Amazon Ads isn't connected", async () => {
    const t = await advanceKeywordFinder({ now: NOW, sp: null, ads: noAds });
    expect(t.recs).toBeNull();
    expect(recs.calls).toEqual([]);
  });
});

describe("whether a week still needs a report", () => {
  const r = (status: string, requested = NOW.toISOString()) => ({ report_id: "x", kind: "sqp" as const, asin: A, week_start: "2026-11-29", status, requested_at: requested, checked_at: null, done_at: null, rows: null, error: null });
  it("asks again for a recent week's failure after a day, never for an older week's", () => {
    expect(needsReport([], "2026-11-01", "2026-11-29", NOW)).toBe(true);
    expect(needsReport([r("DONE")], "2026-11-29", "2026-11-29", NOW)).toBe(false);
    expect(needsReport([r("FATAL")], "2026-11-29", "2026-11-29", NOW)).toBe(false);
    expect(needsReport([r("FATAL", "2026-12-10T00:00:00Z")], "2026-11-29", "2026-11-29", NOW)).toBe(true);
    expect(needsReport([r("CANCELLED", "2026-12-01T00:00:00Z")], "2026-11-22", "2026-11-29", NOW)).toBe(false);
  });
});

describe("the page's rows", () => {
  it("joins the product's search terms, recommendations, SQP and top clicked, each marked", async () => {
    const t = db.tables;
    t.ads_campaigns = [{ id: "c1", campaign_id: "1", name: "Pill Exact", asin: A, state: "enabled", archived: false }, { id: "c2", campaign_id: "2", name: "Other", asin: B, state: "enabled", archived: false }];
    t.ads_imports = []; t.ads_campaign_ranges = []; t.ads_campaign_daily = [];
    const st = (id: string, campaign: string, term: string, date: string, clicks: number, orders: number) =>
      ({ id, campaign, ad_group_id: "ag", keyword_id: "k", keyword_text: term, match_type: "EXACT", term, date_from: date, date_to: date, impressions: clicks * 20, clicks, cost: clicks * 0.5, orders, sales: orders * 9.99, units: orders, source: "api" });
    t.ads_search_terms = [st("s1", "c1", "pill box", "2026-12-10", 4, 1), st("s2", "c1", "pill box", "2026-11-01", 6, 0), st("s3", "c2", "dog belt", "2026-12-10", 9, 1)];
    t.ads_keywords = [{ keyword_id: "k", campaign: "c1", ad_group_id: "ag", keyword_text: "pill box", match_type: "Exact", state: "enabled" }];
    t.ads_negative_keywords = [{ keyword_id: "n", campaign: "c1", keyword_text: "cheap", match_type: "Negative phrase" }];
    t.ads_proposals = [{ id: "p", asin: A, rule: "harvest", status: "approved", entity: { type: "search term", label: "Weekly Pill Box" } }];
    t.kw_recommendations = [{ asin: A, keyword: "weekly pill box", match_type: "exact", rank: 3, bid: 0.7 }, { asin: A, keyword: "cheap pill box", match_type: "broad", rank: 9, bid: 0.3 }];
    t.kw_sqp_weekly = [{ asin: A, week_start: "2026-11-29", week_end: "2026-12-05", query: "pill box", volume: 240, impressions_total: 1000, impressions_asin: 50, impressions_share: 5 },
      { asin: A, week_start: "2026-11-22", week_end: "2026-11-28", query: "old query", volume: 9 }];
    t.kw_top_terms = [{ week_start: "2026-11-29", search_term: "pill box", click_rank: 1, clicked_asin: A, click_share: 0.4, conversion_share: 0.5 }];
    t.kw_finder_state = [{ id: 1, recs_fetched: { [A]: "2026-12-12T08:00:00Z" } }];
    const r = await keywordFinder(A, NOW);
    expect(r).toMatchObject({ sqpWeek: "2026-11-29", topTermsWeek: "2026-11-29", recsFetchedAt: "2026-12-12T08:00:00Z", latestCompleteWeek: "2026-11-29" });
    const by = Object.fromEntries(r.rows.map((x) => [x.norm, x]));
    expect(Object.keys(by).sort()).toEqual(["cheap pill box", "pill box", "weekly pill box"]);
    expect(by["pill box"]).toMatchObject({ mark: "targeted", matchTypes: ["exact"], sources: ["search_terms", "sqp"] });
    expect(by["pill box"].ads![7]).toMatchObject({ clicks: 4, orders: 1 });
    expect(by["pill box"].ads![60]).toMatchObject({ clicks: 10, orders: 1 });
    expect(by["pill box"].sqp).toMatchObject({ volume: 240, impressionsShare: 5 });
    expect(by["pill box"].top).toEqual([{ rank: 1, asin: A, title: null, clickShare: 0.4, conversionShare: 0.5, own: true }]);
    expect(by["weekly pill box"]).toMatchObject({ mark: "harvested", rec: { rank: 3, bid: 0.7 } });
    expect(by["cheap pill box"].mark).toBe("negative");
  });
});

describe("Top Search Terms for Reverse ASIN (Step 7.7)", () => {
  const settled = (asin: string, now: Date) => sqpSettled([asin], now);

  it("a one-off backfill of 12 weeks, newest first, one request a tick, each a valid Sunday–Saturday week", async () => {
    const f = fakeSp();
    db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
    db.tables.kw_reports = settled(A, NIGHT);
    const asked: string[] = [];
    for (let i = 0; i < 14; i++) {
      const t = await advanceKeywordFinder({ now: nightLater(i * 5), sp: f.sp, ads: noAds });
      if (t.requested) asked.push(t.requested);
    }
    expect(asked).toHaveLength(12);
    expect(asked[0]).toBe("top_terms 2026-11-29");
    expect(asked[11]).toBe("top_terms 2026-09-13");
    for (const c of f.created) {
      expect(new Date(c.start).getUTCDay()).toBe(0);
      expect(new Date(c.end).getUTCDay()).toBe(6);
      expect(c.options).toEqual({ reportPeriod: "WEEK" });
    }
  });

  it("the week that closed on Saturday is asked for from 02:00 UK on the Monday after it, not on the Sunday (Step 7.8)", async () => {
    db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
    // Monday 14 Dec 2026 (GMT): every SQP week settled (13 weeks to the week of 6 Dec), and the 12 Top Search Terms weeks to 29 Nov held.
    const sun = new Date("2026-12-13T03:00:00Z"), mon = new Date("2026-12-14T02:00:00Z");
    const sqp = Array.from({ length: 14 }, (_, i) => ({ report_id: `s${i}`, kind: "sqp", asin: A, asins: [A], week_start: new Date(Date.UTC(2026, 11, 6 - 7 * i)).toISOString().slice(0, 10), status: "DONE", requested_at: sun.toISOString(), checked_at: sun.toISOString() }));
    db.tables.kw_reports = [...sqp, ...Array.from({ length: 12 }, (_, i) => ({ report_id: `t${i}`, kind: "top_terms", asin: "", week_start: new Date(Date.UTC(2026, 10, 29 - 7 * i)).toISOString().slice(0, 10), status: "DONE", requested_at: sun.toISOString(), checked_at: sun.toISOString(), scanned: 1000 }))];
    const f = fakeSp();
    expect((await advanceKeywordFinder({ now: sun, sp: f.sp, ads: noAds })).requested).toBeNull();
    expect((await advanceKeywordFinder({ now: new Date("2026-12-14T01:59:00Z"), sp: f.sp, ads: noAds })).requested).toBeNull();
    expect((await advanceKeywordFinder({ now: mon, sp: f.sp, ads: noAds })).requested).toBe("top_terms 2026-12-06");
  });

  it("a finished Search Terms report waits for the night to be read", async () => {
    db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
    db.tables.kw_reports = [...settled(A, NOW), { report_id: "x1", kind: "top_terms", asin: "", week_start: "2026-11-29", status: "IN_QUEUE", requested_at: NOW.toISOString(), checked_at: null }];
    const f = fakeSp();
    f.status.set("x1", { status: "DONE", documentId: "d1" });
    f.streams.set("d1", `{"dataByDepartmentAndSearchTerm":[]}`);
    const jobs: Promise<unknown>[] = [];
    await advanceKeywordFinder({ now: NOW, sp: f.sp, ads: noAds, background: (p) => jobs.push(p) });
    expect(f.raw.getReport).not.toHaveBeenCalled();
    expect(jobs).toHaveLength(0);
    await advanceKeywordFinder({ now: new Date("2026-12-13T02:10:00Z"), sp: f.sp, ads: noAds, background: (p) => jobs.push(p) });
    expect(jobs).toHaveLength(1);
  });

  it("keeps rows for tracked competitors' and your ASINs whatever the term; records the file's size and rows read; one file read at a time", async () => {
    const f = fakeSp();
    db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
    db.tables.competitor_tracked = [{ asin: A, competitor_asin: "B0COMP0001" }];
    db.tables.kw_reports = [
      { report_id: "x1", kind: "top_terms", asin: "", week_start: "2026-11-29", status: "IN_QUEUE", requested_at: NOW.toISOString(), checked_at: null },
      { report_id: "x2", kind: "top_terms", asin: "", week_start: "2026-11-22", status: "IN_QUEUE", requested_at: NOW.toISOString(), checked_at: null },
    ];
    f.status.set("x1", { status: "DONE", documentId: "d1" });
    f.status.set("x2", { status: "DONE", documentId: "d2" });
    const row = (term: string, rank: number, asin: string) => JSON.stringify({ departmentName: "Amazon.co.uk", searchTerm: term, searchFrequencyRank: 9, clickedAsin: asin, clickShareRank: rank, clickShare: 0.3, conversionShare: 0.2 });
    const doc = `{"dataByDepartmentAndSearchTerm":[${[row("weekly pill case", 1, "B0COMP0001"), row("cat flap", 2, A), row("dog lead", 1, "B000000002")].join(",")}]}`;
    f.streams.set("d1", doc); f.streams.set("d2", doc);
    const jobs: Promise<unknown>[] = [];
    await advanceKeywordFinder({ now: nightLater(5), sp: f.sp, ads: noAds, background: (p) => jobs.push(p) });
    // Only the first is read; the second waits for it (a later tick).
    expect(jobs).toHaveLength(1);
    expect(db.tables.kw_reports.find((r) => r.report_id === "x2")!.status).toBe("IN_QUEUE");
    await Promise.all(jobs);
    expect(db.tables.kw_reports.find((r) => r.report_id === "x1")).toMatchObject({ status: "DONE", rows: 2, scanned: 3, bytes: doc.length });
    expect(db.tables.kw_top_terms.map((r) => `${r.search_term} ${r.clicked_asin}`).sort()).toEqual([`cat flap ${A}`, "weekly pill case B0COMP0001"]);
    await advanceKeywordFinder({ now: nightLater(10), sp: f.sp, ads: noAds, background: (p) => jobs.push(p) });
    expect(jobs).toHaveLength(2);
    await Promise.all(jobs);
    expect(db.tables.kw_reports.find((r) => r.report_id === "x2")!.status).toBe("DONE");
  });

  it("a week that isn't a Sunday–Saturday week is never asked for", async () => {
    const { assertWeek } = await import("../keywords/reverseAsin");
    expect(() => assertWeek("2026-11-30", "2026-12-06")).toThrow();
  });
});

describe("Amazon Ads suggestions for a competitor (the one-off test)", () => {
  it("asks once with a tracked competitor's ASIN and keeps the answer; a refusal means the list is skipped", async () => {
    db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
    db.tables.competitor_tracked = [{ asin: A, competitor_asin: "B0COMP0001" }];
    db.tables.kw_recommendations = [];
    const { recsProbe, competitorRecs } = await import("./keywordFinder");
    recs.fail = "Amazon 400: ASIN is not advertised by this advertiser";
    await advanceKeywordFinder({ now: NOW, sp: null, ads });
    expect(recs.calls).toContain("B0COMP0001");
    expect(await recsProbe()).toMatchObject({ asin: "B0COMP0001", ok: false, error: expect.stringContaining("not advertised") });
    const r = await competitorRecs("B0COMP0001");
    expect(r).toMatchObject({ supported: false, recs: [] });
    expect(r.why).toMatch(/only for your own advertised products/);
    // Not asked again.
    recs.calls = [];
    await advanceKeywordFinder({ now: later(60 * 24 * 8), sp: null, ads });
    expect(recs.calls.filter((a) => a === "B0COMP0001")).toEqual([]);
  });

  it("when Amazon answers for a competitor, its suggestions can be fetched and are kept", async () => {
    db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
    db.tables.competitor_tracked = [{ asin: A, competitor_asin: "B0COMP0001" }];
    db.tables.kw_competitor_recs = [];
    db.tables.kw_finder_state = [{ id: 1, competitor_recs_probe: { asin: "B0COMP0001", at: NOW.toISOString(), ok: true, count: 1, error: null, sample: ["pill organiser"] } }];
    const { competitorRecs } = await import("./keywordFinder");
    expect(await competitorRecs("B0COMP0001")).toMatchObject({ supported: true, recs: [] });
  });
});

describe("weeks read before Step 7.7", () => {
  it("a week stored with the old term-only filter (no rows-read count) is asked for once more; one with the count isn't", async () => {
    const f = fakeSp();
    db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
    db.tables.kw_reports = [
      ...sqpSettled([A], NIGHT),
      { report_id: "t-old", kind: "top_terms", asin: "", week_start: "2026-11-29", status: "DONE", requested_at: NIGHT.toISOString(), checked_at: NIGHT.toISOString(), rows: 50, scanned: null },
    ];
    expect((await advanceKeywordFinder({ now: NIGHT, sp: f.sp, ads: noAds })).requested).toBe("top_terms 2026-11-29");
    db.tables.kw_reports = db.tables.kw_reports.filter((r) => r.report_id !== "r1").map((r) => (r.report_id === "t-old" ? { ...r, scanned: 1000 } : r));
    expect((await advanceKeywordFinder({ now: nightLater(5), sp: f.sp, ads: noAds })).requested).toBe("top_terms 2026-11-22");
  });
});

describe("keyword finder: every tick's outcome is stored (Step 7.9a)", () => {
  const job = (name: string) => db.tables.amazon_job_status.find((r) => r.job === name);
  type Hook = { onRetry: ((r: { op: string; status: number; attempt: number; waitMs: number; message: string | null }) => void) | null };

  it("a 429 the client gave up on is stored as retrying, with the count of retries and the next time", async () => {
    const f = fakeSp();
    f.raw.createReport.mockImplementationOnce(async () => {
      const h = f.sp as unknown as Hook;
      h.onRetry?.({ op: "createReport", status: 429, attempt: 1, waitMs: 2000, message: "QuotaExceeded" });
      h.onRetry?.({ op: "createReport", status: 429, attempt: 2, waitMs: 4000, message: "QuotaExceeded" });
      throw new SpApiError("SP-API createReport 429: You exceeded your quota", 429, { errors: [{ code: "QuotaExceeded", message: "You exceeded your quota" }] });
    });
    await advanceKeywordFinder({ now: NOW, sp: f.sp, ads: noAds });
    expect(job("brand_analytics")).toMatchObject({ outcome: "retrying", http_status: 429, amazon_code: "QuotaExceeded", retries: 2, next_retry_at: expect.any(String) });
    expect(new Date(job("brand_analytics")!.next_retry_at as string).getTime()).toBeGreaterThan(NOW.getTime());
    expect((f.sp as unknown as Hook).onRetry).toBeFalsy(); // the hook is put back
  });

  it("a request that went through after a retry says so", async () => {
    const f = fakeSp();
    const create = f.raw.createReport.getMockImplementation()!;
    f.raw.createReport.mockImplementationOnce(async (...a: Parameters<typeof create>) => {
      (f.sp as unknown as Hook).onRetry?.({ op: "createReport", status: 503, attempt: 1, waitMs: 1000, message: "Service Unavailable" });
      return create(...a);
    });
    await advanceKeywordFinder({ now: NOW, sp: f.sp, ads: noAds });
    expect(job("brand_analytics")).toMatchObject({ outcome: "requested", http_status: 202, message: "after 1 retry (503: Service Unavailable)", retries: 0 });
  });

  it("a refusal is stored as failed with Amazon's status", async () => {
    const f = fakeSp();
    f.raw.createReport.mockRejectedValueOnce(new SpApiError("SP-API createReport 403: Access to requested resource is denied.", 403, { errors: [{ code: "Unauthorized", message: "Access to requested resource is denied." }] }));
    await advanceKeywordFinder({ now: NOW, sp: f.sp, ads: noAds });
    expect(job("brand_analytics")).toMatchObject({ outcome: "failed", http_status: 403, amazon_code: "Unauthorized" });
  });
});

describe("Brand Analytics FATAL for a week Amazon hasn't published (Step 7.9a)", () => {
  const WEEK = "2026-12-06"; // closes Sat 12 Dec; day 1 is Sun 13 Dec
  const ASKED = "2026-12-14T00:10:00Z";
  const row = (p: Record<string, unknown> = {}) => ({ report_id: "r6", kind: "sqp" as const, asin: BOTH, asins: [A, B], week_start: WEEK, status: "FATAL", requested_at: ASKED, checked_at: ASKED, done_at: null, rows: 0, error: "Amazon hasn't published this week yet (day 2 of 7); asked again in 24 hours", ...p });
  const job = () => db.tables.amazon_job_status.find((r) => r.job === "brand_analytics");

  it("asks again once every 24 hours up to day 7 after the week closes, then never; an older week too", () => {
    expect(needsReport([row()], WEEK, WEEK, new Date("2026-12-14T10:00:00Z"))).toBe(false); // under 24 h
    expect(needsReport([row()], WEEK, WEEK, new Date("2026-12-15T00:11:00Z"))).toBe(true); // day 3
    expect(needsReport([row({ requested_at: "2026-12-18T00:11:00Z" })], WEEK, WEEK, new Date("2026-12-19T00:12:00Z"))).toBe(true); // day 7
    expect(needsReport([row({ requested_at: "2026-12-19T00:12:00Z" })], WEEK, "2026-12-13", new Date("2026-12-20T00:13:00Z"))).toBe(false); // day 8
    // WS failing to read a file isn't Amazon's "not published": the old rule.
    expect(needsReport([row({ error: "Reading the report: boom", requested_at: "2026-12-01T00:00:00Z" })], "2026-11-29", WEEK, new Date("2026-12-14T10:00:00Z"))).toBe(false);
  });

  it("FATAL on day 2 is stored as waiting for Amazon (day 2 of 7) with the next daily try, not failed", async () => {
    const now = new Date("2026-12-14T10:00:00Z");
    db.tables.kw_reports = [...sqpSettled([A, B], now), row({ status: "IN_QUEUE", checked_at: null, error: null })];
    const f = fakeSp();
    f.status.set("r6", { status: "FATAL", documentId: null });
    await advanceKeywordFinder({ now, sp: f.sp, ads: noAds });
    expect(job()).toMatchObject({ outcome: "waiting", message: `waiting for Amazon (day 2 of 7): sqp week of ${WEEK} (next try 15 Dec, 00:11 UK) not published yet`, next_retry_at: "2026-12-15T00:11:00.000Z" });
    expect(db.tables.kw_reports.find((r) => r.report_id === "r6")).toMatchObject({ status: "FATAL", error: "Amazon hasn't published this week yet (day 2 of 7); asked again in 24 hours" });
  });

  it("still FATAL on day 7: failed", async () => {
    const now = new Date("2026-12-19T00:12:00Z");
    db.tables.kw_reports = [...sqpSettled([A, B], now), row({ status: "IN_QUEUE", requested_at: "2026-12-19T00:11:00Z", checked_at: null, error: null })];
    const f = fakeSp();
    f.status.set("r6", { status: "FATAL", documentId: null });
    await advanceKeywordFinder({ now, sp: f.sp, ads: noAds });
    expect(job()).toMatchObject({ outcome: "failed", message: `Amazon: sqp ${WEEK}: FATAL (still not published 7 days after the week closed)` });
  });

  it("between the daily tries, the status line still says waiting (day N of 7), not failed", async () => {
    const now = new Date("2026-12-14T10:40:00Z");
    // The live case of 14 Dec 2026: Top Search Terms asked 13 Dec 15:25, SQP 14 Dec 00:00, both FATAL.
    db.tables.kw_reports = [...sqpSettled([A, B], now), row({ requested_at: "2026-12-14T00:00:06Z", error: "Amazon couldn't make the report" }),
      row({ report_id: "t6", kind: "top_terms", asin: "", asins: null, requested_at: "2026-12-13T15:25:08.955Z", error: "Amazon couldn't make the report" })];
    db.tables.amazon_job_status = [{ job: "brand_analytics", outcome: "failed", message: "Amazon: sqp 2026-12-06: FATAL" }];
    await advanceKeywordFinder({ now, sp: fakeSp().sp, ads: noAds });
    // SQP: daily, the first tick 24 hours after its request. Top Search Terms: not 15:27 today but 02:00 UK, the night window.
    expect(job()).toMatchObject({ outcome: "waiting", message: `waiting for Amazon (day 2 of 7): sqp week of ${WEEK} (next try 15 Dec, 00:02 UK), top_terms week of ${WEEK} (next try 15 Dec, 02:00 UK) not published yet`, next_retry_at: "2026-12-15T00:02:00.000Z" });
  });

  it("next try per report's own schedule, across the clock change", () => {
    expect(nextTryAt("sqp", new Date("2026-12-14T15:26:08Z")).toISOString()).toBe("2026-12-14T15:27:00.000Z");
    expect(nextTryAt("top_terms", new Date("2026-12-14T15:26:08Z")).toISOString()).toBe("2026-12-15T02:00:00.000Z");
    expect(nextTryAt("top_terms", new Date("2026-12-15T03:10:00Z")).toISOString()).toBe("2026-12-15T03:10:00.000Z"); // inside the window
    expect(nextTryAt("top_terms", new Date("2027-07-01T12:00:00Z")).toISOString()).toBe("2027-07-02T01:00:00.000Z"); // BST: 02:00 UK = 01:00 UTC
    expect(nextTryAt("top_terms", new Date("2027-03-27T12:00:00Z")).toISOString()).toBe("2027-03-28T01:00:00.000Z"); // the night the clocks go forward
  });
});
