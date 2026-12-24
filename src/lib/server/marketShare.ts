import "server-only";
/**
 * Market share (Step 7.9). Two parts:
 *
 * 1. The weekly pull of the Sponsored Products search term impression share through Ads API v1
 *    reporting (read-only: it only asks Amazon to build a report and reads it). One report a week
 *    (Sunday to Saturday, as Brand Analytics), one generating at a time (v1 allows one concurrent report
 *    per client ID); the last 13 weeks are filled first, newest first, then each week once it closes.
 *    The watchdog's minute tick drives it; nothing depends on a page being open.
 * 2. The product page's Market share section (Keywords tab) and get_market_share: paid share (this pull),
 *    total share (Search Query Performance), the top 3 clicked products (Top Search Terms) and the
 *    product's campaigns' top-of-search share (daily campaign pull), merged per search term, with a
 *    13-week summary and plain-English insights. No insight changes anything; "Propose a bid" raises an
 *    open proposal (Propose mode only: never approved or applied automatically).
 */
import { normTerm } from "../ads/lists";
import { limitBid, DEFAULT_LIMITS } from "../ads/apply";
import type { BulkChange } from "../ads/bulk";
import { isTransient, AdsApiError, NOT_SHARED_MSG } from "../adsapi/client";
import { backoffS, GIVE_UP_MS, ukDate } from "../adsapi/reports";
import { accountForProfile, createV1Report, downloadV1Parts, impressionShareBody, listAdsAccounts, parseImpressionShare, retrieveV1Report } from "../adsapi/v1reports";
import { recentWeeks } from "../keywords/finder";
import {
  BA_UNAVAILABLE, INSIGHT_LABEL, MARKET_WEEKS, marketShare, ORGANIC_NOTE, PAID_NOTE, TOS_NOTE, weekOf, weeklyTos,
  type AdTermWeek, type CampaignDay, type Insight, type LiveKeyword, type MarketSummary, type MarketTerm, type PaidWeek, type SqpWeek, type TopClicked,
} from "../keywords/marketShare";
import { adsRefusal, adsSession, connectionStatus } from "./adsConnection";
import { applySettings, limitsFrom } from "./adsApply";
import { queueExact } from "./adsKeywords";
import { rulesConfig } from "./adsRules";
import { chunks, db, must, selectAll } from "./db";
import { notifySystem } from "./notify";
import { redact } from "./secrets";
import { errorInfo, jobStatus, recordTick, touchTick } from "./jobStatus";
import { retryDelayS, type JobStatus } from "../jobStatus";

type Fetch = typeof fetch;
const iso = (d: Date) => d.toISOString();
const day = (v: unknown) => String(v).slice(0, 10);
const plus = (d: Date, s: number) => new Date(d.getTime() + s * 1000);
const addDays = (s: string, n: number) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const num = (v: unknown) => (v == null ? null : Number(v));
/** A failed week is asked for again after this long (or at once with Pull now). */
const RETRY_MS = 24 * 3600_000;
export const MARKET_SHARE_GRP = "Market share";
/** Under-exposed winner: the bid raise proposed (within the bid floor, ceiling and move limit). */
export const UNDER_EXPOSED_STEP = 15;

const seen = new Set<string>();
const message = (e: unknown) => {
  let t = redact(e instanceof Error ? e.message : String(e)).replace(/Atz[ar]\|\S+/g, "[redacted]");
  for (const v of seen) if (v.length >= 6) t = t.split(v).join("[redacted]");
  return t.slice(0, 300);
};

/* ===================== the weekly pull (Ads API v1) ===================== */

interface ShareReport {
  report_id: string; week_start: string; week_end: string; account_id: string; status: "pending" | "done" | "failed"; amazon_status: string | null;
  requested_at: string; checked_at: string | null; next_check_at: string; attempts: number; done_at: string | null; rows: number | null; scale: string | null; error: string | null; ad_products?: string[] | null; file_rows?: number | null;
  /** Step 7.9a: the last tick's outcome on this report, Amazon's status and code, consecutive 429/5xx retries. */
  last_outcome?: string | null; http_status?: number | null; amazon_code?: string | null; retries?: number | null;
}
export interface ShareTick { state: string; requested?: string | null; polled?: string | null; error?: string | null }
interface PullOpts { now?: Date; f?: Fetch; force?: boolean }

