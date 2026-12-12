/**
 * Sponsored Products, Brands and Display side by side: a campaign's ad type, which rules may propose on SB and SD
 * (proposing only: Auto never acts on them), and how an SB campaign advertising several products has its spend and
 * sales split between them. Pure.
 */
import type { BulkChange } from "./bulk";

export type AdType = "SP" | "SB" | "SD";
export const AD_TYPES: AdType[] = ["SP", "SB", "SD"];
export const AD_TYPE_LABEL: Record<AdType, string> = { SP: "Sponsored Products", SB: "Sponsored Brands", SD: "Sponsored Display" };

/** A campaign's ad type from the report's or file's "type" column ("Sponsored Brands" → SB). */
export function adTypeOf(type: string | null | undefined): AdType {
  const t = (type ?? "").toLowerCase();
  return /brand|^sb$|headline/.test(t) ? "SB" : /display|^sd$/.test(t) ? "SD" : "SP";
}

/** The rules that run on SB and SD entities (proposals only). */
export const SB_SD_RULES = ["negative", "bid_down", "bid_up", "pause", "budget"] as const;

/**
 * A proposal's changes marked with their campaign's ad type, or why the proposal isn't raised for SB/SD (null when it
 * is: SP proposals pass through untouched). SB: keyword and target bids and states, campaign budgets and states, and
 * ad-group negative keywords. SD: target bids and states, campaign budgets and states (SD has no search terms, so no
 * negatives from a rule).
 */
export function tagAdType(rule: string, changes: BulkChange[], adTypeByCampaignId: Map<string, AdType>): { changes: BulkChange[]; adType: AdType } | { drop: string } {
  const types = new Set(changes.map((c) => ("campaignId" in c && typeof c.campaignId === "string" ? adTypeByCampaignId.get(c.campaignId) ?? "SP" : "SP")));
  if (!types.size || (types.size === 1 && types.has("SP"))) return { changes, adType: "SP" };
  if (types.size > 1) return { drop: "mixes ad types" };
  const adType = [...types][0];
  if (!(SB_SD_RULES as readonly string[]).includes(rule)) return { drop: `${rule} doesn't run on ${adType}` };
  for (const c of changes) {
    const ok = adType === "SB"
      ? ["keyword_bid", "keyword_state", "target_bid", "target_state", "campaign_budget", "campaign_state"].includes(c.kind) || (c.kind === "create_negative" && !!c.adGroupId && !/^b0[a-z0-9]{8}$/i.test(c.text.trim()))
      : ["target_bid", "target_state", "campaign_budget", "campaign_state"].includes(c.kind);
    if (!ok) return { drop: `${c.kind.replace(/_/g, " ")} can't be sent for ${adType}` };
  }
  return { adType, changes: changes.map((c) => ({ ...c, adType }) as BulkChange) };
}

/** The ad type a proposal's changes were tagged with (SP when none). */
export const changesAdType = (changes: BulkChange[]): AdType => (changes.find((c) => (c as { adType?: AdType }).adType)as { adType?: AdType } | undefined)?.adType ?? "SP";

/* ===================== spend split ===================== */

export type ShareBasis = "single" | "sales" | "equal";
export interface Share { asin: string; share: number; basis: ShareBasis }

/**
 * How each campaign's spend and sales are attributed to products. A campaign mapped to one ASIN: all of it. An SB
 * campaign whose ads show several products (and isn't mapped to one): by each product's share of the campaign's
 * attributed sales (Amazon's purchased-product report, only the products the ads show), or equally when they sold
 * nothing. Campaigns with neither are left out (unassigned).
 */
export function campaignShares(
  campaigns: { id: string; asin: string | null; asins?: string[] | null; ad_type?: string | null }[],
  purchased: { campaign: string; asin: string; sales: number }[],
): Map<string, Share[]> {
  const out = new Map<string, Share[]>();
  for (const c of campaigns) {
    if (c.asin) { out.set(c.id, [{ asin: c.asin, share: 1, basis: "single" }]); continue; }
    const asins = [...new Set((c.asins ?? []).map((a) => a.toUpperCase()))];
    if (!asins.length) continue;
    if (asins.length === 1) { out.set(c.id, [{ asin: asins[0], share: 1, basis: "single" }]); continue; }
    const sales = new Map(asins.map((a) => [a, 0]));
    for (const p of purchased) if (p.campaign === c.id && sales.has(p.asin.toUpperCase())) sales.set(p.asin.toUpperCase(), sales.get(p.asin.toUpperCase())! + Number(p.sales || 0));
    const total = [...sales.values()].reduce((a, b) => a + b, 0);
    out.set(c.id, total > 0
      ? asins.map((a) => ({ asin: a, share: sales.get(a)! / total, basis: "sales" as const }))
      : asins.map((a) => ({ asin: a, share: 1 / asins.length, basis: "equal" as const })));
  }
  return out;
}

const METRICS = ["impressions", "clicks", "cost", "orders", "sales", "units"] as const;

/** Rows by campaign → rows by product: each row once per product it's shared with, its figures scaled by the share. */
export function spreadRows<T extends { campaign: string }>(rows: T[], shares: Map<string, Share[]>): (T & { asin: string | null; share: number; basis: ShareBasis | null })[] {
  const out: (T & { asin: string | null; share: number; basis: ShareBasis | null })[] = [];
  for (const r of rows) {
    const s = shares.get(r.campaign);
    if (!s?.length) { out.push({ ...r, asin: null, share: 1, basis: null }); continue; }
    for (const x of s) {
      const scaled: Record<string, unknown> = { ...r };
      if (x.share !== 1) for (const m of METRICS) if (typeof scaled[m] === "number") scaled[m] = (scaled[m] as number) * x.share;
      out.push({ ...(scaled as T), asin: x.asin, share: x.share, basis: x.basis });
    }
  }
  return out;
}

export interface TypeSplit { cost: number; sales: number; orders: number; clicks: number; acos: number | null }

/** A product's spend, sales and ACoS per ad type, from its (shared) campaign rows. */
export function splitByType(rows: { campaign: string; cost: number; sales: number; orders?: number; clicks?: number; share?: number }[], typeOf: Map<string, AdType>): Record<AdType, TypeSplit> {
  const out = Object.fromEntries(AD_TYPES.map((t) => [t, { cost: 0, sales: 0, orders: 0, clicks: 0, acos: null }])) as Record<AdType, TypeSplit>;
  for (const r of rows) {
    const t = out[typeOf.get(r.campaign) ?? "SP"];
    t.cost += Number(r.cost || 0); t.sales += Number(r.sales || 0); t.orders += Number(r.orders || 0); t.clicks += Number(r.clicks || 0);
  }
  for (const t of AD_TYPES) {
    const x = out[t];
    x.cost = Math.round(x.cost * 100) / 100; x.sales = Math.round(x.sales * 100) / 100; x.orders = Math.round(x.orders * 100) / 100; x.clicks = Math.round(x.clicks);
    x.acos = x.sales > 0 ? x.cost / x.sales : null;
  }
  return out;
}
