import "server-only";
/**
 * Profit per order: the SP-API Finances pull (read-only) and the page's data.
 *
 * The pull reads listFinancialEvents a day at a time (UTC days) by posted date and replaces what's stored for
 * each window, so reading a window again never doubles it. A pass (the backfill of the last 180 days,
 * the daily re-read of the last 14, or Refresh now) moves its cursor one window at a time: a tick that
 * stops (time, a 429 past the client's retries, a restart) carries on from the same window next tick.
 * At the end of a pass the settlements (listFinancialEventGroups) are read too. The watchdog calls
 * advanceProfit every minute; the daily pass starts from 06:50 UK, after the 06:30 Ads pull.
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import { preferApi } from "../ads/source";
import { campaignShares, splitByType, spreadRows, type AdType, type ShareBasis, type TypeSplit } from "../ads/adType";
import { computeProfit, DEFAULT_VAT, rangeTotals, type AdDay, type EventIn, type LineIn, type ProfitResult, type VatSettings } from "../profit/calc";
import { parseEventGroups, parseFinancialEvents, type AccountEvent, type OrderLine } from "../profit/finances";
import { getSpApi, isSpTokenRejected, type SpApiClient } from "../spapi/client";
import { chunks, db, must, selectAll } from "./db";
import { DEFAULT_PRESET, presetRange, type DateRange } from "../dateRange";
import { profitByAsin } from "../profit/byAsin";
import { notifySystem } from "./notify";

const DAY = 86_400_000;
export const BACKFILL_DAYS = 180;
export const REREAD_DAYS = 14;
/**
 * A day a window: v0's service fees (subscription, storage, inbound, disposal, coupon fees) and debt
 * recoveries carry no date, so they're dated to the middle of the day they were asked for.
 */
export const WINDOW_DAYS = 1;
/** Midnight UTC at or before a time. */
const dayStart = (t: number) => new Date(Math.floor(t / DAY) * DAY);
/** The daily re-read starts from 06:50 UK, after the 06:30 Ads pull. */
export const DAILY_AT = 6 * 60 + 50;
const LEASE_MS = 10 * 60_000;
const TICK_BUDGET_MS = 40_000;
/** Amazon wants PostedBefore at least 2 minutes in the past. */
const LAG_MS = 5 * 60_000;
const iso = (d: Date) => d.toISOString();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

export interface SyncState {
  cursor: string | null; pass: string | null; backfill_from: string | null; backfilled_at: string | null; last_daily_on: string | null;
  last_pass_finished_at: string | null; last_error: string | null; needs_reconnect: boolean; reconnect_reason: string | null; lease_until: string | null;
}
const EMPTY: SyncState = { cursor: null, pass: null, backfill_from: null, backfilled_at: null, last_daily_on: null, last_pass_finished_at: null, last_error: null, needs_reconnect: false, reconnect_reason: null, lease_until: null };

async function state(): Promise<SyncState> {
  return ((must(await db().from("fin_sync").select("*").eq("id", 1).maybeSingle(), "profit sync") as SyncState | null) ?? EMPTY);
}
async function patch(p: Partial<SyncState>) {
  must(await db().from("fin_sync").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "profit sync");
}

/* ===================== storing ===================== */

const lineRow = (l: OrderLine) => ({
  kind: l.kind, order_id: l.orderId, posted_at: l.postedAt, marketplace: l.marketplace, sku: l.sku, order_item_id: l.orderItemId, quantity: l.quantity,
  principal: l.principal, shipping: l.shipping, giftwrap: l.giftwrap, tax: l.tax, tax_withheld: l.taxWithheld, promotions: l.promotions, referral: l.referral,
  fba_fee: l.fbaFee, refund_admin: l.refundAdmin, other_fees: l.otherFees, fees: l.fees, net: l.net, currency: l.currency,
});
const eventRow = (e: AccountEvent) => ({ posted_at: e.postedAt, kind: e.kind, description: e.description.slice(0, 300), amount: e.amount, sku: e.sku, asin: e.asin, order_id: e.orderId, quantity: e.quantity, currency: e.currency });

