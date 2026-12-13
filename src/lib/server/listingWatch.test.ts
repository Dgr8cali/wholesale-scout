import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const notified = vi.hoisted(() => ({ calls: [] as { kind: string; subject: string; text: string; dedupeKey?: string; dedupeHours?: number }[], system: [] as string[] }));
vi.mock("./notify", () => ({
  notify: vi.fn(async (kind: string, m: { subject: string; text: string }, o: { dedupeKey?: string; dedupeHours?: number } = {}) => {
    notified.calls.push({ kind, subject: m.subject, text: m.text, dedupeKey: o.dedupeKey, dedupeHours: o.dedupeHours });
    return { state: "sent" };
  }),
  notifySystem: vi.fn(async (key: string) => { notified.system.push(key); return { state: "sent" }; }),
}));
import { SpApiClient } from "../spapi/client";
import type { SpApiConfig } from "../spapi/types";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { activeAsins, advanceListingWatch, listingsOverview, listingWatch, openListingAlerts, saveWatchSettings, watchSettings } from "./listingWatch";

const ME = "MYSELLER";
const OWN = "B0OWNBRAND", WH = "B0WHOLESAL";
const CFG: SpApiConfig = { clientId: "c", clientSecret: "s", refreshToken: "r", marketplaceId: "A1F83G8C2ARO7P", sellerId: ME, endpoint: "https://sellingpartnerapi-eu.amazon.com" };
const T0 = new Date("2026-12-21T09:00:00Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

type O = { fba?: boolean; bb?: boolean };
const offer = (id: string, price: number, o: O = {}) => ({ SellerId: id, ListingPrice: { Amount: price }, Shipping: { Amount: 0 }, IsFulfilledByAmazon: o.fba ?? true, IsBuyBoxWinner: !!o.bb });
const payload = (asin: string, offers: ReturnType<typeof offer>[]) => {
  const w = offers.find((x) => x.IsBuyBoxWinner);
  return { ASIN: asin, Summary: { TotalOfferCount: offers.length, BuyBoxPrices: w ? [{ condition: "New", LandedPrice: { Amount: w.ListingPrice.Amount } }] : [] }, Offers: offers };
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A mocked SP-API: each batch call answers from `next` (per ASIN: offers, or a status code), or with a whole-batch status. */
let next: { batchStatus?: number[]; items: Record<string, ReturnType<typeof offer>[] | number> };
let batchCalls: string[][];
function client() {
  const fn = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith("https://api.amazon.com/auth/o2/token")) return json({ access_token: "t", expires_in: 3600 });
    if (url.includes("/batches/products/pricing/v0/itemOffers")) {
      const asins = (JSON.parse(String(init.body)) as { requests: { uri: string }[] }).requests.map((r) => r.uri.split("/")[5]);
      batchCalls.push(asins);
      const st = next.batchStatus?.shift();
      if (st) return json({ errors: [{ message: "QuotaExceeded" }] }, st);
      return json({
        responses: asins.map((a) => {
          const it = next.items[a];
          return typeof it === "number"
            ? { status: { statusCode: it, reasonPhrase: "Too Many Requests" }, body: { errors: [{ message: "throttled" }] }, request: { Asin: a } }
            : { status: { statusCode: 200 }, body: { payload: payload(a, it ?? []) }, request: { Asin: a } };
        }),
      });
    }
    return json({ errors: [{ message: "unhandled" }] }, 404);
  };
  return new SpApiClient(CFG, fn as unknown as typeof fetch, async () => {});
}

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  __setDbForTests(db as never);
  notified.calls = []; notified.system = []; batchCalls = [];
  // Both have FBA stock; the own-brand one has a launch plan.
  db.tables.amazon_inventory = [
    { sku: "S1", asin: OWN, total: 40, fulfillable: 40, inbound: 0 },
    { sku: "S2", asin: WH, total: 12, fulfillable: 12, inbound: 0 },
    { sku: "S3", asin: "B0NOSTOCK1", total: 0, fulfillable: 0, inbound: 0 },
  ];
  db.tables.ads_launch_plans = [{ asin: OWN, start_date: "2026-11-01" }];
  db.tables.ads_products = [{ asin: OWN, title: "Own brand thing" }];
});

