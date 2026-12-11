/**
 * Amazon's financial events (SP-API Finances v0, listFinancialEvents) as rows the profit maths reads.
 * Pure. Amounts keep Amazon's signs: money in is positive, money out negative (a fee is -2.84; a
 * refund's principal is negative and the fees it gives back positive). Nothing about the buyer is
 * read: order IDs, SKUs, quantities and money only.
 *
 * - Order lines: ShipmentEventList (sales) and RefundEventList, plus GuaranteeClaim and Chargeback
 *   events (counted as refunds), one row per item.
 * - Account events: everything not tied to an order line (subscription, storage, inbound, removal,
 *   disposal, adjustments and reimbursements, ad charges, coupon and deal fees, reserves…).
 * - A list this parser doesn't know is recorded as "unparsed" (amount 0) so the page can say so.
 *
 * Some v0 events carry no date of their own (ServiceFeeEvent: subscription, storage, inbound, disposal,
 * coupon fees; DebtRecoveryEvent): they take `undatedAt`, a time inside the window that was asked for
 * (the pull asks a day at a time, so they land on the right day).
 */

type Money = { CurrencyAmount?: number | string; CurrencyCode?: string } | null | undefined;
type Obj = Record<string, unknown>;

export const UK_MARKETPLACE = "Amazon.co.uk";

export interface OrderLine {
  kind: "sale" | "refund";
  orderId: string;
  postedAt: string;
  /** Amazon.co.uk, or another channel (e.g. "Non-Amazon" for multi-channel fulfilment). */
  marketplace: string | null;
  sku: string | null;
  orderItemId: string | null;
  quantity: number;
  principal: number; shipping: number; giftwrap: number;
  /** Tax charged to the buyer (VAT on the item, shipping or gift wrap), and tax Amazon withheld (marketplace facilitator). */
  tax: number; taxWithheld: number;
  promotions: number;
  /** Referral fee (Commission). */
  referral: number;
  /** FBA fulfilment fees (per unit, per order, weight based). */
  fbaFee: number;
  /** A refund's admin fee (RefundCommission). */
  refundAdmin: number;
  /** Every other fee on the line (digital services fee, closing fees, chargebacks…). */
  otherFees: number;
  /** Fees by Amazon's own name, as given. */
  fees: Record<string, number>;
  /** Everything on the line: what it does to the balance. */
  net: number;
  currency: string | null;
}

export type AccountKind =
  | "subscription" | "storage" | "long_term_storage" | "inbound" | "removal" | "disposal"
  | "reimbursement" | "adjustment" | "ads" | "coupon_deal" | "fulfilment" | "reserve" | "balance" | "other" | "unparsed";

export interface AccountEvent {
  postedAt: string;
  kind: AccountKind;
  /** Amazon's own name: the fee type, adjustment type or event list. */
  description: string;
  amount: number;
  sku: string | null; asin: string | null; orderId: string | null;
  quantity: number | null;
  currency: string | null;
}

export interface Payout {
  groupId: string;
  /** What the settlement started from (a negative balance carried over, or 0). */
  beginning: number | null;
  status: string | null;
  transferStatus: string | null;
  start: string | null; end: string | null;
  transferDate: string | null;
  amount: number | null;
  currency: string | null;
}

const num = (m: Money): number => {
  const v = Number(m?.CurrencyAmount ?? 0);
  return Number.isFinite(v) ? v : 0;
};
const r2 = (v: number) => Math.round(v * 100) / 100;
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
const str = (v: unknown): string | null => (v == null || v === "" ? null : String(v));

/** Charge types: the item's price, shipping, gift wrap, and the taxes on them. */
function charge(line: OrderLine, type: string, amount: number) {
  if (/tax/i.test(type)) line.tax += amount;
  else if (type === "Principal") line.principal += amount;
  else if (/^Shipping/i.test(type)) line.shipping += amount;
  else if (/^GiftWrap/i.test(type)) line.giftwrap += amount;
  else line.principal += amount; // anything else charged to the buyer for the item
}

function fee(line: OrderLine, type: string, amount: number) {
  line.fees[type] = r2((line.fees[type] ?? 0) + amount);
  if (type === "Commission") line.referral += amount;
  else if (type === "RefundCommission") line.refundAdmin += amount;
  else if (/^FBA/i.test(type) || /FulfillmentFee/i.test(type)) line.fbaFee += amount;
  else line.otherFees += amount;
}

