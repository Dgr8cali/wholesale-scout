import "server-only";
import { ukDate } from "../adsapi/reports";
import type { Goal } from "../ads/goals";
import type { AlertKind } from "../listingWatch/kinds";
import { profitByAsin } from "../profit/byAsin";
import { adsDashboard } from "./ads";
import { launchPlans } from "./adsOps";
import { db } from "./db";
import { listingsOverview, type ListingRow } from "./listingWatch";
import { profitResult } from "./profit";
import { stockForAsins } from "./stock";

/** One of my Amazon products, for All products: its listing, ads, stock, profit and alerts in one row. */
export interface MyProductRow {
  asin: string; title: string | null; image: string | null;
  type: ListingRow["type"] | null; goal: Goal;
  /** Stock: FBA sellable + reserved + inbound + home + TikTok FBT, and days of cover at the last 30 days' rate. */
  stock: { total: number; fbaSellable: number; inbound: number; perDay: number; daysOfCover: number | null } | null;
  buyBox: ListingRow["buyBox"] | null; offers: number | null; myPrice: number | null; lowestPrice: number | null;
  /** Ads over everything imported or pulled (adFrom – adTo). ACoS is a fraction. */
  ads: { campaigns: number; spend: number; sales: number; acos: number | null; targetAcos: number; breakEvenAcos: number | null; from: string | null; to: string | null; phase: "launch" | "steady" } | null;
  /** The last 30 days from Amazon's settlements; null when there are no settlements to read. */
  profit30: { profit: number; sales: number; units: number; missingCostUnits: number } | null;
  openAlerts: number; alertKinds: AlertKind[]; needsAttention: boolean; reasons: string[];
  autoApply: boolean; autoApplyDays: number[] | null;
  /** A launch plan and no campaign data yet. */
  launching: boolean;
}

const addDays = (date: string, n: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Every Amazon product of mine: the listings the app watches (FBA stock, ads or sales in 30 days),
 * the products with ad campaigns, and those with a launch plan. Read-only.
 */
export async function myProducts(now = new Date()) {
  const plans = new Set((await launchPlans()).map((p) => p.asin));
  const [listings, d] = await Promise.all([listingsOverview(now), adsDashboard([...plans])]);
  const asins = [...new Set([...listings.rows.map((r) => r.asin), ...d.asins.map((a) => a.asin), ...plans])];
  const to = ukDate(now), from = addDays(to, -29);
  const [stock, profit] = await Promise.all([
    stockForAsins(asins),
    profitResult(now).then((p) => profitByAsin(p.result, from, to)).catch(() => null),
  ]);
  const listing = new Map(listings.rows.map((r) => [r.asin, r]));
  const ads = new Map(d.asins.map((a) => [a.asin, a]));
  const rows = asins.map((asin): MyProductRow => {
    const l = listing.get(asin), a = ads.get(asin), s = stock.get(asin), p = profit?.get(asin);
    return {
      asin, title: d.looks[asin]?.title ?? a?.title ?? l?.title ?? null, image: d.looks[asin]?.image ?? null,
      type: l?.type ?? null, goal: a?.goal?.goal ?? l?.goal ?? "custom",
      stock: s ? { total: s.total, fbaSellable: s.fbaSellable, inbound: s.fbaInbound, perDay: s.perDay, daysOfCover: s.daysOfCover } : null,
      buyBox: l?.buyBox ?? null, offers: l?.offers ?? null, myPrice: l?.myPrice ?? null, lowestPrice: l?.lowestPrice ?? null,
      ads: a ? {
        campaigns: a.campaigns, spend: r2(a.totals.cost), sales: r2(a.totals.sales), acos: a.ratios.acos, targetAcos: a.targetAcos,
        breakEvenAcos: a.economics.breakEvenAcos, from: a.from, to: a.to, phase: a.phase,
      } : null,
      profit30: profit ? { profit: r2(p?.profit ?? 0), sales: r2(p?.sales ?? 0), units: p?.units ?? 0, missingCostUnits: p?.landedMissingUnits ?? 0 } : null,
      openAlerts: l?.openAlerts ?? 0, alertKinds: l?.alertKinds ?? [], needsAttention: l?.needsAttention ?? false, reasons: l?.reasons ?? [],
      autoApply: !!a?.autoApply, autoApplyDays: a?.autoApplyDays ?? null,
      launching: !a && plans.has(asin),
    };
  });
  rows.sort((x, y) => (y.ads?.spend ?? 0) - (x.ads?.spend ?? 0) || (y.stock?.total ?? 0) - (x.stock?.total ?? 0) || x.asin.localeCompare(y.asin));
  // The campaigns no product owns yet (to assign), and the archived ones.
  const unassigned = d.campaigns.filter((c) => !c.asin && !c.shares?.length);
  return { rows, run: listings.run, profitFrom: from, profitTo: to, profitKnown: profit != null, unassigned, archived: d.archived, imports: d.imports };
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
