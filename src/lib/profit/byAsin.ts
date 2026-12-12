import type { ProfitResult } from "./calc";

/** One product's figures over a period: units, sales, fees, ad spend, landed cost and profit. */
export interface AsinProfit { units: number; sales: number; fees: number; adSpend: number; landed: number; profit: number; landedMissingUnits: number; refunds: number }

/**
 * Per product, the orders between `from` and `to` (UK dates, inclusive), less the ad spend on
 * days with no sale (that spend isn't in any order). Units with no landed cost are counted, and
 * their profit is left out (so the profit is overstated). Pure: MCP's get_profit and All products share it.
 */
export function profitByAsin(result: Pick<ProfitResult, "orders" | "lossDays">, from: string, to: string, only?: string): Map<string, AsinProfit> {
  const inRange = (d: string) => d >= from && d <= to;
  const out = new Map<string, AsinProfit>();
  const get = (asin: string) => out.get(asin) ?? out.set(asin, { units: 0, sales: 0, fees: 0, adSpend: 0, landed: 0, profit: 0, landedMissingUnits: 0, refunds: 0 }).get(asin)!;
  for (const o of result.orders) {
    if (!o.asin || !inRange(o.date) || (only && o.asin !== only)) continue;
    const x = get(o.asin);
    if (o.kind === "refund") x.refunds += o.sales; else x.units += o.units;
    x.sales += o.sales; x.fees += o.fees; x.adSpend += o.adCost; x.landed += o.landed ?? 0;
    if (o.profit == null) x.landedMissingUnits += o.units; else x.profit += o.profit;
  }
  for (const l of result.lossDays) {
    if (!inRange(l.date) || (only && l.asin !== only)) continue;
    const x = get(l.asin);
    x.adSpend += l.adSpend; x.profit -= l.adSpend;
  }
  return out;
}