/** One order event (shipment, refund, guarantee claim, chargeback) as its lines. */
function orderLines(e: Obj, kind: OrderLine["kind"], undatedAt: string): OrderLine[] {
  const items = kind === "sale" ? arr(e.ShipmentItemList) : arr(e.ShipmentItemAdjustmentList).length ? arr(e.ShipmentItemAdjustmentList) : arr(e.ShipmentItemList);
  const orderId = String(e.AmazonOrderId ?? "");
  const out: OrderLine[] = [];
  for (const it of items) {
    const line: OrderLine = {
      kind, orderId, postedAt: (str(e.PostedDate) ?? undatedAt), marketplace: str(e.MarketplaceName),
      sku: str(it.SellerSKU), orderItemId: str(it.OrderItemId ?? it.OrderAdjustmentItemId), quantity: Math.abs(Number(it.QuantityShipped ?? 0)) || 0,
      principal: 0, shipping: 0, giftwrap: 0, tax: 0, taxWithheld: 0, promotions: 0, referral: 0, fbaFee: 0, refundAdmin: 0, otherFees: 0, fees: {}, net: 0, currency: null,
    };
    for (const c of [...arr(it.ItemChargeList), ...arr(it.ItemChargeAdjustmentList)]) { charge(line, String(c.ChargeType ?? ""), num(c.ChargeAmount as Money)); line.currency ??= str((c.ChargeAmount as Obj | undefined)?.CurrencyCode); }
    for (const f of [...arr(it.ItemFeeList), ...arr(it.ItemFeeAdjustmentList)]) { fee(line, String(f.FeeType ?? ""), num(f.FeeAmount as Money)); line.currency ??= str((f.FeeAmount as Obj | undefined)?.CurrencyCode); }
    for (const p of [...arr(it.PromotionList), ...arr(it.PromotionAdjustmentList)]) line.promotions += num(p.PromotionAmount as Money);
    for (const w of [...arr(it.ItemTaxWithheldList), ...arr(it.ItemTaxWithheldAdjustmentList)]) for (const t of arr(w.TaxesWithheld)) line.taxWithheld += num(t.ChargeAmount as Money);
    out.push(line);
  }
  // Fees on the order or shipment as a whole go on its first line.
  const whole = [...arr(e.OrderFeeList), ...arr(e.ShipmentFeeList), ...arr(e.OrderFeeAdjustmentList), ...arr(e.ShipmentFeeAdjustmentList)];
  const wholeCharges = [...arr(e.OrderChargeList), ...arr(e.OrderChargeAdjustmentList)];
  if (out.length) {
    for (const f of whole) fee(out[0], String(f.FeeType ?? ""), num(f.FeeAmount as Money));
    for (const c of wholeCharges) charge(out[0], String(c.ChargeType ?? ""), num(c.ChargeAmount as Money));
  }
  for (const l of out) {
    for (const k of ["principal", "shipping", "giftwrap", "tax", "taxWithheld", "promotions", "referral", "fbaFee", "refundAdmin", "otherFees"] as const) l[k] = r2(l[k]);
    l.net = r2(l.principal + l.shipping + l.giftwrap + l.tax + l.taxWithheld + l.promotions + l.referral + l.fbaFee + l.refundAdmin + l.otherFees);
  }
  return out;
}

/** A service fee's kind, from Amazon's fee type. */
export function feeKind(type: string): AccountKind {
  if (/subscription/i.test(type)) return "subscription";
  if (/LongTerm/i.test(type)) return "long_term_storage";
  if (/storage/i.test(type)) return "storage";
  if (/coupon|deal|lightning|vine/i.test(type)) return "coupon_deal";
  if (/inbound|placement|Transportation|LabelingFee|PrepFee|Polybag|Bubblewrap|Taping/i.test(type)) return "inbound";
  if (/removal/i.test(type)) return "removal";
  if (/disposal/i.test(type)) return "disposal";
  if (/MultiChannel|MCF|Fulfil?ment/i.test(type)) return "fulfilment";
  return "other";
}

