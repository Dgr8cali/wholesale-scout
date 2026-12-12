import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KeepaClient, KeepaLookup, KeepaProduct } from "../keepa/types";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

const mail = vi.hoisted(() => ({ configured: false, sent: [] as { subject: string; text: string }[] }));
vi.mock("./notify", async () => {
  const e = await import("./email");
  return {
    notify: vi.fn(async (_kind: string, m: { subject: string; text: string; html: string }) => {
      if (!e.emailConfigured()) return { state: "not configured" };
      const r = await e.sendEmail(m);
      return r.sent ? { state: "sent" } : { state: "failed", reason: r.reason };
    }),
    notifySystem: vi.fn(async () => ({ state: "off" })),
  };
});
vi.mock("./email", () => ({
  sendEmail: vi.fn(async (m: { subject: string; text: string }) => { mail.sent.push(m); return { sent: true }; }),
  emailConfigured: () => mail.configured, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s,
}));
import { advanceReviewTracker, openReviewAlerts, productReviews, reviewsGainedSinceRequests } from "./reviewTracker";

const A = "B0TEST0001", B = "B0TEST0002";
// 10:45 UK on 11 Dec 2026 (GMT).
const NOW = new Date("2026-12-11T10:45:00Z");
const t = (d: string) => Date.parse(`${d}T12:00:00Z`);

function product(asin: string, o: { rating: [string, number][]; count: [string, number][] }): KeepaProduct {
  return {
    asin, eans: [], title: null, brand: null, category: null, dimsCm: null, weightG: null, parentAsin: null, variationCount: null, imageUrl: null,
    summary: {} as KeepaProduct["summary"], buyBoxSellers: [],
    series: { rank: [], buyBox: [], newPrice: [], offerCount: [], amazon: [], reviewCount: o.count.map(([d, v]) => [t(d), v]) },
    ratingHistory: o.rating.map(([d, v]) => [t(d), v]),
    ratingNow: o.rating.at(-1)?.[1] ?? null, reviewsNow: o.count.at(-1)?.[1] ?? null,
  };
}

/** A mocked Keepa: records each lookup's ASINs and options. */
function keepa(products: KeepaProduct[], o: { exhausted?: boolean } = {}) {
  const calls: { asins: string[]; opts: unknown }[] = [];
  const client = {
    available: true, name: "keepa",
    lookupByAsins: vi.fn(async (asins: string[], _on: unknown, opts: unknown): Promise<KeepaLookup> => {
      calls.push({ asins, opts });
      return { byEan: new Map(), byAsin: new Map(products.filter((p) => asins.includes(p.asin)).map((p) => [p.asin, p])), tokensUsed: asins.length * 2, tokensLeft: 100, requests: [], ...(o.exhausted ? { exhausted: { refillInMs: 60_000, skipped: asins.length } } : {}) };
    }),
  } as unknown as KeepaClient;
  return { client, calls };
}

let db: FakeDb;
beforeEach(() => {
  mail.configured = false; mail.sent = [];
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.review_tracker_state = [];
  db.tables.product_reviews_daily = [];
  db.tables.review_alerts = [];
  db.tables.review_request_state = [{ id: 1, run_started_at: "2026-12-11T10:00:05Z", run_finished_at: "2026-12-11T10:02:00Z" }];
  db.tables.ads_products = [{ asin: A, title: "Pill organiser" }];
  db.tables.review_requests = [
    { order_id: "202-1", asin: A, status: "sent", sent_at: "2026-12-01T10:01:00Z" },
    { order_id: "202-2", asin: A, status: "sent", sent_at: "2026-12-08T10:01:00Z" },
    { order_id: "202-3", asin: B, status: "not_eligible", sent_at: null },
    { order_id: "202-4", asin: null, status: "pending", sent_at: null },
  ];
});

const HIST = { rating: [["2026-11-20", 4.7], ["2026-12-05", 4.7]] as [string, number][], count: [["2026-11-20", 20], ["2026-12-05", 24]] as [string, number][] };

