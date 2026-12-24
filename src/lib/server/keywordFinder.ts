import "server-only";
import type { AdType } from "../ads/adType";
/**
 * Keyword finder (Step 6.3), read-only against Amazon.
 *
 * Brand Analytics (needs Brand Registry; checked on 12 Dec 2026: Amazon accepts it for this account):
 * Search Query Performance for your own-brand ASINs, several a request (the asin option, at most 200
 * characters), per week (the last 13 complete weeks, newest first, one report request per watchdog
 * tick; Step 7.8's search visibility reads it), then Top Search Terms, read as a stream at night
 * (02:00–05:00 UK, paced to leave the shared server's CPU free) and cut down to the queries and ASINs
 * that matter to your products. Amazon Ads: Sponsored Products keyword recommendations per own ASIN, once a
 * week. The page joins these with the ad search terms (7/30/60 days) and marks each keyword against
 * the product's targeting.
 */
import { keywordRecommendations } from "../adsapi/recommendations";
import { ukDate, ukMinutes } from "../adsapi/reports";
import { normTerm } from "../ads/lists";
import {
  buildFinder, isAsinTerm, lastCompleteWeek, parseSqp, recentWeeks, termWindows, tooBroad, TopTermsScanner,
  type FinderRow, type TooBroad, type KeywordRec, type SqpRow, type TermFact, type TopTermRow, type WindowDays,
} from "../keywords/finder";
import { assertWeek, inTopTermsWindow, topTermsWeeks, TOP_TERMS_WEEKS, TOP_TERMS_WINDOW } from "../keywords/reverseAsin";
import { asinOption, sqpBatches, SQP_ASIN_CHARS, VISIBILITY_WEEKS } from "../keywords/visibility";
import { getSpApi, type SpApiClient } from "../spapi/client";
import { loadAll } from "./ads";
import { applySettings } from "./adsApply";
import { queueExact } from "./adsKeywords";
import { adsRefusal, adsSession } from "./adsConnection";
import { chunks, db, must, selectAll } from "./db";
import { makePacer, measureRun } from "./lowPriority";
import { checkDefence } from "./reverseAsin";
import { errorInfo, jobStatuses, recordTick, touchTick } from "./jobStatus";
import type { JobStatus } from "../jobStatus";
import { checkVisibility, sendVisibilityDigest } from "./visibility";

export const SQP_WEEKS = VISIBILITY_WEEKS;
const LEASE_MS = 5 * 60_000;
/** A Top Search Terms read that hasn't finished in this long (the server restarted) is read again. */
const STUCK_MS = 2 * 60 * 60_000;
/** A failed or empty report for a recent week is asked for again after a day. */
const RETRY_MS = 24 * 60 * 60_000;
const RECS_EVERY_MS = 7 * 24 * 60 * 60_000;
const POLL_EVERY_MS = 60_000;
const OPEN = ["IN_QUEUE", "IN_PROGRESS"];
const SQP_TYPE = "GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT";
const TOP_TYPE = "GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT";

/** The one-off test (Step 7.7): whether Amazon Ads suggests keywords for an ASIN that isn't yours. */
export interface RecsProbe { asin: string; at: string; ok: boolean; count: number; error: string | null; sample: string[] }
interface State { lease_until: string | null; last_tick_at: string | null; last_error: string | null; ba_error: string | null; recs_error: string | null; recs_fetched: Record<string, string> | null; competitor_recs_probe?: RecsProbe | null }
interface ReportRow {
  report_id: string; kind: "sqp" | "top_terms";
  /** SQP: the asin option as sent (ASINs separated by spaces); '' for Top Search Terms. */
  asin: string; week_start: string; status: string; requested_at: string; checked_at: string | null; done_at: string | null; rows: number | null; error: string | null;
  bytes?: number | null; scanned?: number | null;
  /** SQP (Step 7.8): the ASINs the request covered, and rows per ASIN once read. */
  asins?: string[] | null; asin_rows?: Record<string, number> | null;
  /** Top Search Terms (Step 7.8): the read's peak memory, CPU time, wall time and time spent paused. */
  peak_rss_mb?: number | null; cpu_ms?: number | null; wall_ms?: number | null; paused_ms?: number | null;
  /** Step 7.9a: Amazon's HTTP status and code when checking the report failed. */
  http_status?: number | null; amazon_code?: string | null;
}
/** The ASINs an SQP report covered (one per report before Step 7.8). */
export const sqpAsinsOf = (r: Pick<ReportRow, "asin" | "asins">) => (r.asins?.length ? r.asins : r.asin.split(/\s+/).filter(Boolean)).map((a) => a.toUpperCase());
type AdsCtx = { env: Awaited<ReturnType<typeof adsSession>>["env"]; token: string; profileId: string };
interface Opts { now?: Date; sp?: SpApiClient | null; ads?: () => Promise<AdsCtx | null>; force?: boolean; background?: (p: Promise<unknown>) => void }
export interface FinderTick { state: "not configured" | "busy" | "done" | "error"; polled?: number; requested?: string | null; recs?: string | null; error?: string }

const iso = (d: Date) => d.toISOString();
const transient = (status: number | null) => status === 429 || (status != null && status >= 500);
const day = (v: unknown) => String(v).slice(0, 10);

async function state(): Promise<State> {
  const r = must(await db().from("kw_finder_state").select("*").eq("id", 1).maybeSingle(), "keyword finder") as State | null;
  return r ?? { lease_until: null, last_tick_at: null, last_error: null, ba_error: null, recs_error: null, recs_fetched: {} };
}
async function patch(p: Partial<State>) {
  must(await db().from("kw_finder_state").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "keyword finder");
}
async function setReport(id: string, p: Partial<ReportRow>) {
  must(await db().from("kw_reports").update(p).eq("report_id", id), "keyword report");
}

const ownAsins = async () => (await selectAll<{ asin: string; title: string | null }>("ads_products", "asin, title", ["asin"])).sort((a, b) => a.asin.localeCompare(b.asin));

/**
 * Your own-brand ASINs for Search Query Performance: the advertised products, and any listing marked own
 * brand (Listings → product type), less any you set to wholesale.
 */
