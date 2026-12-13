/**
 * The restock planner (Stock → Restock and purchases → Plan): per SKU, a demand rate that ignores
 * the days FBA was sold out, when to send stock from home to FBA, when to reorder from the supplier,
 * and overstock. Pure: the server, the page, Today, the email and the MCP tool share it. It only
 * recommends: nothing here (or in the server around it) writes to Amazon.
 */
import { cover, coverStock } from "./cover";

/** The demand windows and their weights: 14 days ×0.5, 30 ×0.3, 90 ×0.2. */
export const RATE_WINDOWS = [{ days: 14, weight: 0.5 }, { days: 30, weight: 0.3 }, { days: 90, weight: 0.2 }] as const;
/** Over this much total cover, a SKU is overstocked. */
export const OVERSTOCK_DAYS = 180;
/** A send or reorder due within this many days is "soon". */
export const SOON_DAYS = 7;

export interface RestockSettings {
  /** Days of demand kept in hand on top of the lead time. */
  safetyDays: number;
  /** Days of demand a send or an order should cover once it lands. */
  targetDays: number;
  /** Defaults when neither the item nor its supplier says. */
  supplierLeadDays: number; supplierTransitDays: number; fbaTransitDays: number; fbaCheckinDays: number;
}
export const DEFAULT_RESTOCK: RestockSettings = { safetyDays: 14, targetDays: 60, supplierLeadDays: 14, supplierTransitDays: 0, fbaTransitDays: 3, fbaCheckinDays: 7 };