/** An adjustment's kind: reimbursements (lost, damaged, returns), reserves (balance held), or other. */
export function adjustmentKind(type: string): AccountKind {
  if (/reserve/i.test(type)) return "reserve";
  if (/reimburs|WAREHOUSE_|MISSING_FROM_INBOUND|CS_ERROR|FREE_REPLACEMENT_REFUND|INCORRECT_FEES|COMPENSATED_CLAWBACK|SAFE-?T/i.test(type)) return "reimbursement";
  return "adjustment";
}

const KNOWN = new Set([
  "ShipmentEventList", "RefundEventList", "GuaranteeClaimEventList", "ChargebackEventList", "ServiceFeeEventList", "AdjustmentEventList",
  "ProductAdsPaymentEventList", "RemovalShipmentEventList", "RemovalShipmentAdjustmentEventList", "FBALiquidationEventList", "CouponPaymentEventList",
  "SellerDealPaymentEventList", "SAFETReimbursementEventList", "RetrochargeEventList", "DebtRecoveryEventList", "ImagingServicesFeeEventList",
  "SellerReviewEnrollmentPaymentEventList", "ShipmentSettleEventList", "AdhocDisbursementEventList",
]);

/** One page of listFinancialEvents' FinancialEvents. */
export function parseFinancialEvents(ev: Obj, undatedAt = ""): { lines: OrderLine[]; events: AccountEvent[] } {
  const lines: OrderLine[] = [];
  const events: AccountEvent[] = [];
  const add = (e: Partial<AccountEvent> & Pick<AccountEvent, "postedAt" | "kind" | "description" | "amount">) =>
    events.push({ sku: null, asin: null, orderId: null, quantity: null, currency: null, ...e, amount: r2(e.amount) });

  for (const e of arr(ev.ShipmentEventList)) lines.push(...orderLines(e, "sale", undatedAt));
  for (const e of [...arr(ev.RefundEventList), ...arr(ev.GuaranteeClaimEventList), ...arr(ev.ChargebackEventList)]) lines.push(...orderLines(e, "refund", undatedAt));

  for (const e of arr(ev.ServiceFeeEventList)) {
    for (const f of arr(e.FeeList)) {
      const type = String(f.FeeType ?? "ServiceFee");
      add({ postedAt: str(e.PostedDate) ?? undatedAt, kind: feeKind(type), description: [type, str(e.FeeReason), str(e.FeeDescription)].filter(Boolean).join(" · "), amount: num(f.FeeAmount as Money), sku: str(e.SellerSKU), asin: str(e.ASIN), orderId: str(e.AmazonOrderId), currency: str((f.FeeAmount as Obj | undefined)?.CurrencyCode) });
    }
  }
  for (const e of arr(ev.AdjustmentEventList)) {
    const type = String(e.AdjustmentType ?? "Adjustment");
    const items = arr(e.AdjustmentItemList);
    const kind = adjustmentKind(type);
    if (items.length && items.some((i) => i.SellerSKU)) {
      for (const i of items) add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind, description: type, amount: num(i.TotalAmount as Money), sku: str(i.SellerSKU), asin: str(i.ASIN), quantity: Number(i.Quantity ?? 0) || null, currency: str((i.TotalAmount as Obj | undefined)?.CurrencyCode) });
    } else add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind, description: type, amount: num(e.AdjustmentAmount as Money), currency: str((e.AdjustmentAmount as Obj | undefined)?.CurrencyCode) });
  }
  // Sponsored Products charged to the seller balance (counted from the Ads API instead: shown, not added twice).
  for (const e of arr(ev.ProductAdsPaymentEventList)) {
    const v = num(e.transactionValue as Money);
    add({ postedAt: (str(e.postedDate) ?? undatedAt), kind: "ads", description: `Ads ${String(e.transactionType ?? "charge")}${e.invoiceId ? ` · invoice ${e.invoiceId}` : ""}`, amount: /refund/i.test(String(e.transactionType ?? "")) ? Math.abs(v) : -Math.abs(v) });
  }
  for (const e of [...arr(ev.RemovalShipmentEventList), ...arr(ev.RemovalShipmentAdjustmentEventList)]) {
    for (const i of [...arr(e.RemovalShipmentItemList), ...arr(e.RemovalShipmentItemAdjustmentList)]) {
      const kind: AccountKind = /dispos/i.test(String(e.TransactionType ?? "")) ? "disposal" : "removal";
      add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind, description: `Removal ${String(e.TransactionType ?? "")}`.trim(), amount: num(i.FeeAmount as Money) + num(i.Revenue as Money) + num(i.AdjustedAmount as Money), sku: str(i.SellerSKU ?? i.FulfillmentNetworkSKU), quantity: Number(i.Quantity ?? 0) || null });
    }
  }
  for (const e of arr(ev.FBALiquidationEventList)) add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind: "removal", description: "FBA liquidation", amount: num(e.LiquidationProceedsAmount as Money) + num(e.LiquidationFeeAmount as Money) });
  for (const e of arr(ev.CouponPaymentEventList)) add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind: "coupon_deal", description: `Coupon fee${e.CouponId ? ` · ${e.CouponId}` : ""}`, amount: num(e.TotalAmount as Money) });
  for (const e of arr(ev.SellerDealPaymentEventList)) add({ postedAt: (str(e.postedDate) ?? undatedAt), kind: "coupon_deal", description: `Deal fee${e.feeType ? ` · ${e.feeType}` : ""}`, amount: num(e.totalAmount as Money) });
  for (const e of arr(ev.SAFETReimbursementEventList)) add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind: "reimbursement", description: `SAFE-T claim${e.ReasonCode ? ` · ${e.ReasonCode}` : ""}`, amount: num(e.ReimbursedAmount as Money) });
  for (const e of arr(ev.RetrochargeEventList)) add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind: "other", description: `Retrocharge ${String(e.RetrochargeEventType ?? "")}`.trim(), amount: num(e.BaseTax as Money) + num(e.ShippingTax as Money), orderId: str(e.AmazonOrderId) });
  // Amazon charging your card to clear a negative balance (money in, not income), and money sent to your bank outside a settlement (a micro deposit).
  for (const e of arr(ev.DebtRecoveryEventList)) add({ postedAt: str(e.PostedDate) ?? undatedAt, kind: "balance", description: `Debt recovery · ${String(e.DebtRecoveryType ?? "")} (card charged for a negative balance)`, amount: num(e.RecoveryAmount as Money) });
  for (const e of arr(ev.AdhocDisbursementEventList)) add({ postedAt: str(e.PostedDate) ?? undatedAt, kind: "balance", description: `Adhoc disbursement · ${String(e.TransactionType ?? "")}`, amount: num(e.TransactionAmount as Money) });
  for (const e of arr(ev.ImagingServicesFeeEventList)) for (const f of arr(e.FeeList)) add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind: "other", description: `Imaging service · ${String(f.FeeType ?? "")}`, amount: num(f.FeeAmount as Money), asin: str(e.ASIN) });
  for (const e of arr(ev.SellerReviewEnrollmentPaymentEventList)) add({ postedAt: (str(e.PostedDate) ?? undatedAt), kind: "other", description: "Vine / review enrolment", amount: num(e.TotalAmount as Money) });

  for (const [k, v] of Object.entries(ev)) {
    if (KNOWN.has(k) || !Array.isArray(v) || !v.length) continue;
    const first = v[0] as Obj;
    add({ postedAt: (str(first.PostedDate ?? first.postedDate) ?? undatedAt), kind: "unparsed", description: `${k} (${v.length} not counted)`, amount: 0 });
  }
  return { lines, events: events.filter((e) => e.postedAt) };
}

/** listFinancialEventGroups' groups as payouts (bank account digits and trace IDs aren't kept). */
export function parseEventGroups(groups: Obj[]): Payout[] {
  return groups.filter((g) => g.FinancialEventGroupId).map((g) => {
    const total = (g.OriginalTotal ?? g.ConvertedTotal) as Money;
    return {
      groupId: String(g.FinancialEventGroupId), beginning: (g.BeginningBalance as Money)?.CurrencyAmount == null ? null : r2(num(g.BeginningBalance as Money)), status: str(g.ProcessingStatus), transferStatus: str(g.FundTransferStatus),
      start: str(g.FinancialEventGroupStart), end: str(g.FinancialEventGroupEnd), transferDate: str(g.FundTransferDate),
      amount: total?.CurrencyAmount == null ? null : r2(num(total)), currency: str((total as Obj | undefined)?.CurrencyCode),
    };
  });
}
