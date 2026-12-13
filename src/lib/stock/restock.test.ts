import { describe, expect, it } from "vitest";
import { addDays, byUrgency, contributionMargin, demandRate, fbaDayStates, orderQty, pastDays, planSku, roundToPack, sendQty, storageRate, type DayState, type PlanInput, type SaleDay } from "./restock";

const T = "2026-12-13";
/** `n` units every day for the last `days` days. */
const daily = (n: number, days: number, fba = true): SaleDay[] => pastDays(T, days).map((day) => ({ day, units: n, fba }));
/** These days in one state, the rest in stock. */
const states = (days: Iterable<string>, st: DayState = "out") => new Map<string, DayState>([...days].map((d) => [d, st]));
const NONE = new Map<string, DayState>();

describe("demand rate", () => {
  it("weights 14 days ×0.5, 30 ×0.3, 90 ×0.2, every channel; FBA alongside", () => {
    // 4 a day for the last 14 days, 1 a day before that (to 90 days); 1 a day self-ship on top for 30 days.
    const sales = [...daily(4, 14), ...pastDays(T, 90).slice(14).map((day) => ({ day, units: 1, fba: true })), ...daily(1, 30, false)];
    const r = demandRate(sales, NONE, T);
    const w14 = (14 * 4 + 14) / 14, w30 = (14 * 4 + 16 + 30) / 30, w90 = (14 * 4 + 76 + 30) / 90;
    expect(r.perDay).toBeCloseTo(0.5 * w14 + 0.3 * w30 + 0.2 * w90, 3);
    expect(r.fbaPerDay).toBeCloseTo(0.5 * 4 + 0.3 * ((56 + 16) / 30) + 0.2 * ((56 + 76) / 90), 3);
    expect(r.fba14).toBe(4);
    expect(r.excludedDays).toBe(0);
    // Today's part-day isn't counted.
    expect(demandRate([{ day: T, units: 100, fba: true }], NONE, T).perDay).toBe(0);
    expect(r).toMatchObject({ basis: "weighted", confidence: "high" });
    expect(r.windows.map((w) => w.inStock)).toEqual([14, 30, 90]);
  });

  it("leaves sold-out days out of units and days alike, and says how many", () => {
    // 2 a day, but FBA was out for 10 of the last 14 days (no sales then).
    const outDays = pastDays(T, 10);
    const out = states(outDays);
    const sales = daily(2, 90).filter((s) => !outDays.includes(s.day));
    const r = demandRate(sales, out, T);
    expect(r.perDay).toBe(2);
    expect(r.excludedDays).toBe(10);
    expect(r.windows.map((w) => w.excluded)).toEqual([10, 10, 10]);
    // Counted over the whole window instead, the 14 days would say 0.57 a day.
    expect(demandRate(sales, NONE, T).windows[0].units / 14).toBeCloseTo(0.571, 2);
    // Out for all of the last 30: the 90-day in-stock rate carries it.
    const all30 = pastDays(T, 30);
    expect(demandRate(daily(3, 90).filter((s) => !all30.includes(s.day)), states(all30), T)).toMatchObject({ perDay: 3, basis: "90-day" });
  });

  it("confidence: the 90-day rate under 14 in-stock days in 30; low under 21 in 90", () => {
    // In stock 10 of the last 30 days (a spike: 6 a day), 1 a day on the 60 days before.
    const out20 = pastDays(T, 30).slice(10);
    const sales = [...daily(6, 10), ...pastDays(T, 90).slice(30).map((day) => ({ day, units: 1, fba: true }))];
    const r = demandRate(sales, states(out20), T);
    expect(r.basis).toBe("90-day");
    expect(r.perDay).toBeCloseTo((60 + 60) / 70, 3); // not the weighted rate, which the 10-day spike would lift to ~4.6
    expect(r).toMatchObject({ confidence: "medium", excludedDays: 20 });
    expect(r.windows.map((w) => w.inStock)).toEqual([10, 10, 70]);
    // In stock 15 of the last 90: low.
    const out75 = pastDays(T, 90).slice(15);
    const low = demandRate(daily(2, 15), states(out75), T);
    expect(low).toMatchObject({ confidence: "low", basis: "weighted", perDay: 2 });
    expect(low.windows[2].inStock).toBe(15);
    // One in-stock day in the last 14 (a 7-unit day before selling out) doesn't get the 14-day weight: 30 and 90 days carry it.
    const out13 = pastDays(T, 13);
    const thin = demandRate([{ day: addDays(T, -14), units: 7, fba: true }, ...pastDays(T, 30).slice(14).map((day) => ({ day, units: 1, fba: true })), ...pastDays(T, 90).slice(30).map((day) => ({ day, units: 1, fba: true }))], states(out13), T);
    expect(thin.windows.map((w) => w.inStock)).toEqual([1, 17, 77]);
    expect(thin.basis).toBe("weighted");
    expect(thin.perDay).toBeCloseTo((0.3 * (23 / 17) + 0.2 * (83 / 77)) / 0.5, 3);
    expect(thin.confidence).toBe("medium");
    // Unknown days count in the rate but aren't in-stock days for confidence.
    const unk = demandRate(daily(1, 90), states(pastDays(T, 80), "unknown"), T);
    expect(unk).toMatchObject({ perDay: 1, unknownDays: 80, excludedDays: 0, confidence: "low", basis: "90-day" });
  });

  it("day states: sold out only after launch; before it not launched; no ledger data unknown; a day with FBA sales in stock", () => {
    const of = (m: Map<string, DayState>, st: DayState) => [...m].filter(([, v]) => v === st).map(([d]) => d).sort();
    // 5 at FBA today; 10 received 3 days ago (its first receipt); 5 shipped 1 day ago: the days before are before launch, not sold out.
    const ev = [{ date: addDays(T, -3), quantity: 10 }, { date: addDays(T, -1), quantity: -5 }];
    const a = fbaDayStates({ current: 5, events: ev, days: pastDays(T, 6), firstReceipt: addDays(T, -3) });
    expect(of(a, "not_launched")).toEqual([addDays(T, -6), addDays(T, -5), addDays(T, -4)]);
    expect(of(a, "out")).toEqual([]);
    // Launched earlier (first receipt 10 days ago), the same empty days are sold out.
    expect(of(fbaDayStates({ current: 5, events: ev, days: pastDays(T, 6), firstReceipt: addDays(T, -10) }), "out")).toEqual([addDays(T, -6), addDays(T, -5), addDays(T, -4)]);
    // A first FBA sale also marks the launch; a day with FBA sales is in stock whatever the ledger says.
    const sold = fbaDayStates({ current: 0, events: [], days: pastDays(T, 3), soldDays: [addDays(T, -2)] });
    expect(of(sold, "in")).toEqual([addDays(T, -2)]);
    expect(of(sold, "not_launched")).toEqual([addDays(T, -3)]);
    expect(of(sold, "out")).toEqual([addDays(T, -1)]);
    // Days with no ledger data are unknown, not sold out.
    const gap = fbaDayStates({ current: 0, events: [], days: pastDays(T, 4), firstReceipt: addDays(T, -30), known: (d) => d < addDays(T, -2) });
    expect(of(gap, "unknown")).toEqual([addDays(T, -2), addDays(T, -1)]);
    expect(of(gap, "out")).toEqual([addDays(T, -4), addDays(T, -3)]);
  });
});

