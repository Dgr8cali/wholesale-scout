/**
 * Sponsored Products v3 entity calls on the Amazon Ads API (Europe host, the UK profile as scope):
 * read keywords, targets and campaigns by ID, and update, create or delete them in chunks of 100.
 * Amazon answers a write with a multi-status body (207): each item succeeds or fails on its own, and
 * every item's outcome is returned in the order sent. Only 429 and 5xx are retried, after the
 * Retry-After Amazon asks for. Nothing secret goes into a result or an error.
 */
import { ADS_HOST, AdsApiError, AdsNotSharedError, isProfileBlocked, parseJson, type AdsEnv } from "./client";

export type SpEntity = "keywords" | "targets" | "campaigns" | "adGroups" | "productAds" | "negativeKeywords" | "campaignNegativeKeywords" | "negativeTargets" | "campaignNegativeTargets";

/**
 * Each entity's path, media type (content and accept), body key, ID field on the entity, the ID
 * field of a multi-status success item, and the ID filter that list and delete take. Checked against
 * Amazon's SP v3 OpenAPI model (as generated in oh0123/amazon-advertise-sdk, codegen/sponsoredproducts):
 * e.g. DeleteSponsoredProductsNegativeKeywordsRequestContent is { negativeKeywordIdFilter: { include } },
 * and NegativeKeywordSuccessResponseItem carries negativeKeywordId.
 */
export const SP: Record<SpEntity, { path: string; media: string; key: string; id: string; successId: string; filter: string }> = {
  keywords: { path: "/sp/keywords", media: "application/vnd.spKeyword.v3+json", key: "keywords", id: "keywordId", successId: "keywordId", filter: "keywordIdFilter" },
  targets: { path: "/sp/targets", media: "application/vnd.spTargetingClause.v3+json", key: "targetingClauses", id: "targetId", successId: "targetId", filter: "targetIdFilter" },
  campaigns: { path: "/sp/campaigns", media: "application/vnd.spCampaign.v3+json", key: "campaigns", id: "campaignId", successId: "campaignId", filter: "campaignIdFilter" },
  adGroups: { path: "/sp/adGroups", media: "application/vnd.spAdGroup.v3+json", key: "adGroups", id: "adGroupId", successId: "adGroupId", filter: "adGroupIdFilter" },
  productAds: { path: "/sp/productAds", media: "application/vnd.spProductAd.v3+json", key: "productAds", id: "adId", successId: "adId", filter: "adIdFilter" },
  negativeKeywords: { path: "/sp/negativeKeywords", media: "application/vnd.spNegativeKeyword.v3+json", key: "negativeKeywords", id: "keywordId", successId: "negativeKeywordId", filter: "negativeKeywordIdFilter" },
  campaignNegativeKeywords: { path: "/sp/campaignNegativeKeywords", media: "application/vnd.spCampaignNegativeKeyword.v3+json", key: "campaignNegativeKeywords", id: "keywordId", successId: "campaignNegativeKeywordId", filter: "campaignNegativeKeywordIdFilter" },
  negativeTargets: { path: "/sp/negativeTargets", media: "application/vnd.spNegativeTargetingClause.v3+json", key: "negativeTargetingClauses", id: "targetId", successId: "targetId", filter: "negativeTargetIdFilter" },
  campaignNegativeTargets: { path: "/sp/campaignNegativeTargets", media: "application/vnd.spCampaignNegativeTargetingClause.v3+json", key: "campaignNegativeTargetingClauses", id: "targetId", successId: "campaignNegativeTargetingClauseId", filter: "campaignNegativeTargetIdFilter" },
};

/** The body of POST {path}/delete for these IDs. */
export const deleteBody = (entity: SpEntity, ids: string[]) => ({ [SP[entity].filter]: { include: ids } });

export interface SpContext {
  env: AdsEnv; token: string; profileId: string;
  f?: typeof fetch;
  /** Waits between retries (tests pass one that doesn't). */
  sleep?: (ms: number) => Promise<void>;
  /** Attempts per call, the first included (default 3). */
  attempts?: number;
}

/** One item's outcome: Amazon's ID for it on success; Amazon's message on failure. */
export type ItemResult = { ok: true; id: string | null } | { ok: false; error: string; status: number };

