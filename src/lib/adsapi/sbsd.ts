/**
 * Sponsored Brands and Sponsored Display entity calls on the Amazon Ads API (Europe host, the UK
 * profile as scope). Shapes checked against Amazon's OpenAPI specs (sponsored-brands 4.0 and 3.0,
 * sponsored-display 3.0) and guides; none has been tried against a live account yet:
 *
 * - SB campaigns, ad groups and ads are v4: POST …/list, PUT and POST take { campaigns: [...] }, POST
 *   …/delete archives, writes answer 207 { campaigns: { success: [{ index, campaignId }], error } }.
 *   IDs are strings, states UPPERCASE (ENABLED, PAUSED), the budget a plain number. 10 per write.
 * - SB keywords and negative keywords are v3: GET with query filters, POST (create) and PUT (update)
 *   take a bare array, answer an array in the order sent ({ code, keywordId, description }), states
 *   lowercase, DELETE /{id} archives. State can't be set on create.
 * - SB targets: POST /sb/targets/list (by campaign), POST and PUT { targets: [...] }, answered by
 *   create|updateTargetSuccessResults / …ErrorResults with targetRequestIndex. DELETE /{id}.
 * - SD is v3 throughout, application/json, lowercase states: GET lists with query filters, POST and PUT
 *   take a bare array answered in order, DELETE /sd/{entity}/{id} archives.
 *
 * Callers build the same bodies as for Sponsored Products ({ keywordId, bid, state: "PAUSED" },
 * { campaignId, budget: { budget } }, a negative's keywordText and NEGATIVE_EXACT…); `toNative`
 * turns them into each API's own. Reads come back in SP's shape (budget as { budget }), so the plan's
 * stale check and the edit preview read them unchanged. Nothing secret goes into a result or an error.
 */
import { AdsApiError } from "./client";
import { call, readMultiStatus, messageIn, type ItemResult, type SpContext } from "./sp";

export type SbSdEntity =
  | "sbCampaigns" | "sbAdGroups" | "sbAds" | "sbKeywords" | "sbNegativeKeywords" | "sbTargets"
  | "sdCampaigns" | "sdAdGroups" | "sdProductAds" | "sdTargets" | "sdNegativeTargets";
export const SB_SD_ENTITIES: SbSdEntity[] = ["sbCampaigns", "sbAdGroups", "sbAds", "sbKeywords", "sbNegativeKeywords", "sbTargets", "sdCampaigns", "sdAdGroups", "sdProductAds", "sdTargets", "sdNegativeTargets"];
export const isSbSdEntity = (e: string): e is SbSdEntity => (SB_SD_ENTITIES as string[]).includes(e);

type Style = "v4" | "sbv3" | "sbTargets" | "sd";
interface Def { style: Style; path: string; id: string; key: string; media: string; accept?: string; idFilter: string }