/**
 * The ads account holding the UK profile: stored once found (POST /adsApi/v1/query/advertiserAccounts), cleared by a
 * reconnect or a profile switch. When it can't be found market share is skipped: an earlier account's id is never used.
 */
async function accountId(env: Parameters<typeof listAdsAccounts>[0], token: string, profileId: string, f: Fetch): Promise<string> {
  const r = must(await db().from("ads_connection").select("ads_account_id").eq("id", 1).maybeSingle(), "ads connection") as { ads_account_id: string | null } | null;
  if (r?.ads_account_id) return r.ads_account_id;
  let accounts: Awaited<ReturnType<typeof listAdsAccounts>>;
  try { accounts = await listAdsAccounts(env, token, f); } catch (e) {
    const why = `Market share skipped: couldn't look up the Amazon Ads account (${(e as Error).message})`;
    throw e instanceof AdsApiError ? new AdsApiError(why, e.status, e.retryAfterS, e.code) : new Error(why);
  }
  const acc = accountForProfile(accounts, profileId);
  if (!acc) throw new Error(`Market share skipped: no Amazon Ads account lists the profile ${profileId}: the v1 report needs the account (Settings → Amazon Ads)`);
  must(await db().from("ads_connection").update({ ads_account_id: acc.adsAccountId }).eq("id", 1).eq("profile_id", profileId), "save ads account");
  return acc.adsAccountId;
}

/** The weeks to hold: the last 13 complete Sunday–Saturday weeks, newest first (a week is asked for from the Monday after it closes). */
export const shareWeeks = (now: Date) => recentWeeks(ukDate(now), MARKET_WEEKS, 2);

const JOB = "market_share" as const;
const weekTxt = (w: string) => `week of ${w}`;

async function poll(r: ShareReport, f: Fetch, now: Date): Promise<string> {
  const patch = async (p: Partial<ShareReport>) => must(await db().from("ads_share_reports").update({ checked_at: iso(now), ...p }).eq("report_id", r.report_id), "share report");
  const detail = weekTxt(day(r.week_start));
  const fail = async (reason: string, info: { httpStatus?: number | null; amazonCode?: string | null } = {}) => {
    await patch({ status: "failed", error: reason.slice(0, 300), done_at: iso(now), last_outcome: "failed", http_status: info.httpStatus ?? null, amazon_code: info.amazonCode ?? null });
    await recordTick(JOB, { outcome: "failed", message: reason, detail, ...info }, now);
    await notifySystem("ads-share", "Amazon Ads impression share pull failed", `The search term impression share report for the week of ${day(r.week_start)} failed: ${reason}. It's asked for again in a day, or press Pull now on a product's Market share section.`, "/settings?tab=amazon-ads");
    return "failed";
  };
  try {
    const { env, token, profileId } = await adsSession(f);
    seen.add(token);
    if (profileId && r.account_id && (await accountId(env, token, profileId, f)) !== r.account_id) {
      const why = "Asked for under another ads account, before the connection changed: not stored";
      await patch({ status: "failed", error: why, done_at: iso(now), last_outcome: "failed", http_status: null, amazon_code: null });
      await recordTick(JOB, { outcome: "failed", message: why, detail }, now);
      return "failed";
    }
    const st = await retrieveV1Report(env, token, r.report_id, f);
    if (st.status === "FAILED") return await fail(st.reason, { amazonCode: st.reason.split(":")[0] || null });
    if (st.status !== "COMPLETED") {
      if (now.getTime() - Date.parse(r.requested_at) > GIVE_UP_MS) return await fail("Amazon hadn't finished the report after 2 hours");
      await patch({ amazon_status: st.status, attempts: r.attempts + 1, next_check_at: iso(plus(now, backoffS(r.attempts))), last_outcome: "waiting", retries: 0 });
      await recordTick(JOB, { outcome: "waiting", message: `Amazon: ${st.status}`, detail }, now);
      return "waiting";
    }
    const parsed = parseImpressionShare(await downloadV1Parts(st.urls, f));
    const file = `${parsed.fileRows} row${parsed.fileRows === 1 ? "" : "s"} in Amazon's file${parsed.otherProduct ? ` (${parsed.otherProduct} for another ad product)` : ""}${parsed.adProducts.length ? `; adProduct ${parsed.adProducts.join(", ")}` : ""}`;
    // Rows WS couldn't read are a failure, not an empty week: the week is asked for again and the field names are logged.
    if (parsed.fileRows > parsed.otherProduct && !parsed.rows.length) return await fail(`${file}, but none could be read (fields: ${parsed.fields.join(", ")})`);
    const week = day(r.week_start);
    must(await db().from("ads_search_term_share").delete().eq("week_start", week), "clear week");
    const rows = parsed.rows.map((x) => ({ week_start: week, search_term: x.term, impression_share: x.share, impression_rank: x.rank, raw_share: x.rawShare, report_id: r.report_id, fetched_at: iso(now) }));
    for (const c of chunks(rows, 500)) if (c.length) must(await db().from("ads_search_term_share").upsert(c, { onConflict: "week_start,search_term" }), "save impression share");
    await patch({ status: "done", amazon_status: "COMPLETED", rows: rows.length, scale: parsed.scale, ad_products: parsed.adProducts, file_rows: parsed.fileRows, done_at: iso(now), error: null, last_outcome: "done", http_status: 200, amazon_code: null, retries: 0 });
    await recordTick(JOB, { outcome: "done", httpStatus: 200, message: `${rows.length} search terms stored from ${file} (scale: ${parsed.scale})`, detail }, now);
    return "done";
  } catch (e) {
    const info = { ...errorInfo(e), message: message(e) }; // message(): no token seen this run in it
    const refusal = await adsRefusal(e, f);
    if (refusal.kind === "call") return await fail(info.message, info);
    if (refusal.kind === "login" || refusal.kind === "not_shared") {
      await patch({ next_check_at: iso(plus(now, 600)), last_outcome: "failed", http_status: info.httpStatus, amazon_code: info.amazonCode, error: info.message });
      await recordTick(JOB, { outcome: "failed", ...info, detail: `${detail}: ${refusal.kind === "login" ? "Amazon refused the token; reconnect Amazon Ads" : refusal.message}` }, now);
      return refusal.kind === "login" ? "reconnect" : "not shared";
    }
    // 429, 5xx, a network blip: checked again later, and the retry is recorded with its count and time.
    const retries = (r.retries ?? 0) + 1;
    const next = plus(now, retryDelayS(retries, e instanceof AdsApiError ? e.retryAfterS : undefined));
    await patch({ attempts: r.attempts + 1, retries, next_check_at: iso(next), error: info.message, last_outcome: "retrying", http_status: info.httpStatus, amazon_code: info.amazonCode });
    await recordTick(JOB, { outcome: "retrying", ...info, retries, nextRetryAt: iso(next), detail }, now);
    return "retry";
  }
}

