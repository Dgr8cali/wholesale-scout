/**
 * Review tracker (pure): a product's star rating and ratings count per day, from Keepa; the weeks
 * of review requests sent next to the ratings gained; and the alerts (rating down 0.1 or more, a
 * new 1- or 2-star rating).
 *
 * Keepa gives the rating (one decimal) and the ratings count, not how many of each star, so a new
 * low rating is worked out from the two: it's flagged only when the numbers leave no other way.
 * Amazon's star rating is its own weighted average, not a plain one, so this is close, not exact.
 */
import { ukDay } from "../keepaLedger";
import { weekOf } from "../profit/calc";
import type { Point } from "../keepa/types";

export interface ReviewDay { day: string; rating: number | null; ratings: number | null }
export type AlertKind = "rating_drop" | "low_rating";
export interface ReviewAlertDraft { kind: AlertKind; detail: string }

const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const valid = (pts: Point[]) => pts.filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v) && v >= 0).sort((a, b) => a[0] - b[0]);

/**
 * Keepa's history as one row a UK day, each the last value known by the day's end, from the first
 * day either series has a value up to the day before `today` (today's row comes from the live
 * figures). Ratings counts are whole numbers; ratings keep one decimal.
 */
export function historyDays(rating: Point[], count: Point[], today: string): ReviewDay[] {
  const r = valid(rating), c = valid(count);
  const first = Math.min(r[0]?.[0] ?? Infinity, c[0]?.[0] ?? Infinity);
  if (!Number.isFinite(first)) return [];
  const out: ReviewDay[] = [];
  let i = 0, j = 0;
  let rating_: number | null = null, ratings: number | null = null;
  for (let day = ukDay(new Date(first)); day < today; day = addDays(day, 1)) {
    while (i < r.length && ukDay(new Date(r[i][0])) <= day) rating_ = Math.round(r[i++][1] * 10) / 10;
    while (j < c.length && ukDay(new Date(c[j][0])) <= day) ratings = Math.round(c[j++][1]);
    out.push({ day, rating: rating_, ratings });
  }
  return out;
}

/**
 * Whether the ratings added between two days must include a 1- or 2-star one. With the rating
 * shown to one decimal, the stars added sum to at most (rating₁ + 0.05)·count₁ − (rating₀ − 0.05)·count₀;
 * if that can't reach 5 for all but one and 3 for the last, one of them is 2 stars or fewer.
 */
export function newLowRatings(prev: ReviewDay, cur: ReviewDay): boolean {
  if (prev.rating == null || cur.rating == null || prev.ratings == null || cur.ratings == null) return false;
  const n = cur.ratings - prev.ratings;
  if (n < 1) return false;
  const maxSum = (cur.rating + 0.05) * cur.ratings - (prev.rating - 0.05) * prev.ratings;
  return Math.floor(maxSum + 1e-9) <= 5 * (n - 1) + 2;
}

/** The alerts between the last day stored and today's figures. */
export function detectAlerts(prev: ReviewDay | null, cur: ReviewDay): ReviewAlertDraft[] {
  if (!prev) return [];
  const out: ReviewAlertDraft[] = [];
  if (prev.rating != null && cur.rating != null && prev.rating - cur.rating >= 0.1 - 1e-9) {
    out.push({ kind: "rating_drop", detail: `Star rating fell from ${prev.rating.toFixed(1)} to ${cur.rating.toFixed(1)} (${prev.day} → ${cur.day}).` });
  }
  if (newLowRatings(prev, cur)) {
    const n = cur.ratings! - prev.ratings!;
    out.push({ kind: "low_rating", detail: `${n === 1 ? "A new rating" : `${n} new ratings`} took the rating from ${prev.rating!.toFixed(1)} to ${cur.rating!.toFixed(1)}: at least one is 1 or 2 stars (${prev.day} → ${cur.day}).` });
  }
  return out;
}

export interface ReviewWeek { week: string; requestsSent: number; ratingsGained: number | null; ratingChange: number | null; ratingsAtEnd: number | null; ratingAtEnd: number | null }

/** The last value known before a day (days sorted ascending). */
function before(days: ReviewDay[], day: string): ReviewDay | null {
  let hit: ReviewDay | null = null;
  for (const d of days) { if (d.day < day) hit = d; else break; }
  return hit;
}

/**
 * The last `weeks` Monday weeks (UK), newest first: review requests sent that week (by when they
 * were sent), ratings gained (count at the week's end less at its start) and the rating's change.
 */
export function weeklyReviews(days: ReviewDay[], sentAt: string[], now: Date, weeks = 8): ReviewWeek[] {
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const sentDays = sentAt.map((s) => ukDay(new Date(s)));
  const thisWeek = weekOf(ukDay(now));
  const out: ReviewWeek[] = [];
  for (let k = 0; k < weeks; k++) {
    const start = addDays(thisWeek, -7 * k), next = addDays(start, 7);
    const a = before(sorted, start), b = before(sorted, next);
    const gained = a?.ratings != null && b?.ratings != null ? b.ratings - a.ratings : null;
    const change = a?.rating != null && b?.rating != null ? Math.round((b.rating - a.rating) * 10) / 10 + 0 : null;
    out.push({ week: start, requestsSent: sentDays.filter((d) => d >= start && d < next).length, ratingsGained: gained, ratingChange: change, ratingsAtEnd: b?.ratings ?? null, ratingAtEnd: b?.rating ?? null });
  }
  return out;
}

/** Ratings gained since the first review request was sent: now less the last count before that day. */
export function gainedSince(days: ReviewDay[], firstSent: string | null): { from: string | null; before: number | null; now: number | null; gained: number | null } {
  if (!firstSent) return { from: null, before: null, now: null, gained: null };
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  const from = ukDay(new Date(firstSent));
  const b = before(sorted, from), n = [...sorted].reverse().find((d) => d.ratings != null) ?? null;
  return { from, before: b?.ratings ?? null, now: n?.ratings ?? null, gained: b?.ratings != null && n?.ratings != null ? n.ratings - b.ratings : null };
}