describe("rounding", () => {
  it("case packs and MOQ", () => {
    expect(roundToPack(13, 12)).toBe(24);
    expect(roundToPack(13, null)).toBe(13);
    expect(roundToPack(12.2, 1)).toBe(13);
    expect(orderQty(13, 12, null)).toBe(24);
    expect(orderQty(13, 12, 100)).toBe(108);
    expect(orderQty(130, 12, 100)).toBe(132);
    expect(orderQty(0, 12, 100)).toBe(0);
    expect(sendQty(30, 12, 100)).toEqual({ qty: 36, capped: false });
    expect(sendQty(30, 12, 30)).toEqual({ qty: 24, capped: true });
    expect(sendQty(30, 12, 8)).toEqual({ qty: 8, capped: true });
    expect(sendQty(30, 12, 0)).toEqual({ qty: 0, capped: false });
  });
});

const input = (o: Partial<PlanInput> & { perDay?: number; fba?: number } = {}): PlanInput => {
  const perDay = o.perDay ?? 2, fba = o.fba ?? perDay;
  return {
    today: T,
    rate: { perDay, fbaPerDay: fba, fba14: fba, fba30: fba, windows: [], basis: "weighted", confidence: "high", confidenceWhy: "", excludedDays: 0, notLaunchedDays: 0, unknownDays: 0 },
    stock: { fbaSellable: 100, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 },
    pendingToFba: 0, onOrder: 0,
    lead: { supplierDays: 30, transitDays: 5, fbaTransitDays: 3, checkinDays: 7, from: { supplierDays: "item", transitDays: "default", fbaTransitDays: "default", checkinDays: "default" } },
    settings: { safetyDays: 14, targetDays: 60 }, casePack: null, moq: null, unitCost: 2, marginPerUnit: 5, cautious: null, storagePerUnitMonth: 0.05,
    ...o,
  };
};