/**
 * One tick: check the pending report when it's due; with none pending, ask for the newest week of the
 * last 13 not yet held (a failed one after a day). `force` (Pull now): check the pending one at once,
 * and retry a failed week without waiting the day. Every tick stores its outcome (amazon_job_status).
 */
export async function advanceImpressionShare(opts: PullOpts = {}): Promise<ShareTick> {
  const f = opts.f ?? fetch, now = opts.now ?? new Date();
  const conn = await connectionStatus();
  if (!conn.connected || !conn.profileId) { await recordTick(JOB, { outcome: "idle", message: "Amazon Ads isn't connected (or no UK profile chosen)" }, now); return { state: "not connected" }; }
  if (conn.needsReconnect) { await recordTick(JOB, { outcome: "idle", message: "Amazon Ads needs reconnecting" }, now); return { state: "needs reconnect" }; }
  if (conn.notShared) { await recordTick(JOB, { outcome: "idle", message: NOT_SHARED_MSG }, now); return { state: "account not shared" }; }
  const reports = await selectAll<ShareReport>("ads_share_reports", "*", ["requested_at"]).catch(() => null);
  if (!reports) return { state: "not set up (run the migration)" };
  const pending = reports.find((r) => r.status === "pending");
  if (pending) {
    if (!opts.force && Date.parse(pending.next_check_at) > now.getTime()) {
      // Not due: the row keeps the outcome it's waiting on (a retry keeps its code, count and time).
      await touchTick(JOB, now);
      return { state: "waiting", polled: null };
    }
    return { state: "ok", polled: await poll(pending, f, now) };
  }
  // A request that hit a 429/5xx waits for its retry time (recorded), unless Pull now.
  const job = await jobStatus(JOB);
  if (!opts.force && job?.outcome === "retrying" && job.nextRetryAt && Date.parse(job.nextRetryAt) > now.getTime()) {
    await touchTick(JOB, now);
    return { state: "waiting to retry", error: job.message };
  }
  const weeks = shareWeeks(now);
  const next = weeks.find((w) => {
    const mine = reports.filter((r) => day(r.week_start) === w.start);
    if (mine.some((r) => r.status === "done")) return false;
    const lastFail = mine.filter((r) => r.status === "failed").map((r) => Date.parse(r.requested_at)).sort().at(-1);
    return opts.force || lastFail == null || now.getTime() - lastFail > RETRY_MS;
  });
  if (!next) {
    const held = reports.filter((r) => r.status === "done").length;
    await recordTick(JOB, { outcome: "idle", message: held >= weeks.length ? "all 13 weeks stored" : "nothing due (failed weeks are asked for again a day later)" }, now);
    return { state: "up to date" };
  }
  try {
    const { env, token, profileId } = await adsSession(f);
    seen.add(token);
    const account = await accountId(env, token, profileId!, f);
    const id = await createV1Report(env, token, impressionShareBody(account, next.start, next.end), f);
    must(await db().from("ads_share_reports").insert({ report_id: id, week_start: next.start, week_end: next.end, account_id: account, status: "pending", amazon_status: "PENDING", requested_at: iso(now), next_check_at: iso(plus(now, 60)), attempts: 0, last_outcome: "requested", http_status: 200 }), "record share report");
    await recordTick(JOB, { outcome: "requested", httpStatus: 200, message: `report ${id}`, detail: weekTxt(next.start) }, now);
    return { state: "ok", requested: next.start };
  } catch (e) {
    const info = { ...errorInfo(e), message: message(e) }; // message(): no token seen this run in it
    const refusal = await adsRefusal(e, f);
    if (refusal.kind === "login" || refusal.kind === "not_shared") {
      await recordTick(JOB, { outcome: "failed", ...info, detail: weekTxt(next.start) }, now);
      return { state: refusal.kind === "login" ? "needs reconnect" : "account not shared", error: refusal.message };
    }
    if (isTransient(e) || refusal.kind === "unknown") {
      // 429 or Amazon's trouble: recorded with the count and when it's tried again.
      const retries = (job?.outcome === "retrying" ? job.retries : 0) + 1;
      const at = plus(now, retryDelayS(retries, (e as AdsApiError).retryAfterS));
      await recordTick(JOB, { outcome: "retrying", ...info, retries, nextRetryAt: iso(at), detail: weekTxt(next.start) }, now);
      return { state: "busy", error: info.message };
    }
    // Refused for good (bad request, no access, no account): recorded with Amazon's status and code; asked again in a day.
    must(await db().from("ads_share_reports").insert({ report_id: `refused:${next.start}:${now.getTime()}`, week_start: next.start, week_end: next.end, account_id: "", status: "failed", requested_at: iso(now), next_check_at: iso(now), done_at: iso(now), error: info.message, last_outcome: "failed", http_status: info.httpStatus, amazon_code: info.amazonCode }), "record share report");
    await recordTick(JOB, { outcome: "failed", ...info, detail: weekTxt(next.start) }, now);
    return { state: "error", error: info.message };
  }
}

