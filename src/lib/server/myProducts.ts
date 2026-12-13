import "server-only";
import { ukDate } from "../adsapi/reports";
import type { Goal } from "../ads/goals";
import type { AlertKind } from "../listingWatch/kinds";
import { DEFAULT_PRESET, presetRange, type DateRange } from "../dateRange";
import { profitByAsin, type AsinProfit } from "../profit/byAsin";
import { adsDashboard } from "./ads";
import { guardThresholds, launchPlans } from "./adsOps";
import { db } from "./db";
import { listingsOverview, type ListingRow } from "./listingWatch";
import { profitResult } from "./profit";
import { stockForAsins } from "./stock";
import { listingScores } from "./listingOptimiser";
import { competitorCounts } from "./competitors";
import { watchSettings } from "./listingWatch";
import { businessSettings } from "./business";
import { listingScope } from "../listing/optimiser";

/** One of my Amazon products, for All products: its listing, ads, stock, profit and alerts in one row. */
export interface MyProductRow {
  asin: string; title: string | null; image: string | null;
  type: ListingRow["type"] | null; goal: Goal;
  /** Stock (lib/stock/cover: FBA sellable + reserved + inbound + home + TikTok FBT) and days of cover at the last 30 days' rate. */
  stock: { total: number; fbaSellable: number; reserved: number; inbound: number; home: number; tiktokFbt: number; perDay: number; daysOfCover: number | null; fbaPerDay: number; fbaDaysOfCover: number | null } | null;
  buyBox: ListingRow["buyBox"] | null; offers: number | null; myPrice: number | null; lowestPrice: number | null;
  /** Ads over everything imported or pulled (adFrom – adTo). ACoS is a fraction. */
  ads: { campaigns: number; spend: number; sales: number; acos: number | null; targetAcos: number; breakEvenAcos: number | null; from: string | null; to: string | null; phase: "launch" | "steady" } | null;
  /** Over the range asked for (profitFrom – profitTo) from Amazon's settlements; null when there are none to read. */
  profit: ProductProfit | null;
  openAlerts: number; alertKinds: AlertKind[]; needsAttention: boolean; reasons: string[];
  autoApply: boolean; autoApplyDays: number[] | null;
  /** A launch plan and no campaign data yet. */
  launching: boolean;
  /** The listing optimiser's score (as last read), Amazon's open issues, and whether WS may edit it (own brand). */
  listing: { score: number | null; issues: number; editable: boolean } | null;
  /** Competitors tracked (Step 7.5). */
  competitors: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** A product's profit over a range: what All products and the product page both show. */
export interface ProductProfit { profit: number; sales: number; fees: number; adSpend: number; landed: number; refunds: number; units: number; missingCostUnits: number }
const toProfit = (p: AsinProfit | undefined): ProductProfit => ({
  profit: r2(p?.profit ?? 0), sales: r2(p?.sales ?? 0), fees: r2(p?.fees ?? 0), adSpend: r2(p?.adSpend ?? 0), landed: r2(p?.landed ?? 0), refunds: r2(p?.refunds ?? 0),
  units: p?.units ?? 0, missingCostUnits: p?.landedMissingUnits ?? 0,
});

/** Profit per product over a range, from Amazon's settlements (Profit's own figures); null when there are none to read. */
async function profitForRange(range: DateRange, now: Date): Promise<Map<string, AsinProfit> | null> {
  return profitResult(now).then((p) => profitByAsin(p.result, range.from, range.to)).catch(() => null);
}

/** One product's profit over a range: the same function and rounding as All products' rows. */
export async function productProfit(asin: string, range: DateRange, now = new Date()): Promise<{ range: DateRange; known: boolean; profit: ProductProfit | null }> {
  const m = await profitForRange(range, now);
  return { range, known: m != null, profit: m ? toProfit(m.get(asin)) : null };
}

/**
 * Every Amazon product of mine: the listings the app watches (FBA stock, ads or sales in 30 days),
 * the products with ad campaigns, and those with a launch plan. Read-only.
 */
export async function myProducts(now = new Date(), range: DateRange = presetRange(DEFAULT_PRESET, ukDate(now))) {
  const plans = new Set((await launchPlans()).map((p) => p.asin));
  const [listings, d] = await Promise.all([listingsOverview(now), adsDashboard([...plans])]);
  const asins = [...new Set([...listings.rows.map((r) => r.asin), ...d.asins.map((a) => a.asin), ...plans])];
  const [stock, profit, guard, scores, types, biz, comps] = await Promise.all([stockForAsins(asins), profitForRange(range, now), guardThresholds(), listingScores().catch(() => new Map()), watchSettings(asins).catch(() => new Map()), businessSettings().catch(() => ({ myBrands: [] as string[] })), competitorCounts().catch(() => new Map<string, number>())]);
  const listing = new Map(listings.rows.map((r) => [r.asin, r]));
  const ads = new Map(d.asins.map((a) => [a.asin, a]));
  const rows = asins.map((asin): MyProductRow => {
    const l = listing.get(asin), a = ads.get(asin), s = stock.get(asin), p = profit?.get(asin);
    return {
      asin, title: d.looks[asin]?.title ?? a?.title ?? l?.title ?? null, image: d.looks[asin]?.image ?? null,
      type: l?.type ?? null, goal: a?.goal?.goal ?? l?.goal ?? "custom",
      stock: s ? { total: s.total, fbaSellable: s.fbaSellable, reserved: s.fbaReserved, inbound: s.fbaInbound, home: s.home, tiktokFbt: s.tiktokFbt, perDay: s.perDay, daysOfCover: s.daysOfCover, fbaPerDay: s.fbaPerDay, fbaDaysOfCover: s.fbaDaysOfCover } : null,
      buyBox: l?.buyBox ?? null, offers: l?.offers ?? null, myPrice: l?.myPrice ?? null, lowestPrice: l?.lowestPrice ?? null,
      ads: a ? {
        campaigns: a.campaigns, spend: r2(a.totals.cost), sales: r2(a.totals.sales), acos: a.ratios.acos, targetAcos: a.targetAcos,
        breakEvenAcos: a.economics.breakEvenAcos, from: a.from, to: a.to, phase: a.phase,
      } : null,
      profit: profit ? toProfit(p) : null,
      openAlerts: l?.openAlerts ?? 0, alertKinds: l?.alertKinds ?? [], needsAttention: l?.needsAttention ?? false, reasons: l?.reasons ?? [],
      autoApply: !!a?.autoApply, autoApplyDays: a?.autoApplyDays ?? null,
      launching: !a && plans.has(asin),
      competitors: comps.get(asin) ?? 0,
      listing: (() => {
        const sc = scores.get(asin);
        if (!sc) return null;
        return { score: sc.score, issues: sc.errors, editable: listingScope({ type: types.get(asin)?.type ?? "wholesale", brand: sc.brand, myBrands: biz.myBrands }).editable };
      })(),
    };
  });
  rows.sort((x, y) => (y.ads?.spend ?? 0) - (x.ads?.spend ?? 0) || (y.stock?.total ?? 0) - (x.stock?.total ?? 0) || x.asin.localeCompare(y.asin));
  // The campaigns no product owns yet (to assign), and the archived ones.
  const unassigned = d.campaigns.filter((c) => !c.asin && !c.shares?.length);
  return { rows, run: listings.run, range, guard, profitFrom: range.from, profitTo: range.to, profitKnown: profit != null, unassigned, archived: d.archived, imports: d.imports };
}

/**
 * Whether an ASIN is one of mine (an Ads product, a campaign's or launch plan's product, or one in
 * the FBA inventory): its page is the product page; anything else is a sourced product.
 */
export async function isMyProduct(asin: string): Promise<boolean> {
  const d = db();
  const checks = await Promise.all([
    d.from("ads_products").select("asin", { count: "exact", head: true }).eq("asin", asin),
    d.from("ads_campaigns").select("id", { count: "exact", head: true }).eq("asin", asin),
    d.from("ads_launch_plans").select("asin", { count: "exact", head: true }).eq("asin", asin),
    d.from("amazon_inventory").select("sku", { count: "exact", head: true }).eq("asin", asin),
  ]);
  return checks.some((c) => !c.error && (c.count ?? 0) > 0);
}