/** Read one window (every page) and replace what's stored for it. */
export async function pullWindow(sp: SpApiClient, from: Date, to: Date): Promise<{ lines: number; events: number; pages: number }> {
  const lines: OrderLine[] = [], events: AccountEvent[] = [];
  let token: string | null = null, pages = 0;
  do {
    const r = await sp.financialEvents(from, to, token);
    const p = parseFinancialEvents(r.events, iso(new Date(Math.min(from.getTime() + DAY / 2, to.getTime() - 1000))));
    lines.push(...p.lines); events.push(...p.events);
    token = r.nextToken;
    pages++;
  } while (token);
  const d = db();
  must(await d.from("fin_order_lines").delete().gte("posted_at", iso(from)).lt("posted_at", iso(to)), "replace order lines");
  must(await d.from("fin_account_events").delete().gte("posted_at", iso(from)).lt("posted_at", iso(to)), "replace account events");
  for (const c of chunks(lines.map(lineRow), 200)) if (c.length) must(await d.from("fin_order_lines").insert(c), "save order lines");
  for (const c of chunks(events.map(eventRow), 200)) if (c.length) must(await d.from("fin_account_events").insert(c), "save account events");
  return { lines: lines.length, events: events.length, pages };
}

/** Settlements started since a date (every page), upserted by group. */
export async function pullPayouts(sp: SpApiClient, since: Date): Promise<number> {
  const all = [];
  let token: string | null = null;
  do {
    const r = await sp.financialEventGroups(since, token);
    all.push(...parseEventGroups(r.groups));
    token = r.nextToken;
  } while (token);
  const rows = all.map((p) => ({ group_id: p.groupId, beginning_balance: p.beginning, status: p.status, transfer_status: p.transferStatus, period_start: p.start, period_end: p.end, transfer_date: p.transferDate, amount: p.amount, currency: p.currency, updated_at: iso(new Date()) }));
  for (const c of chunks(rows, 200)) if (c.length) must(await db().from("fin_payouts").upsert(c, { onConflict: "group_id" }), "save payouts");
  return rows.length;
}

/* ===================== the tick ===================== */

interface Opts { now?: Date; sp?: SpApiClient | null; clock?: () => number; budgetMs?: number; force?: boolean }
export type TickState = "not configured" | "needs reconnect" | "busy" | "idle" | "running" | "finished" | "error";

export async function advanceProfit(opts: Opts = {}): Promise<{ state: TickState; windows?: number; error?: string }> {
  const now = opts.now ?? new Date();
  const clock = opts.clock ?? Date.now;
  const s0 = await state().catch(() => null);
  if (!s0) return { state: "not configured" }; // before the migration
  if (s0.needs_reconnect && !opts.force) return { state: "needs reconnect" };
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp) return { state: "not configured" };
  if (s0.lease_until && Date.parse(s0.lease_until) > now.getTime()) return { state: "busy" };
  await patch({ lease_until: iso(new Date(now.getTime() + LEASE_MS)) });
  try {
    let s = s0;
    const end = new Date(now.getTime() - LAG_MS);
    if (!s.cursor) {
      if (!s.backfilled_at) {
        const from = iso(dayStart(now.getTime() - BACKFILL_DAYS * DAY));
        await patch({ cursor: from, pass: "backfill", backfill_from: from, last_error: null });
      } else if (ukMinutes(now) >= DAILY_AT && s.last_daily_on !== ukDate(now)) {
        await patch({ cursor: iso(dayStart(now.getTime() - REREAD_DAYS * DAY)), pass: "daily", last_error: null });
      } else return { state: "idle" };
      s = await state();
    }
    const t0 = clock(), budget = opts.budgetMs ?? TICK_BUDGET_MS;
    let cursor = new Date(s.cursor!), windows = 0;
    while (cursor < end && clock() - t0 < budget) {
      const to = new Date(Math.min(cursor.getTime() + WINDOW_DAYS * DAY, end.getTime()));
      await pullWindow(sp, cursor, to);
      cursor = to;
      windows++;
      await patch({ cursor: iso(cursor) });
    }
    if (cursor < end) return { state: "running", windows };
    // The pass is done: the settlements, then idle until the next one.
    const since = s.pass === "backfill" && s.backfill_from ? new Date(s.backfill_from) : new Date(now.getTime() - 60 * DAY);
    await pullPayouts(sp, since);
    await patch({
      cursor: null, pass: null, last_pass_finished_at: iso(now), last_error: null, needs_reconnect: false, reconnect_reason: null,
      ...(s.pass === "backfill" ? { backfilled_at: iso(now), last_daily_on: ukDate(now) } : {}),
      ...(s.pass === "daily" ? { last_daily_on: ukDate(now) } : {}),
    });
    return { state: "finished", windows };
  } catch (e) {
    if (isSpTokenRejected(e)) {
      await patch({ needs_reconnect: true, reconnect_reason: msg(e), last_error: `Amazon rejected the SP-API token: ${msg(e)}` });
      await notifySystem("sp-token", "Amazon Seller Central connection rejected", `Amazon rejected the SP-API token while reading Finances (${msg(e).slice(0, 200)}). Profit, review requests and the other Seller Central pulls stop until it's authorised again.`, "/ads/profit");
      return { state: "needs reconnect", error: msg(e) };
    }
    await patch({ last_error: msg(e) });
    await notifySystem("profit-pull", "Profit pull failed", `Reading SP-API Finances failed: ${msg(e).slice(0, 300)}. It tries again on the next tick.`, "/ads/profit");
    return { state: "error", error: msg(e) };
  } finally {
    await patch({ lease_until: null });
  }
}