describe("the daily snapshot", () => {
  it("waits for 10:30 UK and for the review-request run to finish, then makes one batched call without Buy Box data", async () => {
    const k = keepa([product(A, HIST), product(B, { rating: [["2026-12-01", 4.2]], count: [["2026-12-01", 8]] })]);
    expect(await advanceReviewTracker({ now: new Date("2026-12-11T10:20:00Z"), keepa: k.client })).toEqual({ state: "idle" });
    db.tables.review_request_state[0].run_finished_at = null;
    expect(await advanceReviewTracker({ now: NOW, keepa: k.client })).toEqual({ state: "waiting" });
    db.tables.review_request_state[0].run_finished_at = "2026-12-11T10:40:00Z";
    expect(await advanceReviewTracker({ now: NOW, keepa: k.client })).toMatchObject({ state: "done", products: 2, tokens: 4, alerts: 0 });
    // Ads products and the ASINs review requests went to; one call, ratings on, no Buy Box.
    expect(k.calls).toEqual([{ asins: [A, B], opts: { buyBox: false, rating: true } }]);
    // Once a day.
    expect(await advanceReviewTracker({ now: new Date("2026-12-11T15:00:00Z"), keepa: k.client })).toEqual({ state: "idle" });
    expect(k.calls).toHaveLength(1);
  });

  it("goes ahead at noon even if the review-request run is still going", async () => {
    db.tables.review_request_state[0].run_finished_at = null;
    const k = keepa([product(A, HIST)]);
    expect((await advanceReviewTracker({ now: new Date("2026-12-11T12:05:00Z"), keepa: k.client })).state).toBe("done");
  });

  it("backfills every day Keepa's history covers and stores today's figures", async () => {
    await advanceReviewTracker({ now: NOW, keepa: keepa([product(A, HIST)]).client });
    const rows = db.tables.product_reviews_daily.filter((r) => r.asin === A).sort((a, b) => String(a.day).localeCompare(String(b.day)));
    expect(rows).toHaveLength(22); // 20 Nov – 10 Dec from the history, and today
    expect(rows[0]).toMatchObject({ day: "2026-11-20", rating: 4.7, ratings: 20, source: "keepa_history" });
    expect(rows.find((r) => r.day === "2026-12-04")).toMatchObject({ ratings: 20 });
    expect(rows.find((r) => r.day === "2026-12-05")).toMatchObject({ ratings: 24 });
    expect(rows.at(-1)).toMatchObject({ day: "2026-12-11", rating: 4.7, ratings: 24, source: "keepa" });
  });

  it("keeps a day already stored when the history is read again", async () => {
    db.tables.product_reviews_daily = [{ asin: A, day: "2026-11-25", rating: 4.8, ratings: 21, source: "keepa" }];
    await advanceReviewTracker({ now: NOW, keepa: keepa([product(A, HIST)]).client });
    expect(db.tables.product_reviews_daily.find((r) => r.asin === A && r.day === "2026-11-25")).toMatchObject({ rating: 4.8, ratings: 21, source: "keepa" });
  });

  it("no Keepa tokens: the error is kept and it tries again an hour later, not every tick", async () => {
    const k = keepa([product(A, HIST)], { exhausted: true });
    expect(await advanceReviewTracker({ now: NOW, keepa: k.client })).toMatchObject({ state: "error", error: expect.stringMatching(/no tokens/) });
    expect(await advanceReviewTracker({ now: new Date(NOW.getTime() + 5 * 60_000), keepa: k.client })).toEqual({ state: "idle" });
    expect(k.calls).toHaveLength(1);
    expect((await advanceReviewTracker({ now: new Date(NOW.getTime() + 61 * 60_000), keepa: k.client })).state).toBe("error");
    expect(k.calls).toHaveLength(2);
  });

  it("without a Keepa key: nothing happens", async () => {
    const stub = { available: false, name: "stub" } as unknown as KeepaClient;
    expect(await advanceReviewTracker({ now: NOW, keepa: stub })).toEqual({ state: "not configured" });
  });
});

