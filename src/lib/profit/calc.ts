/**
 * Profit per order, per product per week, and for the account, from the stored financial events.
 * Pure: the server loads the rows, this does the sums.
 *
 * VAT. A seller who isn't VAT registered pays Amazon's VAT on its fees and can't reclaim it, and owes
 * no output VAT on sales. So, while not registered: sales count in full, Amazon's fees count with
 * VAT (the event amounts are what Amazon takes from the balance, VAT included: `feesIncludeVat`; set
 * it off if they turn out net, and 20% is added), and ad spend (the Ads API reports it without VAT)
 * gets 20% added. While registered: sales count without their VAT (÷ 1.2), fees without it (÷ 1.2,
 * reclaimable), ad spend as reported. The status flips on `vatFrom`: before it the opposite applies.
 *
 * - Order line: sale − promotions − referral − FBA fee − other fees − landed cost × units = contribution
 *   before ads; minus its share of the product's ad spend that day = profit.
 * - Ad spend per product per day is spread over that product's Amazon.co.uk units that day; a day
 *   with spend and no orders is a loss day.
 * - Refunds count against the product in the week they post. The landed cost isn't given back (a
 *   returned unit is assumed unsellable: Finances doesn't say whether it went back to stock).
 * - Account costs (subscription, storage, inbound, removal…) come off the products' profit for net
 *   profit. Ad charges taken from the balance are shown but not counted again (the Ads API's spend
 *   is). Payouts are set against the proceeds the events add up to.
 */
import { UK_MARKETPLACE, type AccountKind } from "./finances";

export interface VatSettings { vatRegistered: boolean; vatFrom: string; feesIncludeVat: boolean }
export const DEFAULT_VAT: VatSettings = { vatRegistered: false, vatFrom: "2026-10-21", feesIncludeVat: true };

/** A stored order line, its ASIN resolved from its SKU (null if unknown). */
export interface LineIn {
  kind: "sale" | "refund"; orderId: string; postedAt: string; marketplace: string | null; sku: string | null; asin: string | null;
  quantity: number; principal: number; shipping: number; giftwrap: number; tax: number; taxWithheld: number; promotions: number;
  referral: number; fbaFee: number; refundAdmin: number; otherFees: number; net: number;
}
export interface EventIn { postedAt: string; kind: AccountKind; description: string; amount: number; sku: string | null; asin: string | null }
export interface AdDay { asin: string | null; date: string; cost: number }
export interface PayoutIn { groupId: string; transferDate: string | null; amount: number | null; start: string | null; end: string | null; beginning?: number | null; transferStatus?: string | null }

/** A settlement that sent money to the bank: a positive total with a transfer date. A negative one is carried into the next settlement (and recovered from your card), never paid out. */
export const paidOut = (p: Pick<PayoutIn, "amount" | "transferDate" | "transferStatus">) => p.amount != null && p.amount > 0 && !!p.transferDate && !/fail|nofunds/i.test(p.transferStatus ?? "");

export type Channel = "amazon" | "other";

