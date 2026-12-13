import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpApiClient } from "../spapi/client";
import { ASIN, SKU, group, refund, shipment, subscription } from "../../test/finFixtures";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { advanceProfit, profitCsv, profitPage, refreshProfitNow, saveProfitSettings } from "./profit";

const EP = "https://sellingpartnerapi-eu.amazon.com";
const CFG = { clientId: "cid", clientSecret: "secret", refreshToken: "rtoken", marketplaceId: "A1F83G8C2ARO7P", sellerId: "S1", endpoint: EP };
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
// 07:00 UK on 12 Dec 2026 (GMT): past the 06:50 daily start.
const NOW = new Date("2026-12-12T07:00:00Z");
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * DAY).toISOString();
const dayStart = (iso: string) => `${iso.slice(0, 10)}T00:00:00.000Z`;

interface Call { path: string; query: Record<string, string> }

/**
 * A mocked SP-API Finances: every event whose posted date is in the asked window, one event a page
 * (so NextToken paging is exercised), and the settlements.
 */
function finances(all: { list: string; event: Record<string, unknown>; at?: string }[], over: { token?: () => Response; events?: (n: number) => Response | undefined } = {}) {
  const calls: Call[] = [];
  let n = 0;
  // Undated events (service fees, debt recoveries) come back in the window of the day they were posted.
  const posted = (x: { event: Record<string, unknown>; at?: string }) => String(x.at ?? x.event.PostedDate ?? x.event.postedDate);
  const page = (after: string, before: string, i: number) => {
    const inWin = all.filter((x) => posted(x) >= after && posted(x) < before);
    const x = inWin[i];
    return json({ payload: { FinancialEvents: x ? { [x.list]: [x.event] } : {}, ...(i + 1 < inWin.length ? { NextToken: `${after}|${before}|${i + 1}` } : {}) } });
  };
  const f = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.href === "https://api.amazon.com/auth/o2/token") return over.token?.() ?? json({ access_token: "AT", expires_in: 3600 });
    const call = { path: url.pathname, query: Object.fromEntries(url.searchParams) };
    calls.push(call);
    if (url.pathname === "/finances/v0/financialEvents") {
      const r = over.events?.(n++);
      if (r) return r;
      if (call.query.NextToken) { const [a, b, i] = call.query.NextToken.split("|"); return page(a, b, Number(i)); }
      return page(call.query.PostedAfter, call.query.PostedBefore, 0);
    }
    if (url.pathname === "/finances/v0/financialEventGroups") return json({ payload: { FinancialEventGroupList: [group("G1", ago(20), ago(6), ago(5), 100, { beginning: 0 }), group("G2", ago(6), null, null, 30, { beginning: 0 })] } });
    throw new Error(`unexpected ${url.pathname}`);
  }) as unknown as typeof fetch;
  const sleep = vi.fn(async () => {});
  return { sp: new SpApiClient(CFG, f, sleep), calls, sleep, events: () => calls.filter((c) => c.path === "/finances/v0/financialEvents") };
}

const EVENTS = [
  { list: "ShipmentEventList", event: shipment("202-0000001-0000001", ago(100)) },
  { list: "ShipmentEventList", event: shipment("202-0000002-0000002", ago(3)) },
  { list: "ShipmentEventList", event: shipment("202-0000003-0000003", ago(3), { qty: 2, principal: 25.98 }) },
  { list: "RefundEventList", event: refund("202-0000002-0000002", ago(1)) },
  { list: "ServiceFeeEventList", event: subscription(), at: "2026-12-02T08:30:00Z" },
];

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.fin_sync = [{ id: 1, cursor: null, pass: null, backfill_from: null, backfilled_at: null, last_daily_on: null, last_pass_finished_at: null, last_error: null, needs_reconnect: false, reconnect_reason: null, lease_until: null }];
  db.tables.profit_settings = [{ id: 1, vat_registered: false, vat_from: "2026-10-21", fees_include_vat: true }];
  for (const t of ["fin_order_lines", "fin_account_events", "fin_payouts", "amazon_inventory", "stock_items", "ads_campaign_daily"]) db.tables[t] = [];
  db.tables.ads_product_ads = [{ ad_id: "a1", sku: SKU, asin: ASIN }];
  db.tables.ads_products = [{ asin: ASIN, title: "Pill organiser", landed_cost: 3 }];
  db.tables.ads_campaigns = [{ id: "u1", asin: ASIN }];
});
const sync = () => db.tables.fin_sync[0];