export async function sqpAsins(products: { asin: string }[], now = new Date()): Promise<string[]> {
  const advertised = new Set(products.map((p) => p.asin.toUpperCase()));
  const { guardAsins } = await import("./listingGuard");
  const { watchSettings } = await import("./listingWatch");
  const all = [...new Set([...advertised, ...(await guardAsins(now).catch(() => [] as string[]))])];
  const types = await watchSettings(all).catch(() => new Map<string, { type: string; typeSource: string }>());
  return all.filter((a) => {
    const t = types.get(a);
    if (t?.typeSource === "set") return t.type === "own_brand";
    return advertised.has(a) || t?.type === "own_brand";
  }).sort();
}

async function defaultAds(): Promise<AdsCtx | null> {
  try {
    const s = await adsSession();
    return s.profileId ? { env: s.env, token: s.token, profileId: s.profileId } : null;
  } catch { return null; }
}

/** Amazon's suggestions for an ASIN; a refused call is checked like every other Ads call (login, account or only this call). */
async function recommendationsFor(ctx: AdsCtx, asin: string, max?: number): Promise<KeywordRec[]> {
  try { return await keywordRecommendations(ctx, asin, max); } catch (e) { await adsRefusal(e); throw e; }
}

/**
 * The terms whose Top Search Terms rows are kept: SQP queries, ad search terms, Amazon's recommended
 * keywords, your ads' keywords and the keywords you track rank for.
 */
async function wantedTerms(): Promise<Set<string>> {
  const [sqp, terms, recs, kws, rank] = await Promise.all([
    selectAll<{ query: string; asin: string; week_start: string }>("kw_sqp_weekly", "query, asin, week_start", ["asin", "week_start", "query"]),
    selectAll<{ term: string; id: string }>("ads_search_terms", "term, id", ["id"]),
    selectAll<{ keyword: string; asin: string; match_type: string }>("kw_recommendations", "keyword, asin, match_type", ["asin", "keyword", "match_type"]),
    selectAll<{ keyword_text: string; keyword_id: string }>("ads_keywords", "keyword_text, keyword_id", ["keyword_id"]).catch(() => []),
    selectAll<{ keyword: string; asin: string }>("ads_rank_keywords", "keyword, asin", ["asin", "keyword"]).catch(() => []),
  ]);
  const out = new Set<string>();
  for (const t of [...sqp.map((x) => x.query), ...terms.map((x) => x.term), ...recs.map((x) => x.keyword), ...kws.map((x) => x.keyword_text), ...rank.map((x) => x.keyword)]) {
    const k = normTerm(t);
    if (k && !isAsinTerm(k)) out.add(k);
  }
  return out;
}

/**
 * The ASINs whose rows are kept whatever the term: yours (Ads products), the competitors you track,
 * and those suggested and not yet decided (so their weeks are there when you approve one).
 */
async function wantedAsins(): Promise<Set<string>> {
  const [own, tracked, suggested] = await Promise.all([
    selectAll<{ asin: string }>("ads_products", "asin", ["asin"]),
    selectAll<{ asin: string; competitor_asin: string }>("competitor_tracked", "asin, competitor_asin", ["asin", "competitor_asin"]).catch(() => []),
    selectAll<{ competitor_asin: string; status: string }>("competitor_candidates", "competitor_asin, status", ["asin", "competitor_asin"], (q) => q.eq("status", "suggested")).catch(() => []),
  ]);
  return new Set([...own.map((x) => x.asin), ...tracked.flatMap((x) => [x.asin, x.competitor_asin]), ...suggested.map((x) => x.competitor_asin)].map((a) => a.toUpperCase()));
}

/**
 * Read a finished Top Search Terms report as a stream (the whole UK marketplace: never held in memory
 * whole) and keep the rows for your terms, your ASINs and tracked competitors. Returns rows kept,
 * rows read and the file's size (bytes, as downloaded).
 */
export async function storeTopTerms(sp: SpApiClient, r: ReportRow, documentId: string): Promise<number> {
  const [terms, asins] = await Promise.all([wantedTerms(), wantedAsins()]);
  const scanner = new TopTermsScanner(terms, asins);
  // Low priority on a shared server: sleep as long as it worked after every 8 MB, and measure the read.
  const pace = makePacer();
  const { result: bytes, stats } = await measureRun(() => sp.reportStream(documentId, async (t) => { scanner.push(t); await pace(t.length); }));
  const d = db();
  must(await d.from("kw_top_terms").delete().eq("week_start", r.week_start), "top terms");
  // A term can appear more than once (Amazon repeats some rows): one row per term and click rank, the first kept.
  const seen = new Set<string>();
  const unique = scanner.rows.filter((x) => { const k = `${x.searchTerm}|${x.clickRank}`; if (seen.has(k)) return false; seen.add(k); return true; });
  for (const c of chunks(unique, 500)) {
    must(await d.from("kw_top_terms").upsert(c.map((x) => ({
      week_start: r.week_start, search_term: x.searchTerm, frequency_rank: x.frequencyRank, click_rank: x.clickRank,
      clicked_asin: x.asin, clicked_title: x.title, click_share: x.clickShare, conversion_share: x.conversionShare,
    })), { onConflict: "week_start,search_term,click_rank" }), "top terms");
  }
  await setReport(r.report_id, { bytes, scanned: scanner.scanned, peak_rss_mb: stats.peakRssMb, cpu_ms: stats.cpuMs, wall_ms: stats.wallMs, paused_ms: Math.round(pace.pausedMs) }).catch(() => {});
  // A new newest week: check the defence alerts against the week before.
  await checkDefence(day(r.week_start)).catch(() => {});
  return unique.length;
}

async function storeSqp(sp: SpApiClient, documentId: string): Promise<{ n: number; byAsin: Record<string, number>; weeks: string[] }> {
  const rows = parseSqp(await sp.reportJson(documentId));
  const d = db();
  for (const c of chunks(rows, 500)) {
    must(await d.from("kw_sqp_weekly").upsert(c.map((x: SqpRow) => ({
      asin: x.asin, week_start: x.weekStart, week_end: x.weekEnd, query: x.query, query_score: x.queryScore, volume: x.volume,
      impressions_total: x.impressionsTotal, impressions_asin: x.impressionsAsin, impressions_share: x.impressionsShare,
      clicks_total: x.clicksTotal, clicks_asin: x.clicksAsin, clicks_share: x.clicksShare, click_rate: x.clickRate,
      cart_adds_total: x.cartAddsTotal, cart_adds_asin: x.cartAddsAsin, cart_adds_share: x.cartAddsShare,
      purchases_total: x.purchasesTotal, purchases_asin: x.purchasesAsin, purchases_share: x.purchasesShare, purchase_rate: x.purchaseRate,
      median_price: x.medianPrice, asin_median_price: x.asinMedianPrice, fetched_at: iso(new Date()),
    })), { onConflict: "asin,week_start,query" }), "search query performance");
  }
  const byAsin: Record<string, number> = {};
  for (const r of rows) byAsin[r.asin] = (byAsin[r.asin] ?? 0) + 1;
  return { n: rows.length, byAsin, weeks: [...new Set(rows.map((r) => r.weekStart))] };
}

