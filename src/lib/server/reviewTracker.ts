import "server-only";
/**
 * Review tracker (Step 6.2), read-only. Once a UK day, after the 10:00 review-request run (from
 * 10:30, or once that run has finished; at the latest from 12:00), one batched Keepa call for every
 * product (Ads products and any ASIN a review request went to): no Buy Box data, ratings included
 * (rating=1), so about 1–2 tokens a product. It stores today's star rating and ratings count, fills
 * in every earlier day from Keepa's history in the same answer (days already stored are kept), and
 * raises the alerts (rating down 0.1 or more, a new 1- or 2-star rating), emailed when Resend is set up.
 *
 * SP-API Catalog Items doesn't return ratings or reviews (none of its includedData sets has them),
 * so Keepa is the source.
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import { getKeepa } from "../keepa/client";
import type { KeepaClient } from "../keepa/types";
import { detectAlerts, gainedSince, historyDays, weeklyReviews, type AlertKind, type ReviewDay, type ReviewWeek } from "../reviews/tracker";
import { chunks, db, must, selectAll } from "./db";
import { appUrl, emailConfigured } from "./email";
import { buildAlertEmail } from "../alertEmail";
import { notify } from "./notify";

export const RUN_FROM = 10 * 60 + 30;
/** If the review-request run is still going at noon, the tracker goes ahead anyway. */
const LATEST = 12 * 60;
/** After a failed attempt (no Keepa tokens, an error), wait this long before trying again. */
const RETRY_MS = 60 * 60_000;
const LEASE_MS = 5 * 60_000;

interface State { last_run_on: string | null; last_run_at: string | null; last_attempt_at: string | null; products: number | null; tokens_used: number | null; last_error: string | null; lease_until: string | null }
export interface ReviewAlert { id: string; asin: string; title: string | null; kind: AlertKind; detail: string; day: string; createdAt: string; emailedAt: string | null }
interface Opts { now?: Date; keepa?: KeepaClient; force?: boolean }
export type TrackerTick = { state: "not configured" | "busy" | "idle" | "waiting" | "done" | "error"; products?: number; tokens?: number; alerts?: number; error?: string };

const iso = (d: Date) => d.toISOString();
const num = (v: unknown) => (v == null ? null : Number(v));

async function state(): Promise<State> {
  const r = must(await db().from("review_tracker_state").select("*").eq("id", 1).maybeSingle(), "review tracker") as State | null;
  return r ?? { last_run_on: null, last_run_at: null, last_attempt_at: null, products: null, tokens_used: null, last_error: null, lease_until: null };
}
async function patch(p: Partial<State>) {
  must(await db().from("review_tracker_state").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "review tracker");
}

/** The products tracked: every Ads product, and any ASIN a review request went to. */
export async function trackedAsins(): Promise<{ asin: string; title: string | null; own: boolean }[]> {
  const [prods, reqs] = await Promise.all([
    selectAll<{ asin: string; title: string | null }>("ads_products", "asin, title", ["asin"]),
    selectAll<{ asin: string | null; order_id: string }>("review_requests", "asin, order_id", ["order_id"], (q) => q.not("asin", "is", null)),
  ]);
  const out = new Map(prods.map((p) => [p.asin, { title: p.title, own: true }]));
  for (const r of reqs) if (r.asin && !out.has(r.asin)) out.set(r.asin, { title: null, own: false });
  return [...out].map(([asin, v]) => ({ asin, ...v })).sort((a, b) => a.asin.localeCompare(b.asin));
}

/** Whether the review-request run of today is still going (it started today and hasn't finished). */
async function requestRunGoing(today: string): Promise<boolean> {
  const r = must(await db().from("review_request_state").select("run_started_at, run_finished_at").eq("id", 1).maybeSingle(), "review state") as { run_started_at: string | null; run_finished_at: string | null } | null;
  if (!r?.run_started_at || ukDate(new Date(r.run_started_at)) !== today) return false;
  return !r.run_finished_at || Date.parse(r.run_finished_at) < Date.parse(r.run_started_at);
}

async function daysOf(asin: string): Promise<ReviewDay[]> {
  const rows = await selectAll<{ day: string; rating: number | null; ratings: number | null }>("product_reviews_daily", "day, rating, ratings", ["day"], (q) => q.eq("asin", asin));
  return rows.map((r) => ({ day: String(r.day).slice(0, 10), rating: num(r.rating), ratings: num(r.ratings) }));
}