const DAY = 86_400_000;
export const addDays = (date: string, k: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
const r2 = (n: number) => Math.round(n * 100) / 100;

/* ===================== demand ===================== */

export interface SaleDay { day: string; units: number; /** Sold from FBA (Amazon's "Amazon" channel). */ fba: boolean }

export interface RateWindow { days: number; weight: number; units: number; fbaUnits: number; /** Days counted (the window less sold-out days). */ counted: number; excluded: number }
export interface Rate {
  /** Units a day, every channel: the windows' rates weighted (a window with no day counted drops out, the rest reweighted). */
  perDay: number;
  /** FBA units a day, weighted the same way. */
  fbaPerDay: number;
  /** FBA units a day over 14 and 30 days alone (sold-out days left out), for the shared FBA cover. */
  fba14: number; fba30: number;
  windows: RateWindow[];
  /** Sold-out days left out of the last 90. */
  excludedDays: number;
}

/**
 * The demand rate over the days before `today` (today's part-day left out). `outDays` are the days
 * FBA had no sellable stock: left out of every window, units and days alike, so a sold-out spell
 * doesn't drag the rate down.
 */
export function demandRate(sales: SaleDay[], outDays: Set<string>, today: string): Rate {
  const windows: RateWindow[] = RATE_WINDOWS.map((w) => {
    const from = addDays(today, -w.days);
    let units = 0, fbaUnits = 0, counted = 0;
    for (let k = 1; k <= w.days; k++) if (!outDays.has(addDays(today, -k))) counted++;
    for (const s of sales) {
      if (s.day < from || s.day >= today || outDays.has(s.day)) continue;
      units += s.units;
      if (s.fba) fbaUnits += s.units;
    }
    return { days: w.days, weight: w.weight, units, fbaUnits, counted, excluded: w.days - counted };
  });
  const used = windows.filter((w) => w.counted > 0);
  const weight = used.reduce((a, w) => a + w.weight, 0);
  const weighted = (k: "units" | "fbaUnits") => (weight ? used.reduce((a, w) => a + (w.weight / weight) * (w[k] / w.counted), 0) : 0);
  const per = (w: RateWindow | undefined) => (w && w.counted ? w.fbaUnits / w.counted : 0);
  return {
    perDay: Math.round(weighted("units") * 1000) / 1000,
    fbaPerDay: Math.round(weighted("fbaUnits") * 1000) / 1000,
    fba14: per(windows[0]), fba30: per(windows[1]),
    windows, excludedDays: windows[2].excluded,
  };
}

/**
 * FBA's sellable balance at the end of each day, worked back from today's count through the
 * inventory ledger's sellable movements (receipts +, shipments −, adjustments ±): the balance on a
 * day is today's less everything that moved after it. Returns the days in `days` it was 0 or less,
 * less any day FBA sold something (it had stock that day, whatever the ledger is missing).
 */
export function fbaOutDays(x: { current: number; events: { date: string; quantity: number }[]; days: string[]; soldDays?: Iterable<string> }): Set<string> {
  const sold = new Set(x.soldDays ?? []);
  const out = new Set<string>();
  const ev = [...x.events].sort((a, b) => b.date.localeCompare(a.date));
  for (const d of x.days) {
    const after = ev.reduce((a, e) => (e.date > d ? a + e.quantity : a), 0);
    if (x.current - after <= 0 && !sold.has(d)) out.add(d);
  }
  return out;
}

/** The days before today, newest first. */
export const pastDays = (today: string, n: number) => Array.from({ length: n }, (_, i) => addDays(today, -(i + 1)));

/* ===================== rounding ===================== */

/** Up to a whole number of cases (a case pack of 1 or none leaves it as it is). */
export function roundToPack(qty: number, pack: number | null | undefined): number {
  const q = Math.max(0, Math.ceil(qty));
  const p = pack && pack > 1 ? Math.round(pack) : 1;
  return Math.ceil(q / p) * p;
}

/** An order: up to the case pack, then at least the MOQ (itself rounded up to the case pack). */
export function orderQty(qty: number, pack: number | null | undefined, moq: number | null | undefined): number {
  if (!(qty > 0)) return 0;
  return Math.max(roundToPack(qty, pack), moq && moq > 0 ? roundToPack(moq, pack) : 0);
}

/** A send from home: up to the case pack, but never more than home holds (whole cases of it, else all of it). */
export function sendQty(qty: number, pack: number | null | undefined, home: number): { qty: number; capped: boolean } {
  if (!(qty > 0) || home <= 0) return { qty: 0, capped: false };
  const want = roundToPack(qty, pack);
  if (want <= home) return { qty: want, capped: false };
  const p = pack && pack > 1 ? Math.round(pack) : 1;
  const cases = Math.floor(home / p) * p;
  return { qty: cases > 0 ? cases : home, capped: true };
}

/* ===================== the plan ===================== */

export const RESTOCK_STATUSES = ["out", "send_now", "reorder_now", "send_soon", "reorder_soon", "overstock", "ok", "no_sales"] as const;
export type RestockStatus = (typeof RESTOCK_STATUSES)[number];
/** Most urgent first: the order the plan is sorted in. */
export const STATUS_RANK: Record<RestockStatus, number> = Object.fromEntries(RESTOCK_STATUSES.map((s, i) => [s, i])) as Record<RestockStatus, number>;
export const STATUS_LABEL: Record<RestockStatus, string> = {
  out: "Out of stock (selling)", send_now: "Send now", reorder_now: "Reorder now", send_soon: "Send soon", reorder_soon: "Reorder soon", overstock: "Overstock", ok: "OK", no_sales: "No sales",
};
/** The statuses that need doing today (Today's lines, the email). */
export const NOW_STATUSES: RestockStatus[] = ["out", "send_now", "reorder_now"];

export interface LeadTimes {
  supplierDays: number; transitDays: number; fbaTransitDays: number; checkinDays: number;
  /** Where each came from. */
  from: { supplierDays: Source; transitDays: Source; fbaTransitDays: Source; checkinDays: Source };
}
export type Source = "item" | "supplier" | "default";

export interface PlanInput {
  today: string;
  rate: Rate;
  stock: { fbaSellable: number; fbaReserved: number; fbaInbound: number; home: number; tiktokFbt: number };
  /** Units marked sent to FBA that Amazon's inbound doesn't show yet. */
  pendingToFba: number;
  /** Units on order from the supplier (purchases not received yet). */
  onOrder: number;
  lead: LeadTimes;
  settings: Pick<RestockSettings, "safetyDays" | "targetDays">;
  casePack: number | null; moq: number | null;
  /** Landed cost a unit (for the cash an order needs). */
  unitCost: number | null;
  /** Profit a unit (for £ at risk); null when unknown. */
  profitPerUnit: number | null;
  /** FBA storage a unit a month, when it can be worked out. */
  storagePerUnitMonth: number | null;
}

export interface SendRec { qty: number; capped: boolean; sendBy: string; /** FBA cover counting what's inbound, days. */ coverIncoming: number | null; needDays: number }
export interface ReorderRec { qty: number; orderBy: string; cash: number | null; fullLeadDays: number; needDays: number; coverWithOrders: number | null }

export interface Plan {
  status: RestockStatus;
  totalCoverDays: number | null; fbaCoverDays: number | null;
  /** Units the cover counts (FBA sellable, reserved, inbound and marked sent, home, TikTok). */
  total: number;
  send: SendRec | null;
  reorder: ReorderRec | null;
  overstock: { fbaUnits: number; storageMonth: number | null } | null;
  /** Days likely without stock if nothing changes × units a day × profit a unit. */
  atRisk: number;
  daysAtRisk: number;
  /** Why, in a sentence. */
  why: string;
}

const days = (n: number) => `${Math.round(n)} day${Math.round(n) === 1 ? "" : "s"}`;

/** The plan for one SKU. */
export function planSku(x: PlanInput): Plan {
  const { rate, stock: s, lead } = x;
  const inbound = s.fbaInbound + x.pendingToFba;
  const parts = { fbaSellable: s.fbaSellable, fbaReserved: s.fbaReserved, fbaInbound: inbound, home: s.home, tiktokFbt: s.tiktokFbt };
  const total = coverStock(parts);
  const c = cover(parts, { perDay: rate.perDay, fba14: rate.fba14, fba30: rate.fba30 });
  const fbaRate = Math.max(rate.fba14, rate.fba30);
  const sellsFba = fbaRate > 0 || s.fbaSellable + s.fbaReserved + inbound > 0;
  const base = { totalCoverDays: c.totalCoverDays, fbaCoverDays: c.fbaCoverDays, total };

  if (!(rate.perDay > 0)) {
    return { ...base, status: "no_sales", send: null, reorder: null, overstock: null, atRisk: 0, daysAtRisk: 0, why: rate.excludedDays >= 90 ? "No sales: FBA had no stock in the last 90 days, so there's no rate to go on." : "No sales in the last 90 days." };
  }

  // a) Send to FBA from home: FBA cover (with what's inbound) under transit + check-in + safety.
  let send: SendRec | null = null;
  const fbaNeed = lead.fbaTransitDays + lead.checkinDays + x.settings.safetyDays;
  const coverIncoming = fbaRate > 0 ? (s.fbaSellable + inbound) / fbaRate : null;
  if (fbaRate > 0 && s.home > 0) {
    const slack = (coverIncoming ?? 0) - fbaNeed;
    if (slack < SOON_DAYS) {
      const q = sendQty(fbaRate * x.settings.targetDays - s.fbaSellable - inbound, x.casePack, s.home);
      if (q.qty > 0) send = { ...q, sendBy: addDays(x.today, Math.max(0, Math.floor(slack))), coverIncoming, needDays: fbaNeed };
    }
  }

  // b) Reorder: total cover (with what's on order) under the full lead time + safety.
  let reorder: ReorderRec | null = null;
  const fullLead = lead.supplierDays + lead.transitDays + (sellsFba ? lead.fbaTransitDays + lead.checkinDays : 0);
  const need = fullLead + x.settings.safetyDays;
  const coverWithOrders = (total + x.onOrder) / rate.perDay;
  if (coverWithOrders - need < SOON_DAYS) {
    const qty = orderQty(rate.perDay * (fullLead + x.settings.targetDays) - total - x.onOrder, x.casePack, x.moq);
    if (qty > 0) reorder = { qty, orderBy: addDays(x.today, Math.max(0, Math.floor(coverWithOrders - need))), cash: x.unitCost != null ? r2(qty * x.unitCost) : null, fullLeadDays: fullLead, needDays: need, coverWithOrders };
  }

  // Days likely without stock: at FBA until a send arrives, everywhere until an order arrives.
  const fbaGap = fbaRate > 0 ? Math.max(0, lead.fbaTransitDays + lead.checkinDays - (coverIncoming ?? 0)) : 0;
  const totalGap = Math.max(0, fullLead - coverWithOrders);
  const out = s.fbaSellable + s.home + s.tiktokFbt <= 0;
  const daysAtRisk = out ? Math.max(totalGap, inbound > 0 ? lead.checkinDays : fullLead) : Math.max(fbaGap, totalGap);
  // A loss-making unit puts no profit at risk.
  const atRisk = r2(daysAtRisk * rate.perDay * Math.max(0, x.profitPerUnit ?? 0));

  const sendNow = !!send && send.sendBy <= x.today, reorderNow = !!reorder && reorder.orderBy <= x.today;
  const overstock = c.totalCoverDays != null && c.totalCoverDays > OVERSTOCK_DAYS
    ? { fbaUnits: s.fbaSellable + s.fbaReserved, storageMonth: x.storagePerUnitMonth != null ? r2((s.fbaSellable + s.fbaReserved) * x.storagePerUnitMonth) : null }
    : null;
  const status: RestockStatus = out ? "out" : sendNow ? "send_now" : reorderNow ? "reorder_now" : send ? "send_soon" : reorder ? "reorder_soon" : overstock ? "overstock" : "ok";

  const parts2: string[] = [];
  if (out) parts2.push(`No stock at FBA or at home, selling about ${rate.perDay.toFixed(1)} a day${inbound ? ` (${inbound} on the way to FBA)` : ""}.`);
  if (send) parts2.push(`${days(coverIncoming ?? 0)} of FBA cover with what's inbound, under the ${days(fbaNeed)} a send takes plus safety (${lead.fbaTransitDays} transit + ${lead.checkinDays} check-in + ${x.settings.safetyDays} safety): send ${send.qty}${send.capped ? ` (all ${s.home > send.qty ? "whole cases " : ""}home holds)` : ""} by ${send.sendBy}.`);
  if (reorder) parts2.push(`${days(coverWithOrders)} of total cover${x.onOrder ? ` with ${x.onOrder} on order` : ""}, under the full lead time of ${days(fullLead)} plus ${x.settings.safetyDays} safety: order ${reorder.qty} by ${reorder.orderBy}.`);
  if (overstock) parts2.push(`${days(c.totalCoverDays ?? 0)} of total cover, over ${OVERSTOCK_DAYS}${overstock.storageMonth != null ? `: about £${overstock.storageMonth.toFixed(2)} a month in FBA storage for the ${overstock.fbaUnits} at FBA` : ""}.`);
  if (!parts2.length) parts2.push(`${c.fbaCoverDays == null ? "No FBA sales" : `${days(c.fbaCoverDays)} at FBA`}, ${c.totalCoverDays == null ? "no end" : days(c.totalCoverDays)} in total: nothing to do yet.`);
  return { ...base, status, send, reorder, overstock, atRisk, daysAtRisk: Math.round(daysAtRisk * 10) / 10, why: parts2.join(" ") };
}

/** Most urgent first, then the most profit at risk. */
export function byUrgency<T extends { plan: Plan }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => STATUS_RANK[a.plan.status] - STATUS_RANK[b.plan.status] || b.plan.atRisk - a.plan.atRisk);
}

