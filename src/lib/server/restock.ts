import "server-only";
/**
 * The restock plan (Stock → Restock and purchases → Plan; Today; the daily "Restock" email; MCP
 * get_restock_plan): per active SKU, demand without the days FBA was sold out, when to send stock
 * from home to FBA and when to reorder. Reads WS's own tables only (stock, Amazon's orders and
 * inventory as synced, the inventory ledger, Profit's fees): it never calls Amazon and never
 * creates a shipment. Its only writes are WS's own: a stock movement (Mark sent to FBA), a stock
 * item (to buy an Amazon-only SKU), lead times, and its own state for the email.
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import { profitByAsin } from "../profit/byAsin";
import {
  addDays, byUrgency, daysBetween, demandRate, fbaOutDays, NOW_STATUSES, pastDays, planSku, STATUS_LABEL, storageRate,
  type LeadTimes, type Plan, type Rate, type RestockStatus, type SaleDay, type Source,
} from "../stock/restock";
import { db, must, selectAll } from "./db";
import { appUrl, escapeHtml } from "./email";
import { notify } from "./notify";
import { profitResult } from "./profit";
import { stockLevels, stockSettings, type StockSettings } from "./stock";

const HISTORY_DAYS = 90;
/** The daily email runs from this time (UK), after the nightly orders and inventory sync. */
export const RESTOCK_AT = 8 * 60;

export interface RestockSupplier { id: string; name: string; wholesale: boolean; leadDays: number | null; transitDays: number | null; fbaTransitDays: number | null; fbaCheckinDays: number | null; casePack: number | null; moq: number | null }

export interface RestockRow {
  /** The stock item's id, or `asin:<ASIN>` for an Amazon SKU with no stock item yet. */
  key: string;
  itemId: string | null;
  sku: string; name: string; asin: string | null;
  supplier: RestockSupplier | null;
  unitCost: number | null;
  profitPerUnit: number | null;
  rate: Rate;
  stock: { fbaSellable: number; fbaReserved: number; fbaInbound: number; home: number; tiktokFbt: number };
  pendingToFba: number; onOrder: number;
  lead: LeadTimes;
  casePack: number | null; moq: number | null;
  /** Case pack and MOQ: the item's, else the supplier's. */
  packFrom: { casePack: Source | null; moq: Source | null };
  plan: Plan;
  /** Several items share this ASIN: Amazon's stock and sales are on the first. */
  sharedAsin: boolean;
}

export interface RestockPlan {
  generatedAt: string; today: string;
  rows: RestockRow[];
  counts: Record<RestockStatus, number>;
  settings: StockSettings;
  storage: ReturnType<typeof storageRate>;
  suppliers: RestockSupplier[];
  /** Where the sold-out days come from, and up to when. */
  ledgerTo: string | null;
}