/** Refresh now: re-read the last 14 days (or carry on the backfill), a rejected token tried again. */
export async function refreshProfitNow(opts: Opts = {}) {
  const s = await state();
  if (!s.cursor && s.backfilled_at) await patch({ cursor: iso(dayStart((opts.now ?? new Date()).getTime() - REREAD_DAYS * DAY)), pass: "manual" });
  return advanceProfit({ ...opts, force: true });
}

/* ===================== settings ===================== */

export async function profitSettings(): Promise<VatSettings> {
  const r = (await db().from("profit_settings").select("vat_registered, vat_from, fees_include_vat").eq("id", 1).maybeSingle()).data as { vat_registered: boolean; vat_from: string; fees_include_vat: boolean } | null;
  return r ? { vatRegistered: r.vat_registered, vatFrom: String(r.vat_from).slice(0, 10), feesIncludeVat: r.fees_include_vat } : DEFAULT_VAT;
}

export async function saveProfitSettings(input: Partial<VatSettings>): Promise<VatSettings> {
  const row: Record<string, unknown> = { id: 1, updated_at: iso(new Date()) };
  if (input.vatRegistered !== undefined) row.vat_registered = input.vatRegistered === true;
  if (input.feesIncludeVat !== undefined) row.fees_include_vat = input.feesIncludeVat === true;
  if (input.vatFrom !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.vatFrom)) || Number.isNaN(Date.parse(String(input.vatFrom)))) throw new Error("The VAT date must be a date (YYYY-MM-DD)");
    row.vat_from = input.vatFrom;
  }
  must(await db().from("profit_settings").upsert(row, { onConflict: "id" }), "save VAT setting");
  return profitSettings();
}

/* ===================== the page ===================== */

type LineRow = { kind: "sale" | "refund"; order_id: string; posted_at: string; marketplace: string | null; sku: string | null; quantity: number; principal: number; shipping: number; giftwrap: number; tax: number; tax_withheld: number; promotions: number; referral: number; fba_fee: number; refund_admin: number; other_fees: number; net: number; currency: string | null };
type EventRow = { posted_at: string; kind: EventIn["kind"]; description: string; amount: number; sku: string | null; asin: string | null; currency: string | null };
const n = (v: unknown) => Number(v ?? 0) || 0;

/** SKU → ASIN, from the inventory sync, stock items and the advertised products. */
export async function skuAsins(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const read = async (table: string) => {
    const r = await db().from(table).select("sku, asin");
    for (const x of ((r.error ? [] : r.data ?? []) as { sku: string | null; asin: string | null }[])) if (x.sku && x.asin && !out.has(x.sku)) out.set(x.sku, x.asin);
  };
  await read("amazon_inventory"); await read("stock_items"); await read("ads_product_ads");
  return out;
}

/** Landed cost a unit per ASIN: the Ads product's, else the stock item's unit + packaging cost; null when neither is set. */
export async function landedCosts(): Promise<{ landed: Map<string, number | null>; titles: Map<string, string | null> }> {
  const landed = new Map<string, number | null>(), titles = new Map<string, string | null>();
  const prods = await db().from("ads_products").select("asin, title, landed_cost");
  for (const p of ((prods.data ?? []) as { asin: string; title: string | null; landed_cost: number | null }[])) { landed.set(p.asin, p.landed_cost == null ? null : Number(p.landed_cost)); titles.set(p.asin, p.title); }
  const items = await db().from("stock_items").select("asin, name, unit_cost, packaging_cost");
  for (const i of ((items.error ? [] : items.data ?? []) as { asin: string | null; name: string | null; unit_cost: number | null; packaging_cost: number | null }[])) {
    if (!i.asin) continue;
    if (landed.get(i.asin) == null && i.unit_cost != null) landed.set(i.asin, Number(i.unit_cost) + Number(i.packaging_cost ?? 0));
    if (!titles.get(i.asin)) titles.set(i.asin, i.name);
  }
  return { landed, titles };
}