/** Whether a (kind, asin, week) still needs a report: none asked for, or a failed or empty one from a recent week asked over a day ago. */
/**
 * Step 7.9a: Amazon answers FATAL for a week it hasn't published yet. Such a week is asked for again once every
 * 24 hours until 7 days after it closes ("waiting for Amazon (day N of 7)"), and only then marked failed.
 * Day 1 is the Sunday after the Saturday the week ends.
 */
export const BA_GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;
export const daySinceClose = (weekStart: string, now: Date) => Math.floor((now.getTime() - (Date.parse(`${weekStart}T00:00:00Z`) + 7 * DAY_MS)) / DAY_MS) + 1;
/**
 * When a report kind is next asked for, from the earliest time its retry is allowed: SQP on the next tick after
 * that; Top Search Terms only in the night window (02:00–05:00 UK), so the next 02:00 UK at or after it.
 */
export function nextTryAt(kind: ReportRow["kind"], allowedFrom: Date): Date {
  const at = new Date(Math.ceil(allowedFrom.getTime() / 60_000) * 60_000);
  if (kind !== "top_terms" || inTopTermsWindow(ukMinutes(at))) return at;
  let t = new Date(at.getTime() + ((TOP_TERMS_WINDOW.from - ukMinutes(at) + 1440) % 1440) * 60_000);
  // A clock change between now and then moves 02:00 UK by an hour.
  if (ukMinutes(t) !== TOP_TERMS_WINDOW.from) t = new Date(t.getTime() + (TOP_TERMS_WINDOW.from - ukMinutes(t)) * 60_000);
  return t;
}

/** "waiting for Amazon (day N of 7): sqp week of … (next try 15 Dec 00:01), top_terms week of … (next try 15 Dec 02:00)"; the job's next try is the soonest. */
function waitingLine(ws: { what: string; n: number; next: Date }[]) {
  const uniq = [...new Map(ws.map((w) => [w.what, w])).values()].sort((a, b) => a.next.getTime() - b.next.getTime());
  const at = (d: Date) => d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
  return {
    message: `waiting for Amazon (day ${Math.max(...uniq.map((w) => w.n))} of ${BA_GRACE_DAYS}): ${uniq.map((w) => `${w.what} (next try ${at(w.next)} UK)`).join(", ")} not published yet`,
    retries: 0, nextRetryAt: iso(uniq[0].next),
  };
}

/** Amazon's own FATAL (not WS failing to read the file). */
const amazonFatal = (r: Pick<ReportRow, "status" | "error">) => r.status === "FATAL" && !(r.error ?? "").startsWith("Reading the report");

export function needsReport(existing: ReportRow[], week: string, recentWeek: string, now: Date): boolean {
  if (!existing.length) return true;
  if (existing.some((r) => OPEN.includes(r.status) || r.status === "DONE" || r.status === "PROCESSING")) return false;
  const latest = existing.map((r) => Date.parse(r.requested_at)).sort((a, b) => b - a)[0];
  const n = daySinceClose(week, now);
  // Not published yet: once a day up to day 7 after the week closes, then never again.
  if (existing.every(amazonFatal) && n >= 1) return n <= BA_GRACE_DAYS && now.getTime() - latest > RETRY_MS;
  if (week < recentWeek) return false; // an older week that failed or had no data stays that way
  return now.getTime() - latest > RETRY_MS;
}

/**
 * The watchdog's tick: check the open reports (at most once a minute each), ask for one missing
 * report, and refresh one product's keyword recommendations when they're a week old.
 */