export interface SharePullStatus { weeksHeld: string[]; pending: { week: string; amazonStatus: string | null; requestedAt: string } | null; lastError: { week: string; error: string; at: string } | null; scale: string | null; job: JobStatus | null }
export async function sharePullStatus(now = new Date()): Promise<SharePullStatus> {
  const reports = await selectAll<ShareReport>("ads_share_reports", "*", ["requested_at"]).catch(() => [] as ShareReport[]);
  const weeks = new Set(shareWeeks(now).map((w) => w.start));
  const done = reports.filter((r) => r.status === "done");
  const p = reports.find((r) => r.status === "pending");
  const fail = reports.filter((r) => r.status === "failed").at(-1);
  const lastDone = done.at(-1);
  return {
    weeksHeld: [...new Set(done.map((r) => day(r.week_start)).filter((w) => weeks.has(w)))].sort(),
    pending: p ? { week: day(p.week_start), amazonStatus: p.amazon_status, requestedAt: p.requested_at } : null,
    lastError: fail && (!lastDone || fail.requested_at > lastDone.requested_at) ? { week: day(fail.week_start), error: fail.error ?? "", at: fail.done_at ?? fail.requested_at } : null,
    scale: lastDone?.scale ?? null,
    job: await jobStatus(JOB).catch(() => null),
  };
}