const SB4 = (x: string) => `application/vnd.sb${x}resource.v4+json`;
export const SBSD: Record<SbSdEntity, Def> = {
  sbCampaigns: { style: "v4", path: "/sb/v4/campaigns", id: "campaignId", key: "campaigns", media: SB4("campaign"), idFilter: "campaignIdFilter" },
  sbAdGroups: { style: "v4", path: "/sb/v4/adGroups", id: "adGroupId", key: "adGroups", media: SB4("adgroup"), idFilter: "adGroupIdFilter" },
  sbAds: { style: "v4", path: "/sb/v4/ads", id: "adId", key: "ads", media: SB4("ad"), idFilter: "adIdFilter" },
  sbKeywords: { style: "sbv3", path: "/sb/keywords", id: "keywordId", key: "keywords", media: "application/json", accept: "application/vnd.sbkeywordresponse.v3+json", idFilter: "keywordIdFilter" },
  sbNegativeKeywords: { style: "sbv3", path: "/sb/negativeKeywords", id: "keywordId", key: "negativeKeywords", media: "application/json", accept: "application/vnd.sbkeywordresponse.v3+json", idFilter: "keywordIdFilter" },
  sbTargets: { style: "sbTargets", path: "/sb/targets", id: "targetId", key: "targets", media: "application/json", idFilter: "" },
  sdCampaigns: { style: "sd", path: "/sd/campaigns", id: "campaignId", key: "", media: "application/json", idFilter: "campaignIdFilter" },
  sdAdGroups: { style: "sd", path: "/sd/adGroups", id: "adGroupId", key: "", media: "application/json", idFilter: "adGroupIdFilter" },
  sdProductAds: { style: "sd", path: "/sd/productAds", id: "adId", key: "", media: "application/json", idFilter: "adIdFilter" },
  sdTargets: { style: "sd", path: "/sd/targets", id: "targetId", key: "", media: "application/json", idFilter: "targetIdFilter" },
  sdNegativeTargets: { style: "sd", path: "/sd/negativeTargets", id: "targetId", key: "", media: "application/json", idFilter: "targetIdFilter" },
};
/** The list endpoint's Accept for SB v3 keywords (the write answer has its own). */
const SB_KEYWORD_LIST = "application/vnd.sbkeyword.v3.2+json";
const SB_TARGET_LIST = "application/vnd.sblisttargetsresponse.v3.2+json";

const chunk = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const lc = (v: unknown) => (v == null ? undefined : String(v).toLowerCase());
const UP = (v: unknown) => (v == null ? undefined : String(v).toUpperCase());
const MATCH = (m: unknown) => String(m ?? "").toLowerCase().replace(/^negative_?/, "");
const NEG_MATCH = (m: unknown) => (/phrase/i.test(String(m)) ? "negativePhrase" : "negativeExact");
/** SP's ASIN_SAME_AS → SB/SD's asinSameAs. */
const camel = (t: string) => t.toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/**
 * An SP-shaped body as the entity's API wants it. `live` is the entity as Amazon has it, for the
 * fields an SB v3 update needs but the caller didn't give (campaign and ad group).
 */
export function toNative(entity: SbSdEntity, method: "PUT" | "POST", b: Record<string, unknown>, live?: Record<string, unknown>): Record<string, unknown> {
  const budget = (v: unknown) => (v == null ? undefined : typeof v === "object" ? Number((v as { budget?: number }).budget) : Number(v));
  const parent = { campaignId: b.campaignId ?? live?.campaignId, adGroupId: b.adGroupId ?? live?.adGroupId };
  switch (entity) {
    case "sbCampaigns":
      return method === "PUT" ? strip({ campaignId: String(b.campaignId), state: UP(b.state), budget: budget(b.budget) }) : b;
    case "sbAdGroups": case "sbAds":
      return method === "PUT" ? strip({ [SBSD[entity].id]: String(b[SBSD[entity].id]), state: UP(b.state), name: b.name }) : b;
    case "sbKeywords":
      if (method === "PUT") return strip({ keywordId: int64(b.keywordId), ...num(parent), state: lc(b.state), bid: b.bid });
      return strip({ ...num(parent), keywordText: b.keywordText, matchType: MATCH(b.matchType), bid: b.bid });
    case "sbNegativeKeywords":
      if (method === "PUT") return strip({ keywordId: int64(b.keywordId), ...num(parent), state: lc(b.state) });
      return strip({ ...num(parent), keywordText: b.keywordText, matchType: NEG_MATCH(b.matchType) });
    case "sbTargets":
      if (method === "PUT") return strip({ targetId: int64(b.targetId), ...num(parent), state: lc(b.state), bid: b.bid });
      return strip({ ...num(parent), expressions: b.expressions ?? expr(b.expression), bid: b.bid });
    case "sdCampaigns":
      return method === "PUT" ? strip({ campaignId: int64(b.campaignId), state: lc(b.state), budget: budget(b.budget) }) : b;
    case "sdAdGroups": case "sdProductAds":
      return method === "PUT" ? strip({ [SBSD[entity].id]: int64(b[SBSD[entity].id]), state: lc(b.state), defaultBid: b.defaultBid }) : b;
    case "sdTargets":
      if (method === "PUT") return strip({ targetId: int64(b.targetId), state: lc(b.state), bid: b.bid });
      return b;
    case "sdNegativeTargets":
      if (method === "PUT") return strip({ targetId: int64(b.targetId), state: lc(b.state) });
      return b.expressionType ? b : strip({ adGroupId: num(parent).adGroupId, state: "enabled", expressionType: "manual", expression: expr(b.expression) });
  }
}
/** An int64 ID as Amazon wants it (a bare JSON number, exact: see toJson). */
export const int64 = (v: unknown): bigint => BigInt(String(v));
function num(p: { campaignId: unknown; adGroupId: unknown }) {
  return strip({ campaignId: p.campaignId == null ? undefined : int64(p.campaignId), adGroupId: p.adGroupId == null ? undefined : int64(p.adGroupId) }) as { campaignId?: bigint; adGroupId?: bigint };
}
function expr(e: unknown) {
  return ((e ?? []) as { type: string; value: unknown }[]).map((x) => ({ type: /_/.test(x.type) ? camel(x.type) : x.type, value: x.value }));
}