export async function advanceKeywordFinder(opts: Opts = {}): Promise<FinderTick> {
  const now = opts.now ?? new Date();
  const s = await state().catch(() => null);
  if (!s) return { state: "not configured" }; // before the migration
  if (s.lease_until && Date.parse(s.lease_until) > now.getTime()) return { state: "busy" };
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  const background = opts.background ?? ((p: Promise<unknown>) => { void p.catch(() => {}); });
  await patch({ lease_until: iso(new Date(now.getTime() + LEASE_MS)), last_tick_at: iso(now) });
  const out: FinderTick = { state: "done", polled: 0, requested: null, recs: null };
  const errors: Partial<State> = {};
  // Step 7.9a: the SP-API client's own 429/5xx retries are counted and recorded, never silent.
  const retried: { status: number; message: string | null; waitMs: number }[] = [];
  const prevHook = sp ? sp.onRetry : null;
  if (sp) sp.onRetry = (r) => { retried.push({ status: r.status, message: r.message, waitMs: r.waitMs }); };
  const ba = { polled: [] as string[], failed: [] as string[], notYet: [] as { what: string; n: number; next: Date }[], waitingOn: [] as { what: string; n: number; next: Date }[], info: null as ReturnType<typeof errorInfo> | null, detail: null as string | null };
  try {
    const products = await ownAsins();
    const d = db();
    if (sp && products.length) {
      try {
        const reports = must(await d.from("kw_reports").select("*"), "keyword reports") as ReportRow[];
        // 1. The open reports.
        // Top Search Terms is asked for, checked and read only at night (02:00–05:00 UK): the server is shared.
        const night = inTopTermsWindow(ukMinutes(now));
        const due = reports.filter((r) => (r.kind !== "top_terms" || night) && ((OPEN.includes(r.status) && (opts.force || !r.checked_at || now.getTime() - Date.parse(r.checked_at) >= POLL_EVERY_MS))
          || (r.status === "PROCESSING" && r.checked_at && now.getTime() - Date.parse(r.checked_at) > STUCK_MS))).slice(0, 5);
        // One Top Search Terms file is read at a time (each is the whole marketplace).
        let reading = reports.some((r) => r.kind === "top_terms" && r.status === "PROCESSING" && !(r.checked_at && now.getTime() - Date.parse(r.checked_at) > STUCK_MS));
        for (const r of due) {
          out.polled!++;
          let g: Awaited<ReturnType<SpApiClient["getReport"]>>;
          try { g = await sp.getReport(r.report_id); }
          catch (e) {
            const info = errorInfo(e);
            await setReport(r.report_id, { checked_at: iso(now), error: info.message, http_status: info.httpStatus, amazon_code: info.amazonCode }).catch(() => {});
            ba.detail = `${r.kind} ${day(r.week_start)}`;
            throw e;
          }
          ba.polled.push(`${r.kind} ${day(r.week_start)}: ${g.status}`);
          if (g.status === "DONE" && g.documentId && r.kind === "top_terms" && reading) {
            await setReport(r.report_id, { checked_at: iso(now) }); // read after the one in progress
          } else if (g.status === "DONE" && g.documentId) {
            if (r.kind === "sqp") {
              const got = await storeSqp(sp, g.documentId);
              const asinRows = Object.fromEntries(sqpAsinsOf(r).map((a) => [a, got.byAsin[a] ?? 0]));
              await setReport(r.report_id, { status: "DONE", checked_at: iso(now), done_at: iso(new Date()), rows: got.n, asin_rows: asinRows, error: null });
              r.status = "DONE";
              r.asin_rows = asinRows;
              // Visibility alerts for the week just stored (against the week before).
              await checkVisibility(day(r.week_start), now).catch(() => 0);
            } else {
              // Top Search Terms is big: read in the background; the row says PROCESSING until it's in.
              await setReport(r.report_id, { status: "PROCESSING", checked_at: iso(now) });
              r.status = "PROCESSING";
              reading = true;
              const docId = g.documentId;
              background(storeTopTerms(sp, r, docId)
                .then((n) => setReport(r.report_id, { status: "DONE", done_at: iso(new Date()), rows: n, error: null }))
                .catch((e: Error) => setReport(r.report_id, { status: "FATAL", error: `Reading the report: ${e.message}`.slice(0, 300) })));
            }
          } else if (g.status === "FATAL" && daySinceClose(day(r.week_start), now) >= 1 && daySinceClose(day(r.week_start), now) < BA_GRACE_DAYS) {
            // Not published yet: asked again 24 hours after this request, up to day 7.
            const n = daySinceClose(day(r.week_start), now);
            const next = nextTryAt(r.kind, new Date(Date.parse(r.requested_at) + RETRY_MS + POLL_EVERY_MS));
            ba.notYet.push({ what: `${r.kind} week of ${day(r.week_start)}`, n, next });
            await setReport(r.report_id, { status: "FATAL", checked_at: iso(now), rows: 0, error: `Amazon hasn't published this week yet (day ${n} of ${BA_GRACE_DAYS}); asked again in 24 hours` });
          } else if (g.status === "CANCELLED" || g.status === "FATAL") {
            ba.failed.push(`${r.kind} ${day(r.week_start)}: ${g.status}${g.status === "FATAL" ? ` (still not published ${BA_GRACE_DAYS} days after the week closed)` : ""}`);
            await setReport(r.report_id, { status: g.status, checked_at: iso(now), rows: 0, error: g.status === "CANCELLED" ? "Amazon had no data for this week" : `Amazon couldn't make the report (still FATAL ${BA_GRACE_DAYS} days after the week closed)` });
            r.status = g.status;
          } else {
            await setReport(r.report_id, { status: g.status, checked_at: iso(now) });
            r.status = g.status;
          }
        }
        // Weeks Amazon hasn't published, still inside their 7 days: the status line says so between the daily tries.
        for (const r of reports) {
          const n = daySinceClose(day(r.week_start), now);
          if (!amazonFatal(r) || (r.error ?? "").includes(`still FATAL`) || n < 1 || n > BA_GRACE_DAYS) continue;
          if (reports.some((x) => x !== r && x.kind === r.kind && x.asin === r.asin && day(x.week_start) === day(r.week_start) && x.requested_at > r.requested_at)) continue;
          ba.waitingOn.push({ what: `${r.kind} week of ${day(r.week_start)}`, n, next: nextTryAt(r.kind, new Date(Date.parse(r.requested_at) + RETRY_MS + POLL_EVERY_MS)) });
        }
        // 2. One missing report: SQP for your own-brand ASINs, in batches within Amazon's 200 characters,
        // each week (newest first); then Top Search Terms.
        const today = ukDate(now);
        const weeks = recentWeeks(today, SQP_WEEKS);
        const latest = weeks[0].start;
        const of = (kind: string, asin: string, week: string) => reports.filter((r) => r.kind === kind && r.asin === asin && day(r.week_start) === week);
        const sqpOf = (asin: string, week: string) => reports.filter((r) => r.kind === "sqp" && day(r.week_start) === week && sqpAsinsOf(r).includes(asin));
        const brand = await sqpAsins(products, now);
        let next: { kind: "sqp" | "top_terms"; asin: string; asins?: string[]; week: { start: string; end: string } } | null = null;
        for (const w of weeks) {
          const missing = brand.filter((a) => needsReport(sqpOf(a, w.start), w.start, latest, now));
          const batch = sqpBatches(missing)[0];
          if (batch) { next = { kind: "sqp", asin: asinOption(batch), asins: batch, week: w }; break; }
        }
        const latestSqpSettled = brand.every((a) => sqpOf(a, latest).some((r) => !OPEN.includes(r.status)));
        // The week's visibility digest (off unless switched on), once every own ASIN's latest week has settled.
        if (latestSqpSettled && brand.length) await sendVisibilityDigest(latest, now).catch(() => null);
        // Top Search Terms: the latest closed week from the Monday after it, and the 11 before it (a one-off
        // backfill, newest first, one request a tick), only at night, once the latest SQP week has settled.
        const topWeeks = topTermsWeeks(today, TOP_TERMS_WEEKS);
        if (!next && latestSqpSettled && night) {
          // A week read before Step 7.7 (no rows-read count) kept only the wanted terms: read once more with the ASIN filter.
          const current = (week: string) => of("top_terms", "", week).filter((r) => !(r.status === "DONE" && r.scanned == null));
          const w = topWeeks.find((x) => needsReport(current(x.start), x.start, topWeeks[0].start, now));
          if (w) next = { kind: "top_terms", asin: "", week: w };
        }
        if (next) {
          assertWeek(next.week.start, next.week.end);
          // @amazon-rule ba.sqp.asin-option
          if (next.kind === "sqp" && next.asin.length > SQP_ASIN_CHARS) throw new Error(`The asin option is ${next.asin.length} characters; Amazon allows ${SQP_ASIN_CHARS}`);
          ba.detail = `${next.kind} ${next.week.start}`;
          const start = new Date(`${next.week.start}T00:00:00Z`), end = new Date(`${next.week.end}T23:59:59Z`);
          const id = next.kind === "sqp"
            ? await sp.createReport(SQP_TYPE, start, end, { reportPeriod: "WEEK", asin: next.asin })
            : await sp.createReport(TOP_TYPE, start, end, { reportPeriod: "WEEK" });
          must(await d.from("kw_reports").insert({ report_id: id, kind: next.kind, asin: next.asin, ...(next.asins ? { asins: next.asins } : {}), week_start: next.week.start, status: "IN_QUEUE", requested_at: iso(now), checked_at: iso(now) }), "keyword report");
          out.requested = `${next.kind}${next.asin ? ` ${next.asin}` : ""} ${next.week.start}`;
        }
        errors.ba_error = null;
      } catch (e) {
        errors.ba_error = (e as Error).message.slice(0, 300);
        ba.info = errorInfo(e);
      }
      // Every tick's outcome on the job row: requested, waiting, done, failed or retrying (with Amazon's status and code).
      const lastRetry = retried.at(-1);
      if (ba.info) {
        const again = transient(ba.info.httpStatus);
        await recordTick("brand_analytics", again
          ? { outcome: "retrying", ...ba.info, retries: retried.length || 1, nextRetryAt: iso(new Date(now.getTime() + POLL_EVERY_MS)), detail: ba.detail }
          : { outcome: "failed", ...ba.info, retries: retried.length, detail: ba.detail }, now);
      } else if (out.requested) {
        await recordTick("brand_analytics", { outcome: "requested", httpStatus: 202, message: retried.length ? `after ${retried.length} retr${retried.length === 1 ? "y" : "ies"} (${lastRetry!.status}${lastRetry!.message ? `: ${lastRetry!.message}` : ""})` : null, retries: 0, detail: out.requested }, now);
      } else if (ba.failed.length) {
        await recordTick("brand_analytics", { outcome: "failed", message: `Amazon: ${ba.failed.join("; ")}`, detail: ba.polled.join("; ") }, now);
      } else if (ba.notYet.length) {
        await recordTick("brand_analytics", { outcome: "waiting", ...waitingLine(ba.notYet), detail: ba.polled.join("; ") }, now);
      } else if (ba.polled.length) {
        const done = ba.polled.every((x) => /DONE$/.test(x));
        await recordTick("brand_analytics", { outcome: done ? "done" : "waiting", message: retried.length ? `${retried.length} retr${retried.length === 1 ? "y" : "ies"} on ${lastRetry!.status}` : null, detail: ba.polled.join("; ") }, now);
      } else if (ba.waitingOn.length) {
        await recordTick("brand_analytics", { outcome: "waiting", ...waitingLine(ba.waitingOn) }, now);
      } else {
        await touchTick("brand_analytics", now);
      }
    }
    // 3. Keyword recommendations: one product a tick, once a week.
    const fetched = { ...(s.recs_fetched ?? {}) };
    const stale = products.find((p) => !fetched[p.asin] || now.getTime() - Date.parse(fetched[p.asin]) >= RECS_EVERY_MS);
    if (stale) {
      const ctx = await (opts.ads ?? defaultAds)();
      if (ctx) {
        try {
          const n = await refreshRecs(stale.asin, ctx, now);
          fetched[stale.asin] = iso(now);
          errors.recs_fetched = fetched;
          errors.recs_error = null;
          out.recs = `${stale.asin}: ${n}`;
          await recordTick("keyword_recs", { outcome: "done", httpStatus: 200, message: `${n} recommendations`, detail: stale.asin }, now);
        } catch (e) {
          errors.recs_error = `${stale.asin}: ${(e as Error).message}`.slice(0, 300);
          const info = errorInfo(e);
          // Tried again next week (a 429/5xx too): recorded with Amazon's status and when.
          await recordTick("keyword_recs", transient(info.httpStatus)
            ? { outcome: "retrying", ...info, retries: 1, nextRetryAt: iso(new Date(now.getTime() + RECS_EVERY_MS)), detail: stale.asin }
            : { outcome: "failed", ...info, detail: stale.asin }, now);
          // Try again next week rather than every tick.
          fetched[stale.asin] = iso(now);
          errors.recs_fetched = fetched;
        }
      }
    }
    // 4. The one-off test: Amazon Ads keyword suggestions for a competitor's ASIN (read-only).
    if (!s.competitor_recs_probe) {
      const comp = await probeAsin(new Set(products.map((p) => p.asin)));
      const ctx = comp ? await (opts.ads ?? defaultAds)() : null;
      if (comp && ctx) {
        let probe: RecsProbe;
        try {
          const recs = await recommendationsFor(ctx, comp, 50);
          probe = { asin: comp, at: iso(now), ok: recs.length > 0, count: recs.length, error: recs.length ? null : "Amazon answered with no suggestions", sample: recs.slice(0, 10).map((x) => x.keyword) };
        } catch (e) {
          probe = { asin: comp, at: iso(now), ok: false, count: 0, error: (e as Error).message.slice(0, 300), sample: [] };
        }
        errors.competitor_recs_probe = probe;
      }
    }
    await patch({ ...errors, last_error: null });
    if (errors.ba_error) return { ...out, state: "error", error: errors.ba_error };
    return out;
  } catch (e) {
    const error = (e as Error).message.slice(0, 300);
    await patch({ ...errors, last_error: error }).catch(() => {});
    return { state: "error", error };
  } finally {
    if (sp) sp.onRetry = prevHook;
    await patch({ lease_until: null }).catch(() => {});
  }
}

