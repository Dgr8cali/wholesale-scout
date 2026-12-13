import "server-only";
/**
 * Automatic Request a Review through SP-API Solicitations. Policy: every order Amazon says is
 * eligible gets Amazon's own request, with no filtering of any kind (product, rating, return, refund,
 * messages), no text of ours and no incentive. Only what Amazon itself doesn't offer is skipped.
 *
 * The watchdog's one-minute tick calls advanceReviewRequests: from 10:00 UK time (summer time
 * included) a daily run starts, lists the last 35 days' shipped orders (getOrders, paged), adds the
 * new ones, then checks the orders not yet sent or expired a batch per tick, at least a second
 * between Solicitations calls: if Amazon offers productReviewAndSellerFeedback, it's requested.
 * An order marked sent is never checked or sent again. No buyer data is read or stored.
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import { getSpApi, isSpTokenRejected, SpApiError, type ShippedOrder, type SpApiClient } from "../spapi/client";
import { chunks, db, must } from "./db";
import { notifySystem } from "./notify";

export const REVIEW_ACTION = "productReviewAndSellerFeedback";
export const DAILY_AT_MINUTES = 10 * 60;
const DAY = 86_400_000;
const LOOKBACK_DAYS = 35;
/**
 * Amazon offers the request from 5 days after the earliest delivery date to 30 days after the latest
 * (Solicitations productReviewAndSellerFeedback). WS still asks getSolicitationActionsForOrder first, every time.
 * @amazon-rule solicitations.review-window
 */
const WINDOW_OPENS_AFTER_EARLIEST_DAYS = 5;
/** @amazon-rule solicitations.review-window */
const WINDOW_AFTER_DELIVERY_DAYS = 30;
/** With no delivery date, the window is taken to close this long after purchase (a week's delivery). */
const WINDOW_AFTER_PURCHASE_DAYS = 37;
const MAX_PAGES = 20;
const LEASE_MS = 5 * 60_000;
/** Each tick checks orders for at most this long; the next tick carries on. */
const TICK_BUDGET_MS = 40_000;

export type ReviewStatus = "pending" | "sent" | "not_eligible" | "expired" | "error";
interface Row { order_id: string; asin: string | null; purchase_date: string | null; earliest_delivery_date?: string | null; latest_delivery_date: string | null; first_checked_at: string | null; last_checked_at: string | null; sent_at: string | null; status: ReviewStatus; last_error: string | null }
/** Which Orders API lists the orders: v0 (removed 27 Mar 2027), both side by side (v0 used, v2026 compared), or v2026. */
export type OrdersApiMode = "v0" | "side_by_side" | "v2026";
interface State { orders_api?: OrdersApiMode | null; enabled: boolean; run_started_at: string | null; run_finished_at: string | null; run_trigger: string | null; last_result: RunResult | null; last_error: string | null; needs_reconnect: boolean; reconnect_reason: string | null; lease_until: string | null }
export type RunResult = Partial<Record<ReviewStatus, number>> & { orders?: number; added?: number };

interface Opts { sp?: SpApiClient | null; now?: Date; budgetMs?: number; clock?: () => number }

const iso = (d: Date) => d.toISOString();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

async function state(): Promise<State> {
  const r = must(await db().from("review_request_state").select("*").eq("id", 1).maybeSingle(), "review state") as State | null;
  return r ?? { enabled: false, run_started_at: null, run_finished_at: null, run_trigger: null, last_result: null, last_error: null, needs_reconnect: false, reconnect_reason: null, lease_until: null };
}
async function patchState(p: Partial<State>) {
  must(await db().from("review_request_state").upsert({ id: 1, ...p, updated_at: new Date().toISOString() }, { onConflict: "id" }), "review state");
}
/** One run at a time: a lease on the state row. */
async function claim(now: Date): Promise<boolean> {
  await patchState({}); // the row exists
  const d = db();
  const free = must(await d.from("review_request_state").select("lease_until").eq("id", 1).maybeSingle(), "lease") as { lease_until: string | null } | null;
  if (free?.lease_until && Date.parse(free.lease_until) > now.getTime()) return false;
  must(await d.from("review_request_state").update({ lease_until: iso(new Date(now.getTime() + LEASE_MS)) }).eq("id", 1), "lease");
  return true;
}
const release = () => patchState({ lease_until: null });