/** FBA storage a unit a month: the latest month's storage fee ÷ the units at FBA, with the peak (Oct–Dec) rate when there is one. */
export function storageRate(x: { fees: { month: string; amount: number }[]; fbaUnits: number; today: string }): { perUnit: number | null; month: string | null; peak: boolean; note: string } {
  if (!(x.fbaUnits > 0) || !x.fees.length) return { perUnit: null, month: null, peak: false, note: "No storage fee read yet (Profit's financial events)" };
  // Amazon charges a month's storage early the next month: the month charged is the one before.
  const charged = x.fees.map((f) => ({ month: addDays(`${f.month}-15`, -30).slice(0, 7), amount: Math.abs(f.amount) })).filter((f) => f.amount > 0);
  if (!charged.length) return { perUnit: null, month: null, peak: false, note: "No storage fee read yet" };
  const isPeak = (m: string) => Number(m.slice(5, 7)) >= 10;
  const nowPeak = isPeak(x.today.slice(0, 7));
  const latest = (peak: boolean) => charged.filter((f) => isPeak(f.month) === peak).sort((a, b) => b.month.localeCompare(a.month))[0];
  const pick = latest(nowPeak) ?? charged.sort((a, b) => b.month.localeCompare(a.month))[0];
  const peak = isPeak(pick.month);
  return {
    perUnit: Math.round((pick.amount / x.fbaUnits) * 10000) / 10000, month: pick.month, peak,
    note: `${pick.month}'s storage fee (£${pick.amount.toFixed(2)}${peak ? ", the Oct–Dec peak rate" : ""}) shared over today's ${x.fbaUnits} units at FBA`,
  };
}

/** Whole days from a to b. */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