/** A competitor ASIN to test with: tracked first, else a suggestion. */
async function probeAsin(own: Set<string>): Promise<string | null> {
  const [t, c] = await Promise.all([
    selectAll<{ competitor_asin: string }>("competitor_tracked", "competitor_asin", ["asin", "competitor_asin"]).catch(() => []),
    selectAll<{ competitor_asin: string; score: number | null }>("competitor_candidates", "competitor_asin, score", ["asin", "competitor_asin"]).catch(() => []),
  ]);
  const pick = [...t.map((x) => x.competitor_asin), ...c.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).map((x) => x.competitor_asin)].find((a) => !own.has(a));
  return pick ?? null;
}

/** The probe's answer (null until it has run). */
export async function recsProbe(): Promise<RecsProbe | null> {
  return (await state()).competitor_recs_probe ?? null;
}

/**
 * Amazon Ads' keyword suggestions for a competitor's ASIN, fetched when you ask and kept. Only when
 * the probe showed Amazon accepts an ASIN that isn't yours.
 */
export async function competitorRecs(asin: string, opts: { refresh?: boolean; now?: Date } = {}): Promise<{ supported: boolean; why: string | null; fetchedAt: string | null; recs: KeywordRec[] }> {
  const a = asin.toUpperCase();
  const probe = await recsProbe();
  if (!probe) return { supported: false, why: "Not tested yet: WS asks Amazon Ads once, on a watchdog run, whether it suggests keywords for a competitor's ASIN.", fetchedAt: null, recs: [] };
  if (!probe.ok) return { supported: false, why: `Amazon Ads didn't suggest keywords for a competitor's ASIN (${probe.asin}, ${probe.at.slice(0, 10)}): ${probe.error ?? "no answer"}. It suggests keywords only for your own advertised products, so this list is skipped.`, fetchedAt: null, recs: [] };
  const d = db();
  let rows = await selectAll<Record<string, unknown>>("kw_competitor_recs", "*", ["keyword", "match_type"], (q) => q.eq("asin", a));
  if (opts.refresh) {
    const ctx = await defaultAds();
    if (!ctx) throw new Error("Amazon Ads isn't connected (or no profile is chosen): Settings → Amazon Ads");
    const recs = await recommendationsFor(ctx, a, 100);
    const now = iso(opts.now ?? new Date());
    must(await d.from("kw_competitor_recs").delete().eq("asin", a), "competitor suggestions");
    const m = new Map<string, Record<string, unknown>>();
    for (const r of recs) m.set(`${r.keyword}|${r.matchType}`, { asin: a, keyword: r.keyword, match_type: r.matchType, rank: r.rank, bid: r.bid, fetched_at: now });
    for (const c of chunks([...m.values()], 500)) must(await d.from("kw_competitor_recs").upsert(c, { onConflict: "asin,keyword,match_type" }), "competitor suggestions");
    rows = [...m.values()];
  }
  const num = (v: unknown) => (v == null ? null : Number(v));
  return {
    supported: true, why: null, fetchedAt: rows.length ? String(rows[0].fetched_at) : null,
    recs: rows.map((r) => ({ keyword: String(r.keyword), matchType: String(r.match_type ?? ""), rank: num(r.rank), bid: num(r.bid), bidLow: null, bidHigh: null, impressionShare: null, impressionRank: null }))
      .sort((x, y) => (x.rank ?? 1e9) - (y.rank ?? 1e9)),
  };
}

