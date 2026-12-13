import { beforeEach, describe, expect, it, vi } from "vitest";
import { shippedOrderOfV2026, SpApiClient } from "../spapi/client";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { advanceReviewRequests, compareOrderLists, reviewOverview, runReviewRequestsNow, setReviewsEnabled, windowClosed, windowNotOpen } from "./reviewRequests";

const EP = "https://sellingpartnerapi-eu.amazon.com";
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });
const OFFERED = { _links: { actions: [{ href: "/solicitations/v1/orders/X/solicitations/productReviewAndSellerFeedback?marketplaceIds=A1F83G8C2ARO7P", name: "productReviewAndSellerFeedback" }], self: { href: "/solicitations/v1/orders/X" } } };
const NONE = { _links: { actions: [], self: { href: "/solicitations/v1/orders/X" } } };

// 10:30 UK on 12 Dec 2026 (GMT): the day's run is due.
const NOW = new Date("2026-12-12T10:30:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

interface Call { method: string; path: string; query: Record<string, string> }
type Over = Partial<{ v2026: (q: Record<string, string>) => Response; token: () => Response; orders: (q: Record<string, string>, n: number) => Response; actions: (id: string, n: number) => Response; send: (id: string, n: number) => Response }>;

/** A mocked SP-API: LWA, getOrders, getOrderItems, the solicitation actions and the request. */
function spapi(orders: { id: string; purchase: string; delivery?: string }[], over: Over = {}) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const n = (k: string) => { const v = counts.get(k) ?? 0; counts.set(k, v + 1); return v; };
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.href === "https://api.amazon.com/auth/o2/token") return over.token?.() ?? json({ access_token: "AT", expires_in: 3600 });
    const call: Call = { method: init?.method ?? "GET", path: url.pathname, query: Object.fromEntries(url.searchParams) };
    calls.push(call);
    if (url.pathname === "/orders/v0/orders") {
      const r = over.orders?.(call.query, n("orders"));
      if (r) return r;
      return json({ payload: { Orders: orders.map((o) => ({ AmazonOrderId: o.id, PurchaseDate: o.purchase, LatestDeliveryDate: o.delivery, OrderStatus: "Shipped" })) } });
    }
    if (url.pathname === "/orders/2026-01-01/orders" && over.v2026) return over.v2026(call.query);
    let m = url.pathname.match(/^\/orders\/v0\/orders\/([^/]+)\/orderItems$/);
    if (m) return json({ payload: { OrderItems: [{ ASIN: `ASIN-${m[1]}`, SellerSKU: "S" }] } });
    m = url.pathname.match(/^\/solicitations\/v1\/orders\/([^/]+)\/solicitations\/productReviewAndSellerFeedback$/);
    if (m && call.method === "POST") return over.send?.(m[1], n(`send:${m[1]}`)) ?? new Response(null, { status: 201 });
    m = url.pathname.match(/^\/solicitations\/v1\/orders\/([^/]+)$/);
    if (m) return over.actions?.(m[1], n(`actions:${m[1]}`)) ?? json(OFFERED);
    throw new Error(`unexpected ${call.method} ${url.pathname}`);
  }) as unknown as typeof fetch;
  const sleep = vi.fn(async () => {});
  const sp = new SpApiClient({ clientId: "c", clientSecret: "s", refreshToken: "Atzr|SECRET", marketplaceId: "A1F83G8C2ARO7P", sellerId: null, endpoint: EP }, f, sleep);
  return { sp, calls, sleep, sends: () => calls.filter((c) => c.method === "POST"), sol: () => calls.filter((c) => c.path.startsWith("/solicitations")) };
}

let db: FakeDb;
const rows = () => db.tables.review_requests ?? [];
const row = (id: string) => rows().find((r) => r.order_id === id)!;

beforeEach(async () => {
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.review_requests = [];
  db.tables.review_request_state = [{ id: 1, enabled: true, run_started_at: null, run_finished_at: null, needs_reconnect: false, lease_until: null }];
});

