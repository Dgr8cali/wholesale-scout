/**
 * Amazon Ads API client (Europe: the UK advertiser account). Login with Amazon for auth, the
 * Europe host for the API. Server code only: it reads secrets from process.env, and no token or
 * secret ever goes into an error message, a log line or a response.
 */
import { gunzipSync } from "node:zlib";

export const LWA_AUTH_URL = "https://eu.account.amazon.com/ap/oa";
export const LWA_TOKEN_URL = "https://api.amazon.co.uk/auth/o2/token";
export const ADS_HOST = "https://advertising-api-eu.amazon.com";
export const STATE_COOKIE = "ads_oauth_state";
export const ADS_SCOPE = "advertising::campaign_management";
const DEFAULT_REDIRECT = "https://ws.dgr8cali.co.uk/api/ads/callback";

export interface AdsEnv { clientId: string; clientSecret: string; redirectUri: string }

/** ADS_CLIENT_ID / ADS_CLIENT_SECRET / ADS_REDIRECT_URI (the older ADS_LWA_* names still work). */
export function adsEnv(env: NodeJS.ProcessEnv = process.env): AdsEnv | null {
  const clientId = env.ADS_CLIENT_ID || env.ADS_LWA_CLIENT_ID;
  const clientSecret = env.ADS_CLIENT_SECRET || env.ADS_LWA_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, redirectUri: env.ADS_REDIRECT_URI || DEFAULT_REDIRECT };
}

/**
 * The site's public origin (https://ws.dgr8cali.co.uk), from ADS_REDIRECT_URI. Redirects are built
 * on this, never on the request URL or Host: inside the container the server listens on
 * HOSTNAME=0.0.0.0:3000, and Next builds a route handler's request URL from that.
 */
export function publicOrigin(env: NodeJS.ProcessEnv = process.env): string {
  try { return new URL(env.ADS_REDIRECT_URI || DEFAULT_REDIRECT).origin; } catch { return new URL(DEFAULT_REDIRECT).origin; }
}

/** A page on the public origin, for sending the browser back to Settings → Amazon Ads. */
export function settingsUrl(query: string, env: NodeJS.ProcessEnv = process.env): string {
  return `${publicOrigin(env)}/settings?tab=amazon-ads${query ? `&${query}` : ""}`;
}

/** Why a returning authorisation is refused (or "ok"). Strict: no trimming or decoding beyond what the URL parser did. */
export type StateCheck = "ok" | "no_cookie" | "no_state" | "mismatch";
export function checkState(cookie: string | undefined | null, query: string | null, equal: (a: string, b: string) => boolean): StateCheck {
  if (!cookie) return "no_cookie";
  if (!query) return "no_state";
  return equal(cookie, query) ? "ok" : "mismatch";
}

export class AdsApiError extends Error {
  /** `code`: Amazon's own error code when it gives one (e.g. "400016"). */
  constructor(message: string, readonly status: number, readonly retryAfterS?: number, readonly code?: string) { super(message); }
}

/** Code of an error from Login with Amazon's token endpoint: about the login itself, never one ad account. */
export const LOGIN_CODE = "lwa";
const NOT_SHARED_CODE = "ACCOUNT_NOT_SHARED";
export const NOT_SHARED_MSG = "This ad account isn't shared with Wholesale Scout. Reconnect Amazon Ads and include it.";
/** The profile in use isn't among those Amazon shares with WS: nothing is sent for it. */
export class AdsNotSharedError extends AdsApiError {
  // 401, as Amazon answers for such an account: the write helpers pass it on instead of failing item by item.
  constructor() { super(NOT_SHARED_MSG, 401, undefined, NOT_SHARED_CODE); }
}
export const isNotShared = (e: unknown): boolean => e instanceof AdsApiError && e.code === NOT_SHARED_CODE;

/**
 * Profiles found not shared, for runs that already hold a session: call() (sp.ts) refuses them. The database is the
 * record (ads_connection.not_shared_at); adsSession keeps this in step with it.
 */
const g = globalThis as { __wsAdsBlocked?: Set<string> };
const blocked = (g.__wsAdsBlocked ??= new Set<string>());
export function setProfileBlocked(profileId: string, on: boolean) { if (on) blocked.add(profileId); else blocked.delete(profileId); }
export const isProfileBlocked = (profileId: string) => blocked.has(profileId);

