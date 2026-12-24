import "server-only";
import {
  accessToken, adsEnv, AdsNotSharedError, forgetAccessToken, isNotShared, isTokenRejected, listProfiles, LOGIN_CODE, NOT_SHARED_MSG, setProfileBlocked,
  AdsApiError, type AdsEnv,
} from "../adsapi/client";
import { decryptToken, encryptToken } from "../adsapi/crypto";
import type { ImportedDay } from "../adsapi/compare";
import { db, must, schemaMissing, selectAll } from "./db";
import { notifySystem } from "./notify";
import { redact } from "./secrets";

export { NOT_SHARED_MSG };
export const TOKEN_MSG = "Amazon rejected the token: reconnect Amazon Ads in Settings";
/** While an account isn't shared, Amazon is asked whether it's back at most this often. */
const RECHECK_MS = 15 * 60_000;
/** The profile check gives up after this long: a check that hangs says nothing about the account. */
const CHECK_TIMEOUT_MS = 15_000;
/** 401s this close together are one run's: they share one profile check. */
const SAME_RUN_MS = 30_000;

export interface AdsConnection {
  connected: boolean; profileId: string | null; profileName: string | null; profileCountry: string | null; connectedAt: string | null;
  /** Amazon rejected the token: the schedule is stopped until you connect again. */
  needsReconnect: boolean; reconnectReason: string | null;
  /** The login works, but Amazon no longer lists the profile in use: pulls and writes wait until it's back. */
  notShared: boolean; notSharedAt: string | null; notSharedCheckedAt: string | null;
  lastError: string | null; nextDailyAttemptAt: string | null;
  /** The last read of the Sponsored Brands and Display structure, and what stopped it. */
  structureReadAt?: string | null; structureError?: string | null;
}
export const NOT_CONNECTED: AdsConnection = { connected: false, profileId: null, profileName: null, profileCountry: null, connectedAt: null, needsReconnect: false, reconnectReason: null, notShared: false, notSharedAt: null, notSharedCheckedAt: null, lastError: null, nextDailyAttemptAt: null };

interface Row {
  refresh_token_enc: string; profile_id: string | null; profile_name: string | null; profile_country: string | null; connected_at: string;
  needs_reconnect: boolean | null; reconnect_reason: string | null; last_error: string | null; next_daily_attempt_at: string | null;
  structure_read_at?: string | null; structure_error?: string | null;
  not_shared_at?: string | null; not_shared_checked_at?: string | null;
}

async function row(): Promise<Row | null> {
  const res = await db().from("ads_connection").select("*").eq("id", 1).maybeSingle();
  if (res.error) { if (schemaMissing(res.error.message)) return null; throw new Error(`read ads connection: ${res.error.message}`); }
  return (res.data as Row | null) ?? null;
}

/** Connected or not, and which profile: never the token. */
export async function connectionStatus(): Promise<AdsConnection> {
  const r = await row();
  return r ? {
    connected: true, profileId: r.profile_id, profileName: r.profile_name, profileCountry: r.profile_country, connectedAt: r.connected_at,
    needsReconnect: !!r.needs_reconnect, reconnectReason: r.reconnect_reason,
    notShared: !!r.not_shared_at, notSharedAt: r.not_shared_at ?? null, notSharedCheckedAt: r.not_shared_checked_at ?? null, lastError: r.last_error, nextDailyAttemptAt: r.next_daily_attempt_at,
    structureReadAt: r.structure_read_at ?? null, structureError: r.structure_error ?? null,
  } : NOT_CONNECTED;
}

/** Store (or replace) the refresh token, encrypted. A new connection forgets the chosen profile and its ads account. */
export async function saveRefreshToken(refreshToken: string): Promise<void> {
  const now = new Date().toISOString();
  must(await db().from("ads_connection").upsert({ id: 1, refresh_token_enc: encryptToken(refreshToken), profile_id: null, profile_name: null, profile_country: null, connected_at: now, updated_at: now, needs_reconnect: false, reconnect_reason: null, last_error: null, next_daily_attempt_at: null, ads_account_id: null, not_shared_at: null, not_shared_checked_at: null }, { onConflict: "id" }), "save ads connection");
}

/** The profile to use (one Amazon has just listed). Its ads account is looked up again before market share runs. */
export async function saveProfile(p: { profileId: string; name: string; country: string }): Promise<void> {
  must(await db().from("ads_connection").update({ profile_id: p.profileId, profile_name: p.name, profile_country: p.country, ads_account_id: null, not_shared_at: null, not_shared_checked_at: null, updated_at: new Date().toISOString() }).eq("id", 1), "save ads profile");
}