const tick = (min: number) => advanceListingWatch({ now: at(min), sp: client() });
const alerts = () => (db.tables.listing_alerts ?? []) as { asin: string; kind: string; seller_id: string | null; resolved_at: string | null; emailed: boolean }[];

describe("the hourly listing watch", () => {
  it("checks active ASINs hourly and raises each alert once, with follow-ups", async () => {
    // 1. Only you on both (the wholesale competitor 2% below: under the 5% line).
    next = { items: { [OWN]: [offer(ME, 20, { bb: true })], [WH]: [offer(ME, 10, { bb: true }), offer("COMP", 9.8)] } };
    expect(await tick(0)).toMatchObject({ state: "checked", asins: 2, alerts: 0 });
    expect(batchCalls).toEqual([[OWN, WH]]); // one batch; the out-of-stock ASIN isn't checked
    expect(await tick(30)).toEqual({ state: "idle" });

    // 2. A hijacker on the own brand; the competitor drops to 10% below on the wholesale one.
    db.tables.seller_names = [{ seller_id: "COMP", name: "Comp Traders Ltd", checked_at: at(0).toISOString(), named_at: at(0).toISOString() }];
    next = { items: { [OWN]: [offer(ME, 20, { bb: true }), offer("HIJ", 15, { fba: false })], [WH]: [offer(ME, 10, { bb: true }), offer("COMP", 9)] } };
    expect(await tick(60)).toMatchObject({ alerts: 2 });
    expect(alerts().map((a) => [a.asin, a.kind, a.seller_id])).toEqual([[OWN, "hijacker", "HIJ"], [WH, "undercut", "COMP"]]);
    const h = notified.calls.find((c) => c.subject.startsWith("Possible hijacker"))!;
    expect(h).toMatchObject({ kind: "hijacker", dedupeKey: `listing:${OWN}:hijacker`, dedupeHours: 6 });
    expect(h.text).toContain("https://www.amazon.co.uk/sp?seller=HIJ");
    expect(h.text).toContain("brandregistry.amazon.co.uk");
    expect(h.text).toContain(`/products/${OWN}?tab=listing`);
    // Seller names: from the cache (Keepa isn't set up in tests); unknown ones keep the id.
    expect(h.text).toContain("Seller on your listing: Seller name unknown\n  Seller ID: HIJ");
    const u = notified.calls.find((c) => c.subject.startsWith("Undercut"))!;
    expect(u.text).toContain("Cheapest other offer: Comp Traders Ltd\n  Seller ID: COMP");
    expect(u.text).toContain("Seller Comp Traders Ltd (COMP) is at £9.00");
    expect((await openListingAlerts()).find((a) => a.kind === "undercut")).toMatchObject({ sellerName: "Comp Traders Ltd" });

    // 3. The hijacker's gone once (a blip?); the shared listing's Buy Box goes to the competitor.
    next = { items: { [OWN]: [offer(ME, 20, { bb: true })], [WH]: [offer(ME, 10), offer("COMP", 9, { bb: true })] } };
    expect(await tick(120)).toMatchObject({ alerts: 0 });

    // 4. Gone again: follow-up. Wholesale has no 2-check Buy Box alert (too few checks for a share yet).
    expect(await tick(180)).toMatchObject({ alerts: 1 });
    expect(alerts().slice(2).map((a) => [a.kind, a.seller_id])).toEqual([["hijacker_gone", "HIJ"]]);
    expect(alerts()[0].resolved_at).toBeTruthy(); // the hijacker alert is closed

    // 5. Buy Box back on the wholesale one; the own-brand listing's Buy Box is suppressed.
    next = { items: { [OWN]: [offer(ME, 20), offer("NEW2", 25)], [WH]: [offer(ME, 10, { bb: true }), offer("COMP", 9.9)] } };
    await tick(240);
    const kinds = alerts().slice(3).map((a) => a.kind).sort();
    expect(kinds).toEqual(["hijacker", "no_buy_box"]);
    expect((await openListingAlerts()).map((a) => a.kind).sort()).toEqual(["hijacker", "no_buy_box"]); // undercut ended at 1% below

    const w = await listingWatch(WH, at(241));
    expect(w.settings).toMatchObject({ type: "wholesale", typeSource: "default", undercutPct: 5 });
    expect(w.latest).toMatchObject({ myPrice: 10, lowestOtherPrice: 9.9, buyBoxSellerId: ME });
    expect(w.share7).toEqual({ share: 3 / 5, checks: 5 });
    expect(w.sellers).toMatchObject([{ sellerId: "COMP", present: true }]);
    expect((await listingWatch(OWN, at(241))).settings).toMatchObject({ type: "own_brand", typeSource: "launch plan" });
  });

  it("product type and undercut % can be changed", async () => {
    await saveWatchSettings(WH, { type: "own_brand", undercutPct: 8 });
    next = { items: { [OWN]: [offer(ME, 20, { bb: true })], [WH]: [offer(ME, 10, { bb: true }), offer("OTHER", 10.5)] } };
    await tick(0);
    expect(alerts().map((a) => [a.asin, a.kind])).toEqual([[WH, "hijacker"]]);
    expect((await listingWatch(WH, at(1))).settings).toMatchObject({ type: "own_brand", typeSource: "set", undercutPct: 8 });
    await expect(saveWatchSettings(WH, { undercutPct: 150 })).rejects.toThrow(/between 0 and 100/);
  });

  it("a whole-batch 429 is retried with backoff by the client", async () => {
    next = { batchStatus: [429, 429], items: { [OWN]: [offer(ME, 20, { bb: true })], [WH]: [offer(ME, 10, { bb: true })] } };
    expect(await tick(0)).toMatchObject({ state: "checked", asins: 2 });
    expect(batchCalls).toHaveLength(3);
  });

  it("still throttled after the retries: waits a few minutes, then carries on", async () => {
    next = { batchStatus: [429, 429, 429, 429], items: { [OWN]: [offer(ME, 20, { bb: true })], [WH]: [offer(ME, 10, { bb: true })] } };
    expect(await tick(0)).toMatchObject({ state: "error" });
    expect(await tick(1)).toEqual({ state: "waiting" });
    expect(await tick(3)).toMatchObject({ state: "checked", asins: 2, left: 0 });
  });

  it("entries throttled inside a batch go back on the queue for the next minute", async () => {
    next = { items: { [OWN]: 429, [WH]: [offer(ME, 10, { bb: true })] } };
    expect(await tick(0)).toMatchObject({ state: "checked", asins: 1, throttled: 1, left: 1 });
    next = { items: { [OWN]: [offer(ME, 20, { bb: true })] } };
    expect(await tick(0.5)).toEqual({ state: "waiting" });
    expect(await tick(1)).toMatchObject({ state: "checked", asins: 1, left: 0 });
    expect(batchCalls).toEqual([[OWN, WH], [OWN]]);
  });

  it("does nothing without SPAPI_SELLER_ID", async () => {
    const sp = new SpApiClient({ ...CFG, sellerId: null }, (async () => json({})) as unknown as typeof fetch);
    expect(await advanceListingWatch({ now: T0, sp })).toMatchObject({ state: "not configured" });
  });
});