/**
 * Amazon refused the call as unauthorised: the login (revoked, expired, app removed) or, on a 401 from the Ads API,
 * perhaps only this ad account. adsRefusal (server/adsConnection.ts) tells which.
 */
export function isTokenRejected(e: unknown): boolean {
  return e instanceof AdsApiError && (e.status === 401 || /invalid_grant|invalid_client|unauthorized_client|invalid_token/i.test(e.message));
}
/** Worth trying again later: too many requests, or Amazon's own trouble. */
export function isTransient(e: unknown): boolean {
  return e instanceof AdsApiError && (e.status === 429 || e.status >= 500);
}

type Fetch = typeof fetch;

/** Where the Connect button sends the browser. */
export function authorizeUrl(e: AdsEnv, state: string): string {
  const q = new URLSearchParams({ client_id: e.clientId, scope: ADS_SCOPE, response_type: "code", redirect_uri: e.redirectUri, state });
  return `${LWA_AUTH_URL}?${q}`;
}

/** Token-endpoint call. Only Amazon's error code and description are ever surfaced. */
async function tokenCall(body: Record<string, string>, f: Fetch): Promise<{ access_token: string; refresh_token?: string; expires_in: number }> {
  const res = await f(LWA_TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !j.access_token) throw new AdsApiError(`Amazon sign-in failed (${res.status}): ${j.error ?? "no token"}${j.error_description ? `, ${j.error_description}` : ""}`, res.status, undefined, LOGIN_CODE);
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_in: j.expires_in ?? 3600 };
}

export async function exchangeCode(e: AdsEnv, code: string, f: Fetch = fetch): Promise<{ refreshToken: string; accessToken: string }> {
  const t = await tokenCall({ grant_type: "authorization_code", code, redirect_uri: e.redirectUri, client_id: e.clientId, client_secret: e.clientSecret }, f);
  if (!t.refresh_token) throw new AdsApiError("Amazon didn't return a refresh token", 502);
  return { refreshToken: t.refresh_token, accessToken: t.access_token };
}

const cache = new Map<string, { token: string; until: number }>();
/** A one-hour access token for the refresh token, cached in memory (keyed by a short hash-free prefix check on the whole value). */
export async function accessToken(e: AdsEnv, refreshToken: string, f: Fetch = fetch, now = Date.now()): Promise<string> {
  const hit = cache.get(refreshToken);
  if (hit && hit.until > now + 60_000) return hit.token;
  const t = await tokenCall({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: e.clientId, client_secret: e.clientSecret }, f);
  cache.set(refreshToken, { token: t.access_token, until: now + t.expires_in * 1000 });
  return t.access_token;
}
export function forgetAccessTokens() { cache.clear(); }
export function forgetAccessToken(refreshToken: string) { cache.delete(refreshToken); }

