import { describe, expect, it } from "vitest";
import { ASIN, SKU, adsCharge, group, refund, reimbursement, shipment, storage, subscription } from "../../test/finFixtures";
import { computeProfit, DEFAULT_VAT, feeCost, rangeTotals, weekOf, type LineIn, type VatSettings } from "./calc";
import { parseEventGroups, parseFinancialEvents } from "./finances";

const NOT_REG: VatSettings = { vatRegistered: false, vatFrom: "2026-10-21", feesIncludeVat: true };
const REG: VatSettings = { vatRegistered: true, vatFrom: "2026-01-01", feesIncludeVat: true };

/** Parse events and work out profit with the ASIN resolved from the SKU. */
function run(ev: Record<string, unknown>, o: { landed?: number | null; vat?: VatSettings; ads?: { asin: string | null; date: string; cost: number }[]; payouts?: ReturnType<typeof parseEventGroups> } = {}) {
  const p = parseFinancialEvents(ev);
  const lines: LineIn[] = p.lines.map((l) => ({ ...l, asin: l.sku === SKU ? ASIN : null }));
  return computeProfit({
    lines, events: p.events.map((e) => ({ ...e, asin: e.asin ?? (e.sku === SKU ? ASIN : null) })),
    ads: o.ads ?? [], landed: new Map([[ASIN, o.landed === undefined ? 3 : o.landed]]), vat: o.vat ?? NOT_REG,
    payouts: (o.payouts ?? []).map((g) => ({ groupId: g.groupId, transferDate: g.transferDate, amount: g.amount, start: g.start, end: g.end })),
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
      AdjustmentEventList: [reimbursement("2026-11-12T00:00:00Z")], ServiceFeeEventList: [subscription("2026-11-01T00:00:00Z"), storage("2026-11-15T00:00:00Z")],
      ProductAdsPaymentEventList: [adsCharge("2026-11-05T00:00:00Z")], SomethingNewEventList: [{ PostedDate: "2026-11-05T00:00:00Z" }],
    });
    expect(events.map((e) => [e.kind, e.amount, e.sku])).toEqual([
      ["subscription", -30, null], ["storage", -1.2, null], ["reimbursement", 4.5, SKU], ["ads", -24, null], ["unparsed", 0, null],
    ]);
    expect(events.at(-1)!.description).toBe("SomethingNewEventList (1 not counted)");
  });

  it("settlements as payouts, without the bank account digits or trace ID", () => {
    const [p] = parseEventGroups([group("G1", "2026-11-01T00:00:00Z", "2026-11-15T00:00:00Z", "2026-11-16T09:00:00Z", 412.5)]);
    expect(p).toEqual({ groupId: "G1", status: "Closed", transferStatus: "Succeeded", start: "2026-11-01T00:00:00Z", end: "2026-11-15T00:00:00Z", transferDate: "2026-11-16T09:00:00Z", amount: 412.5, currency: "GBP" });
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
    const r = run({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z")], ServiceFeeEventList: [subscription("2026-11-01T00:00:00Z")], ProductAdsPaymentEventList: [adsCharge("2026-11-05T00:00:00Z")] });
    expect(r.account.map((a) => [a.kind, a.amount, a.counted])).toEqual([["ads", -24, false], ["subscription", -30, true]]);
    const nov = r.monthly.find((m) => m.period === "2026-11")!;
    // product profit 12.99 − 4.83 − 3 = 5.16; minus the £30 subscription
    expect(nov).toMatchObject({ productProfit: 5.16, accountCosts: 30, net: -24.84 });
  });

  it("reconciles with settlements: payouts in the month next to the proceeds, and the difference", () => {
    const payouts = parseEventGroups([group("G1", "2026-11-01T00:00:00Z", "2026-11-15T00:00:00Z", "2026-11-16T09:00:00Z", 8)]);
    const r = run({ ShipmentEventList: [shipment("202-1", "2026-11-10T10:00:00Z")], ServiceFeeEventList: [storage("2026-11-11T00:00:00Z")] }, { payouts });
    const nov = r.monthly.find((m) => m.period === "2026-11")!;
    expect(nov).toMatchObject({ payouts: 8, proceeds: 6.96, difference: 1.04 }); // 8.16 − 1.20
    expect(rangeTotals(r, "2026-11-01", "2026-11-30").payouts).toBe(8);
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