describe("the switch", () => {
  it("off by default: nothing is called, not even Run now", async () => {
    db.tables.review_request_state = [];
    const a = spapi([{ id: "O1", purchase: daysAgo(10) }]);
    expect(await advanceReviewRequests({ sp: a.sp, now: NOW })).toEqual({ state: "off" });
    expect(await runReviewRequestsNow({ sp: a.sp, now: NOW })).toEqual({ state: "off" });
    expect(a.calls).toEqual([]);
    expect((await reviewOverview(NOW)).enabled).toBe(false);
  });
});

describe("a run", () => {
  it("eligible: lists shipped orders (no buyer data asked for), finds the action, requests the review, marks it sent", async () => {
    const a = spapi([{ id: "O1", purchase: daysAgo(12), delivery: daysAgo(9) }]);
    const r = await advanceReviewRequests({ sp: a.sp, now: NOW });
    expect(r).toMatchObject({ state: "finished", checked: 1, result: { sent: 1, orders: 1, added: 1 } });
    const list = a.calls[0];
    expect(list).toMatchObject({ path: "/orders/v0/orders", query: { MarketplaceIds: "A1F83G8C2ARO7P", OrderStatuses: "Shipped", CreatedAfter: daysAgo(35) } });
    expect(a.sol().map((c) => `${c.method} ${c.path}?${new URLSearchParams(c.query)}`)).toEqual([
      "GET /solicitations/v1/orders/O1?marketplaceIds=A1F83G8C2ARO7P",
      "POST /solicitations/v1/orders/O1/solicitations/productReviewAndSellerFeedback?marketplaceIds=A1F83G8C2ARO7P",
    ]);
    expect(row("O1")).toMatchObject({ status: "sent", sent_at: NOW.toISOString(), asin: "ASIN-O1", last_error: null, first_checked_at: NOW.toISOString() });
    expect(Object.keys(row("O1")).some((k) => /buyer|email|name|address/i.test(k))).toBe(false);
  });

  it("not yet eligible: no request, checked again on tomorrow's run", async () => {
    const a = spapi([{ id: "O2", purchase: daysAgo(3), delivery: daysAgo(1) }], { actions: () => json(NONE) });
    await advanceReviewRequests({ sp: a.sp, now: NOW });
    expect(row("O2").status).toBe("not_eligible");
    expect(a.sends()).toEqual([]);
    // Later the same day: nothing new (one run a UK day).
    expect((await advanceReviewRequests({ sp: a.sp, now: new Date(NOW.getTime() + 3_600_000) })).state).toBe("idle");
    // Tomorrow at 10:00 it's asked again.
    const tomorrow = new Date("2026-12-13T10:00:00Z");
    a.calls.length = 0;
    await advanceReviewRequests({ sp: a.sp, now: tomorrow });
    expect(a.sol().filter((c) => c.method === "GET")).toHaveLength(1);
  });

  it("expired: window closed 30 days after delivery, or Amazon says it's no longer available; never checked again", async () => {
    const a = spapi([
      { id: "OLD", purchase: daysAgo(34), delivery: daysAgo(31) },
      { id: "GONE", purchase: daysAgo(10), delivery: daysAgo(8) },
    ], {
      actions: (id) => (id === "OLD" ? json(NONE) : json({ errors: [{ code: "InvalidInput", message: "The solicitation is no longer available for this order" }] }, 400)),
    });
    await advanceReviewRequests({ sp: a.sp, now: NOW });
    expect(row("OLD").status).toBe("expired");
    expect(row("GONE")).toMatchObject({ status: "expired", last_error: expect.stringMatching(/no longer available/) });
    a.calls.length = 0;
    await advanceReviewRequests({ sp: a.sp, now: new Date("2026-12-13T10:00:00Z") });
    expect(a.sol()).toEqual([]);
  });

  it("an order already sent is never checked or sent again", async () => {
    db.tables.review_requests = [{ order_id: "O1", status: "sent", sent_at: daysAgo(2), purchase_date: daysAgo(12), last_checked_at: daysAgo(2) }];
    const a = spapi([{ id: "O1", purchase: daysAgo(12) }]);
    const r = await advanceReviewRequests({ sp: a.sp, now: NOW });
    expect(r.state).toBe("finished");
    expect(a.sol()).toEqual([]);
    expect(rows()).toHaveLength(1);
    expect(row("O1").sent_at).toBe(daysAgo(2));
  });

  it("pages through orders with NextToken", async () => {
    const a = spapi([], {
      orders: (q, n) => (n === 0
        ? json({ payload: { Orders: [{ AmazonOrderId: "P1", PurchaseDate: daysAgo(9) }], NextToken: "TOKEN-2" } })
        : json({ payload: { Orders: [{ AmazonOrderId: "P2", PurchaseDate: daysAgo(8) }] } })),
    });
    await advanceReviewRequests({ sp: a.sp, now: NOW });
    const lists = a.calls.filter((c) => c.path === "/orders/v0/orders");
    expect(lists).toHaveLength(2);
    expect(lists[1].query).toEqual({ MarketplaceIds: "A1F83G8C2ARO7P", NextToken: "TOKEN-2" });
    expect(rows().map((r) => r.order_id).sort()).toEqual(["P1", "P2"]);
  });

  it("keeps at least a second between Solicitations calls", async () => {
    const a = spapi([{ id: "A", purchase: daysAgo(12) }, { id: "B", purchase: daysAgo(11) }]);
    await advanceReviewRequests({ sp: a.sp, now: NOW });
    expect(a.sol()).toHaveLength(4);
    const waits = a.sleep.mock.calls.map((c) => Number((c as unknown[])[0]));
    expect(waits.filter((ms) => ms >= 900)).toHaveLength(3); // before each Solicitations call after the first
  });

  it("429: waits for Retry-After, then carries on", async () => {
    const a = spapi([{ id: "O1", purchase: daysAgo(12) }], { actions: (_id, n) => (n === 0 ? json({ errors: [{ code: "QuotaExceeded", message: "You exceeded your quota" }] }, 429, { "retry-after": "3" }) : json(OFFERED)) });
    await advanceReviewRequests({ sp: a.sp, now: NOW });
    expect(a.sleep).toHaveBeenCalledWith(3000);
    expect(row("O1").status).toBe("sent");
  });

  it("5xx: retried, then an error with Amazon's message, tried again on the next run", async () => {
    const a = spapi([{ id: "O1", purchase: daysAgo(12) }], { send: () => json({ errors: [{ code: "InternalFailure", message: "We encountered an internal error" }] }, 503) });
    await advanceReviewRequests({ sp: a.sp, now: NOW });
    expect(a.sends()).toHaveLength(4);
    expect(row("O1")).toMatchObject({ status: "error", last_error: expect.stringMatching(/503: We encountered an internal error/) });
    expect((await reviewOverview(NOW)).errors).toBe(1);
  });

  it("an expired token stops the job and shows needs reconnect; nothing more is called until Run now", async () => {
    const a = spapi([{ id: "O1", purchase: daysAgo(12) }], { token: () => json({ error: "invalid_grant", error_description: "The request has an invalid grant parameter" }, 400) });
    const r = await advanceReviewRequests({ sp: a.sp, now: NOW });
    expect(r.state).toBe("needs reconnect");
    const o = await reviewOverview(NOW);
    expect(o.needsReconnect).toBe(true);
    expect(JSON.stringify(o)).not.toContain("Atzr|SECRET");
    expect(await advanceReviewRequests({ sp: a.sp, now: new Date("2026-12-13T10:00:00Z") })).toEqual({ state: "needs reconnect" });
    expect(a.calls).toEqual([]);
  });

  it("a long run carries on over several ticks, then finishes with its counts", async () => {
    const a = spapi([{ id: "A", purchase: daysAgo(12) }, { id: "B", purchase: daysAgo(11) }, { id: "C", purchase: daysAgo(10) }]);
    let t = 0;
    const clock = () => (t += 30_000); // each check "takes" 30 s against a 40 s budget
    expect(await advanceReviewRequests({ sp: a.sp, now: NOW, clock })).toMatchObject({ state: "running" });
    const end = await advanceReviewRequests({ sp: a.sp, now: new Date(NOW.getTime() + 60_000) });
    expect(end).toMatchObject({ state: "finished", result: { sent: 3 } });
    expect(a.sends()).toHaveLength(3);
  });
});