describe("the plan", () => {
  it("send to FBA: FBA cover under transit + check-in + safety with stock at home", () => {
    // 30 at FBA, 2 a day: 15 days < 3 + 7 + 14 = 24. Home 500: send 60 × 2 − 30 = 90, rounded to cases of 12 → 96, now.
    const p = planSku(input({ stock: { fbaSellable: 30, fbaReserved: 0, fbaInbound: 0, home: 500, tiktokFbt: 0 }, casePack: 12 }));
    expect(p.status).toBe("send_now");
    expect(p.send).toMatchObject({ qty: 96, capped: false, sendBy: T, needDays: 24 });
    expect(p.reorder).toBeNull();
    // 60 at FBA: 30 days, 6 over the 24: send soon, by 6 days from now.
    const soon = planSku(input({ stock: { fbaSellable: 60, fbaReserved: 0, fbaInbound: 0, home: 500, tiktokFbt: 0 } }));
    expect(soon.status).toBe("send_soon");
    expect(soon.send!.sendBy).toBe(addDays(T, 6));
    // What's inbound counts: 30 at FBA and 40 on the way is 35 days.
    expect(planSku(input({ stock: { fbaSellable: 30, fbaReserved: 0, fbaInbound: 40, home: 500, tiktokFbt: 0 } })).send).toBeNull();
    expect(planSku(input({ stock: { fbaSellable: 30, fbaReserved: 0, fbaInbound: 0, home: 500, tiktokFbt: 0 }, pendingToFba: 40 })).send).toBeNull();
    // Nothing at home: no send (a reorder instead).
    const none = planSku(input({ stock: { fbaSellable: 30, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } }));
    expect(none.send).toBeNull();
    expect(none.status).toBe("reorder_now");
  });

  it("reorder: total cover under the full lead time + safety; to the target after the lead time, MOQ and cases; cash", () => {
    // 100 in all, 2 a day: 50 days < 30 + 5 + 3 + 7 + 14 = 59. Qty 2 × (45 + 60) − 100 = 110 → MOQ 200, cases of 24 → 216.
    const p = planSku(input({ casePack: 24, moq: 200 }));
    expect(p.status).toBe("reorder_now");
    expect(p.reorder).toMatchObject({ qty: 216, orderBy: T, fullLeadDays: 45, needDays: 59, cash: 432 });
    // On order counts: 100 more on the way is 100 days.
    expect(planSku(input({ onOrder: 100 })).reorder).toBeNull();
    // 125: 62.5 days, 3.5 over: reorder soon.
    const soon = planSku(input({ stock: { fbaSellable: 125, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } }));
    expect(soon.status).toBe("reorder_soon");
    expect(soon.reorder!.orderBy).toBe(addDays(T, 3));
    expect(p.reorder).toMatchObject({ fullQty: null, cappedWhy: null });
  });

  it("a first order or a low-confidence rate is capped at the cautious days; the full plan alongside", () => {
    // 2 a day, 100 in all, 45 days' lead: the full plan is 2 × (45 + 60) − 100 = 110; cautious 2 × (45 + 30) − 100 = 50.
    const p = planSku(input({ cautious: { days: 30, why: "A first order" } }));
    expect(p.reorder).toMatchObject({ qty: 50, fullQty: 110, cash: 100, cappedWhy: "A first order: capped at 30 days of cover" });
    expect(p.why).toContain("full plan 110");
    // Still rounded to cases and MOQ, and no cap when it changes nothing.
    expect(planSku(input({ cautious: { days: 30, why: "x" }, casePack: 24, moq: 200 })).reorder).toMatchObject({ qty: 216, fullQty: null });
  });

  it("out of stock while selling, overstock with storage, no sales", () => {
    const out = planSku(input({ stock: { fbaSellable: 0, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } }));
    expect(out.status).toBe("out");
    expect(out.daysAtRisk).toBe(45);
    expect(out.atRisk).toBe(450); // 45 days × 2 a day × £5
    // A loss-making unit puts no profit at risk.
    expect(planSku(input({ marginPerUnit: -3, stock: { fbaSellable: 0, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } })).atRisk).toBe(0);
    const over = planSku(input({ perDay: 0.5, stock: { fbaSellable: 80, fbaReserved: 20, fbaInbound: 0, home: 900, tiktokFbt: 0 } }));
    expect(over.status).toBe("overstock");
    expect(over.overstock).toEqual({ fbaUnits: 100, storageMonth: 5 });
    expect(over.totalCoverDays).toBe(2000);
    expect(planSku(input({ perDay: 0 })).status).toBe("no_sales");
  });

  it("sorted by urgency, then £ at risk", () => {
    const row = (name: string, o: Partial<PlanInput> & { perDay?: number }) => ({ name, plan: planSku(input(o)) });
    const rows = [
      row("ok", { stock: { fbaSellable: 400, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } }),
      row("reorder small", { marginPerUnit: 1 }),
      row("out", { stock: { fbaSellable: 0, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } }),
      row("none", { perDay: 0 }),
      row("send", { stock: { fbaSellable: 30, fbaReserved: 0, fbaInbound: 0, home: 500, tiktokFbt: 0 } }),
      row("reorder big", { stock: { fbaSellable: 40, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 }, marginPerUnit: 10 }),
    ];
    expect(byUrgency(rows).map((r) => r.name)).toEqual(["out", "send", "reorder big", "reorder small", "ok", "none"]);
  });
});