/** When Amazon's window for an order has closed: 30 days after its latest delivery date (else 37 after purchase). */
export function windowClosed(r: Pick<Row, "purchase_date" | "latest_delivery_date">, now: Date): boolean {
  const base = r.latest_delivery_date ? Date.parse(r.latest_delivery_date) + WINDOW_AFTER_DELIVERY_DAYS * DAY : r.purchase_date ? Date.parse(r.purchase_date) + WINDOW_AFTER_PURCHASE_DAYS * DAY : null;
  return base != null && now.getTime() > base;
}
/** Before 5 days after the earliest delivery date Amazon won't offer the request: not worth a call. */
export function windowNotOpen(r: Pick<Row, "earliest_delivery_date">, now: Date): boolean {
  return !!r.earliest_delivery_date && now.getTime() < Date.parse(r.earliest_delivery_date) + WINDOW_OPENS_AFTER_EARLIEST_DAYS * DAY;
}

/** Side by side: what the two Orders APIs listed, and where they differ (order IDs and dates). */
export interface OrdersCompare { v0: number; v2026: number; onlyV0: string[]; onlyV2026: string[]; mismatched: { orderId: string; field: string; v0: string | null; v2026: string | null }[] }
export function compareOrderLists(a: ShippedOrder[], b: ShippedOrder[]): OrdersCompare {
  const A = new Map(a.map((o) => [o.orderId, o])), B = new Map(b.map((o) => [o.orderId, o]));
  const same = (x: string | null | undefined, y: string | null | undefined) => (x == null || y == null ? x == y : Date.parse(x) === Date.parse(y));
  const mismatched: OrdersCompare["mismatched"] = [];
  for (const [id, o] of A) {
    const p = B.get(id);
    if (!p) continue;
    for (const f of ["purchaseDate", "earliestDeliveryDate", "latestDeliveryDate"] as const) if (!same(o[f], p[f])) mismatched.push({ orderId: id, field: f, v0: o[f] ?? null, v2026: p[f] ?? null });
  }
  return { v0: A.size, v2026: B.size, onlyV0: [...A.keys()].filter((k) => !B.has(k)), onlyV2026: [...B.keys()].filter((k) => !A.has(k)), mismatched };
}

/** Amazon's answer says the request can no longer be made. */
const saysGone = (e: unknown) => e instanceof SpApiError && e.status >= 400 && e.status < 500 && e.status !== 429 && /expired|no longer|not available|not eligible|outside/i.test(e.message);

/* ===================== settings and stats ===================== */

export interface ReviewOverview {
  enabled: boolean; configured: boolean;
  needsReconnect: boolean; reconnectReason: string | null;
  lastRun: { startedAt: string | null; finishedAt: string | null; trigger: string | null; result: RunResult | null; error: string | null; running: boolean };
  sentWeek: number; sentMonth: number; waiting: number; expired: number; errors: number; total: number;
  recentErrors: { orderId: string; error: string; at: string | null }[];
  /** Which Orders API lists the orders, and the side-by-side comparisons of the last runs (v0 is removed 27 Mar 2027). */
  ordersApi: OrdersApiMode;
  ordersCompare: { runAt: string; v0: number | null; v2026: number | null; onlyV0: number; onlyV2026: number; mismatched: number; error: string | null }[];
}