/* ===================== the view ===================== */

export interface MarketShareView {
  asin: string; title: string | null;
  weeks: string[]; week: string | null; prevWeek: string | null;
  brandAnalytics: { available: boolean; note: string | null };
  summary: MarketSummary;
  terms: MarketTerm[];
  /** ASINs matched by product targeting: kept out of the search terms. */
  productTargets: MarketTerm[];
  insights: (Insight & { label: string })[];
  guarded: string[];
  minShare: number;
  notes: { paid: string; organic: string; tos: string };
  pull: SharePullStatus;
}

async function productCampaigns(asin: string) {
  const camps = await selectAll<{ id: string; name: string; asin: string | null; asins: string[] | null; archived: boolean | null; campaign_id: string | null; state: string | null }>("ads_campaigns", "id, name, asin, asins, archived, campaign_id, state", ["id"]).catch(() => []);
  return camps.filter((c) => !c.archived && (c.asin === asin || (!c.asin && (c.asins ?? []).includes(asin))));
}

/** The product's Market share section. */
export async function marketShareView(asin: string, now = new Date()): Promise<MarketShareView> {
  const a = asin.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error(`${asin} isn't an ASIN (10 letters and digits)`);
  const weeks = shareWeeks(now).map((w) => w.start).reverse();
  const from = weeks[0], to = addDays(weeks.at(-1)!, 6);
  const camps = await productCampaigns(a);
  const ids = camps.map((c) => c.id);
  const name = new Map(camps.map((c) => [c.id, c.name]));

  const [sqpRaw, rules, products, daily, terms, kws, pull, sqpDone] = await Promise.all([
    selectAll<{ week_start: string; query: string; volume: number | null; impressions_share: number | null; clicks_share: number | null; purchases_share: number | null; clicks_asin: number | null; clicks_total: number | null; purchases_asin: number | null; purchases_total: number | null }>(
      "kw_sqp_weekly", "week_start, query, volume, impressions_share, clicks_share, purchases_share, clicks_asin, clicks_total, purchases_asin, purchases_total", ["week_start", "query"], (q) => q.eq("asin", a).gte("week_start", from)).catch(() => []),
    rulesConfig(),
    selectAll<{ asin: string; title: string | null }>("ads_products", "asin, title", ["asin"]).catch(() => []),
    ids.length ? Promise.all(chunks(ids, 100).map((c) => selectAll<{ campaign: string; date: string; impressions: number | null; top_of_search_share: number | null }>("ads_campaign_daily", "campaign, date, impressions, top_of_search_share", ["campaign", "date"], (q) => q.in("campaign", c).eq("source", "api").gte("date", from).lte("date", to)).catch(() => []))).then((x) => x.flat()) : [],
    ids.length ? Promise.all(chunks(ids, 100).map((c) => selectAll<{ campaign: string; term: string; date_from: string; date_to: string; impressions: number | null; clicks: number; orders: number }>("ads_search_terms", "campaign, term, date_from, date_to, impressions, clicks, orders", ["id"], (q) => q.in("campaign", c).eq("source", "api").gte("date_from", from).lte("date_from", to)).catch(() => []))).then((x) => x.flat()) : [],
    ids.length ? Promise.all(chunks(ids, 100).map((c) => selectAll<{ keyword_id: string; campaign: string; keyword_text: string; match_type: string; state: string | null; bid: number | null }>("ads_keywords", "keyword_id, campaign, keyword_text, match_type, state, bid", ["keyword_id"], (q) => q.in("campaign", c)).catch(() => []))).then((x) => x.flat()) : [],
    sharePullStatus(now),
    selectAll<{ asin: string; asins: string[] | null; asin_rows: Record<string, number> | null }>("kw_reports", "asin, asins, asin_rows", ["report_id"], (q) => q.eq("kind", "sqp").eq("status", "DONE")).catch(() => []),
  ]);

  const sqp: SqpWeek[] = sqpRaw.map((r) => ({
    week: day(r.week_start), query: normTerm(r.query), volume: num(r.volume), impressionsShare: num(r.impressions_share), clicksShare: num(r.clicks_share), purchasesShare: num(r.purchases_share),
    clicksAsin: num(r.clicks_asin), clicksTotal: num(r.clicks_total), purchasesAsin: num(r.purchases_asin), purchasesTotal: num(r.purchases_total),
  }));
  const hasBA = sqp.length > 0;
  const askedFor = sqpDone.some((r) => (r.asins ?? r.asin.split(/\s+/)).map((x) => x.toUpperCase()).includes(a) || Object.keys(r.asin_rows ?? {}).includes(a));
  const baNote = hasBA ? null : askedFor ? BA_UNAVAILABLE : `${BA_UNAVAILABLE} (or the first Search Query Performance weeks aren't in yet)`;

  const adTerms: AdTermWeek[] = terms.filter((t) => day(t.date_from) === day(t.date_to)).map((t) => ({ week: weekOf(day(t.date_from)), term: normTerm(t.term), campaign: t.campaign, impressions: Number(t.impressions ?? 0), clicks: Number(t.clicks), orders: Number(t.orders) }));
  const live: LiveKeyword[] = kws.filter((k) => !/archived|paused/i.test(k.state ?? "")).map((k) => ({ keywordId: k.keyword_id, term: normTerm(k.keyword_text), matchType: k.match_type, bid: num(k.bid), campaign: k.campaign }));
  const cand = [...new Set([...sqp.map((s) => s.query), ...adTerms.map((t) => t.term), ...live.map((k) => k.term)])];

  const [paidRows, topRows] = await Promise.all([
    Promise.all(chunks(cand, 200).map((c) => c.length ? selectAll<{ week_start: string; search_term: string; impression_share: number | null; impression_rank: number | null }>("ads_search_term_share", "week_start, search_term, impression_share, impression_rank", ["week_start", "search_term"], (q) => q.in("search_term", c).gte("week_start", from)).catch(() => []) : Promise.resolve([]))).then((x) => x.flat()),
    hasBA ? Promise.all(chunks(cand, 200).map((c) => c.length ? selectAll<{ week_start: string; search_term: string; click_rank: number; clicked_asin: string; click_share: number | null; conversion_share: number | null }>("kw_top_terms", "week_start, search_term, click_rank, clicked_asin, click_share, conversion_share", ["week_start", "search_term", "click_rank"], (q) => q.in("search_term", c).gte("week_start", from)).catch(() => []) : Promise.resolve([]))).then((x) => x.flat()) : Promise.resolve([]),
  ]);
  const paid: PaidWeek[] = paidRows.map((r) => ({ week: day(r.week_start), term: r.search_term, share: num(r.impression_share), rank: num(r.impression_rank) }));
  const own = new Set(products.map((p) => p.asin.toUpperCase()));
  const top = new Map<string, { week: string; rows: TopClicked[] }>();
  for (const r of topRows) {
    const t = normTerm(r.search_term), w = day(r.week_start);
    const cur = top.get(t);
    if (cur && cur.week > w) continue;
    const row: TopClicked = { rank: Number(r.click_rank), asin: String(r.clicked_asin).toUpperCase(), clickShare: num(r.click_share), conversionShare: num(r.conversion_share), own: own.has(String(r.clicked_asin).toUpperCase()) };
    if (!cur || cur.week < w) top.set(t, { week: w, rows: [row] });
    else if (!cur.rows.some((x) => x.rank === row.rank)) cur.rows.push(row);
  }
  const days: CampaignDay[] = daily.map((d) => ({ campaign: d.campaign, name: name.get(d.campaign) ?? d.campaign, date: day(d.date), impressions: num(d.impressions), tos: num(d.top_of_search_share) }));
  const vs = rules.vis_strong.thresholds;
  const minShare = Number(vs.minAvgShare ?? 1);
  const res = marketShare({
    weeks, hasBrandAnalytics: hasBA, sqp, paid, paidWeeks: pull.weeksHeld, top, tos: weeklyTos(days), adTerms, keywords: live,
    minShare, minPurchaseShare: Number(vs.minPurchaseShare ?? 10),
  });
  return {
    asin: a, title: products.find((p) => p.asin.toUpperCase() === a)?.title ?? null,
    weeks, week: res.summary.week, prevWeek: res.summary.prevWeek,
    brandAnalytics: { available: hasBA, note: baNote },
    summary: res.summary, terms: res.terms, productTargets: res.productTargets,
    insights: res.insights.map((i) => ({ ...i, label: INSIGHT_LABEL[i.kind] })), guarded: res.guarded, minShare,
    notes: { paid: PAID_NOTE, organic: ORGANIC_NOTE, tos: TOS_NOTE }, pull,
  };
}