describe("the backfill", () => {
  it("reads the last 180 days a UTC day at a time, follows NextToken, stores lines and account events, then the payouts", async () => {
    const m = finances(EVENTS);
    const r = await advanceProfit({ now: NOW, sp: m.sp, clock: () => 0 });
    expect(r).toEqual({ state: "finished", windows: 181 });
    expect(m.events()[0].query).toMatchObject({ PostedAfter: dayStart(ago(180)), PostedBefore: dayStart(ago(179)), MaxResultsPerPage: "100" });
    expect(m.events().some((c) => c.query.NextToken && !c.query.PostedAfter)).toBe(true); // a page by its token alone
    expect(db.tables.fin_order_lines.map((l) => [l.kind, l.order_id]).sort()).toEqual([["refund", "202-0000002-0000002"], ["sale", "202-0000001-0000001"], ["sale", "202-0000002-0000002"], ["sale", "202-0000003-0000003"]]);
    // The subscription has no PostedDate: it's dated to midday of the day it was read for.
    expect(db.tables.fin_account_events).toEqual([expect.objectContaining({ kind: "subscription", amount: -30, description: "Subscription", posted_at: "2026-12-02T12:00:00.000Z" })]);
    expect(db.tables.fin_payouts.map((p) => [p.group_id, p.amount, p.beginning_balance])).toEqual([["G1", 100, 0], ["G2", 30, 0]]);
    expect(JSON.stringify(db.tables.fin_payouts)).not.toMatch(/TRACE|"123"/);
    expect(sync()).toMatchObject({ cursor: null, backfilled_at: NOW.toISOString(), last_daily_on: "2026-12-12", last_error: null });
  });

  it("is resumable: a tick that runs out of time carries on from the same window next tick", async () => {
    const m = finances(EVENTS);
    let t = 0;
    const clock = () => (t += 30_000); // one window a tick
    expect(await advanceProfit({ now: NOW, sp: m.sp, clock })).toEqual({ state: "running", windows: 1 });
    expect(sync()).toMatchObject({ pass: "backfill", cursor: dayStart(ago(179)) });
    expect(await advanceProfit({ now: NOW, sp: m.sp, clock })).toEqual({ state: "running", windows: 1 });
    expect(m.events().filter((c) => c.query.PostedAfter)[1].query.PostedAfter).toBe(dayStart(ago(179)));
    expect(sync().lease_until).toBeNull();
  });

  it("a 429 waits (Retry-After) and tries again", async () => {
    const m = finances(EVENTS, { events: (n) => (n === 0 ? json({ errors: [{ message: "QuotaExceeded" }] }, 429, { "retry-after": "2" }) : undefined) });
    const r = await advanceProfit({ now: NOW, sp: m.sp, clock: () => 0 });
    expect(r.state).toBe("finished");
    expect(m.sleep).toHaveBeenCalledWith(2000);
    expect(db.tables.fin_order_lines).toHaveLength(4);
  });

  it("an error past the retries is recorded and the window is read again next tick (nothing half-stored)", async () => {
    let fail = true;
    const m = finances(EVENTS, { events: () => (fail ? json({ errors: [{ message: "InternalFailure" }] }, 500) : undefined) });
    const r = await advanceProfit({ now: NOW, sp: m.sp, clock: () => 0 });
    expect(r).toMatchObject({ state: "error", error: expect.stringMatching(/500/) });
    expect(sync()).toMatchObject({ cursor: dayStart(ago(180)), last_error: expect.stringMatching(/InternalFailure/) });
    fail = false;
    expect((await advanceProfit({ now: NOW, sp: m.sp, clock: () => 0 })).state).toBe("finished");
    expect(db.tables.fin_order_lines).toHaveLength(4);
  });

  it("a rejected token: needs reconnect, and nothing is called until Refresh now", async () => {
    const m = finances(EVENTS, { token: () => json({ error: "invalid_grant", error_description: "bad token" }, 400) });
    expect((await advanceProfit({ now: NOW, sp: m.sp, clock: () => 0 })).state).toBe("needs reconnect");
    expect(sync().needs_reconnect).toBe(true);
    const m2 = finances(EVENTS);
    expect(await advanceProfit({ now: NOW, sp: m2.sp })).toEqual({ state: "needs reconnect" });
    expect(m2.calls).toEqual([]);
    expect((await refreshProfitNow({ now: NOW, sp: m2.sp, clock: () => 0 })).state).toBe("finished");
    expect(sync().needs_reconnect).toBe(false);
  });

  it("not configured: nothing happens", async () => {
    expect(await advanceProfit({ now: NOW, sp: null })).toEqual({ state: "not configured" });
  });
});