export interface OrderRow {
  orderId: string; date: string; kind: "sale" | "refund"; channel: Channel; marketplace: string | null; sku: string | null; asin: string | null;
  units: number; sales: number; promotions: number; fees: number; adCost: number;
  /** null: the product has no landed cost. */
  landed: number | null;
  /** null when the landed cost is missing. */
  profit: number | null;
}
export interface WeekRow {
  product: string; asin: string | null; sku: string | null; channel: Channel; week: string;
  units: number; sales: number; promotions: number; fees: number; refunds: number; reimbursements: number; adSpend: number; landed: number;
  /** Units sold whose landed cost is missing: the profit leaves their cost out. */
  landedMissingUnits: number;
  profit: number; margin: number | null; profitPerUnit: number | null; tacos: number | null; breakEvenAcos: number | null;
}
export interface LossDay { asin: string; date: string; adSpend: number }
export interface AccountRow { date: string; month: string; kind: AccountKind | "ads_unmapped"; description: string; amount: number; counted: boolean }
export interface PeriodRow {
  period: string;
  productProfit: number; accountCosts: number; net: number; sales: number;
  landedMissingUnits: number;
  /**
   * The reconciliation. proceeds: orders, fees, account costs and reimbursements; adCharges: Sponsored
   * Products charges Amazon took from the balance; transfers: card charges for a negative balance and
   * other money in or out outside a settlement (reserves too); payouts: money sent to the bank;
   * balanceChange: what's still with Amazon at the period's end less at its start (null when the
   * settlements don't cover it). unexplained = proceeds + adCharges + transfers − payouts − balanceChange.
   */
  proceeds: number; adCharges: number; transfers: number; payouts: number;
  balanceChange: number | null; unexplained: number | null;
}
/** One settlement checked: Amazon's beginning balance + the events in its period should equal Amazon's total. */
export interface SettlementRow {
  groupId: string; start: string | null; end: string | null; transferDate: string | null; paid: boolean;
  beginning: number | null; events: number | null; expected: number | null; amazonTotal: number | null; difference: number | null;
}
export interface ProfitResult {
  orders: OrderRow[]; weeks: WeekRow[]; lossDays: LossDay[]; account: AccountRow[];
  weekly: PeriodRow[]; monthly: PeriodRow[]; settlements: SettlementRow[];
  /** Day by day, for any range (tiles). */
  days: Map<string, { product: number; account: number; sales: number; missing: number; proceeds: number; adCharges: number; transfers: number; payouts: number }>;
  missingLanded: { sku: string | null; asin: string | null; units: number }[];
  range: { from: string | null; to: string | null };
}

const r2 = (v: number) => Math.round(v * 100) / 100 + 0; // + 0: no −0
export const ukDay = (iso: string): string => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
/** The Monday of a date's week (YYYY-MM-DD). */
export function weekOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const monthOf = (date: string) => date.slice(0, 7);

export function registeredOn(date: string, s: VatSettings): boolean {
  return date >= s.vatFrom ? s.vatRegistered : !s.vatRegistered;
}
/** An Amazon fee (signed, as in the data) as the business's cost. */
export function feeCost(raw: number, date: string, s: VatSettings): number {
  const gross = s.feesIncludeVat ? raw : raw * 1.2;
  return registeredOn(date, s) ? gross / 1.2 : gross;
}
/** A sale amount (VAT included in the price) as the business's revenue. */
export function saleValue(raw: number, date: string, s: VatSettings): number {
  return registeredOn(date, s) ? raw / 1.2 : raw;
}
/** Ad spend as reported by the Ads API (without VAT) as the business's cost. */
export function adCostValue(cost: number, date: string, s: VatSettings): number {
  return registeredOn(date, s) ? cost : cost * 1.2;
}

const FEE_KINDS = new Set<AccountKind>(["subscription", "storage", "long_term_storage", "inbound", "removal", "disposal", "coupon_deal", "fulfilment"]);
/** Shown in the account list but not counted in profit: ad charges (counted from the Ads API), reserves and card top-ups or transfers (balance moves, not costs). */
const NOT_COUNTED = new Set<AccountKind>(["ads", "reserve", "balance", "unparsed"]);