/** The watchdog's tick: nothing until it's due, then the day's snapshot in one go. */
export async function advanceReviewTracker(opts: Opts = {}): Promise<TrackerTick> {
  const now = opts.now ?? new Date();
  const today = ukDate(now);
  const s = await state().catch(() => null);
  if (!s) return { state: "not configured" }; // before the migration
  if (!opts.force) {
    if (s.last_run_on && String(s.last_run_on).slice(0, 10) === today) return { state: "idle" };
    if (ukMinutes(now) < RUN_FROM) return { state: "idle" };
    if (s.last_attempt_at && now.getTime() - Date.parse(s.last_attempt_at) < RETRY_MS && s.last_error) return { state: "idle" };
    if (ukMinutes(now) < LATEST && (await requestRunGoing(today))) return { state: "waiting" };
  }
  const keepa = opts.keepa ?? getKeepa();
  if (!keepa.available) return { state: "not configured" };
  if (s.lease_until && Date.parse(s.lease_until) > now.getTime()) return { state: "busy" };
  await patch({ lease_until: iso(new Date(now.getTime() + LEASE_MS)), last_attempt_at: iso(now) });
  try {
    const products = await trackedAsins();
    if (!products.length) { await patch({ last_run_on: today, last_run_at: iso(now), products: 0, tokens_used: 0, last_error: null }); return { state: "done", products: 0, tokens: 0, alerts: 0 }; }
    const look = await keepa.lookupByAsins(products.map((p) => p.asin), undefined, { buyBox: false, rating: true });
    if (look.exhausted) throw new Error(`Keepa has no tokens left: ${look.exhausted.skipped} product${look.exhausted.skipped === 1 ? "" : "s"} not checked`);
    const d = db();
    const drafts: { asin: string; kind: AlertKind; detail: string; day: string }[] = [];
    for (const { asin } of products) {
      const p = look.byAsin.get(asin);
      if (!p) continue;
      // The backfill: every day Keepa's history covers, kept where a day is already stored.
      const hist = historyDays(p.ratingHistory ?? [], p.series.reviewCount, today);
      for (const c of chunks(hist, 500)) {
        must(await d.from("product_reviews_daily").upsert(c.map((h) => ({ asin, day: h.day, rating: h.rating, ratings: h.ratings, source: "keepa_history" })), { onConflict: "asin,day", ignoreDuplicates: true }), "review history");
      }
      const cur: ReviewDay = { day: today, rating: p.ratingNow ?? null, ratings: p.reviewsNow ?? null };
      if (cur.rating == null && cur.ratings == null) continue;
      const prev = (await daysOf(asin)).filter((x) => x.day < today && (x.rating != null || x.ratings != null)).at(-1) ?? null;
      must(await d.from("product_reviews_daily").upsert({ asin, day: today, rating: cur.rating, ratings: cur.ratings, source: "keepa", fetched_at: iso(now) }, { onConflict: "asin,day" }), "review today");
      for (const a of detectAlerts(prev, cur)) drafts.push({ asin, ...a, day: today });
    }
    if (drafts.length) must(await d.from("review_alerts").upsert(drafts, { onConflict: "asin,kind,day", ignoreDuplicates: true }), "review alerts");
    await emailAlerts(products);
    await patch({ last_run_on: today, last_run_at: iso(now), products: products.length, tokens_used: look.tokensUsed, last_error: null });
    return { state: "done", products: products.length, tokens: look.tokensUsed, alerts: drafts.length };
  } catch (e) {
    const error = (e as Error).message.slice(0, 300);
    await patch({ last_error: error }).catch(() => {});
    return { state: "error", error };
  } finally {
    await patch({ lease_until: null }).catch(() => {});
  }
}

export const REVIEW_ALERT_TITLE: Record<AlertKind, string> = { rating_drop: "Star rating down", low_rating: "New 1- or 2-star rating" };

/** One product's review alerts as one email, in the shared alert layout. */
export function reviewEmail(asin: string, title: string | null, alerts: { kind: AlertKind; detail: string }[]) {
  const kinds = [...new Set(alerts.map((a) => a.kind))];
  return buildAlertEmail({
    label: kinds.length === 1 ? REVIEW_ALERT_TITLE[kinds[0]] : "Review alerts", asin, title,
    body: [...alerts.map((a) => `${REVIEW_ALERT_TITLE[a.kind]}: ${a.detail}`), "Read the newest reviews on Amazon and check the listing, stock and returns."],
    link: { label: "Reviews in Wholesale Scout", url: `${appUrl()}/products/${encodeURIComponent(asin)}?tab=reviews` },
  });
}