export const CHUNK = 100;
const MAX_WAIT_MS = 30_000;
const chunk = <T,>(xs: T[], n = CHUNK) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The first human-readable message anywhere in Amazon's error object. */
export function messageIn(x: unknown, depth = 0): string | null {
  if (x == null || depth > 5) return null;
  if (typeof x === "string") return null;
  if (Array.isArray(x)) { for (const v of x) { const m = messageIn(v, depth + 1); if (m) return m; } return null; }
  if (typeof x === "object") {
    const o = x as Record<string, unknown>;
    for (const k of ["message", "details", "detail", "reason"]) if (typeof o[k] === "string" && o[k]) return o[k] as string;
    for (const v of Object.values(o)) { const m = messageIn(v, depth + 1); if (m) return m; }
  }
  return null;
}

/**
 * SB v3 and SD take and give IDs as JSON numbers (int64), past what a JS number holds exactly. Out: a
 * BigInt is written as a bare number. In: any integer of 16 digits or more is read as a string.
 */
export function toJson(body: unknown): string | undefined {
  if (body === undefined) return undefined;
  return JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? `__int64:${v}__` : v)).replace(/"__int64:(-?\d+)__"/g, "$1");
}
export function parseJsonSafe(text: string): unknown {
  try { return parseJson(text); } catch { return null; }
}

/**
 * One HTTP call, retried on 429 and 5xx (Retry-After honoured, at most 30 s a wait). `accept` defaults
 * to the content type (SP and SB v4 use one media type for both); a GET sends no body.
 */
export async function call(ctx: SpContext, method: string, path: string, media: string, body: unknown, accept = media): Promise<{ status: number; json: unknown }> {
  const f = ctx.f ?? fetch, sleep = ctx.sleep ?? defaultSleep, tries = ctx.attempts ?? 3;
  for (let n = 1; ; n++) {
    if (isProfileBlocked(ctx.profileId)) throw new AdsNotSharedError();
    const res = await f(`${ADS_HOST}${path}`, {
      method,
      headers: { Authorization: `Bearer ${ctx.token}`, "Amazon-Advertising-API-ClientId": ctx.env.clientId, "Amazon-Advertising-API-Scope": ctx.profileId, ...(method === "GET" ? {} : { "Content-Type": media }), Accept: accept },
      ...(method === "GET" ? {} : { body: toJson(body) }),
    });
    const json = parseJsonSafe(await res.text().catch(() => ""));
    if (res.ok) return { status: res.status, json };
    const transient = res.status === 429 || res.status >= 500;
    if (transient && n < tries) {
      const ra = Number(res.headers.get("retry-after"));
      await sleep(Math.min(MAX_WAIT_MS, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000 * 2 ** (n - 1)));
      continue;
    }
    const ra = Number(res.headers.get("retry-after"));
    throw new AdsApiError(`Amazon ${res.status}: ${messageIn(json) ?? (json as { code?: string } | null)?.code ?? "no detail"}`, res.status, Number.isFinite(ra) && ra > 0 ? ra : undefined);
  }
}

/**
 * The new or changed entity's ID in a success item: the item's own ID field (negativeKeywordId…),
 * else the entity's ID field at the top or in the echoed entity, else any other "…Id" that isn't a
 * campaign's or an ad group's.
 */
function idIn(s: Record<string, unknown>, successId: string, idField: string): string | null {
  const nested = Object.values(s).find((v) => v && typeof v === "object" && !Array.isArray(v)) as Record<string, unknown> | undefined;
  const direct = s[successId] ?? s[idField] ?? nested?.[idField];
  if (direct != null) return String(direct);
  const other = Object.entries({ ...(nested ?? {}), ...s }).find(([k, v]) => /Id$/.test(k) && !["campaignId", "adGroupId", "portfolioId"].includes(k) && v != null);
  return other ? String(other[1]) : null;
}

/** Per-item outcomes from a write's (multi-status) body, in the order sent. */
export function readMultiStatus(json: unknown, key: string, idField: string, count: number, status = 207, successId = idField): ItemResult[] {
  const out: ItemResult[] = Array.from({ length: count }, () => ({ ok: false as const, error: "Amazon didn't say what happened to this item", status }));
  const body = (json ?? {}) as Record<string, unknown>;
  const group = (body[key] ?? body) as { success?: { index: number; [k: string]: unknown }[]; error?: { index: number; errors?: unknown[] }[] };
  for (const s of group.success ?? []) {
    if (s.index >= 0 && s.index < count) out[s.index] = { ok: true, id: idIn(s, successId, idField) };
  }
  for (const e of group.error ?? []) {
    if (e.index >= 0 && e.index < count) out[e.index] = { ok: false, error: messageIn(e.errors) ?? (e.errors?.[0] as { errorType?: string } | undefined)?.errorType ?? "Amazon refused this item", status: 400 };
  }
  return out;
}

