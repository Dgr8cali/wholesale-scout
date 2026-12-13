import { beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("server-only", () => ({}));
vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn() }));
vi.mock("../keepa/client", async (orig) => ({ ...(await orig<typeof import("../keepa/client")>()), getKeepa: () => ({ available: false }) }));

import { SpApiError } from "../spapi/client";
import { notify } from "./notify";
import {
  addCompetitor, advanceCompetitors, approveCandidate, competitorCounts, competitorFacts, competitorsView, rejectCandidate, removeCompetitor, suggestCompetitors,
} from "./competitors";

const MP = "A1F83G8C2ARO7P", MINE = "B0MINE0001";
const AT = (h: number, day = "2026-12-13") => new Date(`${day}T${String(h).padStart(2, "0")}:05:00Z`); // UK = UTC in December
const comp = (i: number) => `B0COMP${String(i).padStart(4, "0")}`;

/** A read-only fake SP-API: the batch pricing call, the v0 fallback and catalog. Records every call. */
function fakeSp(price: (asin: string) => number | "429" | "fail" = () => 10) {
  const calls: { op: string; n: number }[] = [];
  const sp = {
    config: { marketplaceId: MP, sellerId: "S1" },
    competitiveSummary: vi.fn(async (asins: string[]) => {
      calls.push({ op: "competitiveSummary", n: asins.length });
      if (asins.length > 20) throw new Error("over 20");
      return { responses: asins.map((asin) => {
        const p = price(asin);
        if (p === "429") return { status: { statusCode: 429 }, body: { asin } };
        if (p === "fail") return { status: { statusCode: 500 }, body: { asin } };
        return { status: { statusCode: 200 }, body: { asin, featuredBuyingOptions: [], referencePrices: [{ name: "WasPrice", price: { amount: 19.99 } }], lowestPricedOffers: [{ lowestPricedOffersInput: { itemCondition: "New" }, offers: p > 0 ? [{ sellerId: "X", fulfillmentType: "AFN", listingPrice: { amount: p } }] : [] }] } };
      }) };
    }),
    itemOffersV0: vi.fn(async (asin: string) => { calls.push({ op: "itemOffersV0", n: 1 }); return { ASIN: asin, Summary: { TotalOfferCount: 1 }, Offers: [{ SellerId: "Z", IsFulfilledByAmazon: false, IsBuyBoxWinner: true, ListingPrice: { Amount: 8 }, Shipping: { Amount: 0 } }] }; }),
    catalogItemsRaw: vi.fn(async (asins: string[]) => {
      calls.push({ op: "catalogItemsRaw", n: asins.length });
      return asins.map((asin) => ({ asin, summaries: [{ marketplaceId: MP, itemName: `Title ${asin}`, brand: "Rival" }], salesRanks: [{ marketplaceId: MP, classificationRanks: [{ title: "Pill Boxes", rank: 100 }] }] }));
    }),
  };
  return { sp: sp as never, calls, raw: sp };
}

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  __setDbForTests(db);
  const t = db.tables;
  for (const k of ["competitor_tracked", "competitor_candidates", "competitor_snapshots", "competitor_keepa_history", "competitor_alerts", "competitor_runs", "competitor_settings",
    "ads_products", "ads_launch_plans", "amazon_inventory", "listing_watch_products", "ads_search_terms", "kw_sqp_weekly", "kw_top_terms", "ads_product_targets"]) t[k] = [];
  t.ads_campaigns = [{ id: "c1", name: "PT rivals", asin: MINE, asins: null, archived: false }];
  t.ads_products = [{ asin: MINE }];
  vi.mocked(notify).mockClear();
});