/** Replace a product's stored recommendations with Amazon's latest answer. */
export async function refreshRecs(asin: string, ctx: AdsCtx, now = new Date()): Promise<number> {
  const recs: KeywordRec[] = await recommendationsFor(ctx, asin);
  const d = db();
  must(await d.from("kw_recommendations").delete().eq("asin", asin), "recommendations");
  const rows = new Map<string, Record<string, unknown>>();
  for (const r of recs) rows.set(`${r.keyword}|${r.matchType}`, { asin, keyword: r.keyword, match_type: r.matchType, rank: r.rank, bid: r.bid, bid_low: r.bidLow, bid_high: r.bidHigh, impression_share: r.impressionShare, impression_rank: r.impressionRank, fetched_at: iso(now) });
  for (const c of chunks([...rows.values()], 500)) must(await d.from("kw_recommendations").upsert(c, { onConflict: "asin,keyword,match_type" }), "recommendations");
  return rows.size;
}

/** Refresh one product's recommendations now (the page's button). */
export async function refreshRecsNow(asin: string): Promise<{ asin: string; recommendations: number }> {
  const ctx = await defaultAds();
  if (!ctx) throw new Error("Amazon Ads isn't connected (or no profile is chosen): Settings → Amazon Ads");
  const now = new Date();
  const n = await refreshRecs(asin, ctx, now);
  const s = await state();
  await patch({ recs_fetched: { ...(s.recs_fetched ?? {}), [asin]: iso(now) }, recs_error: null });
  return { asin, recommendations: n };
}

/* ===================== the page ===================== */

export interface FinderStatus {
  products: { asin: string; title: string | null }[];
  ba: { weeks: { week: string; done: number; open: number; empty: number; failed: number }[]; topTerms: { week: string; status: string; rows: number | null; error: string | null } | null; error: string | null;
    /** Top Search Terms per week (newest first): status, rows kept, rows read and the file's size. */
    topWeeks?: { week: string; status: string; rows: number | null; scanned: number | null; bytes: number | null; error: string | null; peakRssMb?: number | null; cpuMs?: number | null; wallMs?: number | null; pausedMs?: number | null }[] };
  recs: { fetched: Record<string, string>; error: string | null };
  lastTickAt: string | null;
  /** Step 7.9a: the last tick's outcome per job. */
  jobs?: JobStatus[];
}

export async function finderStatus(): Promise<FinderStatus> {
  const [products, s, reports] = await Promise.all([ownAsins(), state(), selectAll<ReportRow>("kw_reports", "*", ["report_id"])]);
  const byWeek = new Map<string, { week: string; done: number; open: number; empty: number; failed: number }>();
  for (const r of reports.filter((x) => x.kind === "sqp")) {
    const w = byWeek.get(day(r.week_start)) ?? { week: day(r.week_start), done: 0, open: 0, empty: 0, failed: 0 };
    if (r.status === "DONE") w.done++; else if (OPEN.includes(r.status)) w.open++; else if (r.status === "CANCELLED") w.empty++; else w.failed++;
    byWeek.set(w.week, w);
  }
  const top = reports.filter((x) => x.kind === "top_terms").sort((a, b) => day(b.week_start).localeCompare(day(a.week_start)) || b.requested_at.localeCompare(a.requested_at))[0];
  return {
    products,
    ba: { weeks: [...byWeek.values()].sort((a, b) => b.week.localeCompare(a.week)), topTerms: top ? { week: day(top.week_start), status: top.status, rows: top.rows, error: top.error } : null, error: s.ba_error,
      topWeeks: topWeeksOf(reports) },
    recs: { fetched: s.recs_fetched ?? {}, error: s.recs_error },
    lastTickAt: s.last_tick_at,
    jobs: (await jobStatuses().catch(() => [])).filter((j) => j.job === "brand_analytics" || j.job === "keyword_recs"),
  };
}

