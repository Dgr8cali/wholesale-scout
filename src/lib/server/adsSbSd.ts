import "server-only";
/**
 * Sponsored Brands and Display structure: what WS knows of those campaigns comes from a daily read of
 * Amazon's entities (campaigns, ad groups, ads, keywords, targets, negatives), stored in the same
 * tables as Sponsored Products with the campaign's ad_type. Read-only: nothing here writes to Amazon.
 * An account without SB or SD (no Brand Registry, no access) is a normal answer, not an alarm.
 */
import { isTokenRejected } from "../adsapi/client";
import { sbsdList } from "../adsapi/sbsd";
import type { SpContext } from "../adsapi/sp";
import { campaignIdsOf, TYPE_NAME } from "./adsApiStore";
import { adsSession, markNeedsReconnect, setStructureRead } from "./adsConnection";
import { chunks, db, must } from "./db";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const LIVE = ["enabled", "paused"] as ("enabled" | "paused")[];
/** "exact" → "Exact", "negativePhrase" → "Negative phrase": as the bulk file and the SP reports write them. */
const matchName = (m: unknown) => { const t = String(m ?? "").replace(/([A-Z])/g, " $1").trim().toLowerCase(); return t ? t[0].toUpperCase() + t.slice(1) : ""; };

export interface StructureRead { sb: { campaigns: number; keywords: number; targets: number } | null; sd: { campaigns: number; targets: number } | null; errors: string[] }

/** A targeting expression as text ("asinSameAs=B0…; lookback=30"), for the Keywords page and the change log. */
export function expressionText(e: unknown): string {
  const parts = (Array.isArray(e) ? e : []) as { type?: string; value?: unknown }[];
  return parts.map((p) => Array.isArray(p.value) ? `${p.type}(${expressionText(p.value)})` : p.value == null ? String(p.type) : `${p.type}=${p.value}`).join("; ");
}

/** Read both ad types; each on its own, so SD still comes in when SB is refused and the other way round. */
export async function readSbSdStructure(opts: { f?: typeof fetch; now?: Date } = {}): Promise<StructureRead> {
  const now = opts.now ?? new Date();
  let session;
  try { session = await adsSession(opts.f); } catch (e) { if (isTokenRejected(e)) await markNeedsReconnect(message(e)); throw e; }
  if (!session.profileId) throw new Error("Choose the UK profile first");
  const ctx: SpContext = { env: session.env, token: session.token, profileId: session.profileId, f: opts.f };
  const out: StructureRead = { sb: null, sd: null, errors: [] };
  try { out.sb = await readSb(ctx); } catch (e) { if (isTokenRejected(e)) { await markNeedsReconnect(message(e)); throw e; } out.errors.push(`Sponsored Brands: ${message(e)}`); }
  try { out.sd = await readSd(ctx); } catch (e) { if (isTokenRejected(e)) { await markNeedsReconnect(message(e)); throw e; } out.errors.push(`Sponsored Display: ${message(e)}`); }
  await setStructureRead(now.toISOString(), out.errors.length ? out.errors.join(" · ") : null);
  return out;
}

const upsert = async (table: string, rows: Record<string, unknown>[], onConflict: string) => {
  for (const c of chunks(rows, 200)) if (c.length) must(await db().from(table).upsert(c, { onConflict }), `save ${table}`);
};

/** Campaigns into ads_campaigns (ad_type from the type name), with their advertised ASINs, format and cost type. */
async function saveCampaigns(type: "SB" | "SD", camps: Map<string, Record<string, unknown>>, asins: Map<string, Set<string>>, format: (c: Record<string, unknown>) => string | null): Promise<Map<string, string>> {
  const rows = [...camps.values()].map((c) => ({ campaignId: String(c.campaignId), campaignName: String(c.name ?? c.campaignId) }));
  const uuid = await campaignIdsOf(rows, TYPE_NAME[type], ((r: { campaignId: string }) => {
    const c = camps.get(r.campaignId)!;
    return { state: c.state == null ? null : String(c.state).toLowerCase(), budget: (c.budget as { budget?: number } | undefined)?.budget ?? null };
  }) as never);
  for (const [campaignId, id] of uuid) {
    const c = camps.get(campaignId)!, list = [...(asins.get(campaignId) ?? [])].sort();
    const cur = must(await db().from("ads_campaigns").select("asin, asin_source").eq("id", id).single(), "campaign") as { asin: string | null; asin_source: string | null };
    const patch: Record<string, unknown> = { asins: list.length ? list : null, ad_format: format(c), cost_type: c.costType == null ? null : String(c.costType).toLowerCase(), ad_type: type };
    // One advertised ASIN maps the campaign to it, as SP's product ads do; a manual mapping stands.
    if (list.length === 1 && cur.asin_source !== "manual" && (cur.asin !== list[0] || cur.asin_source !== "product_ad")) Object.assign(patch, { asin: list[0], asin_source: "product_ad" });
    must(await db().from("ads_campaigns").update(patch).eq("id", id), "save campaign structure");
  }
  return uuid;
}

async function saveAdGroups(groups: Map<string, Record<string, unknown>>, uuid: Map<string, string>) {
  await upsert("ads_ad_groups", [...groups.values()].filter((g) => uuid.has(String(g.campaignId))).map((g) => ({
    ad_group_id: String(g.adGroupId), campaign: uuid.get(String(g.campaignId))!, name: g.name == null ? null : String(g.name),
    ...(g.defaultBid != null ? { default_bid: Number(g.defaultBid) } : {}), state: g.state == null ? null : String(g.state).toLowerCase(),
  })), "ad_group_id");
}

