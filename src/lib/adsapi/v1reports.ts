/**
 * Amazon Ads API v1 reporting (/adsApi/v1/…): the first report WS reads through v1 (Step 7.9), the
 * Sponsored Products search term impression share. This starts the v3 → v1 migration
 * (docs/AMAZON_MIGRATIONS.md §3): the other reports still come from v3.
 *
 * Read-only: these calls only ask Amazon to build a report file and read it. Server code only; no
 * token or secret goes into an error message.
 *
 * What Amazon's docs say (read 13 Dec 2026, register row ads.v1.impression-share):
 * - metric.impressionShare (PERCENTAGE) and metric.impressionShareRank (LONG), "Search" impression
 *   share family, Sponsored Products and Sponsored Brands. Required fields: adProduct.value,
 *   advertiserAccount.id, searchTerm.value. Incompatible with campaign, ad group, ad and advertised
 *   product: the share is the account's, per search term, not a product's or a campaign's.
 * - Create: POST /adsApi/v1/create/reports { accessRequestedAccounts: [{ advertiserAccountId }],
 *   reports: [{ format, periods: [{ datePeriod }], query: { fields, filter } }] }; one report a request.
 * - Retrieve: POST /adsApi/v1/retrieve/reports { reportIds: [id] }: PENDING, PROCESSING, COMPLETED
 *   (completedReportParts: pre-signed URLs), FAILED (failureCode, failureReason). Checked once a minute.
 * - One report generating at a time per client ID (ads.v1.reporting-limits): WS asks for one week at a time.
 */
import { gunzipSync } from "node:zlib";
import { normTerm } from "../ads/lists";
import { ADS_HOST, AdsApiError, parseJson, type AdsEnv } from "./client";

type Fetch = typeof fetch;

/* ===================== accounts ===================== */

export interface AdsAccount { adsAccountId: string; accountName: string | null; countryCodes: string[]; profileIds: string[]; isGlobal: boolean | null }

/**
 * The client id header: the v1 spec and quickstart name it Amazon-Ads-ClientId, the v1 limits page
 * Amazon-Advertising-API-ClientId (read 13 Dec 2026). Both are sent with the same value.
 */
const v1Headers = (e: AdsEnv, token: string) => ({ Authorization: `Bearer ${token}`, "Amazon-Ads-ClientId": e.clientId, "Amazon-Advertising-API-ClientId": e.clientId, "Content-Type": "application/json", Accept: "application/json" });

/**
 * The advertiser accounts the login can use (POST /adsApi/v1/query/advertiserAccounts; /adsAccounts/list is
 * deprecated in its favour), every page: a page may be empty and still carry a nextToken. Each carries its
 * Sponsored Ads profile ids (alternateIds).
 */
// @amazon-rule ads.v1.advertiser-accounts
export async function listAdsAccounts(e: AdsEnv, token: string, f: Fetch = fetch): Promise<AdsAccount[]> {
  const out: AdsAccount[] = [];
  let nextToken: string | undefined;
  for (let page = 0; page < 50; page++) {
    const res = await f(`${ADS_HOST}/adsApi/v1/query/advertiserAccounts`, { method: "POST", headers: v1Headers(e, token), body: JSON.stringify({ maxResults: 100, ...(nextToken ? { nextToken } : {}) }) });
    if (!res.ok) throw await failure(res, "Listing Amazon Ads accounts");
    const j = (parseJson(await res.text()) ?? {}) as { advertiserAccounts?: { advertiserAccountId?: string; displayName?: string; isGlobalAccount?: boolean; alternateIds?: { profileId?: number | string; countryCode?: string }[] }[]; nextToken?: string };
    for (const a of j.advertiserAccounts ?? []) {
      if (!a.advertiserAccountId) continue;
      const ids = (a.alternateIds ?? []).filter((x) => x.profileId != null);
      out.push({
        adsAccountId: a.advertiserAccountId, accountName: a.displayName ?? null, isGlobal: a.isGlobalAccount ?? null,
        countryCodes: [...new Set(ids.map((x) => x.countryCode).filter((c): c is string => !!c))], profileIds: ids.map((x) => String(x.profileId)),
      });
    }
    if (!j.nextToken) break;
    nextToken = j.nextToken;
  }
  return out;
}

/** The ads account that holds this (UK) profile, or null. */
export const accountForProfile = (accounts: AdsAccount[], profileId: string): AdsAccount | null => accounts.find((a) => a.profileIds.includes(String(profileId))) ?? null;

/* ===================== reports ===================== */

export type V1Status = { status: "PENDING" | "PROCESSING" } | { status: "FAILED"; reason: string } | { status: "COMPLETED"; urls: string[] };

/**
 * Amazon's answer as an AdsApiError with its HTTP status, its own code and message. v1 errors come as
 * { code, message }, { error: [{ code, message }] } or { errors: [...] }.
 */