describe("suggestions and approval", () => {
  it("suggests from product targets and Top Search Terms clicks; nothing is tracked until approved; a rejection sticks", async () => {
    db.tables.ads_product_targets = [
      { target_id: "t1", campaign: "c1", expression: 'asin="B0RIVAL001"', clicks: 30, orders: 2, state: "enabled" },
      { target_id: "t2", campaign: "c1", expression: `asin="${MINE}"`, clicks: 50, orders: 5, state: "enabled" },
    ];
    db.tables.kw_sqp_weekly = [{ asin: MINE, query: "pill organiser", week_start: "2026-11-30", impressions_asin: 900, clicks_asin: 40, purchases_asin: 9 }];
    db.tables.kw_top_terms = [
      { week_start: "2026-11-23", search_term: "pill organiser", click_rank: 1, clicked_asin: "B0OLDWEEK1", click_share: 0.3 },
      { week_start: "2026-11-30", search_term: "pill organiser", click_rank: 1, clicked_asin: "B0RIVAL002", click_share: 0.25 },
      { week_start: "2026-11-30", search_term: "pill organiser", click_rank: 2, clicked_asin: "B0RIVAL001", click_share: 0.1 },
    ];
    const s = await suggestCompetitors(MINE, { now: AT(9) });
    expect(s.candidates.map((c) => c.asin)).toEqual(["B0RIVAL001", "B0RIVAL002"]);
    expect(db.tables.competitor_tracked).toEqual([]);
    let v = await approveCandidate(MINE, "B0RIVAL001", AT(9));
    expect(v.rows.map((r) => r.asin)).toEqual([MINE, "B0RIVAL001"]);
    expect(v.candidates.map((c) => c.asin)).toEqual(["B0RIVAL002"]);
    v = await rejectCandidate(MINE, "B0RIVAL002", AT(9));
    expect(v.candidates).toEqual([]);
    expect((await suggestCompetitors(MINE, { now: AT(10) })).candidates).toEqual([]);
  });

  it("add and remove by ASIN; up to 10; not your own product; a bad ASIN refused", async () => {
    for (let i = 1; i <= 10; i++) await addCompetitor(MINE, comp(i), AT(9));
    await expect(addCompetitor(MINE, comp(11))).rejects.toThrow(/Up to 10/);
    await expect(addCompetitor(MINE, MINE)).rejects.toThrow(/this product/);
    await expect(addCompetitor(MINE, "nope")).rejects.toThrow(/isn't an ASIN/);
    await removeCompetitor(MINE, comp(1));
    expect((await competitorCounts()).get(MINE)).toBe(9);
  });
});

describe("the daily run", () => {
  const track = async (n: number) => { for (let i = 1; i <= n; i++) await addCompetitor(MINE, comp(i), AT(6)); };

  it("waits until 07:00 UK; then batches of at most 20, one a tick, and finishes; Amazon is only read", async () => {
    await track(10);
    // Two more products tracking 10 and 5: 1 + 10 + 1 + 10 + 1 + 5 = 28 ASINs.
    for (let i = 20; i < 30; i++) await addCompetitor("B0MINE0002", comp(i), AT(6));
    for (let i = 30; i < 35; i++) await addCompetitor("B0MINE0003", comp(i), AT(6));
    const { sp, calls, raw } = fakeSp();
    expect(await advanceCompetitors({ now: AT(6), sp })).toEqual({ state: "not yet" });
    const t1 = await advanceCompetitors({ now: AT(7), sp });
    expect(t1).toMatchObject({ state: "batch", asins: 20, left: 8 });
    const t2 = await advanceCompetitors({ now: AT(7), sp });
    expect(t2).toMatchObject({ state: "done" });
    expect(calls.filter((c) => c.op === "competitiveSummary").map((c) => c.n)).toEqual([20, 8]);
    expect(Math.max(...calls.map((c) => c.n))).toBeLessThanOrEqual(20);
    expect(db.tables.competitor_snapshots).toHaveLength(28);
    expect(await advanceCompetitors({ now: AT(8), sp })).toEqual({ state: "idle" });
    // Only read methods exist on the fake and only they were called: nothing is written to Amazon.
    expect(Object.keys(raw).filter((k) => k !== "config").sort()).toEqual(["catalogItemsRaw", "competitiveSummary", "itemOffersV0"]);
    expect(new Set(calls.map((c) => c.op))).toEqual(new Set(["competitiveSummary", "catalogItemsRaw"]));
  });

  it("one snapshot per ASIN a day: a run again the same day replaces it, no duplicate", async () => {
    await track(2);
    const { sp } = fakeSp();
    await advanceCompetitors({ now: AT(7), sp });
    db.tables.competitor_runs = [];
    await advanceCompetitors({ now: AT(9), sp });
    expect(db.tables.competitor_snapshots).toHaveLength(3);
  });

  it("without Keepa the rating, reviews, coupon, deal and monthly sold are null (shown —), never filled in", async () => {
    await track(1);
    await advanceCompetitors({ now: AT(7), sp: fakeSp().sp });
    const s = (db.tables.competitor_snapshots.find((r) => r.asin === comp(1))!.snap) as Record<string, unknown>;
    expect([s.rating, s.reviews, s.coupon, s.deal, s.monthlySold]).toEqual([null, null, null, null, null]);
    expect(s).toMatchObject({ price: 10, wasPrice: 19.99, title: `Title ${comp(1)}`, mainRank: 100, pricingSource: "competitive_summary" });
  });

  it("a 429 on the batch backs off (2 minutes, then 4) and reads nothing until then", async () => {
    await track(3);
    const { sp, raw } = fakeSp();
    raw.competitiveSummary.mockRejectedValueOnce(new SpApiError("SP-API competitiveSummary 429", 429)).mockRejectedValueOnce(new SpApiError("SP-API competitiveSummary 429", 429));
    expect(await advanceCompetitors({ now: AT(7), sp })).toEqual({ state: "backoff", until: "2026-12-13T07:07:00.000Z" });
    expect(await advanceCompetitors({ now: new Date("2026-12-13T07:06:00Z"), sp })).toMatchObject({ state: "backoff" });
    expect(raw.competitiveSummary).toHaveBeenCalledTimes(1);
    expect(await advanceCompetitors({ now: new Date("2026-12-13T07:07:30Z"), sp })).toEqual({ state: "backoff", until: "2026-12-13T07:11:30.000Z" });
    expect(await advanceCompetitors({ now: new Date("2026-12-13T07:12:00Z"), sp })).toMatchObject({ state: "done" });
    expect(db.tables.competitor_snapshots).toHaveLength(4);
  });

  it("an ASIN throttled inside the batch goes to the back of the queue; one the batch fails on is read with v0 and the run says so", async () => {
    await track(3);
    let throttled = false;
    const { sp, calls } = fakeSp((a) => (a === comp(1) && !throttled ? ((throttled = true), "429") : a === comp(2) ? "fail" : 10));
    const t = await advanceCompetitors({ now: AT(7), sp });
    expect(t).toMatchObject({ state: "batch", left: 1, fallbacks: 1 });
    expect(await advanceCompetitors({ now: AT(7), sp })).toMatchObject({ state: "done" });
    expect(calls.filter((c) => c.op === "itemOffersV0")).toHaveLength(1);
    const run = db.tables.competitor_runs[0];
    expect(run).toMatchObject({ fallback_calls: 1, fallback_asins: [comp(2)] });
    expect(db.tables.competitor_snapshots.find((r) => r.asin === comp(2))!.snap).toMatchObject({ pricingSource: "item_offers_v0", price: 8, wasPrice: null });
    const v = await competitorsView(MINE, AT(8));
    expect(v.run).toMatchObject({ fallbackCalls: 1, fallbackAsins: [comp(2)], keepaTokens: 0 });
  });

  it("changes between days become alerts with before → after, one per kind a day; Today gets one line per product; the email goes once", async () => {
    await track(2);
    await advanceCompetitors({ now: AT(7, "2026-12-12"), sp: fakeSp(() => 10).sp });
    vi.mocked(notify).mockClear();
    const sp = fakeSp((a) => (a === comp(1) ? 11 : 0)).sp;
    await advanceCompetitors({ now: AT(7), sp });
    const kinds = db.tables.competitor_alerts.map((a) => [a.competitor_asin, a.kind, a.before, a.after]);
    expect(kinds).toEqual(expect.arrayContaining([[comp(1), "price_up", "£10.00", "£11.00"], [comp(2), "out_of_stock", "in stock (1 offers)", "out of stock"]]));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notify).mock.calls[0][0]).toBe("competitors");
    // Run again the same day: no duplicate alerts.
    db.tables.competitor_runs = [];
    await advanceCompetitors({ now: AT(9), sp });
    expect(db.tables.competitor_alerts).toHaveLength(kinds.length);
    const today = await competitorFacts(AT(10));
    expect(today).toEqual([expect.objectContaining({ asin: MINE, count: 2, opportunity: true })]);
    const v = await competitorsView(MINE, AT(10));
    expect(v.alerts.filter((a) => a.opportunity).map((a) => a.kind).sort()).toEqual(["out_of_stock", "price_up"]);
  });
});