/* ===================== Under-exposed winner: a proposal you raise (Propose mode only) ===================== */

/**
 * "Propose a bid" on an Under-exposed winner: an open proposal on Proposals for you to review, never
 * approved or applied by WS (Auto-apply skips the Market share group). The product's live keywords on the
 * term get +15% within the bid floor, ceiling and move limit; a term with no keyword gets an exact keyword
 * proposal (the keyword finder's bid). Only when the insight still holds.
 */
export async function proposeUnderExposed(asin: string, term: string, now = new Date()): Promise<{ done: number; skipped: string[] }> {
  const a = asin.trim().toUpperCase(), t = normTerm(term);
  const view = await marketShareView(a, now);
  if (!view.insights.some((i) => i.kind === "under_exposed" && i.term === t)) throw new Error(`"${t}" isn't an under-exposed winner for ${a} this week: nothing proposed`);
  const camps = await productCampaigns(a);
  const byId = new Map(camps.map((c) => [c.id, c]));
  const kws = camps.length ? (await selectAll<{ keyword_id: string; campaign: string; ad_group_id: string; keyword_text: string; match_type: string; state: string | null; bid: number | null }>("ads_keywords", "keyword_id, campaign, ad_group_id, keyword_text, match_type, state, bid", ["keyword_id"], (q) => q.in("campaign", camps.map((c) => c.id))))
    .filter((k) => !/archived|paused/i.test(k.state ?? "") && normTerm(k.keyword_text) === t && k.bid != null) : [];
  const insight = view.insights.find((i) => i.kind === "under_exposed" && i.term === t)!;
  if (!kws.length) {
    const settings = await applySettings();
    const l = limitsFrom(settings)(a);
    const r = await queueExact(a, [t], { origin: "market_share", limits: { floor: l.floor, ceiling: l.ceiling } });
    return r;
  }
  const lim = limitsFrom(await applySettings().catch(() => null) ?? ({ products: [], ...DEFAULT_LIMITS } as never))(a);
  const skipped: string[] = [];
  let done = 0;
  for (const k of kws) {
    const c = byId.get(k.campaign)!;
    if (!c.campaign_id) { skipped.push(`${c.name}: no Amazon campaign id yet`); continue; }
    const want = Math.round(Number(k.bid) * (100 + UNDER_EXPOSED_STEP) + 1e-6) / 100; // in pence: £0.50 + 15% = £0.58 (0.5 × 1.15 × 100 would round to 57)
    const lb = limitBid(Number(k.bid), want, lim);
    if ("blocked" in lb) { skipped.push(`"${k.keyword_text}" (${k.match_type.toLowerCase()}): ${lb.blocked}`); continue; }
    const key = `bank:share:${k.keyword_id}`;
    const dup = must(await db().from("ads_proposals").select("id").eq("entity_key", key).in("status", ["open", "approved", "exported"]), "existing") as unknown[];
    if (dup.length) { skipped.push(`"${k.keyword_text}" (${k.match_type.toLowerCase()}) is already proposed`); continue; }
    const change: BulkChange = { kind: "keyword_bid", campaignId: c.campaign_id, adGroupId: k.ad_group_id, keywordId: k.keyword_id, bid: lb.bid };
    must(await db().from("ads_proposals").insert({
      rule: "bid_up", entity_key: key, status: "open", asin: a, campaign: c.id, campaign_name: c.name, campaign_state: c.state,
      entity: { type: "keyword", label: `${k.keyword_text} (${k.match_type.toLowerCase()})`, campaignId: c.campaign_id, adGroupId: k.ad_group_id, keywordId: k.keyword_id, targetId: null },
      current_value: `£${Number(k.bid).toFixed(2)}`, proposed_value: `£${lb.bid.toFixed(2)}`,
      reason: `Market share: under-exposed winner. ${insight.text.replace(/ Worth a higher bid:.*$/, "")} Bid +${UNDER_EXPOSED_STEP}%${lb.note ? ` (bid limits: ${lb.note})` : ""}. A proposal only: never applied automatically.`,
      confidence: "medium", effect: "More paid impressions on a search you convert well on", changes: [change], grp: MARKET_SHARE_GRP,
      clicks: 0, orders: 0, decided_at: null, updated_at: iso(now),
    }), "propose bid");
    done++;
  }
  return { done, skipped };
}