/** Everything the Profit page needs, worked out from what's stored. */
export async function profitResult(now: Date = new Date()): Promise<{ result: ProfitResult; vat: VatSettings; titles: Map<string, string | null>; currencies: string[]; adTypes: AdTypesByProduct }> {
  const since = iso(new Date(now.getTime() - (BACKFILL_DAYS + 31) * DAY));
  const [lines, events, payouts, vat, map, costs] = await Promise.all([
    selectAll<LineRow>("fin_order_lines", "kind, order_id, posted_at, marketplace, sku, quantity, principal, shipping, giftwrap, tax, tax_withheld, promotions, referral, fba_fee, refund_admin, other_fees, net, currency", ["posted_at", "id"], (q) => q.gte("posted_at", since)),
    selectAll<EventRow>("fin_account_events", "posted_at, kind, description, amount, sku, asin, currency", ["posted_at", "id"], (q) => q.gte("posted_at", since)),
    selectAll<{ group_id: string; transfer_date: string | null; amount: number | null; period_start: string | null; period_end: string | null; beginning_balance: number | null; transfer_status: string | null }>("fin_payouts", "group_id, transfer_date, amount, period_start, period_end, beginning_balance, transfer_status", ["group_id"]),
    profitSettings(), skuAsins(), landedCosts(),
  ]);
  // SP, SB and SD spend all count; an SB campaign showing several products is split between them (see campaignShares).
  const camps = (await db().from("ads_campaigns").select("id, name, asin, asins, ad_type")).data as { id: string; name: string; asin: string | null; asins: string[] | null; ad_type: string | null }[] | null ?? [];
  const purchased = await selectAll<{ campaign: string; asin: string; sales: number }>("ads_sb_purchased", "campaign, asin, sales", ["campaign", "asin", "date_from", "date_to"]).catch(() => []);
  const shares = campaignShares(camps, purchased.map((p) => ({ ...p, sales: n(p.sales) })));
  const firstDay = lines.length || events.length ? [...lines.map((l) => l.posted_at), ...events.map((e) => e.posted_at)].sort()[0].slice(0, 10) : ukDate(now);
  const daily = preferApi(await selectAll<{ campaign: string; date: string; cost: number; sales: number; source: string | null }>("ads_campaign_daily", "campaign, date, cost, sales, source", ["campaign", "date"], (q) => q.gte("date", firstDay)));
  const spread = spreadRows(daily.map((r) => ({ campaign: r.campaign, date: String(r.date).slice(0, 10), cost: n(r.cost), sales: n(r.sales) })), shares);
  const ads: AdDay[] = spread.map((r) => ({ asin: r.asin, date: r.date, cost: r.cost }));
  const adTypes = adTypesByProduct(spread, camps, ukDate(now));
  const asinOf = (sku: string | null, asin?: string | null) => asin ?? (sku ? map.get(sku) ?? null : null);
  const result = computeProfit({
    lines: lines.map((l): LineIn => ({
      kind: l.kind, orderId: l.order_id, postedAt: l.posted_at, marketplace: l.marketplace, sku: l.sku, asin: asinOf(l.sku), quantity: n(l.quantity),
      principal: n(l.principal), shipping: n(l.shipping), giftwrap: n(l.giftwrap), tax: n(l.tax), taxWithheld: n(l.tax_withheld), promotions: n(l.promotions),
      referral: n(l.referral), fbaFee: n(l.fba_fee), refundAdmin: n(l.refund_admin), otherFees: n(l.other_fees), net: n(l.net),
    })),
    events: events.map((e): EventIn => ({ postedAt: e.posted_at, kind: e.kind, description: e.description, amount: n(e.amount), sku: e.sku, asin: asinOf(e.sku, e.asin) })),
    ads, landed: costs.landed, vat,
    payouts: payouts.map((p) => ({ groupId: p.group_id, transferDate: p.transfer_date, amount: p.amount == null ? null : n(p.amount), start: p.period_start, end: p.period_end, beginning: p.beginning_balance == null ? null : n(p.beginning_balance), transferStatus: p.transfer_status })),
    dataFrom: (await state()).backfill_from, now,
  });
  const currencies = [...new Set([...lines.map((l) => l.currency), ...events.map((e) => e.currency)].filter((c): c is string => !!c))];
  return { result, vat, titles: costs.titles, currencies, adTypes };
}

export type AdTypesByProduct = Record<string, { byType: Record<AdType, TypeSplit>; shared: { name: string; share: number; basis: ShareBasis }[] }>;