/** The latest report per week (a retried week shows its newest request). */
export function topWeeksOf(reports: ReportRow[]) {
  const by = new Map<string, ReportRow>();
  for (const r of reports.filter((x) => x.kind === "top_terms")) {
    const w = day(r.week_start), cur = by.get(w);
    if (!cur || r.requested_at > cur.requested_at) by.set(w, r);
  }
  return [...by.values()].sort((a, b) => day(b.week_start).localeCompare(day(a.week_start)))
    .map((r) => ({
      week: day(r.week_start), status: r.status, rows: r.rows, scanned: r.scanned ?? null, bytes: r.bytes == null ? null : Number(r.bytes), error: r.error,
      peakRssMb: r.peak_rss_mb == null ? null : Number(r.peak_rss_mb), cpuMs: r.cpu_ms == null ? null : Number(r.cpu_ms), wallMs: r.wall_ms == null ? null : Number(r.wall_ms), pausedMs: r.paused_ms == null ? null : Number(r.paused_ms),
    }));
}

export interface KeywordFinder {
  asin: string; title: string | null; rows: FinderRow[];
  sqpWeek: string | null; sqpWeeks: string[]; topTermsWeek: string | null; recsFetchedAt: string | null;
  coverage: Record<WindowDays, { from: string; to: string; covered: string | null }>;
  latestCompleteWeek: string;
  /** The first and last day of the product's stored ad search terms. */
  adsDays: { from: string | null; to: string | null };
  /** Negatives that block searches with purchases (SQP) or orders (ad search terms). */
  tooBroad: TooBroad[];
  /** The product's listing keywords (normalised), to show which rows are already on the list. */
  listing: string[];
  /** The product's campaigns per ad type (whatever the filter), for the filter's chips. */
  typeCounts?: Record<AdType, number>;
}

/** One product's keyword finder: its ad search terms, Amazon's recommendations and Brand Analytics, each keyword marked. */
export async function keywordFinder(asin: string, now = new Date(), opts: { adType?: AdType | "all" } = {}): Promise<KeywordFinder> {
  const d = db();
  const [products, all, sqpAll, recRows, harvestRows, s] = await Promise.all([
    ownAsins(), loadAll(opts),
    selectAll<Record<string, unknown>>("kw_sqp_weekly", "*", ["week_start", "query"], (q) => q.eq("asin", asin)),
    selectAll<Record<string, unknown>>("kw_recommendations", "*", ["keyword", "match_type"], (q) => q.eq("asin", asin)),
    d.from("ads_proposals").select("entity, status").eq("asin", asin).in("rule", ["harvest", "ngram_winner"]).in("status", ["approved", "exported", "uploaded", "applied"]),
    state(),
  ]);
  // The product's campaigns of every ad type (or the one filtered): mapped to it, or an SB campaign whose ads show it.
  const camps = all.campaigns.filter((c) => c.asin === asin || (!c.asin && (c.asins ?? []).includes(asin)));
  const ids = camps.map((c) => c.id);
  const campSet = new Set(ids);
  const [kws, negs] = ids.length ? await Promise.all([
    selectAll<{ keyword_text: string; match_type: string; state: string | null; campaign: string }>("ads_keywords", "keyword_text, match_type, state, campaign", ["keyword_id"], (q) => q.in("campaign", ids)),
    selectAll<{ keyword_text: string; match_type: string; campaign: string; level: string | null }>("ads_negative_keywords", "keyword_text, match_type, campaign, level", ["keyword_id"], (q) => q.in("campaign", ids)),
  ]) : [[], []];
  const listing = await selectAll<{ norm: string }>("listing_keywords", "norm", ["norm"], (q) => q.eq("asin", asin)).catch(() => [] as { norm: string }[]);
  const facts: TermFact[] = (all.terms as Record<string, unknown>[]).filter((t) => campSet.has(t.campaign as string)).map((t) => ({
    term: String(t.term), dateFrom: day(t.date_from), dateTo: day(t.date_to), impressions: t.impressions == null ? null : Number(t.impressions),
    clicks: Number(t.clicks), cost: Number(t.cost), orders: Number(t.orders), sales: Number(t.sales), source: t.source === "api" ? "api" : "import",
  }));
  const { byTerm, coverage } = termWindows(facts, ukDate(now));
  // Brand Analytics: the latest week with data for this product.
  const sqpWeeks = [...new Set(sqpAll.map((r) => day(r.week_start)))].sort().reverse();
  const sqpWeek = sqpWeeks[0] ?? null;
  const num = (v: unknown) => (v == null ? null : Number(v));
  const sqp: SqpRow[] = sqpAll.filter((r) => day(r.week_start) === sqpWeek).map((r) => ({
    asin, weekStart: day(r.week_start), weekEnd: day(r.week_end), query: String(r.query), queryScore: num(r.query_score), volume: num(r.volume),
    impressionsTotal: num(r.impressions_total), impressionsAsin: num(r.impressions_asin), impressionsShare: num(r.impressions_share),
    clicksTotal: num(r.clicks_total), clicksAsin: num(r.clicks_asin), clicksShare: num(r.clicks_share), clickRate: num(r.click_rate),
    cartAddsTotal: num(r.cart_adds_total), cartAddsAsin: num(r.cart_adds_asin), cartAddsShare: num(r.cart_adds_share),
    purchasesTotal: num(r.purchases_total), purchasesAsin: num(r.purchases_asin), purchasesShare: num(r.purchases_share), purchaseRate: num(r.purchase_rate),
    medianPrice: num(r.median_price), asinMedianPrice: num(r.asin_median_price),
  }));
  const topWeekRow = must(await d.from("kw_top_terms").select("week_start").order("week_start", { ascending: false }).limit(1), "top terms") as { week_start: string }[];
  const topTermsWeek = topWeekRow[0] ? day(topWeekRow[0].week_start) : null;
  const top: TopTermRow[] = topTermsWeek
    ? (await selectAll<Record<string, unknown>>("kw_top_terms", "*", ["search_term", "click_rank"], (q) => q.eq("week_start", topTermsWeek))).map((r) => ({
      searchTerm: String(r.search_term), frequencyRank: num(r.frequency_rank), clickRank: Number(r.click_rank), asin: String(r.clicked_asin), title: (r.clicked_title as string | null) ?? null,
      clickShare: num(r.click_share), conversionShare: num(r.conversion_share),
    }))
    : [];
  const recs: KeywordRec[] = recRows.map((r) => ({ keyword: String(r.keyword), matchType: String(r.match_type ?? ""), rank: num(r.rank), bid: num(r.bid), bidLow: num(r.bid_low), bidHigh: num(r.bid_high), impressionShare: num(r.impression_share), impressionRank: num(r.impression_rank) }));
  const harvested = new Set(((harvestRows.data ?? []) as { entity: { label?: string; type?: string } }[]).filter((p) => p.entity?.type === "search term" && p.entity.label).map((p) => normTerm(p.entity.label!)));
  const rows = buildFinder({
    terms: byTerm, recs, sqp, top, ownAsins: new Set(products.map((p) => p.asin)),
    keywords: kws.map((k) => ({ text: k.keyword_text, matchType: k.match_type, state: k.state })),
    negatives: negs.map((n) => ({ text: n.keyword_text, matchType: n.match_type })), harvested,
  });
  const campName = new Map(camps.map((c) => [c.id, c.name]));
  const broad = tooBroad(
    negs.map((n) => ({ text: n.keyword_text, matchType: n.match_type, campaign: campName.get(n.campaign) ?? n.campaign, level: n.level })),
    sqpAll.map((r) => ({ query: String(r.query), purchasesTotal: num(r.purchases_total), purchasesAsin: num(r.purchases_asin), weekStart: day(r.week_start) })),
    facts.map((f) => ({ term: f.term, orders: f.orders })),
    kws.map((k) => ({ text: k.keyword_text, matchType: k.match_type, state: k.state, campaign: campName.get(k.campaign) ?? k.campaign })),
  );
  const factDays = facts.flatMap((f) => [f.dateFrom, f.dateTo]).sort();
  return {
    asin, title: products.find((p) => p.asin === asin)?.title ?? null, rows, sqpWeek, sqpWeeks, topTermsWeek,
    recsFetchedAt: s.recs_fetched?.[asin] ?? null, coverage, latestCompleteWeek: lastCompleteWeek(ukDate(now)).start,
    adsDays: { from: factDays[0] ?? null, to: factDays.at(-1) ?? null }, tooBroad: broad, listing: listing.map((l) => l.norm),
    typeCounts: await productTypeCounts(asin),
  };
}