describe("the daily re-read", () => {
  it("from 06:50 UK, once a day, re-reads the last 14 days without doubling anything", async () => {
    const m = finances(EVENTS);
    await advanceProfit({ now: NOW, sp: m.sp, clock: () => 0 });
    const lines = db.tables.fin_order_lines.length;
    const nextEarly = new Date("2026-12-13T06:40:00Z"), next = new Date("2026-12-13T06:55:00Z");
    expect(await advanceProfit({ now: nextEarly, sp: m.sp })).toEqual({ state: "idle" });
    const before = m.events().length;
    expect(await advanceProfit({ now: next, sp: m.sp, clock: () => 0 })).toEqual({ state: "finished", windows: 15 });
    expect(m.events().slice(before).find((c) => c.query.PostedAfter)!.query.PostedAfter).toBe(dayStart(new Date(next.getTime() - 14 * DAY).toISOString()));
    expect(db.tables.fin_account_events).toHaveLength(1);
    expect(db.tables.fin_order_lines).toHaveLength(lines);
    expect(sync().last_daily_on).toBe("2026-12-13");
    expect(await advanceProfit({ now: new Date("2026-12-13T09:00:00Z"), sp: m.sp })).toEqual({ state: "idle" });
  });
});

describe("the page and CSV", () => {
  it("tiles, weekly rows, the landed-cost notice and CSV, from what's stored", async () => {
    db.tables.ads_products.push({ asin: "B0NOCOST01", title: "No cost", landed_cost: null });
    db.tables.ads_product_ads.push({ ad_id: "a2", sku: "NOCOST", asin: "B0NOCOST01" });
    const m = finances([...EVENTS, { list: "ShipmentEventList", event: shipment("202-0000004-0000004", ago(2), { sku: "NOCOST" }) }]);
    await advanceProfit({ now: NOW, sp: m.sp, clock: () => 0 });
    db.tables.ads_campaign_daily = [{ campaign: "u1", date: ago(3).slice(0, 10), cost: 5, source: "api" }];
    const p = await profitPage(NOW);
    expect(p.missingLanded).toEqual([{ sku: "NOCOST", asin: "B0NOCOST01", units: 1 }]);
    expect(p.tiles.thisMonth.payouts).toBe(100);
    expect(p.tiles.thisMonth.landedMissingUnits).toBe(1);
    expect(p.weeks.find((w) => w.product === ASIN && w.adSpend > 0)).toMatchObject({ adSpend: 6, units: 3 });
    expect(p.titles[ASIN]).toBe("Pill organiser");
    // The picked range: the last 30 days by default (the same figures as the last-30 tile), per product too.
    expect(p.picked.range.preset).toBe("30d");
    expect(p.picked.totals).toEqual(p.tiles.last30);
    expect(p.picked.products.find((x) => x.asin === ASIN)).toMatchObject({ title: "Pill organiser", units: 3 });
    const day = ago(2).slice(0, 10);
    const one = await profitPage(NOW, { preset: "custom", from: day, to: day });
    expect(one.picked.products.map((x) => x.asin)).toEqual(["B0NOCOST01"]);
    expect(one.picked.totals.landedMissingUnits).toBe(1);
    const orders = await profitCsv("orders", NOW);
    expect(orders.split("\n")[0]).toBe("Date,Order ID,Type,Channel,SKU,ASIN,Units,Sales,Promotions,Amazon fees,Ad cost,Landed cost,Profit");
    expect(orders).toContain("landed cost missing");
    const weekly = await profitCsv("weekly", NOW);
    expect(weekly.split("\n")[0]).toMatch(/^Week \(Monday\),Product,SKU,Channel,Units,Sales/);
  });

  it("the VAT setting changes the figures", async () => {
    const m = finances(EVENTS);
    await advanceProfit({ now: NOW, sp: m.sp, clock: () => 0 });
    const notReg = (await profitPage(NOW)).orders.find((o) => o.orderId === "202-0000003-0000003")!;
    await saveProfitSettings({ vatRegistered: true, vatFrom: "2026-01-01" });
    const reg = (await profitPage(NOW)).orders.find((o) => o.orderId === "202-0000003-0000003")!;
    expect(notReg.sales).toBe(25.98);
    expect(reg.sales).toBe(21.65);
    await expect(saveProfitSettings({ vatFrom: "21/10/2026" })).rejects.toThrow(/YYYY-MM-DD/);
  });
});