describe("the daily schedule", () => {
  it("starts from 10:00 UK time, in winter and in summer", async () => {
    const a = spapi([]);
    expect((await advanceReviewRequests({ sp: a.sp, now: new Date("2026-12-12T09:59:00Z") })).state).toBe("idle"); // 09:59 GMT
    expect((await advanceReviewRequests({ sp: a.sp, now: new Date("2026-12-12T10:00:00Z") })).state).toBe("finished");
    db.tables.review_request_state = [{ id: 1, enabled: true, needs_reconnect: false }];
    expect((await advanceReviewRequests({ sp: a.sp, now: new Date("2027-07-01T08:59:00Z") })).state).toBe("idle"); // 09:59 BST
    expect((await advanceReviewRequests({ sp: a.sp, now: new Date("2027-07-01T09:00:00Z") })).state).toBe("finished"); // 10:00 BST
  });

  it("Run now runs at any time while on, and the switch saves", async () => {
    await setReviewsEnabled(true);
    const a = spapi([{ id: "O1", purchase: daysAgo(12) }]);
    const r = await runReviewRequestsNow({ sp: a.sp, now: new Date("2026-12-12T07:00:00Z") });
    expect(r.state).toBe("finished");
    expect((await reviewOverview(NOW)).lastRun.trigger).toBe("manual");
    await setReviewsEnabled(false);
    expect((await reviewOverview(NOW)).enabled).toBe(false);
  });
});