export async function reviewOverview(now = new Date()): Promise<ReviewOverview> {
  const s = await state();
  const rows = must(await db().from("review_requests").select("order_id, status, sent_at, last_error, last_checked_at"), "review requests") as Pick<Row, "order_id" | "status" | "sent_at" | "last_error" | "last_checked_at">[];
  const monthStart = `${ukDate(now).slice(0, 7)}-01`;
  const cmp = await db().from("orders_api_compare").select("run_at, v0, v2026, only_v0, only_v2026, mismatched, error").order("run_at", { ascending: false }).limit(10);
  const ordersCompare = ((cmp.error ? [] : cmp.data ?? []) as { run_at: string; v0: number | null; v2026: number | null; only_v0: string[] | null; only_v2026: string[] | null; mismatched: unknown[] | null; error: string | null }[])
    .map((r) => ({ runAt: r.run_at, v0: r.v0, v2026: r.v2026, onlyV0: r.only_v0?.length ?? 0, onlyV2026: r.only_v2026?.length ?? 0, mismatched: r.mismatched?.length ?? 0, error: r.error }));
  const sent = rows.filter((r) => r.status === "sent" && r.sent_at);
  const running = !!s.run_started_at && (!s.run_finished_at || s.run_finished_at < s.run_started_at);
  return {
    enabled: s.enabled, configured: !!getSpApi(), needsReconnect: s.needs_reconnect, reconnectReason: s.reconnect_reason,
    lastRun: { startedAt: s.run_started_at, finishedAt: running ? null : s.run_finished_at, trigger: s.run_trigger, result: s.last_result, error: s.last_error, running },
    sentWeek: sent.filter((r) => now.getTime() - Date.parse(r.sent_at!) < 7 * DAY).length,
    sentMonth: sent.filter((r) => ukDate(new Date(r.sent_at!)) >= monthStart).length,
    waiting: rows.filter((r) => r.status === "pending" || r.status === "not_eligible").length,
    expired: rows.filter((r) => r.status === "expired").length,
    errors: rows.filter((r) => r.status === "error").length,
    total: rows.length,
    ordersApi: s.orders_api ?? "side_by_side", ordersCompare,
    recentErrors: rows.filter((r) => r.status === "error").sort((a, b) => (b.last_checked_at ?? "").localeCompare(a.last_checked_at ?? "")).slice(0, 5).map((r) => ({ orderId: r.order_id, error: r.last_error ?? "", at: r.last_checked_at })),
  };
}

/** Switch the Orders API (after a week side by side with no differences, to v2026). */
export async function setOrdersApi(mode: OrdersApiMode): Promise<ReviewOverview> {
  if (!["v0", "side_by_side", "v2026"].includes(mode)) throw new Error("ordersApi: v0, side_by_side or v2026");
  await patchState({ orders_api: mode });
  return reviewOverview();
}

export async function setReviewsEnabled(on: boolean): Promise<ReviewOverview> {
  await patchState({ enabled: on });
  return reviewOverview();
}

/* ===================== the job ===================== */

export type TickState = "off" | "not configured" | "needs reconnect" | "busy" | "idle" | "running" | "finished";

/** List the shipped orders of the last 35 days and add the new ones. */
async function listOrders(page: (since: Date, token: string | null) => Promise<{ orders: ShippedOrder[]; nextToken: string | null }>, since: Date) {
  const found = new Map<string, ShippedOrder>();
  let token: string | null = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const r = await page(since, token);
    for (const o of r.orders) found.set(o.orderId, o);
    token = r.nextToken;
    if (!token) break;
  }
  return found;
}

