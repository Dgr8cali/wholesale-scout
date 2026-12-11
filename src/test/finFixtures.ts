/** Financial events as SP-API Finances v0 returns them (shapes from the v0 model), for the profit tests. */
const gbp = (v: number) => ({ CurrencyCode: "GBP", CurrencyAmount: v });

export const SKU = "PILL-7DAY", ASIN = "B0TEST0001";

/** A normal order: £12.99, referral £1.95, FBA £2.84, digital services fee £0.04. */
export function shipment(orderId: string, postedDate: string, o: { qty?: number; principal?: number; promo?: number; marketplace?: string; sku?: string } = {}) {
  return {
    AmazonOrderId: orderId, MarketplaceName: o.marketplace ?? "Amazon.co.uk", PostedDate: postedDate,
    ShipmentItemList: [{
      SellerSKU: o.sku ?? SKU, OrderItemId: `${orderId}-1`, QuantityShipped: o.qty ?? 1,
      ItemChargeList: [{ ChargeType: "Principal", ChargeAmount: gbp(o.principal ?? 12.99) }, { ChargeType: "Tax", ChargeAmount: gbp(0) }, { ChargeType: "ShippingCharge", ChargeAmount: gbp(0) }],
      ItemFeeList: [{ FeeType: "Commission", FeeAmount: gbp(-1.95) }, { FeeType: "FBAPerUnitFulfillmentFee", FeeAmount: gbp(-2.84) }, { FeeType: "DigitalServicesFee", FeeAmount: gbp(-0.04) }],
      PromotionList: o.promo ? [{ PromotionType: "PromotionMetaDataDefinitionValue", PromotionId: "COUPON1", PromotionAmount: gbp(-o.promo) }] : [],
    }],
  };
}

/** A refund: £12.99 back, referral £1.95 returned less a £0.39 refund admin fee. */
export function refund(orderId: string, postedDate: string) {
  return {
    AmazonOrderId: orderId, MarketplaceName: "Amazon.co.uk", PostedDate: postedDate,
    ShipmentItemAdjustmentList: [{
      SellerSKU: SKU, OrderAdjustmentItemId: `${orderId}-r1`, QuantityShipped: 1,
      ItemChargeAdjustmentList: [{ ChargeType: "Principal", ChargeAmount: gbp(-12.99) }],
      ItemFeeAdjustmentList: [{ FeeType: "Commission", FeeAmount: gbp(1.95) }, { FeeType: "RefundCommission", FeeAmount: gbp(-0.39) }],
    }],
  };
}

export const reimbursement = (postedDate: string) => ({
  AdjustmentType: "WAREHOUSE_DAMAGE", PostedDate: postedDate, AdjustmentAmount: gbp(4.5),
  AdjustmentItemList: [{ Quantity: "1", PerUnitAmount: gbp(4.5), TotalAmount: gbp(4.5), SellerSKU: SKU, ASIN }],
});
/** Service fees as v0 returns them: no PostedDate (the day asked for dates them). */
export const serviceFee = (feeType: string, amount: number, extra: Record<string, unknown> = {}) => ({ FeeReason: "", FeeList: [{ FeeType: feeType, FeeAmount: gbp(amount) }], ...extra });
export const subscription = () => serviceFee("Subscription", -30);
export const storage = () => serviceFee("FBAStorageFee", -1.2);
/** A card charge for a negative balance: no PostedDate either. */
export const debtRecovery = (amount: number) => ({ DebtRecoveryType: "DebtPayment", RecoveryAmount: gbp(amount), OverPaymentCredit: gbp(0), DebtRecoveryItemList: [], ChargeInstrumentList: [{ Description: "Visa", Tail: "4242", Amount: gbp(amount) }] });
export const adhocDisbursement = (postedDate: string, amount: number, type = "Micro Deposit") => ({ TransactionType: type, PostedDate: postedDate, TransactionId: "TX-SECRET", TransactionAmount: gbp(amount) });
export const adsCharge = (postedDate: string) => ({ postedDate, transactionType: "Charge", invoiceId: "INV1", baseValue: gbp(20), taxValue: gbp(4), transactionValue: gbp(24) });

export const group = (id: string, start: string, end: string | null, transfer: string | null, amount: number, o: { beginning?: number; transferStatus?: string } = {}) => ({
  FinancialEventGroupId: id, ProcessingStatus: end ? "Closed" : "Open", FundTransferStatus: o.transferStatus ?? (transfer ? "Succeeded" : "Unknown"),
  ...(o.beginning != null ? { BeginningBalance: gbp(o.beginning) } : {}),
  OriginalTotal: gbp(amount), FundTransferDate: transfer, TraceId: "TRACE-SECRET", AccountTail: "123", FinancialEventGroupStart: start, FinancialEventGroupEnd: end,
});