describe("the window", () => {
  it("closes 30 days after the latest delivery, else 37 after purchase", () => {
    expect(windowClosed({ purchase_date: daysAgo(33), latest_delivery_date: daysAgo(29) }, NOW)).toBe(false);
    expect(windowClosed({ purchase_date: daysAgo(33), latest_delivery_date: daysAgo(31) }, NOW)).toBe(true);
    expect(windowClosed({ purchase_date: daysAgo(36), latest_delivery_date: null }, NOW)).toBe(false);
    expect(windowClosed({ purchase_date: daysAgo(38), latest_delivery_date: null }, NOW)).toBe(true);
  });
});

describe("Step 7.6: Amazon's window and Orders v2026-01-01", () => {
  // From the searchOrders example (developer-docs.amazon/sp-api/reference/searchorders.md, read 13 Dec 2026), trimmed.
  const V2026 = (id: string, created: string, earliest: string, latest: string) => ({ orderId: id, createdTime: created, fulfillment: { fulfillmentStatus: "SHIPPED", fulfilledBy: "AMAZON", deliverByWindow: { earliestDateTime: earliest, latestDateTime: latest } }, orderItems: [{ orderItemId: "1", quantityOrdered: 1, product: { asin: "B0H9ZKYYHZ", sellerSku: "7P-8CUC-BXQ5" } }] });

  it("the window opens 5 days after the earliest delivery date: before that, no Solicitations call at all", async () => {
    expect(windowNotOpen({ earliest_delivery_date: daysAgo(4) }, NOW)).toBe(true);
    expect(windowNotOpen({ earliest_delivery_date: daysAgo(5) }, NOW)).toBe(false);
    expect(windowNotOpen({ earliest_delivery_date: null }, NOW)).toBe(false);
    db.tables.review_requests = [{ order_id: "203-1", asin: "B0A", purchase_date: daysAgo(6), earliest_delivery_date: daysAgo(3), latest_delivery_date: daysAgo(1), status: "pending" }];
    const { sp, sol } = spapi([]);
    await advanceReviewRequests({ sp, now: NOW, force: true });
    expect(sol()).toEqual([]);
    expect(row("203-1")).toMatchObject({ status: "pending", last_error: null });
  });

  it("getSolicitationActionsForOrder is asked before every request, inside the window", async () => {
    db.tables.review_requests = [{ order_id: "203-2", asin: "B0A", purchase_date: daysAgo(12), earliest_delivery_date: daysAgo(8), latest_delivery_date: daysAgo(6), status: "pending" }];
    const { sp, calls } = spapi([]);
    await advanceReviewRequests({ sp, now: NOW, force: true });
    const sol = calls.filter((c) => c.path.startsWith("/solicitations"));
    expect(sol.map((c) => c.method)).toEqual(["GET", "POST"]);
  });

  it("v2026 orders read as v0's shape: createdTime, the delivery window, the embedded ASINs", () => {
    expect(shippedOrderOfV2026(V2026("202-1", "2024-12-25T09:15:00Z", "2024-12-27T00:00:00Z", "2024-12-30T23:59:59Z"))).toEqual({
      orderId: "202-1", purchaseDate: "2024-12-25T09:15:00Z", earliestDeliveryDate: "2024-12-27T00:00:00Z", latestDeliveryDate: "2024-12-30T23:59:59Z", asins: ["B0H9ZKYYHZ"],
    });
  });

  it("side by side (the default): v0 is used, v2026 is read with SHIPPED and FULFILLMENT, and the difference is stored", async () => {
    const { sp, calls } = spapi([{ id: "203-A", purchase: daysAgo(10), delivery: daysAgo(6) }, { id: "203-B", purchase: daysAgo(9), delivery: daysAgo(5) }], {
      v2026: () => json({ orders: [V2026("203-A", daysAgo(10), daysAgo(8), daysAgo(6)), V2026("203-C", daysAgo(9), daysAgo(8), daysAgo(5))], pagination: {} }),
    });
    await advanceReviewRequests({ sp, now: NOW, force: true });
    const q = calls.find((c) => c.path === "/orders/2026-01-01/orders")!.query;
    expect(q).toMatchObject({ marketplaceIds: "A1F83G8C2ARO7P", fulfillmentStatuses: "SHIPPED", includedData: "FULFILLMENT", maxResultsPerPage: "100" });
    expect(rows().map((r) => r.order_id).sort()).toEqual(["203-A", "203-B"]);
    expect(row("203-A").asin).toBe("B0H9ZKYYHZ");
    expect(db.tables.orders_api_compare).toMatchObject([{ v0: 2, v2026: 2, only_v0: ["203-B"], only_v2026: ["203-C"], error: null }]);
  });

  it("v2026 mode uses only searchOrders; v0 mode never calls it", async () => {
    db.tables.review_request_state[0].orders_api = "v2026";
    const a = spapi([], { v2026: () => json({ orders: [V2026("203-Z", daysAgo(10), daysAgo(8), daysAgo(6))] }) });
    await advanceReviewRequests({ sp: a.sp, now: NOW, force: true });
    expect(a.calls.some((c) => c.path.startsWith("/orders/v0"))).toBe(false);
    expect(row("203-Z")).toMatchObject({ asin: "B0H9ZKYYHZ" });
    db.tables.review_request_state[0].orders_api = "v0";
    db.tables.review_request_state[0].lease_until = null;
    const b = spapi([], { v2026: () => { throw new Error("must not be called"); } });
    await advanceReviewRequests({ sp: b.sp, now: NOW, force: true });
    expect(b.calls.some((c) => c.path.startsWith("/orders/2026"))).toBe(false);
  });

  it("compareOrderLists: same instant in other formats isn't a difference", () => {
    const c = compareOrderLists([{ orderId: "1", purchaseDate: "2026-12-01T10:00:00Z", latestDeliveryDate: "2026-12-05T00:00:00.000Z" }], [{ orderId: "1", purchaseDate: "2026-12-01T10:00:00.000Z", latestDeliveryDate: "2026-12-06T00:00:00Z" }]);
    expect(c.mismatched).toEqual([{ orderId: "1", field: "latestDeliveryDate", v0: "2026-12-05T00:00:00.000Z", v2026: "2026-12-06T00:00:00Z" }]);
  });
});