async function addOrders(sp: SpApiClient, now: Date, mode: OrdersApiMode = "side_by_side"): Promise<{ orders: number; added: number }> {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY);
  const found = await listOrders((s, t) => (mode === "v2026" ? sp.shippedOrdersV2026(s, t) : sp.shippedOrders(s, t)), since);
  if (mode === "side_by_side") {
    // v0 stays the one used; v2026 is read and compared, and a failure there never stops the run.
    try {
      const other = await listOrders((s, t) => sp.shippedOrdersV2026(s, t), since);
      const cmp = compareOrderLists([...found.values()], [...other.values()]);
      await db().from("orders_api_compare").insert({ run_at: iso(now), v0: cmp.v0, v2026: cmp.v2026, only_v0: cmp.onlyV0.slice(0, 200), only_v2026: cmp.onlyV2026.slice(0, 200), mismatched: cmp.mismatched.slice(0, 200), error: null });
      // The ASINs v2026 embeds save a getOrderItems call each.
      for (const [id, o] of other) { const f = found.get(id); if (f && o.asins?.length) f.asins = o.asins; }
    } catch (e) {
      if (isSpTokenRejected(e)) throw e;
      await db().from("orders_api_compare").insert({ run_at: iso(now), v0: found.size, v2026: null, error: msg(e) });
    }
  }
  const d = db();
  const known = new Set<string>();
  for (const c of chunks([...found.keys()])) if (c.length) for (const r of must(await d.from("review_requests").select("order_id").in("order_id", c), "known orders") as { order_id: string }[]) known.add(r.order_id);
  const fresh = [...found].filter(([id]) => !known.has(id)).map(([id, o]) => ({ order_id: id, asin: o.asins?.[0] ?? null, purchase_date: o.purchaseDate, earliest_delivery_date: o.earliestDeliveryDate ?? null, latest_delivery_date: o.latestDeliveryDate, status: "pending" }));
  for (const c of chunks(fresh, 200)) if (c.length) must(await d.from("review_requests").insert(c), "add orders");
  // An order's delivery date can move: keep it current for the ones still being checked.
  for (const [id, o] of found) if (known.has(id) && o.latestDeliveryDate) await d.from("review_requests").update({ latest_delivery_date: o.latestDeliveryDate, ...(o.earliestDeliveryDate ? { earliest_delivery_date: o.earliestDeliveryDate } : {}) }).eq("order_id", id).in("status", ["pending", "not_eligible", "error"]);
  return { orders: found.size, added: fresh.length };
}

/** Check one order with Amazon and request the review when it's offered. Returns the row's new values. */
async function checkOrder(sp: SpApiClient, r: Row, now: Date, mode: OrdersApiMode = "side_by_side"): Promise<Partial<Row>> {
  const patch: Partial<Row> = { last_checked_at: iso(now), first_checked_at: r.first_checked_at ?? iso(now) };
  // Amazon's window hasn't opened (5 days after the earliest delivery date): no call; tried again tomorrow.
  if (windowNotOpen(r, now)) return { ...patch, status: "pending", last_error: null };
  if (!r.asin) {
    try { patch.asin = (await (mode === "v2026" ? sp.orderAsinsV2026(r.order_id) : sp.orderAsins(r.order_id)))[0] ?? null; } catch (e) { if (isSpTokenRejected(e)) throw e; }
  }
  let actions: string[];
  try {
    actions = await sp.solicitationActions(r.order_id);
  } catch (e) {
    if (isSpTokenRejected(e)) throw e;
    if (saysGone(e)) return { ...patch, status: "expired", last_error: msg(e) };
    return { ...patch, status: "error", last_error: msg(e) };
  }
  if (!actions.includes(REVIEW_ACTION)) return { ...patch, status: windowClosed(r, now) ? "expired" : "not_eligible", last_error: null };
  try {
    await sp.requestReview(r.order_id);
    return { ...patch, status: "sent", sent_at: iso(now), last_error: null };
  } catch (e) {
    if (isSpTokenRejected(e)) throw e;
    if (saysGone(e)) return { ...patch, status: "expired", last_error: msg(e) };
    return { ...patch, status: "error", last_error: msg(e) };
  }
}

/**
 * One tick: start the day's run when due (10:00 UK, once a UK day; `force` starts one now), then
 * check orders until the budget runs out. Nothing is called while the switch is off.
 */