type Inv = { sku: string; asin: string | null; fulfillable: number | null; reserved: number | null; inbound: number | null };
type SupplierRow = { id: string; name: string; kind: string | null; source_type: string | null; delivery_days: number | null; transit_days?: number | null; fba_transit_days?: number | null; fba_checkin_days?: number | null; case_pack?: number | null; moq?: number | null };
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Profit a unit per ASIN over the last 30 days (Profit's settlements); empty when there's nothing to read. */
async function profitPerUnit(now: Date): Promise<Map<string, number>> {
  try {
    const today = ukDate(now);
    const m = profitByAsin((await profitResult(now)).result, addDays(today, -30), addDays(today, -1));
    return new Map([...m].filter(([, p]) => p.units > 0).map(([asin, p]) => [asin, Math.round((p.profit / p.units) * 100) / 100]));
  } catch {
    return new Map();
  }
}

export async function restockPlan(now = new Date()): Promise<RestockPlan> {
  const today = ukDate(now);
  const since = addDays(today, -HISTORY_DAYS - 1);
  const d = db();
  const [levels, settings, inv, sales, ownSales, ledger, orders, sent, suppliersRes, fees, ppu] = await Promise.all([
    stockLevels(),
    stockSettings(),
    selectAll<Inv>("amazon_inventory", "sku, asin, fulfillable, reserved, inbound", ["sku"]).catch(() => [] as Inv[]),
    selectAll<{ asin: string; day: string; channel: string; units: number }>("amazon_sales", "asin, day, channel, units", ["asin", "day", "channel"], (q) => q.gte("day", since)).catch(() => []),
    selectAll<{ item_id: string; date: string; quantity: number }>("stock_sales", "item_id, date, quantity", ["id"], (q) => q.gte("date", since)).catch(() => []),
    selectAll<{ asin: string | null; date: string; quantity: number; disposition: string | null }>("reimb_ledger", "asin, date, quantity, disposition", ["row_key"], (q) => q.gte("date", since)).catch(() => []),
    selectAll<{ stock_item_id: string | null; asin: string | null; units: number }>("purchases", "stock_item_id, asin, units", ["id"], (q) => q.eq("status", "ordered")).catch(() => []),
    selectAll<{ item_id: string; quantity: number; date: string }>("stock_movements", "item_id, quantity, date", ["id"], (q) => q.eq("bucket", "fba").eq("kind", "transfer_in").gte("date", addDays(today, -60))).catch(() => []),
    d.from("suppliers").select("id, name, kind, source_type, delivery_days, transit_days, fba_transit_days, fba_checkin_days, case_pack, moq"),
    selectAll<{ posted_at: string; amount: number }>("fin_account_events", "posted_at, amount", ["id"], (q) => q.eq("kind", "storage")).catch(() => []),
    profitPerUnit(now),
  ]);
  const supRows = (suppliersRes.error ? [] : suppliersRes.data) as SupplierRow[];
  const supplierOf = new Map(supRows.map((s): [string, RestockSupplier] => [s.id, {
    id: s.id, name: s.name, wholesale: s.kind === "wholesaler" || s.source_type === "upload" || s.source_type === "qogita",
    leadDays: num(s.delivery_days), transitDays: num(s.transit_days), fbaTransitDays: num(s.fba_transit_days), fbaCheckinDays: num(s.fba_checkin_days), casePack: num(s.case_pack), moq: num(s.moq),
  }]));

  // Amazon's stock per ASIN, summed over its SKUs.
  const amz = new Map<string, { fulfillable: number; reserved: number; inbound: number }>();
  for (const r of inv) {
    if (!r.asin) continue;
    const a = amz.get(r.asin) ?? { fulfillable: 0, reserved: 0, inbound: 0 };
    a.fulfillable += Number(r.fulfillable ?? 0); a.reserved += Number(r.reserved ?? 0); a.inbound += Number(r.inbound ?? 0);
    amz.set(r.asin, a);
  }
  const fbaUnitsAll = [...amz.values()].reduce((a, x) => a + x.fulfillable + x.reserved, 0);
  const storage = storageRate({ fees: fees.map((f) => ({ month: String(f.posted_at).slice(0, 7), amount: Number(f.amount) })), fbaUnits: fbaUnitsAll, today });
  const days = pastDays(today, HISTORY_DAYS);
  const sellable = ledger.filter((l) => l.asin && (l.disposition ?? "SELLABLE").toUpperCase() === "SELLABLE");
  const ledgerTo = ledger.map((l) => String(l.date).slice(0, 10)).sort().at(-1) ?? null;

  const lead = (item: { lead_time_days?: number | null; transit_days?: number | null; fba_transit_days?: number | null; fba_checkin_days?: number | null } | null, s: RestockSupplier | null): LeadTimes => {
    const pick = (own: number | null | undefined, sup: number | null | undefined, def: number): [number, Source] => (own != null ? [own, "item"] : sup != null ? [sup, "supplier"] : [def, "default"]);
    const [supplierDays, a] = pick(item?.lead_time_days, s?.leadDays, 14);
    const [transitDays, b] = pick(item?.transit_days, s?.transitDays, settings.supplierTransitDays);
    const [fbaTransitDays, c] = pick(item?.fba_transit_days, s?.fbaTransitDays, settings.fbaTransitDays);
    const [checkinDays, e] = pick(item?.fba_checkin_days, s?.fbaCheckinDays, settings.fbaCheckinDays);
    return { supplierDays, transitDays, fbaTransitDays, checkinDays, from: { supplierDays: a, transitDays: b, fbaTransitDays: c, checkinDays: e } };
  };

  const build = (x: { key: string; itemId: string | null; sku: string; name: string; asin: string | null; supplier: RestockSupplier | null; unitCost: number | null; home: number; tiktokFbt: number; ownSales: SaleDay[]; amazon: boolean; item: Parameters<typeof lead>[0] & { case_pack?: number | null; moq?: number | null } | null; sharedAsin: boolean }): RestockRow => {
    const a = x.amazon && x.asin ? amz.get(x.asin) ?? { fulfillable: 0, reserved: 0, inbound: 0 } : { fulfillable: 0, reserved: 0, inbound: 0 };
    const amazonSales: SaleDay[] = x.amazon && x.asin ? sales.filter((s) => s.asin === x.asin).map((s) => ({ day: String(s.day).slice(0, 10), units: Number(s.units), fba: s.channel === "Amazon" })) : [];
    // Sold-out days only for a SKU sold through FBA (stock there now, or FBA sales in the window).
    const viaFba = a.fulfillable + a.reserved + a.inbound > 0 || amazonSales.some((s) => s.fba);
    const out = viaFba && x.asin ? fbaOutDays({ current: a.fulfillable + a.reserved, events: sellable.filter((l) => l.asin === x.asin).map((l) => ({ date: String(l.date).slice(0, 10), quantity: Number(l.quantity) })), days, soldDays: amazonSales.filter((s) => s.fba && s.units > 0).map((s) => s.day) }) : new Set<string>();
    const rate = demandRate([...amazonSales, ...x.ownSales], out, today);
    const lt = lead(x.item, x.supplier);
    const sentRecent = x.itemId ? sent.filter((m) => m.item_id === x.itemId && m.date >= addDays(today, -(lt.fbaTransitDays + lt.checkinDays))).reduce((s, m) => s + Number(m.quantity), 0) : 0;
    const pendingToFba = Math.max(0, sentRecent - a.inbound);
    const onOrder = orders.filter((o) => (x.itemId && o.stock_item_id === x.itemId) || (!o.stock_item_id && x.asin && o.asin === x.asin)).reduce((s, o) => s + Number(o.units), 0);
    const casePack = x.item?.case_pack ?? x.supplier?.casePack ?? null, moq = x.item?.moq ?? x.supplier?.moq ?? null;
    const profit = x.asin ? ppu.get(x.asin) ?? null : null;
    const stock = { fbaSellable: a.fulfillable, fbaReserved: a.reserved, fbaInbound: a.inbound, home: Math.max(0, x.home), tiktokFbt: Math.max(0, x.tiktokFbt) };
    const plan = planSku({
      today, rate, stock, pendingToFba, onOrder, lead: lt, settings: { safetyDays: settings.restockSafetyDays, targetDays: settings.restockTargetDays },
      casePack, moq, unitCost: x.unitCost, profitPerUnit: profit, storagePerUnitMonth: storage.perUnit,
    });
    return {
      key: x.key, itemId: x.itemId, sku: x.sku, name: x.name, asin: x.asin, supplier: x.supplier, unitCost: x.unitCost, profitPerUnit: profit, rate, stock, pendingToFba, onOrder, lead: lt, casePack, moq,
      packFrom: { casePack: x.item?.case_pack != null ? "item" : x.supplier?.casePack != null ? "supplier" : null, moq: x.item?.moq != null ? "item" : x.supplier?.moq != null ? "supplier" : null },
      plan, sharedAsin: x.sharedAsin,
    };
  };

  const rows: RestockRow[] = [];
  const asinTaken = new Set<string>();
  const active = levels.items.filter((i) => i.item.status === "active");
  for (const it of active) {
    const first = !!it.item.asin && !asinTaken.has(it.item.asin);
    if (it.item.asin) asinTaken.add(it.item.asin);
    const supplier = it.item.supplier_id ? supplierOf.get(it.item.supplier_id) ?? null : null;
    rows.push(build({
      key: it.item.id, itemId: it.item.id, sku: it.item.sku, name: it.item.name, asin: it.item.asin, supplier, unitCost: it.item.unit_cost != null ? it.item.unit_cost + (it.item.packaging_cost ?? 0) : null,
      home: it.levels.home, tiktokFbt: it.levels.tiktok_fbt, ownSales: ownSales.filter((s) => s.item_id === it.item.id).map((s) => ({ day: String(s.date).slice(0, 10), units: Number(s.quantity), fba: false })),
      amazon: first, item: it.item, sharedAsin: !!it.item.asin && active.filter((o) => o.item.asin === it.item.asin).length > 1,
    }));
  }
  // Amazon SKUs with no stock item: FBA stock or sales in the window.
  const archivedAsins = new Set((await stockLevels({ archived: true }).catch(() => ({ items: [] as typeof levels.items }))).items.map((i) => i.item.asin).filter(Boolean) as string[]);
  const amazonOnly = new Set([...amz.entries()].filter(([, a]) => a.fulfillable + a.reserved + a.inbound > 0).map(([asin]) => asin));
  for (const s of sales) amazonOnly.add(s.asin);
  for (const asin of [...amazonOnly].sort()) {
    if (asinTaken.has(asin) || archivedAsins.has(asin) || levels.items.some((i) => i.item.asin === asin)) continue;
    const titles = (await d.from("ads_products").select("title").eq("asin", asin).limit(1)).data as { title: string | null }[] | null;
    rows.push(build({ key: `asin:${asin}`, itemId: null, sku: inv.find((r) => r.asin === asin)?.sku ?? asin, name: titles?.[0]?.title ?? asin, asin, supplier: null, unitCost: null, home: 0, tiktokFbt: 0, ownSales: [], amazon: true, item: null, sharedAsin: false }));
  }

  const sorted = byUrgency(rows);
  const counts = Object.fromEntries(Object.keys(STATUS_LABEL).map((k) => [k, sorted.filter((r) => r.plan.status === k).length])) as Record<RestockStatus, number>;
  const inUse = new Set(rows.map((r) => r.supplier?.id).filter(Boolean));
  return { generatedAt: now.toISOString(), today, rows: sorted, counts, settings, storage, suppliers: [...supplierOf.values()].filter((s) => inUse.has(s.id)), ledgerTo };
}

/* ===================== actions (WS only: nothing goes to Amazon) ===================== */

const LEAD_FIELDS = ["lead_time_days", "transit_days", "fba_transit_days", "fba_checkin_days", "case_pack", "moq"] as const;
const SUPPLIER_FIELDS = { lead_time_days: "delivery_days", transit_days: "transit_days", fba_transit_days: "fba_transit_days", fba_checkin_days: "fba_checkin_days", case_pack: "case_pack", moq: "moq" } as const;

/** Blank clears a field (back to the supplier's, then Settings); days 0–365, case pack and MOQ at least 1. */
export function leadPatch(x: Record<string, unknown>): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const k of LEAD_FIELDS) {
    if (x[k] === undefined) continue;
    if (x[k] === null || x[k] === "") { out[k] = null; continue; }
    const v = Number(x[k]);
    const pack = k === "case_pack" || k === "moq";
    if (!Number.isInteger(v) || v < (pack ? 1 : 0) || v > (k === "moq" ? 1_000_000 : pack ? 100_000 : 365)) throw new Error(`${k.replace(/_/g, " ")}: ${pack ? "a whole number, at least 1" : "whole days, 0–365"}`);
    out[k] = v;
  }
  return out;
}