/** Amazon rejected the token (revoked or expired): the schedule stops until you reconnect. Reasons carry no token. */
export async function markNeedsReconnect(reason: string): Promise<void> {
  must(await db().from("ads_connection").update({ needs_reconnect: true, reconnect_reason: reason.slice(0, 300), updated_at: new Date().toISOString() }).eq("id", 1), "mark ads reconnect");
  await notifySystem("ads-token", "Amazon Ads needs reconnecting", `Amazon rejected the Ads connection (${reason.slice(0, 200)}). The daily pulls and Apply are stopped until you press Connect again.`, "/settings?tab=amazon-ads");
}

/* ===================== is the ad account shared with WS? ===================== */

/**
 * Amazon's list of profiles against the one in use: missing marks the account not shared (one email, when it
 * starts); listed clears it. The login, the profile and every stored row stay as they are. True: it's listed.
 */
// @amazon-rule ads.profiles.selected-accounts
export async function noteProfiles(listed: string[]): Promise<boolean> {
  const r = await row();
  if (!r?.profile_id) return true;
  const here = listed.includes(r.profile_id), now = new Date().toISOString();
  const mine = () => db().from("ads_connection");
  if (here) {
    setProfileBlocked(r.profile_id, false);
    if (r.not_shared_at) must(await mine().update({ not_shared_at: null, not_shared_checked_at: null, updated_at: now }).eq("id", 1).eq("profile_id", r.profile_id), "ads account shared again");
    return true;
  }
  if (r.not_shared_at) { setProfileBlocked(r.profile_id, true); return false; }
  // Only for the connection that was checked: a reconnect or a switch meanwhile stands. One caller wins, so one email.
  const won = must(await mine().update({ not_shared_at: now, not_shared_checked_at: now, updated_at: now })
    .eq("id", 1).eq("profile_id", r.profile_id).eq("connected_at", r.connected_at).is("not_shared_at", null).select("id"), "mark ads account not shared") as { id: number }[];
  if (!won.length) return false;
  setProfileBlocked(r.profile_id, true);
  // The start time in the key: each start is emailed once, even a second one the same day.
  await notifySystem(`ads-not-shared:${now}`, "Amazon Ads account not shared", `${NOT_SHARED_MSG} Until then the pulls, Apply, Auto-apply and dayparting are stopped for this account, and any bid dayparting had moved stays where it is. Nothing stored is deleted. WS checks every 15 minutes and carries on by itself once the account is back.`, "/settings?tab=amazon-ads");
  return false;
}

type Check = "login" | "missing" | "present" | "unknown";
/**
 * Ask Amazon once, with a fresh access token, which profiles this login reaches. "login": the login itself is
 * refused. "unknown": the check failed (timeout, 429, 5xx, no list), which says nothing, so nothing changes.
 */
async function checkProfiles(f: typeof fetch): Promise<Check> {
  const env = adsEnv(), r = await row();
  if (!env || !r?.profile_id) return "unknown";
  const timed = ((u: string, init?: RequestInit) => f(u, { ...init, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) })) as typeof fetch;
  let ids: string[];
  try {
    const refresh = decryptToken(r.refresh_token_enc);
    forgetAccessToken(refresh); // the refused token may simply be stale
    ids = (await listProfiles(env, await accessToken(env, refresh, timed), timed)).map((p) => p.profileId);
  } catch (e) {
    if (!isTokenRejected(e)) return "unknown";
    await markNeedsReconnect(redact((e as Error).message));
    return "login";
  }
  return (await noteProfiles(ids)) ? "present" : "missing";
}

let last: { key: string; at: number; check: Promise<Check> } | null = null;
async function checkOnce(f: typeof fetch): Promise<Check> {
  const r = await row();
  if (!r) return "unknown";
  const key = `${r.refresh_token_enc}|${r.profile_id}`;
  if (!last || last.key !== key || Date.now() - last.at > SAME_RUN_MS) last = { key, at: Date.now(), check: checkProfiles(f).catch(() => "unknown" as const) };
  return last.check;
}

/** What an error from Amazon Ads means. `kind` null: not a refusal (the message is the error's own). */
export interface Refusal { kind: "login" | "not_shared" | "call" | "unknown" | null; message: string }

/**
 * Every failed Ads call goes through here. A 401 from the Ads API may mean the login is dead, this ad account isn't
 * shared, or only that call was refused: the profiles are checked once to tell which, and the connection is marked.
 * Any refusal (a kind) should stop the run: nothing more is sent with it.
 */