/**
 * Write items (PUT updates, POST creates), 100 a call. A call Amazon refuses as a whole (after the
 * retries) fails each of its items with that message; a token Amazon rejects is thrown, so the run
 * can stop and ask for a reconnect.
 */
export async function spWrite(ctx: SpContext, entity: SpEntity, method: "PUT" | "POST", items: Record<string, unknown>[]): Promise<ItemResult[]> {
  const s = SP[entity];
  const out: ItemResult[] = [];
  for (const part of chunk(items)) {
    try {
      const r = await call(ctx, method, s.path, s.media, { [s.key]: part });
      out.push(...readMultiStatus(r.json, s.key, s.id, part.length, r.status, s.successId));
    } catch (e) {
      if (e instanceof AdsApiError && e.status === 401) throw e;
      const status = e instanceof AdsApiError ? e.status : 0;
      out.push(...part.map(() => ({ ok: false as const, error: (e as Error).message, status })));
    }
  }
  return out;
}

/** Delete (archive) entities by ID: how a keyword or negative this app created is taken back. */
export async function spDelete(ctx: SpContext, entity: SpEntity, ids: string[]): Promise<ItemResult[]> {
  const s = SP[entity];
  const out: ItemResult[] = [];
  for (const part of chunk(ids)) {
    try {
      const r = await call(ctx, "POST", `${s.path}/delete`, s.media, deleteBody(entity, part));
      out.push(...readMultiStatus(r.json, s.key, s.id, part.length, r.status, s.successId));
    } catch (e) {
      if (e instanceof AdsApiError && e.status === 401) throw e;
      out.push(...part.map(() => ({ ok: false as const, error: (e as Error).message, status: e instanceof AdsApiError ? e.status : 0 })));
    }
  }
  return out;
}

/**
 * The enabled keywords or targets of these campaigns, as Amazon has them now (list with campaignIdFilter and
 * stateFilter ENABLED, every page): dayparting's reads. Read-only.
 */
export async function spListByCampaigns(ctx: SpContext, entity: "keywords" | "targets", campaignIds: string[]): Promise<Map<string, Record<string, unknown>>> {
  const s = SP[entity];
  const out = new Map<string, Record<string, unknown>>();
  for (const part of chunk([...new Set(campaignIds)])) {
    let nextToken: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = await call(ctx, "POST", `${s.path}/list`, s.media, { campaignIdFilter: { include: part }, stateFilter: { include: ["ENABLED"] }, maxResults: CHUNK, ...(nextToken ? { nextToken } : {}) });
      const j = (r.json ?? {}) as Record<string, unknown>;
      for (const x of (j[s.key] ?? []) as Record<string, unknown>[]) out.set(String(x[s.id]), x);
      nextToken = (j.nextToken as string | undefined) || undefined;
      if (!nextToken) break;
    }
  }
  return out;
}

/** The live entities by ID, as Amazon has them now (the list endpoints, 100 IDs a call, every page). */
export async function spList(ctx: SpContext, entity: SpEntity, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
  const s = SP[entity];
  const out = new Map<string, Record<string, unknown>>();
  for (const part of chunk([...new Set(ids)])) {
    let nextToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await call(ctx, "POST", `${s.path}/list`, s.media, { [s.filter]: { include: part }, maxResults: CHUNK, ...(nextToken ? { nextToken } : {}) });
      const j = (r.json ?? {}) as Record<string, unknown>;
      for (const x of (j[s.key] ?? []) as Record<string, unknown>[]) out.set(String(x[s.id]), x);
      nextToken = (j.nextToken as string | undefined) || undefined;
      if (!nextToken) break;
    }
  }
  return out;
}

/**
 * Entities matching a list filter of Amazon's own (nameFilter, campaignIdFilter, adGroupIdFilter…), every page:
 * the launcher's look-ups (a campaign by its exact name, an ad group's keywords). Read-only.
 */
export async function spQuery(ctx: SpContext, entity: SpEntity, filter: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const s = SP[entity];
  const out: Record<string, unknown>[] = [];
  let nextToken: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await call(ctx, "POST", `${s.path}/list`, s.media, { ...filter, maxResults: CHUNK, ...(nextToken ? { nextToken } : {}) });
    const j = (r.json ?? {}) as Record<string, unknown>;
    out.push(...((j[s.key] ?? []) as Record<string, unknown>[]));
    nextToken = (j.nextToken as string | undefined) || undefined;
    if (!nextToken) break;
  }
  return out;
}