describe("the digest carries Reverse ASIN's defence alerts (Step 7.7)", () => {
  it("with nothing tracked, one email with the top-3 changes, then marked emailed and not sent again", async () => {
    db.tables.competitor_tracked = [];
    db.tables.kw_defence_alerts = [{ id: 1, asin: "B0H9ZKYYHZ", week_start: "2026-11-29", term: "pill box", kind: "entered", competitor_asin: "B08T6QJ44H", before: "not in the top 3", after: "#2 (22.0% of clicks)", seen_at: null, emailed_at: null }];
    vi.mocked(notify).mockClear();
    expect(await advanceCompetitors({ now: new Date("2026-12-13T07:30:00Z") })).toEqual({ state: "nothing tracked" });
    expect(notify).toHaveBeenCalledTimes(1);
    const [kind, msg] = vi.mocked(notify).mock.calls[0] as unknown as [string, { subject: string; text: string }];
    expect(kind).toBe("competitors");
    expect(msg.subject).toBe("Competitors: 1 top-3 change on your top search terms");
    expect(msg.text).toContain('B08T6QJ44H entered the top 3 on "pill box": #2 (22.0% of clicks)');
    expect(db.tables.kw_defence_alerts[0].emailed_at).toBeTruthy();
    await advanceCompetitors({ now: new Date("2026-12-13T08:30:00Z") });
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
