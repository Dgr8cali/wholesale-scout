import { describe, expect, it } from "vitest";
import { ASIN, SKU, adhocDisbursement, adsCharge, debtRecovery, group, refund, reimbursement, serviceFee, shipment, storage, subscription } from "../../test/finFixtures";
import { computeProfit, DEFAULT_VAT, feeCost, rangeTotals, weekOf, type LineIn, type VatSettings } from "./calc";
import { parseEventGroups, parseFinancialEvents } from "./finances";

const NOT_REG: VatSettings = { vatRegistered: false, vatFrom: "2026-10-21", feesIncludeVat: true };
const REG: VatSettings = { vatRegistered: true, vatFrom: "2026-01-01", feesIncludeVat: true };

/** Parse events and work out profit with the ASIN resolved from the SKU. */
function run(ev: Record<string, unknown>, o: { landed?: number | null; vat?: VatSettings; ads?: { asin: string | null; date: string; cost: number }[]; payouts?: ReturnType<typeof parseEventGroups>; undatedAt?: string; dataFrom?: string; now?: Date } = {}) {
  const p = parseFinancialEvents(ev, o.undatedAt ?? "2026-11-11T12:00:00Z");
  const lines: LineIn[] = p.lines.map((l) => ({ ...l, asin: l.sku === SKU ? ASIN : null }));
  return computeProfit({
    lines, events: p.events.map((e) => ({ ...e, asin: e.asin ?? (e.sku === SKU ? ASIN : null) })),
    ads: o.ads ?? [], landed: new Map([[ASIN, o.landed === undefined ? 3 : o.landed]]), vat: o.vat ?? NOT_REG,
    payouts: (o.payouts ?? []).map((g) => ({ groupId: g.groupId, transferDate: g.transferDate, amount: g.amount, start: g.start, end: g.end, beginning: g.beginning, transferStatus: g.transferStatus })),
    dataFrom: o.dataFrom, now: o.now ?? new Date("2026-12-11T12:00:00Z"),
  });
}