describe("alerts", () => {
  it("a rating down 0.1 and a new low rating: stored once, shown in the app", async () => {
    db.tables.product_reviews_daily = [{ asin: A, day: "2026-12-10", rating: 5, ratings: 10, source: "keepa" }];
    const p = product(A, { rating: [["2026-12-10", 5]], count: [["2026-12-10", 10]] });
    p.ratingNow = 4.6; p.reviewsNow = 11;
    const r = await advanceReviewTracker({ now: NOW, keepa: keepa([p]).client });
    expect(r).toMatchObject({ state: "done", alerts: 2 });
    const alerts = await openReviewAlerts(A);
    expect(alerts.map((a) => [a.kind, a.title, a.day])).toEqual(expect.arrayContaining([["rating_drop", "Pill organiser", "2026-12-11"], ["low_rating", "Pill organiser", "2026-12-11"]]));
    // Run again the same day (Refresh): no doubles.
    await advanceReviewTracker({ now: NOW, keepa: keepa([p]).client, force: true });
    expect(db.tables.review_alerts).toHaveLength(2);
  });

  it("emails the alerts once when email is set up", async () => {
    mail.configured = true;
    db.tables.product_reviews_daily = [{ asin: A, day: "2026-12-10", rating: 4.7, ratings: 30, source: "keepa" }];
    const p = product(A, { rating: [["2026-12-10", 4.7]], count: [["2026-12-10", 30]] });
    p.ratingNow = 4.5; p.reviewsNow = 30;
    await advanceReviewTracker({ now: NOW, keepa: keepa([p]).client });
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].subject).toMatch(/Star rating down: Pill organiser \(B0TEST0001\)/);
    expect(mail.sent[0].text).toContain("Product: Pill organiser\nASIN: B0TEST0001\nView on Amazon: https://www.amazon.co.uk/dp/B0TEST0001\nSee all offers: https://www.amazon.co.uk/gp/offer-listing/B0TEST0001");
    expect(mail.sent[0].text).toMatch(/Star rating down: Star rating fell from 4.7 to 4.5/);
    expect(db.tables.review_alerts[0].emailed_at).toBeTruthy();
    await advanceReviewTracker({ now: NOW, keepa: keepa([p]).client, force: true });
    expect(mail.sent).toHaveLength(1);
  });

  it("without Resend the alerts stay in the app only", async () => {
    db.tables.product_reviews_daily = [{ asin: A, day: "2026-12-10", rating: 4.7, ratings: 30, source: "keepa" }];
    const p = product(A, { rating: [["2026-12-10", 4.7]], count: [["2026-12-10", 30]] });
    p.ratingNow = 4.5;
    await advanceReviewTracker({ now: NOW, keepa: keepa([p]).client });
    expect(mail.sent).toHaveLength(0);
    expect(db.tables.review_alerts[0]).toMatchObject({ kind: "rating_drop" });
    expect(db.tables.review_alerts[0].emailed_at ?? null).toBeNull();
  });
});

describe("the dashboard and Settings", () => {
  it("a product's Reviews: latest, 90-day series, 8 weeks of requests vs ratings; and ratings gained since requests started", async () => {
    await advanceReviewTracker({ now: NOW, keepa: keepa([product(A, HIST)]).client });
    const r = await productReviews(A, NOW);
    expect(r.latest).toEqual({ day: "2026-12-11", rating: 4.7, ratings: 24 });
    expect(r.series[0].day).toBe("2026-11-20");
    expect(r.weeks).toHaveLength(8);
    // Week of 30 Nov: one request (1 Dec); 20 → 24 by Sunday 6 Dec.
    expect(r.weeks.find((w) => w.week === "2026-11-30")).toMatchObject({ requestsSent: 1, ratingsGained: 4, ratingChange: 0 });
    expect(r.weeks.find((w) => w.week === "2026-12-07")).toMatchObject({ requestsSent: 1, ratingsGained: 0 });
    const since = await reviewsGainedSinceRequests();
    expect(since).toMatchObject({ from: "2026-12-01", gained: 4 });
    expect(since.products.find((p) => p.asin === A)).toMatchObject({ own: true, before: 20, now: 24, gained: 4 });
  });

  it("a wholesale listing a request went to is tracked but not added to the total (its ratings are every seller's)", async () => {
    db.tables.review_requests.push({ order_id: "202-5", asin: B, status: "sent", sent_at: "2026-12-02T10:01:00Z" });
    await advanceReviewTracker({ now: NOW, keepa: keepa([product(A, HIST), product(B, { rating: [["2026-11-20", 4.2], ["2026-12-05", 4.2]], count: [["2026-11-20", 9000], ["2026-12-05", 9050]] })]).client });
    const since = await reviewsGainedSinceRequests();
    expect(since.gained).toBe(4);
    expect(since.products.find((p) => p.asin === B)).toMatchObject({ own: false, gained: 50 });
  });

  it("no request sent yet: nothing to show", async () => {
    db.tables.review_requests = [];
    expect(await reviewsGainedSinceRequests()).toEqual({ from: null, gained: null, products: [] });
  });
});
