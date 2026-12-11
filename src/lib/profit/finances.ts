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
  | "reimbursement" | "adjustment" | "ads" | "coupon_deal" | "fulfilment" | "reserve" | "other" | "unparsed";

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
function orderLines(e: Obj, kind: OrderLine["kind"]): OrderLine[] {
  const items = kind === "sale" ? arr(e.ShipmentItemList) : arr(e.ShipmentItemAdjustmentList).length ? arr(e.ShipmentItemAdjustmentList) : arr(e.ShipmentItemList);
  const orderId = String(e.AmazonOrderId ?? "");
  const out: OrderLine[] = [];
  for (const it of items) {
    const line: OrderLine = {
      kind, orderId, postedAt: String(e.PostedDate ?? ""), marketplace: str(e.MarketplaceName),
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
  "SellerReviewEnrollmentPaymentEventList", "ShipmentSettleEventList",
]);

/** One page of listFinancialEvents' FinancialEvents. */
export function parseFinancialEvents(ev: Obj): { lines: OrderLine[]; events: AccountEvent[] } {
  const lines: OrderLine[] = [];
  const events: AccountEvent[] = [];
  const add = (e: Partial<AccountEvent> & Pick<AccountEvent, "postedAt" | "kind" | "description" | "amount">) =>
    events.push({ sku: null, asin: null, orderId: null, quantity: null, currency: null, ...e, amount: r2(e.amount) });

  for (const e of arr(ev.ShipmentEventList)) lines.push(...orderLines(e, "sale"));
  for (const e of [...arr(ev.RefundEventList), ...arr(ev.GuaranteeClaimEventList), ...arr(ev.ChargebackEventList)]) lines.push(...orderLines(e, "refund"));

  for (const e of arr(ev.ServiceFeeEventList)) {
    for (const f of arr(e.FeeList)) {
      const type = String(f.FeeType ?? "ServiceFee");
      add({ postedAt: String(e.PostedDate ?? ""), kind: feeKind(type), description: [type, str(e.FeeReason), str(e.FeeDescription)].filter(Boolean).join(" · "), amount: num(f.FeeAmount as Money), sku: str(e.SellerSKU), asin: str(e.ASIN), orderId: str(e.AmazonOrderId), currency: str((f.FeeAmount as Obj | undefined)?.CurrencyCode) });
    }
  }
  for (const e of arr(ev.AdjustmentEventList)) {
    const type = String(e.AdjustmentType ?? "Adjustment");
    const items = arr(e.AdjustmentItemList);
    const kind = adjustmentKind(type);
    if (items.length && items.some((i) => i.SellerSKU)) {
      for (const i of items) add({ postedAt: String(e.PostedDate ?? ""), kind, description: type, amount: num(i.TotalAmount as Money), sku: str(i.SellerSKU), asin: str(i.ASIN), quantity: Number(i.Quantity ?? 0) || null, currency: str((i.TotalAmount as Obj | undefined)?.CurrencyCode) });
    } else add({ postedAt: String(e.PostedDate ?? ""), kind, description: type, amount: num(e.AdjustmentAmount as Money), currency: str((e.AdjustmentAmount as Obj | undefined)?.CurrencyCode) });
  }
  // Sponsored Products charged to the seller balance (counted from the Ads API instead: shown, not added twice).
  for (const e of arr(ev.ProductAdsPaymentEventList)) {
    const v = num(e.transactionValue as Money);
    add({ postedAt: String(e.postedDate ?? ""), kind: "ads", description: `Ads ${String(e.transactionType ?? "charge")}${e.invoiceId ? ` · invoice ${e.invoiceId}` : ""}`, amount: /refund/i.test(String(e.transactionType ?? "")) ? Math.abs(v) : -Math.abs(v) });
  }
  for (const e of [...arr(ev.RemovalShipmentEventList), ...arr(ev.RemovalShipmentAdjustmentEventList)]) {
    for (const i of [...arr(e.RemovalShipmentItemList), ...arr(e.RemovalShipmentItemAdjustmentList)]) {
      const kind: AccountKind = /dispos/i.test(String(e.TransactionType ?? "")) ? "disposal" : "removal";
      add({ postedAt: String(e.PostedDate ?? ""), kind, description: `Removal ${String(e.TransactionType ?? "")}`.trim(), amount: num(i.FeeAmount as Money) + num(i.Revenue as Money) + num(i.AdjustedAmount as Money), sku: str(i.SellerSKU ?? i.FulfillmentNetworkSKU), quantity: Number(i.Quantity ?? 0) || null });
    }
  }
  for (const e of arr(ev.FBALiquidationEventList)) add({ postedAt: String(e.PostedDate ?? ""), kind: "removal", description: "FBA liquidation", amount: num(e.LiquidationProceedsAmount as Money) + num(e.LiquidationFeeAmount as Money) });
  for (const e of arr(ev.CouponPaymentEventList)) add({ postedAt: String(e.PostedDate ?? ""), kind: "coupon_deal", description: `Coupon fee${e.CouponId ? ` · ${e.CouponId}` : ""}`, amount: num(e.TotalAmount as Money) });
  for (const e of arr(ev.SellerDealPaymentEventList)) add({ postedAt: String(e.postedDate ?? ""), kind: "coupon_deal", description: `Deal fee${e.feeType ? ` · ${e.feeType}` : ""}`, amount: num(e.totalAmount as Money) });
  for (const e of arr(ev.SAFETReimbursementEventList)) add({ postedAt: String(e.PostedDate ?? ""), kind: "reimbursement", description: `SAFE-T claim${e.ReasonCode ? ` · ${e.ReasonCode}` : ""}`, amount: num(e.ReimbursedAmount as Money) });
  for (const e of arr(ev.RetrochargeEventList)) add({ postedAt: String(e.PostedDate ?? ""), kind: "other", description: `Retrocharge ${String(e.RetrochargeEventType ?? "")}`.trim(), amount: num(e.BaseTax as Money) + num(e.ShippingTax as Money), orderId: str(e.AmazonOrderId) });
  for (const e of arr(ev.DebtRecoveryEventList)) add({ postedAt: String(e.PostedDate ?? new Date(0).toISOString()), kind: "other", description: `Debt recovery ${String(e.DebtRecoveryType ?? "")}`.trim(), amount: num(e.RecoveryAmount as Money) });
  for (const e of arr(ev.ImagingServicesFeeEventList)) for (const f of arr(e.FeeList)) add({ postedAt: String(e.PostedDate ?? ""), kind: "other", description: `Imaging service · ${String(f.FeeType ?? "")}`, amount: num(f.FeeAmount as Money), asin: str(e.ASIN) });
  for (const e of arr(ev.SellerReviewEnrollmentPaymentEventList)) add({ postedAt: String(e.PostedDate ?? ""), kind: "other", description: "Vine / review enrolment", amount: num(e.TotalAmount as Money) });

  for (const [k, v] of Object.entries(ev)) {
    if (KNOWN.has(k) || !Array.isArray(v) || !v.length) continue;
    const first = v[0] as Obj;
    add({ postedAt: String(first.PostedDate ?? first.postedDate ?? ""), kind: "unparsed", description: `${k} (${v.length} not counted)`, amount: 0 });
  }
  return { lines, events: events.filter((e) => e.postedAt) };
}

/** listFinancialEventGroups' groups as payouts (bank account digits and trace IDs aren't kept). */
export function parseEventGroups(groups: Obj[]): Payout[] {
  return groups.filter((g) => g.FinancialEventGroupId).map((g) => {
    const total = (g.OriginalTotal ?? g.ConvertedTotal) as Money;
    return {
      groupId: String(g.FinancialEventGroupId), status: str(g.ProcessingStatus), transferStatus: str(g.FundTransferStatus),
      start: str(g.FinancialEventGroupStart), end: str(g.FinancialEventGroupEnd), transferDate: str(g.FundTransferDate),
      amount: total?.CurrencyAmount == null ? null : r2(num(total)), currency: str((total as Obj | undefined)?.CurrencyCode),
    };
  });
}