describe("wholesale listings", () => {
  const sale = (sku: string, daysAgo: number, qty: number, principal: number, referral: number, fba: number) =>
    ({ id: `${sku}-${daysAgo}`, kind: "sale", order_id: `O-${sku}-${daysAgo}`, posted_at: new Date(T0.getTime() - daysAgo * 86_400_000).toISOString(), sku, quantity: qty, principal, shipping: 0, referral, fba_fee: fba, other_fees: 0 });

  it("watches an ASIN with no FBA stock that sold in the last 30 days", async () => {
    db.tables.fin_order_lines = [sale("S3", 12, 1, 9, -1.35, -2.5)];
    expect(await activeAsins(T0)).toEqual(["B0NOSTOCK1", OWN, WH].sort());
    db.tables.fin_order_lines = [sale("S3", 40, 1, 9, -1.35, -2.5)];
    expect(await activeAsins(T0)).not.toContain("B0NOSTOCK1");
  });

  it("a shared listing's 24 h share below 30% is an alert once there are 6 checks", async () => {
    const lostWh = { [OWN]: [offer(ME, 20, { bb: true })], [WH]: [offer(ME, 10), offer("COMP", 9.6, { bb: true })] };
    for (let h = 0; h < 5; h++) {
      next = { items: lostWh };
      await tick(h * 60);
    }
    expect(alerts()).toEqual([]);
    next = { items: lostWh };
    await tick(300);
    expect(alerts().map((a) => [a.asin, a.kind, a.seller_id])).toEqual([[WH, "share_low", "COMP"]]);
    expect(notified.calls.at(-1)).toMatchObject({ kind: "hijacker", dedupeKey: `listing:${WH}:share_low` });
  });

  it("shows the price to match and the profit a unit there, from your own sales' fees and landed cost", async () => {
    db.tables.fin_order_lines = [sale("S2", 5, 10, 100, -15, -25)]; // 15% referral, £2.50 FBA a unit
    db.tables.stock_items = [{ id: "i1", sku: "S2", asin: WH, name: "Tetra thing", unit_cost: 4, packaging_cost: 0.5 }];
    next = { items: { [OWN]: [offer(ME, 20, { bb: true })], [WH]: [offer(ME, 10), offer("COMP", 9, { bb: true })] } };
    await tick(0);
    const w = await listingWatch(WH, at(1));
    expect(w.economics).toMatchObject({ matchPrice: 9, matchOf: "buy box", myPrice: 10, profitAtMatch: 0.65, profitAtMine: 1.5, landed: 4.5, needs: [] });
    expect(w.economics!.fees).toMatchObject({ referralRate: 0.15, fbaPerUnit: 2.5, units: 10 });

    const o = await listingsOverview(at(1));
    const row = o.rows.find((r) => r.asin === WH)!;
    expect(row).toMatchObject({ type: "wholesale", myPrice: 10, lowestPrice: 9, buyBox: { owner: "other", sellerId: "COMP", price: 9 }, offers: 2, fbaStock: 12 });
    expect(row.economics?.profitAtMatch).toBe(0.65);
    expect(o.rows.find((r) => r.asin === OWN)).toMatchObject({ type: "own_brand", buyBox: { owner: "me" }, needsAttention: false, economics: null });
  });
});

describe("own brand from Brand Analytics data (Step 7.8: SQP reports cover several ASINs)", () => {
  it("an ASIN with SQP rows in a batched report is own brand; one with none, or only in an empty report, isn't", async () => {
    db.tables.kw_reports = [
      { report_id: "a", kind: "sqp", asin: `${OWN} ${WH}`, asins: [OWN, WH], asin_rows: { [OWN]: 12, [WH]: 0 }, rows: 12, status: "DONE", week_start: "2026-12-06" },
      { report_id: "b", kind: "sqp", asin: "B0LEGACY01", asins: null, asin_rows: null, rows: 5, status: "DONE", week_start: "2026-11-29" },
    ];
    db.tables.listing_watch_products = []; db.tables.ads_launch_plans = [];
    const s = await watchSettings([OWN, WH, "B0LEGACY01"]);
    expect([OWN, WH, "B0LEGACY01"].map((a) => `${s.get(a)!.type} ${s.get(a)!.typeSource}`)).toEqual(["own_brand Brand Registry", "wholesale default", "own_brand Brand Registry"]);
  });
});