async function saveTargets(targets: Map<string, Record<string, unknown>>, campaignOf: (t: Record<string, unknown>) => string | undefined) {
  await upsert("ads_product_targets", [...targets.values()].flatMap((t) => {
    const campaign = campaignOf(t);
    return campaign ? [{ target_id: String(t.targetId), campaign, ad_group_id: String(t.adGroupId), expression: expressionText(t.expressions ?? t.expression), ...(t.bid != null ? { bid: Number(t.bid) } : {}), state: String(t.state ?? "").toLowerCase() || null, source: "api" }] : [];
  }), "target_id");
}

async function readSb(ctx: SpContext): Promise<NonNullable<StructureRead["sb"]>> {
  const camps = await sbsdList(ctx, "sbCampaigns");
  if (!camps.size) return { campaigns: 0, keywords: 0, targets: 0 };
  const ids = [...camps.keys()];
  const ads = await sbsdList(ctx, "sbAds", { campaignIds: ids });
  const asins = new Map<string, Set<string>>(), formats = new Map<string, Set<string>>();
  for (const a of ads.values()) {
    const cid = String(a.campaignId), cr = (a.creative ?? {}) as { asins?: string[]; type?: string };
    const lp = (a.landingPage ?? {}) as { asins?: string[] };
    for (const x of [...(cr.asins ?? []), ...(lp.asins ?? [])]) asins.set(cid, (asins.get(cid) ?? new Set()).add(String(x).toUpperCase()));
    if (cr.type) formats.set(cid, (formats.get(cid) ?? new Set()).add(String(cr.type).toLowerCase()));
  }
  const uuid = await saveCampaigns("SB", camps, asins, (c) => [...(formats.get(String(c.campaignId)) ?? [])].join(",") || null);
  await saveAdGroups(await sbsdList(ctx, "sbAdGroups", { campaignIds: ids }), uuid);
  const kws = await sbsdList(ctx, "sbKeywords", { campaignIds: ids, states: LIVE });
  await upsert("ads_keywords", [...kws.values()].filter((k) => uuid.has(String(k.campaignId))).map((k) => ({
    keyword_id: String(k.keywordId), campaign: uuid.get(String(k.campaignId))!, ad_group_id: String(k.adGroupId), keyword_text: String(k.keywordText ?? ""),
    match_type: matchName(k.matchType), ...(k.bid != null ? { bid: Number(k.bid) } : {}), state: String(k.state ?? "").toLowerCase() || null, source: "api",
  })), "keyword_id");
  const negs = await sbsdList(ctx, "sbNegativeKeywords", { campaignIds: ids, states: LIVE });
  await upsert("ads_negative_keywords", [...negs.values()].filter((k) => uuid.has(String(k.campaignId))).map((k) => ({
    keyword_id: String(k.keywordId), campaign: uuid.get(String(k.campaignId))!, ad_group_id: k.adGroupId == null ? null : String(k.adGroupId), keyword_text: String(k.keywordText ?? ""),
    match_type: matchName(k.matchType), state: String(k.state ?? "").toLowerCase() || null, level: "ad group",
  })), "keyword_id");
  const tgs = await sbsdList(ctx, "sbTargets", { campaignIds: ids });
  await saveTargets(tgs, (t) => uuid.get(String(t.campaignId)));
  return { campaigns: camps.size, keywords: kws.size, targets: tgs.size };
}

async function readSd(ctx: SpContext): Promise<NonNullable<StructureRead["sd"]>> {
  const camps = await sbsdList(ctx, "sdCampaigns");
  if (!camps.size) return { campaigns: 0, targets: 0 };
  const ids = [...camps.keys()];
  const ads = await sbsdList(ctx, "sdProductAds", { campaignIds: ids, states: LIVE });
  const asins = new Map<string, Set<string>>();
  for (const a of ads.values()) if (a.asin) asins.set(String(a.campaignId), (asins.get(String(a.campaignId)) ?? new Set()).add(String(a.asin).toUpperCase()));
  const uuid = await saveCampaigns("SD", camps, asins, (c) => (c.tactic == null ? null : String(c.tactic)));
  const groups = await sbsdList(ctx, "sdAdGroups", { campaignIds: ids });
  await saveAdGroups(groups, uuid);
  await upsert("ads_product_ads", [...ads.values()].filter((a) => uuid.has(String(a.campaignId))).map((a) => ({
    ad_id: String(a.adId), campaign: uuid.get(String(a.campaignId))!, ad_group_id: String(a.adGroupId), sku: a.sku == null ? null : String(a.sku), asin: a.asin == null ? null : String(a.asin), state: String(a.state ?? "").toLowerCase() || null, source: "api",
  })), "ad_id");
  // SD targets carry their ad group, not their campaign.
  const groupCampaign = new Map([...groups.values()].map((g) => [String(g.adGroupId), String(g.campaignId)]));
  const tgs = await sbsdList(ctx, "sdTargets", { campaignIds: ids, states: LIVE });
  await saveTargets(tgs, (t) => uuid.get(String(t.campaignId ?? groupCampaign.get(String(t.adGroupId)))));
  return { campaigns: camps.size, targets: tgs.size };
}