export async function adsRefusal(e: unknown, f: typeof fetch = fetch): Promise<Refusal> {
  const own = e instanceof Error ? e.message : String(e);
  if (isNotShared(e)) return { kind: "not_shared", message: NOT_SHARED_MSG };
  if (!isTokenRejected(e)) return { kind: null, message: own };
  if ((e as AdsApiError).code === LOGIN_CODE) {
    await markNeedsReconnect(redact(own));
    return { kind: "login", message: TOKEN_MSG };
  }
  const check = await checkOnce(f);
  if (check === "login") return { kind: "login", message: TOKEN_MSG };
  if (check === "missing") return { kind: "not_shared", message: NOT_SHARED_MSG };
  if (check === "present") return { kind: "call", message: `Amazon refused this call, though the login works and the ad account is shared: ${own}` };
  return { kind: "unknown", message: `${own}. WS couldn't check the ad account with Amazon just now, so nothing was changed: it tries again on the next run` };
}

/** While the account isn't shared: ask Amazon (at most every 15 minutes) whether it's back. True: it is, carry on. */
export async function sharedAgain(conn: AdsConnection, f: typeof fetch, now: Date): Promise<boolean> {
  if (conn.notSharedCheckedAt && now.getTime() - Date.parse(conn.notSharedCheckedAt) < RECHECK_MS) return false;
  must(await db().from("ads_connection").update({ not_shared_checked_at: now.toISOString() }).eq("id", 1), "ads account check");
  return (await checkProfiles(f)) === "present";
}

/** When the daily pull may next be tried, and the last error that stopped it (null clears it). */
export async function setDailyAttempt(nextAt: string | null, lastError: string | null): Promise<void> {
  must(await db().from("ads_connection").update({ next_daily_attempt_at: nextAt, last_error: lastError?.slice(0, 300) ?? null }).eq("id", 1), "save ads attempt");
}

export async function disconnect(): Promise<void> {
  must(await db().from("ads_connection").delete().eq("id", 1), "disconnect ads");
}

/**
 * What a call to the Ads API needs: the app's credentials, a fresh access token and the chosen profile. Refused while
 * the account isn't shared, so nothing is read or written for it; `anyProfile` is for listing the profiles only.
 */
export async function adsSession(f: typeof fetch = fetch, opts: { anyProfile?: boolean } = {}): Promise<{ env: AdsEnv; token: string; profileId: string | null }> {
  const env = adsEnv();
  if (!env) throw new Error("Amazon Ads isn't set up on the server: ADS_CLIENT_ID and ADS_CLIENT_SECRET");
  const r = await row();
  if (!r) throw new Error("Amazon Ads isn't connected: press Connect in Settings → Amazon Ads");
  if (r.needs_reconnect) throw new Error(`Amazon Ads needs reconnecting: ${r.reconnect_reason ?? "Amazon rejected the token"}`);
  if (r.profile_id) setProfileBlocked(r.profile_id, !!r.not_shared_at);
  if (r.not_shared_at && !opts.anyProfile) throw new AdsNotSharedError();
  return { env, token: await accessToken(env, decryptToken(r.refresh_token_enc), f), profileId: r.profile_id };
}

/** The stored daily campaign rows of one source ('import': report files; 'api': Amazon's API), for a range of days. */
export async function dailyRowsBySource(from: string, to: string, source: "import" | "api"): Promise<ImportedDay[]> {
  const rows = await selectAll<{ date: string; impressions: number | null; clicks: number; cost: number; orders: number; sales: number; ads_campaigns: { campaign_id: string | null; name: string } | { campaign_id: string | null; name: string }[] | null }>(
    "ads_campaign_daily", "date, impressions, clicks, cost, orders, sales, ads_campaigns(campaign_id, name)", ["date", "campaign"], (q) => q.gte("date", from).lte("date", to).eq("source", source));
  return rows.map((r) => {
    const c = Array.isArray(r.ads_campaigns) ? r.ads_campaigns[0] : r.ads_campaigns;
    return { date: r.date, campaignId: c?.campaign_id ?? null, campaignName: c?.name ?? "", impressions: Number(r.impressions ?? 0), clicks: Number(r.clicks), cost: Number(r.cost), orders: Number(r.orders), sales: Number(r.sales) };
  });
}

export const importedDays = (from: string, to: string) => dailyRowsBySource(from, to, "import");

export async function setStructureRead(at: string, error: string | null): Promise<void> {
  must(await db().from("ads_connection").update({ structure_read_at: at, structure_error: error?.slice(0, 300) ?? null }).eq("id", 1), "save structure read");
}