export function v1Error(status: number, text: string, what: string, retryAfter: string | null = null): AdsApiError {
  let detail = "", code: string | undefined;
  try {
    const j = JSON.parse(text) as { message?: string; code?: string | number; errors?: { message?: string; code?: string | number }[]; error?: { message?: string; code?: string | number }[] | { message?: string; code?: string | number } };
    const errs = Array.isArray(j.error) ? j.error : j.error ? [j.error] : j.errors ?? [];
    code = (j.code ?? errs.find((x) => x.code != null)?.code)?.toString();
    detail = j.message ?? errs.map((x) => x.message).filter(Boolean).join("; ");
  } catch { detail = text.slice(0, 200); }
  if (!detail) detail = "no detail";
  const ra = Number(retryAfter);
  return new AdsApiError(`${what} failed (${status}${code ? ` / ${code}` : ""}): ${detail}`, status, Number.isFinite(ra) && ra > 0 ? ra : undefined, code);
}

async function failure(res: Response, what: string): Promise<AdsApiError> {
  return v1Error(res.status, await res.text().catch(() => ""), what, res.headers.get("retry-after"));
}

/**
 * The SP search term impression share for one period (a Sunday–Saturday week): the account's share and
 * rank per search term, Sponsored Products only. No time dimension: the period is the week.
 */
/** The report's one time dimension. */
export const SHARE_TIME_FIELD = "dateRange.value";

// @amazon-rule ads.v1.impression-share
export function impressionShareBody(accountId: string, from: string, to: string) {
  return {
    accessRequestedAccounts: [{ advertiserAccountId: accountId }],
    reports: [{
      format: "GZIP_JSON",
      periods: [{ datePeriod: { startDate: from, endDate: to } }],
      query: {
        // Exactly one time dimension is required (Amazon: 400016). dateRange.value gives one row per term over
        // exactly the Sunday–Saturday period asked for; week.value is allowed too, but the docs don't say
        // which day its weeks start, so a Sunday–Saturday period could come back split across two weeks.
        fields: [SHARE_TIME_FIELD, "adProduct.value", "advertiserAccount.id", "searchTerm.value", "metric.impressionShare", "metric.impressionShareRank"],
        filter: { on: { field: "adProduct.value", comparisonOperator: "EQUALS", not: false, values: ["SPONSORED_PRODUCTS"] } },
      },
    }],
  };
}

/** Ask for a report; Amazon's report id. */
// @amazon-rule ads.v1.reporting-limits
export async function createV1Report(e: AdsEnv, token: string, body: unknown, f: Fetch = fetch): Promise<string> {
  const res = await f(`${ADS_HOST}/adsApi/v1/create/reports`, { method: "POST", headers: v1Headers(e, token), body: JSON.stringify(body) });
  if (!res.ok && res.status !== 207) throw await failure(res, "Requesting the impression share report");
  const j = (parseJson(await res.text()) ?? {}) as { success?: { report?: { reportId?: string } }[]; error?: { message?: string; code?: string }[] | null };
  const id = j.success?.[0]?.report?.reportId;
  if (!id) throw j.error?.length ? v1Error(400, JSON.stringify({ error: j.error }), "Requesting the impression share report") : new AdsApiError("Requesting the impression share report failed: Amazon didn't return a report id", 400);
  return id;
}

/** Where a report is. Cheap: nothing is downloaded. */
export async function retrieveV1Report(e: AdsEnv, token: string, reportId: string, f: Fetch = fetch): Promise<V1Status> {
  const res = await f(`${ADS_HOST}/adsApi/v1/retrieve/reports`, { method: "POST", headers: v1Headers(e, token), body: JSON.stringify({ reportIds: [reportId] }) });
  if (!res.ok && res.status !== 207) throw await failure(res, "Checking the impression share report");
  const j = (parseJson(await res.text()) ?? {}) as { success?: { report?: { status?: string; failureCode?: string; failureReason?: string; completedReportParts?: { url?: string }[] } }[]; error?: { message?: string; code?: string }[] | null };
  const r = j.success?.[0]?.report;
  if (!r) throw new AdsApiError(`Checking the impression share report failed: ${j.error?.map((x) => x.message ?? x.code).filter(Boolean).join("; ") || "no report in the answer"}`, 502);
  if (r.status === "FAILED") return { status: "FAILED", reason: [r.failureCode, r.failureReason].filter(Boolean).join(": ") || "Amazon gave no reason" };
  if (r.status === "COMPLETED") return { status: "COMPLETED", urls: (r.completedReportParts ?? []).map((p) => p.url).filter((u): u is string => !!u) };
  return { status: r.status === "PROCESSING" ? "PROCESSING" : "PENDING" };
}