async function adsFetch(e: AdsEnv, token: string, path: string, init: { method?: string; profileId?: string; contentType?: string; accept?: string; body?: unknown }, f: Fetch): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "Amazon-Advertising-API-ClientId": e.clientId };
  if (init.profileId) headers["Amazon-Advertising-API-Scope"] = init.profileId;
  if (init.contentType) headers["Content-Type"] = init.contentType;
  if (init.accept) headers.Accept = init.accept;
  return f(`${ADS_HOST}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}

async function failure(res: Response, what: string): Promise<AdsApiError> {
  const j = (await res.json().catch(() => ({}))) as { message?: string; details?: string; detail?: string; code?: string };
  const ra = Number(res.headers.get("retry-after"));
  return new AdsApiError(`${what} failed (${res.status}): ${j.message ?? j.detail ?? j.details ?? j.code ?? "no detail"}`, res.status, Number.isFinite(ra) && ra > 0 ? ra : undefined);
}

export interface AdsProfile { profileId: string; country: string; currency: string; timezone: string; name: string; type: string; marketplaceId: string | null }

export async function listProfiles(e: AdsEnv, token: string, f: Fetch = fetch): Promise<AdsProfile[]> {
  const res = await adsFetch(e, token, "/v2/profiles", {}, f);
  if (!res.ok) throw await failure(res, "Listing Amazon Ads profiles");
  const rows = (await res.json()) as { profileId: number | string; countryCode?: string; currencyCode?: string; timezone?: string; accountInfo?: { name?: string; type?: string; marketplaceStringId?: string } }[];
  return rows.map((p) => ({
    profileId: String(p.profileId), country: p.countryCode ?? "", currency: p.currencyCode ?? "", timezone: p.timezone ?? "",
    name: p.accountInfo?.name ?? "(unnamed)", type: p.accountInfo?.type ?? "", marketplaceId: p.accountInfo?.marketplaceStringId ?? null,
  }));
}

/** The UK profile among them (Amazon's country code for the UK is "UK"). */
export const isUk = (p: AdsProfile) => p.country === "UK" || p.country === "GB" || p.marketplaceId === "A1F83G8C2ARO7P";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** What Amazon's Reporting API v3 takes to create a report (read-only: it only builds a file for us to download). */
export interface ReportRequest {
  name: string; startDate: string; endDate: string;
  configuration: { adProduct: "SPONSORED_PRODUCTS" | "SPONSORED_BRANDS" | "SPONSORED_DISPLAY"; groupBy: string[]; columns: string[]; reportTypeId: string; timeUnit: "DAILY" | "SUMMARY"; format: "GZIP_JSON" };
}

/** Ask for a report. If Amazon says an identical one exists (425, the id is in the message) that id is used. */
export async function requestReport(e: AdsEnv, token: string, profileId: string, body: ReportRequest, f: Fetch = fetch): Promise<string> {
  // Ads reporting v3: stops 30 Jun 2027 (move to Ads API v1 reporting, docs/AMAZON_MIGRATIONS.md). @amazon-rule api.ads-reporting-v3
  const res = await adsFetch(e, token, "/reporting/reports", { method: "POST", profileId, contentType: "application/vnd.createasyncreportrequest.v3+json", body }, f);
  if (res.status === 425) {
    const j = (await res.json().catch(() => ({}))) as { detail?: string; message?: string };
    const id = `${j.detail ?? ""} ${j.message ?? ""}`.match(UUID)?.[0];
    if (id) return id;
    throw new AdsApiError("Amazon says this report was already requested, but not which: it will be asked again", 425, 60);
  }
  if (!res.ok) throw await failure(res, "Requesting the report");
  const j = (await res.json()) as { reportId?: string };
  if (!j.reportId) throw new AdsApiError("Amazon didn't return a report id", 502);
  return j.reportId;
}

export type ReportStatus = { status: "PENDING" | "PROCESSING" } | { status: "FAILURE"; reason: string } | { status: "COMPLETED"; url: string };

/** Where a report is. Cheap: nothing is downloaded until it's COMPLETED. */
export async function reportStatus(e: AdsEnv, token: string, profileId: string, reportId: string, f: Fetch = fetch): Promise<ReportStatus> {
  const res = await adsFetch(e, token, `/reporting/reports/${encodeURIComponent(reportId)}`, { profileId, accept: "application/vnd.createasyncreportrequest.v3+json" }, f);
  if (!res.ok) throw await failure(res, "Checking the report");
  const j = (await res.json()) as { status?: string; url?: string; failureReason?: string };
  if (j.status === "FAILURE") return { status: "FAILURE", reason: j.failureReason ?? "Amazon gave no reason" };
  if (j.status === "COMPLETED" && j.url) return { status: "COMPLETED", url: j.url };
  return { status: j.status === "PROCESSING" ? "PROCESSING" : "PENDING" };
}

/** The finished report's rows. The link is pre-signed: no auth headers go with it. */
export async function downloadReport(url: string, f: Fetch = fetch): Promise<unknown> {
  const file = await f(url);
  if (!file.ok) throw new AdsApiError(`Downloading the report failed (${file.status})`, file.status);
  let buf = Buffer.from(await file.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  return parseJson(buf.toString("utf8"));
}

/**
 * JSON with Amazon's int64 IDs kept exact: any integer of 16 digits or more is read as a string (SB v3, SD and the
 * reports give IDs as JSON numbers, past what a JS number holds).
 */
export function parseJson(text: string): unknown {
  if (!text) return null;
  return JSON.parse(text.replace(/([:[,]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"'));
}