describe("contribution margin", () => {
  it("sale price after promotions − Amazon fees − landed cost, before ads; the item's cost when the order has none", () => {
    const o = (p: Partial<{ asin: string; date: string; kind: "sale" | "refund"; units: number; sales: number; promotions: number; fees: number; landed: number | null }>) =>
      ({ asin: "A", date: addDays(T, -5), kind: "sale" as const, units: 1, sales: 20, promotions: 0, fees: 6, landed: 8, ...p });
    const m = contributionMargin([o({}), o({ units: 2, sales: 40, promotions: -2, fees: 12, landed: 16 }), o({ kind: "refund", sales: -20 }), o({ asin: "B" }), o({ date: addDays(T, -200) })], "A", addDays(T, -90), addDays(T, -1), null);
    // (20 + 38 − 18 − 24) / 3 units: ad spend never enters.
    expect(m).toMatchObject({ perUnit: 5.33, price: 19.33, fees: 6, landed: 8, units: 3, landedFrom: "orders" });
    expect(contributionMargin([o({ landed: null })], "A", addDays(T, -90), T, 10)).toMatchObject({ perUnit: 4, landedFrom: "item" });
    expect(contributionMargin([o({ landed: null })], "A", addDays(T, -90), T, null)).toBeNull();
  });
});

describe("storage", () => {
  it("the latest month's fee shared over the units at FBA, the peak rate in Oct–Dec", () => {
    const fees = [{ month: "2026-09", amount: -0.5 }, { month: "2026-12", amount: -4.72 }];
    // December's posting is November's storage: peak.
    expect(storageRate({ fees, fbaUnits: 118, today: T })).toMatchObject({ perUnit: 0.04, month: "2026-11", peak: true });
    // In spring the off-peak month is used (August's, posted in September).
    expect(storageRate({ fees, fbaUnits: 100, today: "2027-04-01" })).toMatchObject({ perUnit: 0.005, month: "2026-08", peak: false });
    expect(storageRate({ fees: [], fbaUnits: 10, today: T }).perUnit).toBeNull();
  });
});