/** Per product, the last 30 days' ad spend, sales and ACoS by SP, SB and SD, and which campaigns were split and how. */
function adTypesByProduct(spread: { campaign: string; date: string; cost: number; sales: number; asin: string | null; share: number; basis: ShareBasis | null }[], camps: { id: string; name: string; ad_type: string | null }[], today: string): AdTypesByProduct {
  const from = new Date(Date.parse(`${today}T12:00:00Z`) - 29 * DAY).toISOString().slice(0, 10);
  const typeOf = new Map(camps.map((c) => [c.id, (c.ad_type ?? "SP") as AdType]));
  const name = new Map(camps.map((c) => [c.id, c.name]));
  const out: AdTypesByProduct = {};
  const recent = spread.filter((r) => r.asin && r.date >= from && r.date <= today);
  for (const asin of new Set(recent.map((r) => r.asin!))) {
    const mine = recent.filter((r) => r.asin === asin);
    const shared = new Map<string, { name: string; share: number; basis: ShareBasis }>();
    for (const r of mine) if (r.basis && r.basis !== "single") shared.set(r.campaign, { name: name.get(r.campaign) ?? r.campaign, share: r.share, basis: r.basis });
    out[asin] = { byType: splitByType(mine, typeOf), shared: [...shared.values()] };
  }
  return out;
}

const addDays = (date: string, k: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };

/** The Profit page; `range` (default the last 30 days, the same picker as All products and the product page) sets the "picked" tile and per-product table. */
export async function profitPage(now: Date = new Date(), range?: DateRange) {
  const { result, vat, titles, currencies, adTypes } = await profitResult(now);
  const today = ukDate(now);
  const picked = range ?? presetRange(DEFAULT_PRESET, today);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const products = [...profitByAsin(result, picked.from, picked.to)].map(([asin, p]) => ({
    asin, title: titles.get(asin) ?? null, units: p.units, sales: r2(p.sales), fees: r2(p.fees), refunds: r2(p.refunds), adSpend: r2(p.adSpend), landed: r2(p.landed),
    profit: r2(p.profit), missingCostUnits: p.landedMissingUnits,
  })).sort((a, b) => b.profit - a.profit);
  const monthStart = `${today.slice(0, 7)}-01`;
  const lastMonthEnd = addDays(monthStart, -1);
  const lastMonthStart = `${lastMonthEnd.slice(0, 7)}-01`;
  const s = await state();
  return {
    tiles: {
      thisMonth: rangeTotals(result, monthStart, today),
      lastMonth: rangeTotals(result, lastMonthStart, lastMonthEnd),
      last30: rangeTotals(result, addDays(today, -29), today),
    },
    picked: { range: picked, totals: rangeTotals(result, picked.from, picked.to), products },
    weeks: result.weeks, orders: result.orders, lossDays: result.lossDays, account: result.account,
    weekly: result.weekly, monthly: result.monthly, settlements: result.settlements, missingLanded: result.missingLanded, range: result.range,
    titles: Object.fromEntries(titles), vat, currencies, adTypes,
    unparsed: result.account.filter((a) => a.kind === "unparsed").map((a) => a.description),
    sync: { configured: !!getSpApi(), ...s, lease_until: undefined },
  };
}

/* ===================== CSV ===================== */

const cell = (v: unknown) => {
  if (v == null) return "";
  const t = typeof v === "number" ? String(Math.round(v * 10000) / 10000) : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";

export async function profitCsv(table: "orders" | "weekly", now: Date = new Date()): Promise<string> {
  const { result } = await profitResult(now);
  if (table === "orders") {
    return csv(["Date", "Order ID", "Type", "Channel", "SKU", "ASIN", "Units", "Sales", "Promotions", "Amazon fees", "Ad cost", "Landed cost", "Profit"],
      result.orders.map((o) => [o.date, o.orderId, o.kind, o.channel === "amazon" ? "Amazon.co.uk" : o.marketplace ?? "Other", o.sku, o.asin, o.units, o.sales, o.promotions, o.fees, o.adCost, o.landed ?? "missing", o.profit ?? "landed cost missing"]));
  }
  return csv(["Week (Monday)", "Product", "SKU", "Channel", "Units", "Sales", "Promotions", "Amazon fees", "Refunds", "Reimbursements", "Ad spend", "Landed cost", "Units missing landed cost", "Profit", "Margin %", "Profit per unit", "TACoS %", "Break-even ACoS %"],
    result.weeks.map((w) => [w.week, w.asin ?? w.product, w.sku, w.channel === "amazon" ? "Amazon.co.uk" : "Other", w.units, w.sales, w.promotions, w.fees, w.refunds, w.reimbursements, w.adSpend, w.landed, w.landedMissingUnits, w.profit,
      w.margin == null ? null : w.margin * 100, w.profitPerUnit, w.tacos == null ? null : w.tacos * 100, w.breakEvenAcos == null ? null : w.breakEvenAcos * 100]));
}