/** An entity as Amazon lists it, in SP's shape: string IDs, the budget as { budget }. */
export function fromNative(entity: SbSdEntity, x: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...x };
  for (const k of ["campaignId", "adGroupId", "keywordId", "targetId", "adId"]) if (x[k] != null) out[k] = String(x[k]);
  if ((entity === "sbCampaigns" || entity === "sdCampaigns") && x.budget != null && typeof x.budget !== "object") out.budget = { budget: Number(x.budget), budgetType: String(x.budgetType ?? "DAILY").toUpperCase() };
  return out;
}

/** Per-item outcomes from a v3 array answer ({ code, keywordId|targetId|…, description } in the order sent). */
export function readArrayStatus(json: unknown, idField: string, count: number): ItemResult[] {
  const arr = Array.isArray(json) ? json as Record<string, unknown>[] : [];
  return Array.from({ length: count }, (_, i) => {
    const r = arr[i];
    if (!r) return { ok: false as const, error: "Amazon didn't say what happened to this item", status: 207 };
    if (String(r.code ?? "SUCCESS").toUpperCase() === "SUCCESS") return { ok: true as const, id: r[idField] == null ? null : String(r[idField]) };
    return { ok: false as const, error: String(r.description ?? messageIn(r.errors) ?? r.code), status: 400 };
  });
}

/** SB targets' answer: { create|updateTargetSuccessResults: [{ targetRequestIndex, targetId }], …ErrorResults }. */
export function readTargetStatus(json: unknown, count: number): ItemResult[] {
  const out: ItemResult[] = Array.from({ length: count }, () => ({ ok: false as const, error: "Amazon didn't say what happened to this item", status: 207 }));
  const o = (json ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(o)) {
    if (!Array.isArray(v)) continue;
    for (const r of v as Record<string, unknown>[]) {
      const i = Number(r.targetRequestIndex ?? r.index);
      if (!(i >= 0 && i < count)) continue;
      out[i] = /success/i.test(k) ? { ok: true, id: r.targetId == null ? null : String(r.targetId) } : { ok: false, error: String(r.details ?? r.description ?? messageIn(r) ?? r.code ?? "Amazon refused this item"), status: 400 };
    }
  }
  return out;
}

const failAll = (n: number, e: unknown): ItemResult[] => {
  if (e instanceof AdsApiError && e.status === 401) throw e;
  return Array.from({ length: n }, () => ({ ok: false as const, error: (e as Error).message, status: e instanceof AdsApiError ? e.status : 0 }));
};

/**
 * Write native bodies (as `toNative` makes them, or a creation's own). SB v4 takes 10 a call, the rest
 * 100. `path` overrides the entity's (SB ads are created at /sb/v4/ads/productCollection or /video).
 */
