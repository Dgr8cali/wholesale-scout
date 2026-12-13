import { describe, expect, it, vi } from "vitest";

const A = "B0H9ZKYYHZ", B = "B0OTHER001";
const order = (asin: string, date: string, sales: number, profit: number | null, units = 1) => ({ asin, date, kind: "sale", units, sales, fees: -3, adCost: 1, landed: profit == null ? null : 2, profit });

vi.mock("./adsOps", () => ({ launchPlans: async () => [], guardThresholds: async () => ({ pauseDays: 3, slowDays: 10 }) }));
vi.mock("./ads", () => ({ adsDashboard: async () => ({ asins: [], looks: {}, campaigns: [], archived: [], imports: 0 }) }));
vi.mock("./listingWatch", () => ({ watchSettings: async () => new Map(), listingsOverview: async () => ({ rows: [{ asin: A, title: "Pill organiser" }, { asin: B, title: "Other" }], run: { lastFinishedAt: null, lastError: null } }) }));
vi.mock("./stock", () => ({ stockForAsins: async () => new Map() }));
vi.mock("./profit", () => ({
  profitResult: async () => ({
    result: {
      orders: [
        order(A, "2026-11-10", 12.5, 3.21), order(A, "2026-12-01", 12.5, -1.1), order(A, "2026-12-12", 25, 4.4, 2),
        order(A, "2026-12-05", 12.5, null), order(B, "2026-12-02", 9, 1),
        { asin: A, date: "2026-12-03", kind: "refund", units: 0, sales: -12.5, fees: 1, adCost: 0, landed: 0, profit: -11.5 },
      ],
      lossDays: [{ asin: A, date: "2026-12-07", adSpend: 4.25 }, { asin: A, date: "2026-10-01", adSpend: 9 }],
    },
  }),
}));

import { presetRange } from "../dateRange";
import { myProducts, productProfit } from "./myProducts";

const NOW = new Date("2026-12-13T10:00:00Z");

describe("profit: All products and the product page agree", () => {
  it.each([
    ["last 30 days", presetRange("30d", "2026-12-13")],
    ["last 7 days", presetRange("7d", "2026-12-13")],
    ["a custom range", { preset: "custom" as const, from: "2026-11-01", to: "2026-12-04" }],
  ])("identical values for %s", async (_, range) => {
    const all = await myProducts(NOW, range);
    const row = all.rows.find((r) => r.asin === A)!;
    const page = await productProfit(A, range, NOW);
    expect(page.known).toBe(true);
    expect(page.profit).toEqual(row.profit);
    expect(all).toMatchObject({ profitFrom: range.from, profitTo: range.to, range });
  });

  it("over the last 30 days: orders, refunds and ad spend on days with no sale; units with no landed cost counted", async () => {
    const p = (await productProfit(A, presetRange("30d", "2026-12-13"), NOW)).profit!;
    // 14 Nov – 13 Dec: −1.10 + 4.40 − 11.50 (refund) − 4.25 (ad spend, no sale); the order with no landed cost left out.
    expect(p).toMatchObject({ profit: -12.45, units: 4, missingCostUnits: 1, refunds: -12.5 });
  });
});