/** The UTC time of midnight in the UK at the start of a UK date. */
export function ukMidnight(date: string): number {
  const utc = Date.parse(`${date}T00:00:00Z`);
  return ukDay(new Date(utc - 3_600_000).toISOString()) === date ? utc - 3_600_000 : utc;
}
const nextMonth = (m: string) => { const d = new Date(`${m}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); };

export function computeProfit(input: {
  lines: LineIn[]; events: EventIn[]; ads: AdDay[]; landed: Map<string, number | null>; vat: VatSettings; payouts: PayoutIn[];
  /** Where the stored events start (the backfill's first day): balances before it can't be worked out. */
  dataFrom?: string | null;
  now?: Date;
}): ProfitResult {
  const { vat } = input;
  const now = (input.now ?? new Date()).getTime();
  const days: ProfitResult["days"] = new Map();
  const day = (d: string) => { let x = days.get(d); if (!x) days.set(d, (x = { product: 0, account: 0, sales: 0, missing: 0, proceeds: 0, adCharges: 0, transfers: 0, payouts: 0 })); return x; };
  // Every balance movement by its time, for the settlements' balances.
  const cash: { t: number; amount: number }[] = [];
  const landedOf = (asin: string | null) => (asin && input.landed.has(asin) ? input.landed.get(asin)! : null);

  // Ad spend per product per UK day (VAT as set).
  const adBy = new Map<string, number>();
  const unmappedAds: AdDay[] = [];
  for (const a of input.ads) {
    if (!a.cost) continue;
    if (!a.asin) { unmappedAds.push(a); continue; }
    const k = `${a.asin}|${a.date}`;
    adBy.set(k, (adBy.get(k) ?? 0) + adCostValue(a.cost, a.date, vat));
  }
  // Amazon.co.uk units per product per day, for sharing the ad spend.
  const unitsBy = new Map<string, number>();
  const channelOf = (l: LineIn): Channel => (l.marketplace == null || l.marketplace === UK_MARKETPLACE ? "amazon" : "other");
  for (const l of input.lines) if (l.kind === "sale" && l.asin && channelOf(l) === "amazon") { const k = `${l.asin}|${ukDay(l.postedAt)}`; unitsBy.set(k, (unitsBy.get(k) ?? 0) + l.quantity); }

  const weeks = new Map<string, WeekRow>();
  const week = (asin: string | null, sku: string | null, channel: Channel, w: string): WeekRow => {
    const product = asin ?? sku ?? "unknown";
    const k = `${product}|${channel}|${w}`;
    let r = weeks.get(k);
    if (!r) weeks.set(k, (r = { product, asin, sku, channel, week: w, units: 0, sales: 0, promotions: 0, fees: 0, refunds: 0, reimbursements: 0, adSpend: 0, landed: 0, landedMissingUnits: 0, profit: 0, margin: null, profitPerUnit: null, tacos: null, breakEvenAcos: null }));
    return r;
  };
  const missing = new Map<string, { sku: string | null; asin: string | null; units: number }>();

  const orders: OrderRow[] = [];
  for (const l of input.lines) {
    const date = ukDay(l.postedAt), channel = channelOf(l);
    const sales = saleValue(l.principal + l.shipping + l.giftwrap, date, vat);
    const promotions = saleValue(l.promotions, date, vat);
    const fees = -feeCost(l.referral + l.fbaFee + l.otherFees + l.refundAdmin, date, vat);
    const w = week(l.asin, l.sku, channel, weekOf(date));
    const dd = day(date);
    dd.proceeds += l.net;
    cash.push({ t: Date.parse(l.postedAt), amount: l.net });
    if (l.kind === "sale") {
      const unit = landedOf(l.asin);
      const landed = unit == null ? null : unit * l.quantity;
      const k = `${l.asin}|${date}`;
      const adCost = channel === "amazon" && l.asin && adBy.has(k) ? (adBy.get(k)! * l.quantity) / (unitsBy.get(k) || 1) : 0;
      const before = sales + promotions - fees;
      orders.push({ orderId: l.orderId, date, kind: "sale", channel, marketplace: l.marketplace, sku: l.sku, asin: l.asin, units: l.quantity, sales: r2(sales), promotions: r2(promotions), fees: r2(fees), adCost: r2(adCost), landed: landed == null ? null : r2(landed), profit: landed == null ? null : r2(before - adCost - landed) });
      w.units += l.quantity; w.sales += sales; w.promotions -= promotions; w.fees += fees;
      if (landed == null) {
        w.landedMissingUnits += l.quantity;
        dd.missing += l.quantity;
        const mk = l.asin ?? l.sku ?? "unknown";
        const m = missing.get(mk) ?? { sku: l.sku, asin: l.asin, units: 0 };
        m.units += l.quantity; missing.set(mk, m);
      } else w.landed += landed;
      dd.product += before - (landed ?? 0); // ad spend is added per day below
      dd.sales += sales;
    } else {
      const value = sales + promotions - fees; // negative: money given back
      orders.push({ orderId: l.orderId, date, kind: "refund", channel, marketplace: l.marketplace, sku: l.sku, asin: l.asin, units: l.quantity, sales: r2(sales), promotions: r2(promotions), fees: r2(fees), adCost: 0, landed: 0, profit: r2(value) });
      w.refunds -= value;
      dd.product += value;
    }
  }

  // Ad spend: every product day counts in its week; a day with no Amazon.co.uk orders is a loss day.
  const lossDays: LossDay[] = [];
  for (const [k, spend] of adBy) {
    const [asin, date] = k.split("|");
    week(asin, null, "amazon", weekOf(date)).adSpend += spend;
    day(date).product -= spend;
    if (!unitsBy.get(k)) lossDays.push({ asin, date, adSpend: r2(spend) });
  }

  // Account events: product reimbursements and fulfilment fees with a SKU go to the product; the rest to the account.
  const account: AccountRow[] = [];
  for (const e of input.events) {
    const date = ukDay(e.postedAt);
    const dd = day(date);
    if (e.kind === "ads") dd.adCharges += e.amount;
    else if (e.kind === "balance" || e.kind === "reserve") dd.transfers += e.amount;
    else dd.proceeds += e.amount;
    cash.push({ t: Date.parse(e.postedAt), amount: e.amount });
    const value = FEE_KINDS.has(e.kind) ? feeCost(e.amount, date, vat) : e.amount;
    if ((e.kind === "reimbursement" || e.kind === "fulfilment") && (e.asin || e.sku)) {
      const w = week(e.asin, e.sku, e.kind === "fulfilment" ? "other" : "amazon", weekOf(date));
      if (e.kind === "reimbursement") w.reimbursements += value; else w.fees -= value;
      dd.product += value;
      continue;
    }
    const counted = !NOT_COUNTED.has(e.kind);
    account.push({ date, month: monthOf(date), kind: e.kind, description: e.description, amount: r2(value), counted });
    if (counted) dd.account += value;
  }
  for (const a of unmappedAds) {
    const v = adCostValue(a.cost, a.date, vat);
    account.push({ date: a.date, month: monthOf(a.date), kind: "ads_unmapped", description: "Ad spend in campaigns not mapped to a product", amount: r2(-v), counted: true });
    day(a.date).account -= v;
  }
  for (const p of input.payouts) if (paidOut(p)) day(ukDay(p.transferDate!)).payouts += p.amount!;

  // Balances from the settlements: at a time, the settlement open then started from its beginning
  // balance, plus every movement since its start, plus closed settlements not yet in the bank.
  const dataFrom = input.dataFrom ? Date.parse(input.dataFrom) : -Infinity;
  const groups = input.payouts.filter((p) => p.start).map((p) => ({ ...p, s: Date.parse(p.start!), e: p.end ? Date.parse(p.end) : Infinity })).sort((a, b) => a.s - b.s);
  const moved = (from: number, to: number) => cash.reduce((a, c) => (c.t >= from && c.t < to ? a + c.amount : a), 0);
  const balanceAt = (t: number): number | null => {
    const g = groups.find((x) => x.s <= t && t < x.e);
    if (!g || g.beginning == null || g.s < dataFrom) return null;
    const inTransit = groups.reduce((sum, x) => (x.e <= t && paidOut(x) && Date.parse(x.transferDate!) > t ? sum + x.amount! : sum), 0);
    return g.beginning + moved(g.s, t) + inTransit;
  };
  const settlements: SettlementRow[] = groups.map((g) => {
    const known = g.s >= dataFrom && g.beginning != null;
    const ev = known ? moved(g.s, Math.min(g.e, now)) : null;
    const expected = ev == null ? null : g.beginning! + ev;
    return {
      groupId: g.groupId, start: g.start, end: g.end, transferDate: g.transferDate, paid: paidOut(g), beginning: g.beginning ?? null,
      events: ev == null ? null : r2(ev), expected: expected == null ? null : r2(expected), amazonTotal: g.amount, difference: expected == null || g.amount == null ? null : r2(g.amount - expected),
    };
  }).reverse();

  const weekRows = [...weeks.values()].map((w) => {
    const profit = w.sales - w.promotions - w.fees - w.refunds + w.reimbursements - w.adSpend - w.landed;
    return {
      ...w, units: w.units, sales: r2(w.sales), promotions: r2(w.promotions), fees: r2(w.fees), refunds: r2(w.refunds), reimbursements: r2(w.reimbursements), adSpend: r2(w.adSpend), landed: r2(w.landed),
      profit: r2(profit), margin: w.sales ? profit / w.sales : null, profitPerUnit: w.units ? r2(profit / w.units) : null,
      tacos: w.sales ? w.adSpend / w.sales : null, breakEvenAcos: w.sales ? (profit + w.adSpend) / w.sales : null,
    };
  }).sort((a, b) => b.week.localeCompare(a.week) || a.product.localeCompare(b.product) || a.channel.localeCompare(b.channel));

  const periods = (key: (d: string) => string, bounds: (k: string) => [number, number]): PeriodRow[] => {
    const by = new Map<string, PeriodRow>();
    for (const [d, v] of days) {
      const k = key(d);
      const p = by.get(k) ?? { period: k, productProfit: 0, accountCosts: 0, net: 0, sales: 0, landedMissingUnits: 0, proceeds: 0, adCharges: 0, transfers: 0, payouts: 0, balanceChange: null, unexplained: null };
      p.productProfit += v.product; p.accountCosts -= v.account; p.sales += v.sales; p.landedMissingUnits += v.missing; p.payouts += v.payouts; p.proceeds += v.proceeds; p.adCharges += v.adCharges; p.transfers += v.transfers;
      by.set(k, p);
    }
    return [...by.values()].map((p) => {
      const [from, to] = bounds(p.period);
      const a = balanceAt(from), b = balanceAt(Math.min(to, now) - 1);
      const balanceChange = a == null || b == null ? null : r2(b - a);
      return {
        ...p, productProfit: r2(p.productProfit), accountCosts: r2(p.accountCosts), net: r2(p.productProfit - p.accountCosts), sales: r2(p.sales),
        payouts: r2(p.payouts), proceeds: r2(p.proceeds), adCharges: r2(p.adCharges), transfers: r2(p.transfers), balanceChange,
        unexplained: balanceChange == null ? null : r2(p.proceeds + p.adCharges + p.transfers - p.payouts - balanceChange),
      };
    }).sort((a, b) => b.period.localeCompare(a.period));
  };
  const weekBounds = (w: string): [number, number] => { const e = new Date(`${w}T12:00:00Z`); e.setUTCDate(e.getUTCDate() + 7); return [ukMidnight(w), ukMidnight(e.toISOString().slice(0, 10))]; };
  const monthBounds = (m: string): [number, number] => [ukMidnight(`${m}-01`), ukMidnight(`${nextMonth(m)}-01`)];
  const dates = [...input.lines.map((l) => ukDay(l.postedAt)), ...input.events.map((e) => ukDay(e.postedAt))].sort();
  return {
    orders: orders.sort((a, b) => b.date.localeCompare(a.date) || a.orderId.localeCompare(b.orderId)),
    weeks: weekRows, lossDays: lossDays.sort((a, b) => b.date.localeCompare(a.date)),
    account: account.sort((a, b) => b.date.localeCompare(a.date)),
    weekly: periods(weekOf, weekBounds), monthly: periods(monthOf, monthBounds), settlements, days,
    missingLanded: [...missing.values()],
    range: { from: dates[0] ?? null, to: dates.at(-1) ?? null },
  };
}

/** Net profit, sales and payouts over [from, to] (UK dates, inclusive). */
export function rangeTotals(r: Pick<ProfitResult, "days">, from: string, to: string) {
  let product = 0, account = 0, sales = 0, payouts = 0, missing = 0;
  for (const [d, v] of r.days) if (d >= from && d <= to) { product += v.product; account += v.account; sales += v.sales; payouts += v.payouts; missing += v.missing; }
  return { net: r2(product + account), productProfit: r2(product), accountCosts: r2(-account), sales: r2(sales), payouts: r2(payouts), landedMissingUnits: missing };
}
