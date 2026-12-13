import { describe, expect, it } from "vitest";
import { addDays, byUrgency, demandRate, fbaOutDays, orderQty, pastDays, planSku, roundToPack, sendQty, storageRate, type PlanInput, type SaleDay } from "./restock";

const T = "2026-12-13";
/** `n` units every day for the last `days` days. */
const daily = (n: number, days: number, fba = true): SaleDay[] => pastDays(T, days).map((day) => ({ day, units: n, fba }));

describe("demand rate", () => {
  it("weights 14 days ×0.5, 30 ×0.3, 90 ×0.2, every channel; FBA alongside", () => {
    // 4 a day for the last 14 days, 1 a day before that (to 90 days); 1 a day self-ship on top for 30 days.
    const sales = [...daily(4, 14), ...pastDays(T, 90).slice(14).map((day) => ({ day, units: 1, fba: true })), ...daily(1, 30, false)];
    const r = demandRate(sales, new Set(), T);
    const w14 = (14 * 4 + 14) / 14, w30 = (14 * 4 + 16 + 30) / 30, w90 = (14 * 4 + 76 + 30) / 90;
    expect(r.perDay).toBeCloseTo(0.5 * w14 + 0.3 * w30 + 0.2 * w90, 3);
    expect(r.fbaPerDay).toBeCloseTo(0.5 * 4 + 0.3 * ((56 + 16) / 30) + 0.2 * ((56 + 76) / 90), 3);
    expect(r.fba14).toBe(4);
    expect(r.excludedDays).toBe(0);
    // Today's part-day isn't counted.
    expect(demandRate([{ day: T, units: 100, fba: true }], new Set(), T).perDay).toBe(0);
  });

  it("leaves sold-out days out of units and days alike, and says how many", () => {
    // 2 a day, but FBA was out for 10 of the last 14 days (no sales then).
    const out = new Set(pastDays(T, 10));
    const sales = daily(2, 90).filter((s) => !out.has(s.day));
    const r = demandRate(sales, out, T);
    expect(r.perDay).toBe(2);
    expect(r.excludedDays).toBe(10);
    expect(r.windows.map((w) => w.excluded)).toEqual([10, 10, 10]);
    // Counted over the whole window instead, the 14 days would say 0.57 a day.
    expect(demandRate(sales, new Set(), T).windows[0].units / 14).toBeCloseTo(0.571, 2);
    // Out for all of the last 30: those windows drop out and the 90 carries the rate.
    const all30 = new Set(pastDays(T, 30));
    expect(demandRate(daily(3, 90).filter((s) => !all30.has(s.day)), all30, T).perDay).toBe(3);
  });

  it("finds the sold-out days from today's count and the ledger", () => {
    // 5 at FBA today; 10 received 3 days ago; 5 shipped 1 day ago; before the receipt there was nothing.
    const out = fbaOutDays({ current: 5, events: [{ date: addDays(T, -3), quantity: 10 }, { date: addDays(T, -1), quantity: -5 }], days: pastDays(T, 6) });
    expect([...out].sort()).toEqual([addDays(T, -6), addDays(T, -5), addDays(T, -4)]);
    // A day FBA sold something wasn't sold out, whatever the ledger is missing.
    const sold = fbaOutDays({ current: 0, events: [], days: pastDays(T, 3), soldDays: [addDays(T, -2)] });
    expect([...sold].sort()).toEqual([addDays(T, -3), addDays(T, -1)]);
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
    rate: { perDay, fbaPerDay: fba, fba14: fba, fba30: fba, windows: [], excludedDays: 0 },
    stock: { fbaSellable: 100, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 },
    pendingToFba: 0, onOrder: 0,
    lead: { supplierDays: 30, transitDays: 5, fbaTransitDays: 3, checkinDays: 7, from: { supplierDays: "item", transitDays: "default", fbaTransitDays: "default", checkinDays: "default" } },
    settings: { safetyDays: 14, targetDays: 60 }, casePack: null, moq: null, unitCost: 2, profitPerUnit: 5, storagePerUnitMonth: 0.05,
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
  });

  it("out of stock while selling, overstock with storage, no sales", () => {
    const out = planSku(input({ stock: { fbaSellable: 0, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } }));
    expect(out.status).toBe("out");
    expect(out.daysAtRisk).toBe(45);
    expect(out.atRisk).toBe(450); // 45 days × 2 a day × £5
    // A loss-making unit puts no profit at risk.
    expect(planSku(input({ profitPerUnit: -3, stock: { fbaSellable: 0, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } })).atRisk).toBe(0);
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
      row("reorder small", { profitPerUnit: 1 }),
      row("out", { stock: { fbaSellable: 0, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 } }),
      row("none", { perDay: 0 }),
      row("send", { stock: { fbaSellable: 30, fbaReserved: 0, fbaInbound: 0, home: 500, tiktokFbt: 0 } }),
      row("reorder big", { stock: { fbaSellable: 40, fbaReserved: 0, fbaInbound: 0, home: 0, tiktokFbt: 0 }, profitPerUnit: 10 }),
    ];
    expect(byUrgency(rows).map((r) => r.name)).toEqual(["out", "send", "reorder big", "reorder small", "ok", "none"]);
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