export async function sbsdWriteNative(ctx: SpContext, entity: SbSdEntity, method: "PUT" | "POST", items: Record<string, unknown>[], path?: string): Promise<ItemResult[]> {
  const d = SBSD[entity];
  const out: ItemResult[] = [];
  for (const part of chunk(items, d.style === "v4" ? 10 : 100)) {
    try {
      if (d.style === "v4") {
        const r = await call(ctx, method, path ?? d.path, d.media, { [d.key]: part });
        out.push(...readMultiStatus(r.json, d.key, d.id, part.length, r.status));
      } else if (d.style === "sbTargets") {
        const r = await call(ctx, method, path ?? d.path, d.media, { targets: part }, "application/json");
        out.push(...readTargetStatus(r.json, part.length));
      } else {
        const r = await call(ctx, method, path ?? d.path, d.media, part, d.accept ?? d.media);
        out.push(...readArrayStatus(r.json, d.id, part.length));
      }
    } catch (e) { out.push(...failAll(part.length, e)); }
  }
  return out;
}

/**
 * Write SP-shaped bodies to an SB or SD entity. An SB keyword or target update needs its campaign and
 * ad group: when the body hasn't them, they're taken from `live` (the entities as last read).
 */
export async function sbsdWrite(ctx: SpContext, entity: SbSdEntity, method: "PUT" | "POST", items: Record<string, unknown>[], live?: Map<string, Record<string, unknown>>): Promise<ItemResult[]> {
  const id = SBSD[entity].id;
  return sbsdWriteNative(ctx, entity, method, items.map((b) => toNative(entity, method, b, live?.get(String(b[id])))));
}

/** Archive by ID: v4 by POST …/delete with the ID filter; the rest one DELETE each. */
export async function sbsdArchive(ctx: SpContext, entity: SbSdEntity, ids: string[]): Promise<ItemResult[]> {
  const d = SBSD[entity];
  if (d.style === "v4") {
    const out: ItemResult[] = [];
    for (const part of chunk(ids, 10)) {
      try {
        const r = await call(ctx, "POST", `${d.path}/delete`, d.media, { [d.idFilter]: { include: part } });
        out.push(...readMultiStatus(r.json, d.key, d.id, part.length, r.status));
      } catch (e) { out.push(...failAll(part.length, e)); }
    }
    return out;
  }
  const out: ItemResult[] = [];
  for (const id of ids) {
    try {
      const r = await call(ctx, "DELETE", `${d.path}/${encodeURIComponent(id)}`, d.media, undefined, d.accept ?? "application/json");
      const j = (r.json ?? {}) as Record<string, unknown>;
      out.push(String(j.code ?? "SUCCESS").toUpperCase() === "SUCCESS" ? { ok: true, id } : { ok: false, error: String(j.description ?? j.code), status: 400 });
    } catch (e) { out.push(...failAll(1, e)); }
  }
  return out;
}

export interface ListFilter { ids?: string[]; campaignIds?: string[]; adGroupIds?: string[]; states?: ("enabled" | "paused" | "archived")[] }

/**
 * Entities as Amazon has them now, in SP's shape: by ID, by campaign or ad group, or all (the
 * structure read). SB targets have no ID filter: they're read by campaign and picked by ID. Read-only.
 */