async function productTypeCounts(asin: string): Promise<Record<AdType, number>> {
  const out: Record<AdType, number> = { SP: 0, SB: 0, SD: 0 };
  const rows = must(await db().from("ads_campaigns").select("asin, asins, ad_type").eq("archived", false), "campaign types") as { asin: string | null; asins: string[] | null; ad_type: string | null }[];
  for (const c of rows) if (c.asin === asin || (!c.asin && (c.asins ?? []).includes(asin))) out[(c.ad_type ?? "SP") as AdType]++;
  return out;
}

/* ===================== actions (nothing is sent to Amazon) ===================== */

/**
 * "Add as exact" from the finder: approved harvest proposals (exact in the product's harvest
 * destination) at Amazon's suggested bid (the exact match type's if there is one, else the
 * best-ranked), kept within the product's Apply floor and ceiling (else the account's). They wait
 * on Ads → Proposals for Apply now, with its safety limits; nothing goes to Amazon here.
 */
export async function finderAddExact(asin: string, keywords: string[]) {
  const recs = await selectAll<{ keyword: string; match_type: string; rank: number | null; bid: number | null }>("kw_recommendations", "keyword, match_type, rank, bid", ["keyword", "match_type"], (q) => q.eq("asin", asin));
  const bids: Record<string, number | null> = {};
  const best = new Map<string, { exact: boolean; rank: number; bid: number }>();
  for (const r of recs) {
    if (r.bid == null) continue;
    const k = normTerm(r.keyword), cand = { exact: r.match_type === "exact", rank: Number(r.rank ?? 1e9), bid: Number(r.bid) };
    const cur = best.get(k);
    if (!cur || (cand.exact && !cur.exact) || (cand.exact === cur.exact && cand.rank < cur.rank)) best.set(k, cand);
  }
  for (const [k, v] of best) bids[k] = v.bid;
  const settings = await applySettings();
  const p = settings.products.find((x) => x.asin === asin);
  return queueExact(asin, keywords, { origin: "finder", bids, limits: { floor: p?.floor ?? settings.floor, ceiling: p?.ceiling ?? settings.ceiling } });
}

/* ===================== listing keywords ===================== */

export interface ListingKeyword { keyword: string; norm: string; source: string; addedAt: string }

export async function listingKeywords(asin: string): Promise<ListingKeyword[]> {
  const rows = await selectAll<{ keyword: string; norm: string; source: string; added_at: string }>("listing_keywords", "keyword, norm, source, added_at", ["norm"], (q) => q.eq("asin", asin));
  return rows.sort((a, b) => (a.added_at ?? "").localeCompare(b.added_at ?? "") || a.norm.localeCompare(b.norm)).map((r) => ({ keyword: r.keyword, norm: r.norm, source: r.source, addedAt: r.added_at }));
}

/** Copy keywords to the product's listing keywords (kept in the app; the Amazon listing isn't touched). */
export async function addListingKeywords(asin: string, keywords: string[], source = "keyword finder"): Promise<{ added: number; skipped: number }> {
  const existing = new Set((await listingKeywords(asin)).map((k) => k.norm));
  const rows = new Map<string, Record<string, unknown>>();
  for (const k of keywords) {
    const norm = normTerm(k);
    if (!norm || existing.has(norm) || rows.has(norm)) continue;
    rows.set(norm, { asin, keyword: k.trim().toLowerCase().slice(0, 200), norm, source });
  }
  if (rows.size) must(await db().from("listing_keywords").upsert([...rows.values()], { onConflict: "asin,norm", ignoreDuplicates: true }), "listing keywords");
  return { added: rows.size, skipped: keywords.length - rows.size };
}

export async function removeListingKeyword(asin: string, norm: string) {
  must(await db().from("listing_keywords").delete().eq("asin", asin).eq("norm", normTerm(norm)), "listing keywords");
}

/** The list as text, one keyword a line, for the title, bullets and backend search terms. */
export const listingText = (rows: ListingKeyword[]) => rows.map((r) => r.keyword).join("\n") + (rows.length ? "\n" : "");