describe("parsing Amazon's financial events", () => {
  it("a normal order: price, referral, FBA fee, other fees, net", () => {
    const { lines } = parseFinancialEvents({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z")] });
    expect(lines).toEqual([expect.objectContaining({ kind: "sale", orderId: "202-1", marketplace: "Amazon.co.uk", sku: SKU, quantity: 1, principal: 12.99, promotions: 0, referral: -1.95, fbaFee: -2.84, otherFees: -0.04, net: 8.16 })]);
    expect(lines[0].fees).toEqual({ Commission: -1.95, FBAPerUnitFulfillmentFee: -2.84, DigitalServicesFee: -0.04 });
  });

  it("a promotion comes off the line", () => {
    const { lines } = parseFinancialEvents({ ShipmentEventList: [shipment("202-2", "2026-11-10T10:00:00Z", { promo: 2 })] });
    expect(lines[0]).toMatchObject({ promotions: -2, net: 6.16 });
  });

  it("a refund: the price back, the referral returned, the refund admin fee", () => {
    const { lines } = parseFinancialEvents({ RefundEventList: [refund("202-1", "2026-11-20T10:00:00Z")] });
    expect(lines).toEqual([expect.objectContaining({ kind: "refund", orderId: "202-1", principal: -12.99, referral: 1.95, refundAdmin: -0.39, net: -11.43 })]);
  });

  it("account events: reimbursement per SKU, subscription, storage, ad charges; unknown lists flagged", () => {
    const { events } = parseFinancialEvents({
      AdjustmentEventList: [reimbursement("2026-11-12T00:00:00Z")], ServiceFeeEventList: [subscription(), storage()],
      ProductAdsPaymentEventList: [adsCharge("2026-11-05T00:00:00Z")], SomethingNewEventList: [{ PostedDate: "2026-11-05T00:00:00Z" }],
    }, "2026-11-11T12:00:00Z");
    expect(events.map((e) => [e.kind, e.amount, e.sku])).toEqual([
      ["subscription", -30, null], ["storage", -1.2, null], ["reimbursement", 4.5, SKU], ["ads", -24, null], ["unparsed", 0, null],
    ]);
    expect(events.at(-1)!.description).toBe("SomethingNewEventList (1 not counted)");
  });

  it("service fees carry no PostedDate in v0: each is dated to the day it was read, with Amazon's fee type as the description", () => {
    const fees = [
      serviceFee("Subscription", -30), serviceFee("FBAStorageFee", -4.72), serviceFee("FBALongTermStorageFee", -2.1),
      serviceFee("FBAInboundTransportationFee", -3.27), serviceFee("FBAInboundTransportationProgramFee", -0.17), serviceFee("FBADisposalFee", -0.89),
      serviceFee("CouponParticipationFee", -2.4), serviceFee("CouponPerformanceFee", -0.48), serviceFee("SomethingElseFee", -1, { FeeDescription: "Amazon's words" }),
    ];
    const { events } = parseFinancialEvents({ ServiceFeeEventList: fees }, "2026-11-04T12:00:00Z");
    expect(events.map((e) => [e.kind, e.description, e.amount, e.postedAt])).toEqual([
      ["subscription", "Subscription", -30, "2026-11-04T12:00:00Z"], ["storage", "FBAStorageFee", -4.72, "2026-11-04T12:00:00Z"],
      ["long_term_storage", "FBALongTermStorageFee", -2.1, "2026-11-04T12:00:00Z"], ["inbound", "FBAInboundTransportationFee", -3.27, "2026-11-04T12:00:00Z"],
      ["inbound", "FBAInboundTransportationProgramFee", -0.17, "2026-11-04T12:00:00Z"], ["disposal", "FBADisposalFee", -0.89, "2026-11-04T12:00:00Z"],
      ["coupon_deal", "CouponParticipationFee", -2.4, "2026-11-04T12:00:00Z"], ["coupon_deal", "CouponPerformanceFee", -0.48, "2026-11-04T12:00:00Z"],
      ["other", "SomethingElseFee · Amazon's words", -1, "2026-11-04T12:00:00Z"],
    ]);
    // ...and every one of them is an account cost.
    const r = run({ ServiceFeeEventList: fees }, { undatedAt: "2026-11-04T12:00:00Z" });
    expect(r.account.every((a) => a.counted)).toBe(true);
    expect(r.monthly[0]).toMatchObject({ period: "2026-11", accountCosts: 45.03, net: -45.03 });
  });

  it("debt recovery (card charged for a negative balance): no PostedDate, a balance move, not a cost", () => {
    const { events } = parseFinancialEvents({ DebtRecoveryEventList: [debtRecovery(36.64)] }, "2026-10-20T12:00:00Z");
    expect(events).toEqual([expect.objectContaining({ kind: "balance", amount: 36.64, postedAt: "2026-10-20T12:00:00Z", description: "Debt recovery · DebtPayment (card charged for a negative balance)" })]);
    expect(JSON.stringify(events)).not.toMatch(/4242|Visa/);
    const r = run({ DebtRecoveryEventList: [debtRecovery(36.64)] }, { undatedAt: "2026-10-20T12:00:00Z" });
    expect(r.account[0]).toMatchObject({ kind: "balance", counted: false });
    expect(r.monthly[0]).toMatchObject({ accountCosts: 0, transfers: 36.64, proceeds: 0 });
  });

  it("adhoc disbursement (e.g. Amazon's £0.01 bank check): classified and shown, a balance move, not a cost", () => {
    const { events } = parseFinancialEvents({ AdhocDisbursementEventList: [adhocDisbursement("2026-09-10T08:00:00Z", -0.01)] });
    expect(events).toEqual([expect.objectContaining({ kind: "balance", amount: -0.01, postedAt: "2026-09-10T08:00:00Z", description: "Adhoc disbursement · Micro Deposit" })]);
    expect(JSON.stringify(events)).not.toMatch(/TX-SECRET/);
    expect(events.some((e) => e.kind === "unparsed")).toBe(false);
  });

  it("settlements as payouts, without the bank account digits or trace ID", () => {
    const [p] = parseEventGroups([group("G1", "2026-11-01T00:00:00Z", "2026-11-15T00:00:00Z", "2026-11-16T09:00:00Z", 412.5)]);
    expect(p).toEqual({ groupId: "G1", beginning: null, status: "Closed", transferStatus: "Succeeded", start: "2026-11-01T00:00:00Z", end: "2026-11-15T00:00:00Z", transferDate: "2026-11-16T09:00:00Z", amount: 412.5, currency: "GBP" });
    expect(parseEventGroups([group("G2", "2026-10-15T00:00:00Z", "2026-10-29T00:00:00Z", "2026-10-30T00:00:00Z", 5.14, { beginning: -36.64 })])[0].beginning).toBe(-36.64);
    expect(JSON.stringify(p)).not.toMatch(/123|TRACE/);
  });
});

describe("profit", () => {
  it("per order line: sale − promotions − fees − landed cost × units", () => {
    const r = run({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z", { qty: 2, principal: 25.98, promo: 2 })] });
    // 25.98 − 2 − (1.95 + 2.84 + 0.04) − 3 × 2 = 13.15
    expect(r.orders[0]).toMatchObject({ kind: "sale", units: 2, sales: 25.98, promotions: -2, fees: 4.83, landed: 6, adCost: 0, profit: 13.15 });
    expect(r.weeks[0]).toMatchObject({ product: ASIN, week: "2026-11-09", units: 2, sales: 25.98, promotions: 2, fees: 4.83, landed: 6, profit: 13.15 });
    expect(r.weeks[0].margin).toBeCloseTo(13.15 / 25.98);
    expect(r.weeks[0].profitPerUnit).toBeCloseTo(6.575, 1);
  });

  it("a refund counts against the product in the week it posts (landed cost not given back)", () => {
    const r = run({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z")], RefundEventList: [refund("202-1", "2026-11-20T10:00:00Z")] });
    const later = r.weeks.find((w) => w.week === "2026-11-16")!;
    expect(later).toMatchObject({ units: 0, refunds: 11.43, landed: 0, profit: -11.43 });
    expect(r.orders.find((o) => o.kind === "refund")).toMatchObject({ profit: -11.43, landed: 0 });
  });

  it("a reimbursement for the product adds to its week", () => {
    const r = run({ AdjustmentEventList: [reimbursement("2026-11-12T00:00:00Z")] });
    expect(r.weeks[0]).toMatchObject({ product: ASIN, reimbursements: 4.5, profit: 4.5 });
    expect(r.account).toEqual([]);
  });

  it("account-level fees come off net profit; ad charges are listed but not counted twice", () => {
    const r = run({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z")], ServiceFeeEventList: [subscription()], ProductAdsPaymentEventList: [adsCharge("2026-11-05T00:00:00Z")] }, { undatedAt: "2026-11-01T12:00:00Z" });
    expect(r.account.map((a) => [a.kind, a.amount, a.counted])).toEqual([["ads", -24, false], ["subscription", -30, true]]);
    const nov = r.monthly.find((m) => m.period === "2026-11")!;
    // product profit 12.99 − 4.83 − 3 = 5.16; minus the £30 subscription
    expect(nov).toMatchObject({ productProfit: 5.16, accountCosts: 30, net: -24.84 });
  });

  it("reconciles: proceeds + ad charges + card top-ups − payouts − change in unpaid balance leaves nothing unexplained", () => {
    // Oct: a sale, an ad charge and an inbound fee leave the settlement negative (not paid out, carried over);
    // the card is charged for it in the next settlement, which is paid out on 13 Nov.
    const payouts = parseEventGroups([
      group("G1", "2026-09-30T23:00:00Z", "2026-10-15T00:00:00Z", "2026-10-16T00:00:00Z", -18.11, { beginning: 0, transferStatus: "Succeeded" }),
      group("G2", "2026-10-15T00:00:00Z", "2026-11-12T00:00:00Z", "2026-11-13T09:00:00Z", 8.16, { beginning: -18.11 }),
      group("G3", "2026-11-12T00:00:00Z", null, null, -1.2, { beginning: 0 }),
    ]);
    const ev = {
      ShipmentEventList: [shipment("202-1", "2026-10-05T10:00:00Z"), shipment("202-2", "2026-11-02T10:00:00Z")],
      ProductAdsPaymentEventList: [adsCharge("2026-10-08T00:00:00Z")],
      ServiceFeeEventList: [serviceFee("FBAInboundTransportationFee", -2.27, { PostedDate: "2026-10-09T00:00:00Z" }), serviceFee("FBAStorageFee", -1.2, { PostedDate: "2026-11-20T00:00:00Z" })],
      DebtRecoveryEventList: [{ ...debtRecovery(18.11), PostedDate: "2026-10-20T00:00:00Z" }],
    };
    const r = run(ev, { payouts, dataFrom: "2026-09-01T00:00:00Z" });
    const oct = r.monthly.find((m) => m.period === "2026-10")!, nov = r.monthly.find((m) => m.period === "2026-11")!;
    // The negative settlement is not a payout.
    expect(oct).toMatchObject({ proceeds: 5.89, adCharges: -24, transfers: 18.11, payouts: 0, balanceChange: 0, unexplained: 0 });
    expect(nov).toMatchObject({ proceeds: 6.96, adCharges: 0, transfers: 0, payouts: 8.16, balanceChange: -1.2, unexplained: 0 });
    expect(rangeTotals(r, "2026-11-01", "2026-11-30").payouts).toBe(8.16);
    // Each settlement checked against Amazon's total.
    expect(r.settlements.map((s) => [s.groupId, s.paid, s.expected, s.amazonTotal, s.difference])).toEqual([
      ["G3", false, -1.2, -1.2, 0], ["G2", true, 8.16, 8.16, 0], ["G1", false, -18.11, -18.11, 0],
    ]);
  });

  it("a gap the events don't explain shows as unexplained; no settlement data, no figure", () => {
    const payouts = parseEventGroups([group("G1", "2026-11-01T00:00:00Z", "2026-11-15T00:00:00Z", "2026-11-16T09:00:00Z", 6.16, { beginning: 0 })]);
    const r = run({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z")] }, { payouts, dataFrom: "2026-10-01T00:00:00Z" });
    expect(r.settlements[0]).toMatchObject({ expected: 8.16, amazonTotal: 6.16, difference: -2 });
    expect(r.monthly[0]).toMatchObject({ payouts: 6.16, unexplained: null }); // 30 Nov is past the last settlement
    const r2 = run({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z")] }, { payouts: parseEventGroups([group("G1", "2026-11-01T00:00:00Z", "2026-11-15T00:00:00Z", "2026-11-16T09:00:00Z", 8.16, { beginning: 0 })]), dataFrom: "2026-11-05T00:00:00Z" });
    expect(r2.settlements[0]).toMatchObject({ expected: null, difference: null }); // starts before the stored data
  });

  it("ad spend is spread over that day's orders by units; a day with spend and no orders is a loss day", () => {
    const r = run({ ShipmentEventList: [shipment("A", "2026-11-10T10:00:00Z", { qty: 1 }), shipment("B", "2026-11-10T15:00:00Z", { qty: 3, principal: 38.97 })] },
      { ads: [{ asin: ASIN, date: "2026-11-10", cost: 10 }, { asin: ASIN, date: "2026-11-11", cost: 5 }, { asin: null, date: "2026-11-10", cost: 2 }] });
    // Not registered: ad spend + 20% → £12 that day, £6 the next.
    expect(r.orders.find((o) => o.orderId === "A")!.adCost).toBe(3);
    expect(r.orders.find((o) => o.orderId === "B")!.adCost).toBe(9);
    expect(r.lossDays).toEqual([{ asin: ASIN, date: "2026-11-11", adSpend: 6 }]);
    expect(r.weeks[0].adSpend).toBe(18);
    expect(r.account).toEqual([expect.objectContaining({ kind: "ads_unmapped", amount: -2.4, counted: true })]);
    expect(r.weeks[0].tacos).toBeCloseTo(18 / (12.99 + 38.97));
  });

  it("missing landed cost: flagged, never taken as zero silently", () => {
    const r = run({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z")] }, { landed: null });
    expect(r.orders[0]).toMatchObject({ landed: null, profit: null });
    expect(r.weeks[0]).toMatchObject({ landedMissingUnits: 1, landed: 0 });
    expect(r.missingLanded).toEqual([{ sku: SKU, asin: ASIN, units: 1 }]);
    expect(rangeTotals(r, "2026-11-01", "2026-11-30").landedMissingUnits).toBe(1);
  });

  it("orders for another channel (multi-channel fulfilment) are kept apart and get no ad spend", () => {
    const r = run({ ShipmentEventList: [shipment("S01-1", "2026-11-10T10:00:00Z", { marketplace: "Non-Amazon" })] }, { ads: [{ asin: ASIN, date: "2026-11-10", cost: 10 }] });
    expect(r.orders[0]).toMatchObject({ channel: "other", adCost: 0 });
    expect(r.weeks.map((w) => [w.channel, w.units, w.adSpend])).toEqual([["amazon", 0, 12], ["other", 1, 0]]);
  });
});

describe("VAT", () => {
  it("not registered: sales in full, fees as Amazon took them, ad spend + 20%", () => {
    const r = run({ ShipmentEventList: [shipment("A", "2026-11-10T10:00:00Z")] }, { ads: [{ asin: ASIN, date: "2026-11-10", cost: 10 }], vat: NOT_REG });
    expect(r.orders[0]).toMatchObject({ sales: 12.99, fees: 4.83, adCost: 12 });
  });

  it("not registered, fee amounts net: 20% added to fees", () => {
    const r = run({ ShipmentEventList: [shipment("A", "2026-11-10T10:00:00Z")] }, { vat: { ...NOT_REG, feesIncludeVat: false } });
    expect(r.orders[0].fees).toBe(5.8); // 4.83 × 1.2
  });

  it("registered: sales and fees without VAT, ad spend as reported", () => {
    const r = run({ ShipmentEventList: [shipment("A", "2026-11-10T10:00:00Z")] }, { ads: [{ asin: ASIN, date: "2026-11-10", cost: 10 }], vat: REG });
    expect(r.orders[0]).toMatchObject({ sales: 10.83, fees: 4.03, adCost: 10 });
  });

  it("the status flips on the date: registered before 21 Oct 2026, not after (the default)", () => {
    expect(feeCost(-12, "2026-10-20", DEFAULT_VAT)).toBeCloseTo(-10);
    expect(feeCost(-12, "2026-10-21", DEFAULT_VAT)).toBe(-12);
  });

  it("weeks start on Monday (UK dates)", () => {
    expect(weekOf("2026-11-15")).toBe("2026-11-09"); // a Sunday
    expect(weekOf("2026-11-16")).toBe("2026-11-16");
  });
});