export async function sbsdList(ctx: SpContext, entity: SbSdEntity, filter: ListFilter = {}): Promise<Map<string, Record<string, unknown>>> {
  const d = SBSD[entity];
  const out = new Map<string, Record<string, unknown>>();
  const put = (xs: unknown) => { for (const x of (Array.isArray(xs) ? xs : []) as Record<string, unknown>[]) { const n = fromNative(entity, x); out.set(String(n[d.id]), n); } };
  const want = filter.ids ? new Set(filter.ids.map(String)) : null;

  if (d.style === "v4") {
    // Filters take at most 10 IDs; with none, every page of the account's.
    const [filterKey, values] = filter.ids ? [d.idFilter, filter.ids] : filter.campaignIds ? ["campaignIdFilter", filter.campaignIds] : filter.adGroupIds ? ["adGroupIdFilter", filter.adGroupIds] : [null, [null]];
    for (const part of filterKey ? chunk([...new Set(values as string[])], 10) : [[]]) {
      let nextToken: string | undefined;
      for (let page = 0; page < 50; page++) {
        const body = { ...(filterKey ? { [filterKey]: { include: part } } : {}), ...(filter.states ? { stateFilter: { include: filter.states.map((s) => s.toUpperCase()) } } : {}), maxResults: 100, ...(nextToken ? { nextToken } : {}) };
        const r = await call(ctx, "POST", `${d.path}/list`, d.media, body);
        const j = (r.json ?? {}) as Record<string, unknown>;
        put(j[d.key]);
        nextToken = (j.nextToken as string | undefined) || undefined;
        if (!nextToken) break;
      }
    }
    return out;
  }

  if (d.style === "sbTargets") {
    const filters = [
      ...(filter.campaignIds ? [{ filterType: "CAMPAIGN_ID", values: filter.campaignIds }] : []),
      ...(filter.adGroupIds ? [{ filterType: "AD_GROUP_ID", values: filter.adGroupIds }] : []),
      ...(filter.states ? [{ filterType: "TARGETING_STATE", values: filter.states }] : []),
    ];
    let nextToken: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = await call(ctx, "POST", `${d.path}/list`, "application/json", { ...(filters.length ? { filters } : {}), maxResults: 100, ...(nextToken ? { nextToken } : {}) }, SB_TARGET_LIST);
      const j = (r.json ?? {}) as Record<string, unknown>;
      put(j.targets);
      nextToken = (j.nextToken as string | undefined) || undefined;
      if (!nextToken) break;
    }
    if (want) for (const k of [...out.keys()]) if (!want.has(k)) out.delete(k);
    return out;
  }

  // SB v3 keywords and SD: GET with comma-separated filters, startIndex/count pages.
  const accept = entity === "sbKeywords" || entity === "sbNegativeKeywords" ? SB_KEYWORD_LIST : "application/json";
  const groups: [string, string[]][] = filter.ids ? chunk([...new Set(filter.ids)], 100).map((p) => [d.idFilter, p]) : filter.campaignIds ? chunk([...new Set(filter.campaignIds)], 100).map((p) => ["campaignIdFilter", p]) : filter.adGroupIds ? chunk([...new Set(filter.adGroupIds)], 100).map((p) => ["adGroupIdFilter", p]) : [["", []]];
  const count = 100;
  for (const [key, vals] of groups) {
    for (let page = 0; page < 100; page++) {
      const q = new URLSearchParams({ startIndex: String(page * count), count: String(count) });
      if (key) q.set(key, vals.join(","));
      if (filter.states) q.set("stateFilter", filter.states.join(","));
      const r = await call(ctx, "GET", `${d.path}?${q}`, "application/json", undefined, accept);
      const arr = Array.isArray(r.json) ? r.json : ((r.json as Record<string, unknown> | null)?.[d.key] ?? []);
      put(arr);
      if (!Array.isArray(arr) || arr.length < count) break;
    }
  }
  return out;
}

/** The seller's brands (Brand Registry): GET /brands. The brandEntityId goes on an SB campaign. Read-only. */
export async function listBrands(ctx: SpContext): Promise<{ brandId: string; brandEntityId: string; name: string }[]> {
  const r = await call(ctx, "GET", "/brands", "application/json", undefined, "application/vnd.brand.v3+json");
  return ((Array.isArray(r.json) ? r.json : []) as Record<string, unknown>[]).map((b) => ({ brandId: String(b.brandId ?? ""), brandEntityId: String(b.brandEntityId ?? ""), name: String(b.brandRegistryName ?? b.brandName ?? "") })).filter((b) => b.brandEntityId);
}