export async function advanceReviewRequests(opts: Opts & { force?: boolean; trigger?: string } = {}): Promise<{ state: TickState; checked?: number; result?: RunResult; error?: string }> {
  const now = opts.now ?? new Date();
  const clock = opts.clock ?? Date.now;
  const s = await state();
  if (!s.enabled) return { state: "off" };
  if (s.needs_reconnect && !opts.force) return { state: "needs reconnect" };
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp) return { state: "not configured" };
  if (!(await claim(now))) return { state: "busy" };
  const d = db();
  try {
    let runStarted = s.run_started_at;
    const inRun = !!runStarted && (!s.run_finished_at || s.run_finished_at < runStarted);
    if (!inRun || opts.force) {
      const due = opts.force || (ukMinutes(now) >= DAILY_AT_MINUTES && (!runStarted || ukDate(new Date(runStarted)) !== ukDate(now)));
      if (!due) return { state: "idle" };
      runStarted = iso(now);
      await patchState({ run_started_at: runStarted, run_finished_at: null, run_trigger: opts.trigger ?? "daily", last_result: null, last_error: null, needs_reconnect: false, reconnect_reason: null });
      const added = await addOrders(sp, now, s.orders_api ?? "side_by_side");
      await patchState({ last_result: { orders: added.orders, added: added.added } });
    }

    const todo = must(await d.from("review_requests").select("*").in("status", ["pending", "not_eligible", "error"]).order("purchase_date").limit(500), "orders to check") as Row[];
    const left = todo.filter((r) => !r.last_checked_at || r.last_checked_at < runStarted!);
    const t0 = clock(), budget = opts.budgetMs ?? TICK_BUDGET_MS;
    let checked = 0, stop = false;
    for (const r of left) {
      if (clock() - t0 > budget) break;
      const patch = await checkOrder(sp, r, now, s.orders_api ?? "side_by_side");
      // Never overwrite an order already marked sent.
      must(await d.from("review_requests").update({ ...patch, updated_at: iso(new Date()) }).eq("order_id", r.order_id).neq("status", "sent"), "save order");
      checked++;
      if (patch.status === "error" && /\b429\b/.test(patch.last_error ?? "")) { stop = true; break; } // rate-limited: carry on next tick
    }
    if (!stop && checked === left.length) {
      const result = await runCounts(runStarted!);
      const prior = (await state()).last_result ?? {};
      await patchState({ run_finished_at: iso(now), last_result: { ...prior, ...result } });
      return { state: "finished", checked, result: { ...prior, ...result } };
    }
    return { state: "running", checked };
  } catch (e) {
    if (isSpTokenRejected(e)) {
      await patchState({ needs_reconnect: true, reconnect_reason: msg(e), last_error: `Amazon rejected the SP-API token: ${msg(e)}`, run_finished_at: iso(now) });
      await notifySystem("sp-token", "Amazon Seller Central connection rejected", `Amazon rejected the SP-API token while sending review requests (${msg(e).slice(0, 200)}). Requests stop until it's authorised again.`, "/settings?tab=reviews");
      return { state: "needs reconnect", error: msg(e) };
    }
    await patchState({ last_error: msg(e) });
    return { state: "running", error: msg(e) };
  } finally {
    await release();
  }
}

/** What a run did: the orders it checked, by their status now. */
async function runCounts(since: string): Promise<RunResult> {
  const rows = must(await db().from("review_requests").select("status, last_checked_at").gte("last_checked_at", since), "run counts") as { status: ReviewStatus }[];
  const out: RunResult = {};
  for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
  return out;
}

/** Run now (Settings): only while the switch is on; a token marked rejected is tried again. */
export async function runReviewRequestsNow(opts: Opts = {}) {
  const s = await state();
  if (!s.enabled) return { state: "off" as const };
  return advanceReviewRequests({ ...opts, force: true, trigger: "manual" });
}