export async function saveItemLeadTimes(itemId: string, x: Record<string, unknown>) {
  const patch = leadPatch(x);
  if (!Object.keys(patch).length) throw new Error("Nothing to save");
  must(await db().from("stock_items").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", itemId), "save lead times");
}

export async function saveSupplierDefaults(supplierId: string, x: Record<string, unknown>) {
  const patch = leadPatch(x);
  if (!Object.keys(patch).length) throw new Error("Nothing to save");
  const cols = Object.fromEntries(Object.entries(patch).map(([k, v]) => [SUPPLIER_FIELDS[k as keyof typeof SUPPLIER_FIELDS], v]));
  must(await db().from("suppliers").update(cols).eq("id", supplierId), "save supplier defaults");
}

/* ===================== Today and the daily email ===================== */

/** The SKUs to act on today (out of stock while selling, send now, reorder now), for Today. */
export async function restockNow(now = new Date()) {
  const p = await restockPlan(now);
  return p.rows.filter((r) => NOW_STATUSES.includes(r.plan.status)).map((r) => ({
    key: r.key, itemId: r.itemId, name: r.name, sku: r.sku, status: r.plan.status, why: r.plan.why, atRisk: r.plan.atRisk,
    send: r.plan.send ? { qty: r.plan.send.qty, by: r.plan.send.sendBy } : null, reorder: r.plan.reorder ? { qty: r.plan.reorder.qty, by: r.plan.reorder.orderBy, cash: r.plan.reorder.cash } : null,
  }));
}

/**
 * Once a day from 08:00 UK: the plan's statuses saved, and an email ("Restock", on by default; it joins
 * the 18:00 digest when that's on) listing the SKUs that turned "now" since the last run. Nothing when
 * none did.
 */
export async function advanceRestock(now = new Date()): Promise<string> {
  const today = ukDate(now);
  if (ukMinutes(now) < RESTOCK_AT) return "not yet";
  const d = db();
  const state = (must(await d.from("restock_state").select("key, status, since"), "restock state") as { key: string; status: string; since: string }[]);
  if (state.find((s) => s.key === "_run")?.status === today) return "done today";
  must(await d.from("restock_state").upsert({ key: "_run", status: today, since: today, updated_at: now.toISOString() }, { onConflict: "key" }), "restock run");
  const p = await restockPlan(now);
  const prev = new Map(state.map((s) => [s.key, s]));
  const turned = p.rows.filter((r) => NOW_STATUSES.includes(r.plan.status) && prev.get(r.key)?.status !== r.plan.status);
  const rows = p.rows.map((r) => ({ key: r.key, status: r.plan.status, since: prev.get(r.key)?.status === r.plan.status ? prev.get(r.key)!.since : today, updated_at: now.toISOString() }));
  if (rows.length) must(await d.from("restock_state").upsert(rows, { onConflict: "key" }), "restock state");
  // The first run only records where every SKU stands: no change to report yet.
  if (!state.some((s) => s.key !== "_run")) return "baseline saved";
  if (!turned.length) return "nothing new";
  const url = `${appUrl()}/stock/plan`;
  const line = (r: RestockRow) => `${STATUS_LABEL[r.plan.status]}: ${r.name.slice(0, 60)} (${r.sku}). ${r.plan.send ? `Send ${r.plan.send.qty} to FBA by ${r.plan.send.sendBy}. ` : ""}${r.plan.reorder ? `Order ${r.plan.reorder.qty} by ${r.plan.reorder.orderBy}${r.plan.reorder.cash != null ? ` (about £${r.plan.reorder.cash.toFixed(2)})` : ""}. ` : ""}`.trim();
  const res = await notify("restock", {
    subject: `Restock: ${turned.length} SKU${turned.length === 1 ? "" : "s"} to act on today`,
    text: [...turned.map(line), "", `WS never creates a shipment or an order: do it in Seller Central or with your supplier, then mark it here: ${url}`].join("\n"),
    html: `<ul>${turned.map((r) => `<li>${escapeHtml(line(r))}</li>`).join("")}</ul><p>WS never creates a shipment or an order: do it in Seller Central or with your supplier, then mark it in <a href="${url}">the restock plan</a>.</p>`,
  }, { dedupeKey: `restock:${today}`, dedupeHours: 20, now });
  return res.state;
}

export const restockDaysLeft = (by: string, today: string) => daysBetween(today, by);