/** Open alerts not yet emailed go out as one email per product, when email is set up; otherwise they stay in the app. */
async function emailAlerts(products: { asin: string; title: string | null }[]) {
  if (!emailConfigured()) return;
  const open = must(await db().from("review_alerts").select("id, asin, kind, detail").is("emailed_at", null).is("dismissed_at", null), "review alerts") as { id: string; asin: string; kind: AlertKind; detail: string }[];
  for (const asin of [...new Set(open.map((a) => a.asin))]) {
    const mine = open.filter((a) => a.asin === asin);
    const r = await notify("review_alerts", reviewEmail(asin, products.find((p) => p.asin === asin)?.title ?? null, mine));
    if (r.state === "sent" || r.state === "queued") must(await db().from("review_alerts").update({ emailed_at: iso(new Date()) }).in("id", mine.map((a) => a.id)), "review alerts");
  }
}

export async function openReviewAlerts(asin?: string): Promise<ReviewAlert[]> {
  let q = db().from("review_alerts").select("id, asin, kind, detail, day, created_at, emailed_at").is("dismissed_at", null).order("created_at", { ascending: false });
  if (asin) q = q.eq("asin", asin);
  const rows = must(await q, "review alerts") as { id: string; asin: string; kind: AlertKind; detail: string; day: string; created_at: string; emailed_at: string | null }[];
  const titles = new Map((await trackedAsins()).map((p) => [p.asin, p.title]));
  return rows.map((r) => ({ id: r.id, asin: r.asin, title: titles.get(r.asin) ?? null, kind: r.kind, detail: r.detail, day: String(r.day).slice(0, 10), createdAt: r.created_at, emailedAt: r.emailed_at }));
}

export async function dismissReviewAlert(id: string) {
  must(await db().from("review_alerts").update({ dismissed_at: iso(new Date()) }).eq("id", id), "review alerts");
}

const sentOf = async (asin?: string) =>
  (await selectAll<{ order_id: string; asin: string | null; sent_at: string | null }>("review_requests", "order_id, asin, sent_at", ["order_id"], (q) => q.eq("status", "sent")))
    .filter((r) => r.sent_at && (!asin || r.asin === asin)).map((r) => r.sent_at!);

export interface ProductReviews {
  asin: string;
  latest: { day: string; rating: number | null; ratings: number | null } | null;
  /** The last 90 days, oldest first, for the sparkline. */
  series: ReviewDay[];
  weeks: ReviewWeek[];
  alerts: ReviewAlert[];
  lastRun: { on: string | null; at: string | null; error: string | null };
  since: string | null;
}

/** A product's Reviews section on the dashboard. */
export async function productReviews(asin: string, now = new Date()): Promise<ProductReviews> {
  const [days, sent, alerts, s] = await Promise.all([daysOf(asin), sentOf(asin), openReviewAlerts(asin), state()]);
  const known = days.filter((d) => d.rating != null || d.ratings != null);
  const cutoff = ukDate(new Date(now.getTime() - 90 * 86_400_000));
  return {
    asin, latest: known.at(-1) ?? null, series: known.filter((d) => d.day >= cutoff),
    weeks: weeklyReviews(known, sent, now), alerts,
    lastRun: { on: s.last_run_on ? String(s.last_run_on).slice(0, 10) : null, at: s.last_run_at, error: s.last_error },
    since: known[0]?.day ?? null,
  };
}

/**
 * own: an Ads product (your listing). Other ASINs a request went to (wholesale listings) share their
 * ratings with every seller on the listing, so they're listed but not added to the total.
 */
export interface ReviewsSince { from: string | null; gained: number | null; products: { asin: string; title: string | null; own: boolean; before: number | null; now: number | null; gained: number | null }[] }

/** Settings → Review requests: ratings gained since the first request was sent, per product, and in all for your own products. */
export async function reviewsGainedSinceRequests(): Promise<ReviewsSince> {
  const sent = await selectAll<{ order_id: string; asin: string | null; sent_at: string | null }>("review_requests", "order_id, asin, sent_at", ["order_id"], (q) => q.eq("status", "sent"));
  const first = sent.map((r) => r.sent_at).filter((x): x is string => !!x).sort()[0] ?? null;
  if (!first) return { from: null, gained: null, products: [] };
  const products = await Promise.all((await trackedAsins()).map(async (p) => ({ asin: p.asin, title: p.title, own: p.own, ...gainedSince(await daysOf(p.asin), first) })));
  const counted = products.filter((p) => p.own && p.gained != null);
  return {
    from: ukDate(new Date(first)), gained: counted.length ? counted.reduce((a, p) => a + p.gained!, 0) : null,
    products: products.map(({ asin, title, own, before, now, gained }) => ({ asin, title, own, before, now, gained })),
  };
}