/** A finished report's rows, every part. The links are pre-signed: no auth headers go with them. */
export async function downloadV1Parts(urls: string[], f: Fetch = fetch): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (const url of urls) {
    const file = await f(url);
    if (!file.ok) throw new AdsApiError(`Downloading the report failed (${file.status})`, file.status);
    let buf = Buffer.from(await file.arrayBuffer());
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
    out.push(...parseRows(buf.toString("utf8")));
  }
  return out;
}

/** A JSON array, an object holding one, or one JSON object a line (the docs don't show the GZIP_JSON layout). */
export function parseRows(text: string): Record<string, unknown>[] {
  const t = text.trim();
  if (!t) return [];
  try {
    const j = parseJson(t);
    if (Array.isArray(j)) return j as Record<string, unknown>[];
    if (j && typeof j === "object") {
      const arr = Object.values(j as Record<string, unknown>).find(Array.isArray);
      return (arr ?? [j]) as Record<string, unknown>[];
    }
  } catch { /* one object a line */ }
  return t.split(/\r?\n/).filter((l) => l.trim()).map((l) => parseJson(l) as Record<string, unknown>);
}

/* ===================== parsing ===================== */

export interface ShareRow { term: string; share: number | null; rank: number | null; rawShare: number | null }
export type ShareScale = "fraction" | "percent" | "unknown";

/** A field by its v1 name, nested ({ metric: { impressionShare } }) or flat ("metric.impressionShare"). */
const field = (r: Record<string, unknown>, name: string): unknown => {
  if (name in r) return r[name];
  const [a, b] = name.split(".");
  const o = r[a];
  if (o && typeof o === "object") return (o as Record<string, unknown>)[b];
  if (o !== undefined) return o; // "searchTerm": "pill box"
  return b === "value" ? undefined : r[b]; // "impressionShare": 0.25
};
/** A row's field names, one level of nesting shown as dots (names only, never values): for the job's log. */
const fieldNames = (r: Record<string, unknown> | undefined) => !r ? [] : Object.entries(r).flatMap(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).map((x) => `${k}.${x}`) : [k]));
// @amazon-rule ads.v1.impression-share
/** The adProduct.value Amazon put on Sponsored Products rows in the live file (seen 14 Dec 2026), and the enum the docs give. */
export const SP_AD_PRODUCT = "Sponsored Products";
const isSpLabel = (p: string) => p === SP_AD_PRODUCT || /^SPONSORED_PRODUCTS$/.test(p);
// Fallback for a label not seen yet: the report already asks for Sponsored Products only, so only rows plainly for
// Brands or Display are dropped (the labels seen are logged on the report row).
const OTHER_PRODUCT = /BRAND|DISPLAY|^SB$|^SD$|^DSP$|VIDEO|TV/i;
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(String(v).replace(/%$/, ""))) ? null : Number(String(v).replace(/%$/, "")));

/**
 * The report's rows as % (25 = 25%), one per normalised search term. Amazon types the share as
 * PERCENTAGE without saying whether 25% comes as 0.25 or 25 (not yet seen in a live file): when every
 * share in the file is at most 1 it is read as a fraction (×100), else as a percentage. A term that comes
 * twice keeps its larger share and better (smaller) rank. Rows plainly for Brands or Display are dropped. The file's row count and field names come back too, so an empty or unreadable file is logged.
 */
export function parseImpressionShare(rows: Record<string, unknown>[]): { rows: ShareRow[]; scale: ShareScale; fileRows: number; otherProduct: number; fields: string[]; adProducts: string[] } {
  const sp = rows.filter((r) => { const p = field(r, "adProduct.value"); return p == null || isSpLabel(String(p)) || !OTHER_PRODUCT.test(String(p)); });
  const raw = sp
    .map((r) => ({ term: normTerm(String(field(r, "searchTerm.value") ?? "")), share: num(field(r, "metric.impressionShare")), rank: num(field(r, "metric.impressionShareRank")) }))
    .filter((r) => r.term);
  const shares = raw.map((r) => r.share).filter((v): v is number => v != null);
  const scale: ShareScale = !shares.length ? "unknown" : shares.every((v) => v <= 1) ? "fraction" : "percent";
  const by = new Map<string, ShareRow>();
  for (const r of raw) {
    const share = r.share == null ? null : Math.round((scale === "fraction" ? r.share * 100 : r.share) * 10000) / 10000;
    const rank = r.rank == null ? null : Math.round(r.rank);
    const cur = by.get(r.term);
    if (!cur) { by.set(r.term, { term: r.term, share, rank, rawShare: r.share }); continue; }
    if (share != null && (cur.share == null || share > cur.share)) { cur.share = share; cur.rawShare = r.share; }
    if (rank != null && (cur.rank == null || rank < cur.rank)) cur.rank = rank;
  }
  return { rows: [...by.values()], scale, fileRows: rows.length, otherProduct: rows.length - sp.length, fields: fieldNames(rows[0]), adProducts: [...new Set(rows.map((r) => field(r, "adProduct.value")).filter((v) => v != null).map(String))].slice(0, 5) };
}

