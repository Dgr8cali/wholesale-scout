/**
 * Reverse ASIN (Step 7.7): the pure parts. Brand Analytics' Amazon Search Terms report
 * (GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT) gives, for each search term and week, Amazon's three
 * most-clicked products with their click share and conversion share. From the weeks WS keeps:
 * every term an ASIN is in the top 3 for, the terms a tracked competitor converts on that you
 * neither advertise on nor have in your listing (opportunities), and defence alerts when a
 * competitor newly reaches the top 3 on one of your top converting terms or you drop out of it.
 *
 * Only Amazon's top-3 clicked products are in the report: positions below 3 and ad-only wins aren't.
 */
import { normTerm } from "../ads/lists";
import { covers, termKey, words } from "../listing/optimiser";

/* ===================== weeks ===================== */

const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** Weeks kept: the latest closed week and the 11 before it (a one-off backfill, then one a week). */
// @amazon-rule ba.search-terms.periods
export const TOP_TERMS_WEEKS = 12;
/**
 * The Search Terms file is the whole UK marketplace (500–770 MB a week). The server is shared, so it is
 * asked for and read only at night: from 02:00 to 05:00 UK (minutes after midnight). A read started
 * before 05:00 runs to its end.
 */
export const TOP_TERMS_WINDOW = { from: 2 * 60, to: 5 * 60 };
export const inTopTermsWindow = (ukMinutes: number) => ukMinutes >= TOP_TERMS_WINDOW.from && ukMinutes < TOP_TERMS_WINDOW.to;

/**
 * Amazon's rule for reportPeriod WEEK: dataStartTime a Sunday and dataEndTime the Saturday after
 * (one week; a request can't span two). Throws on anything else, before Amazon is asked.
 */
// @amazon-rule ba.search-terms.periods
export function assertWeek(start: string, end: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new Error(`Not a date: ${start} to ${end}`);
  if (dow(start) !== 0) throw new Error(`A Brand Analytics week starts on a Sunday: ${start} isn't one`);
  if (dow(end) !== 6) throw new Error(`A Brand Analytics week ends on a Saturday: ${end} isn't one`);
  if (addDays(start, 6) !== end) throw new Error(`A WEEK report covers one Sunday to Saturday week: ${start} to ${end} isn't one`);
}

/**
 * The weeks to hold, newest first: the latest week that has closed, due from the Monday after it
 * (Amazon gave nothing for a week asked for on the Sunday: FATAL on 6 Dec 2026), and the `n - 1` before it.
 */
export function topTermsWeeks(today: string, n = TOP_TERMS_WEEKS): { start: string; end: string }[] {
  let end = addDays(today, -2);
  while (dow(end) !== 6) end = addDays(end, -1);
  return Array.from({ length: n }, (_, i) => ({ start: addDays(end, -6 - 7 * i), end: addDays(end, -7 * i) }));
}

/* ===================== rows ===================== */

/** One stored row: a term's clicked product at rank 1–3 in a week. Shares are fractions (0.12 = 12%). */
export interface TopRow { week: string; term: string; frequencyRank: number | null; clickRank: number; asin: string; clickShare: number | null; conversionShare: number | null }

/** Where the term is in a listing (each word, in any order, stop words aside). */
export interface ListingText { title: string | null; highlights?: string | null; bullets: string[]; backend: string | null }
export interface InListing { title: boolean; highlights: boolean; bullets: boolean; backend: boolean; any: boolean }

export function inListing(l: ListingText | null, term: string): InListing | null {
  if (!l) return null;
  const t = covers(words(l.title), term), h = covers(words(l.highlights ?? ""), term), b = covers(words(l.bullets.join(" ")), term), k = covers(words(l.backend), term);
  return { title: t, highlights: h, bullets: b, backend: k, any: t || h || b || k };
}

/** Your live keywords: the normalised text → its match types (enabled, not archived). */
export function targetingMap(keywords: { text: string; matchType: string; state: string | null }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const k of keywords) {
    if (/archived|paused/i.test(k.state ?? "")) continue;
    const t = normTerm(k.text);
    if (!t) continue;
    const m = k.matchType.toLowerCase();
    const cur = out.get(t) ?? [];
    if (!cur.includes(m)) out.set(t, [...cur, m].sort());
  }
  return out;
}

/** The newest week in `rows` and the one before it, when `rows` (or `stored`, the weeks held) has it. */
export function latestWeeks(rows: { week: string }[], stored?: string[]): { week: string | null; prev: string | null } {
  const weeks = [...new Set([...rows.map((r) => r.week), ...(stored ?? [])])].sort().reverse();
  const week = weeks[0] ?? null;
  return { week, prev: week && weeks.includes(addDays(week, -7)) ? addDays(week, -7) : null };
}

/* ===================== Reverse ASIN ===================== */

export interface ReverseItem {
  term: string; frequencyRank: number | null; clickRank: number; clickShare: number | null; conversionShare: number | null;
  /** Last week: its rank and shares on the term, or null when it wasn't in the top 3 (new). No earlier week stored: change unknown. */
  lastWeek: { clickRank: number; clickShare: number | null; conversionShare: number | null } | null;
  change: "new" | "up" | "down" | "same" | "unknown";
  clickShareChange: number | null;
  /** Your products in the top 3 for the term that week, with their rank. */
  mine: { asin: string; clickRank: number }[];
  targeted: string[] | null;
  listing: InListing | null;
}

/**
 * Every term where `asin` is one of Amazon's top 3 clicked products in the newest stored week, with
 * the week before for comparison. `rows` holds that ASIN's rows and the other rows of its terms.
 */
export function reverseAsin(rows: TopRow[], asin: string, ctx: { own: Set<string>; targeted: Map<string, string[]> | null; listing: ListingText | null; weeks?: { week: string | null; prev: string | null } }): { week: string | null; prevWeek: string | null; items: ReverseItem[] } {
  const a = asin.toUpperCase();
  const { week, prev } = ctx.weeks ?? latestWeeks(rows);
  if (!week) return { week: null, prevWeek: null, items: [] };
  const cur = rows.filter((r) => r.week === week);
  const before = new Map(rows.filter((r) => r.week === prev && r.asin === a).map((r) => [r.term, r]));
  const items = cur.filter((r) => r.asin === a).map((r): ReverseItem => {
    const lw = before.get(r.term) ?? null;
    const change = !prev ? "unknown" : !lw ? "new" : lw.clickRank > r.clickRank ? "up" : lw.clickRank < r.clickRank ? "down" : "same";
    return {
      term: r.term, frequencyRank: r.frequencyRank, clickRank: r.clickRank, clickShare: r.clickShare, conversionShare: r.conversionShare,
      lastWeek: lw ? { clickRank: lw.clickRank, clickShare: lw.clickShare, conversionShare: lw.conversionShare } : null,
      change, clickShareChange: lw && lw.clickShare != null && r.clickShare != null ? r.clickShare - lw.clickShare : null,
      mine: cur.filter((x) => x.term === r.term && ctx.own.has(x.asin)).map((x) => ({ asin: x.asin, clickRank: x.clickRank })).sort((p, q) => p.clickRank - q.clickRank),
      targeted: ctx.targeted ? ctx.targeted.get(r.term) ?? [] : null,
      listing: inListing(ctx.listing, r.term),
    };
  });
  items.sort((p, q) => (p.frequencyRank ?? Infinity) - (q.frequencyRank ?? Infinity) || p.term.localeCompare(q.term));
  return { week, prevWeek: prev, items };
}

/* ===================== opportunities ===================== */

/** A tracked competitor's conversion share at or over this makes its term an opportunity. */
export const OPPORTUNITY_CONVERSION = 0.1;

export interface Opportunity {
  term: string; frequencyRank: number | null;
  competitors: { asin: string; clickRank: number; clickShare: number | null; conversionShare: number }[];
  /** Your own product's rank on the term, when it's in the top 3. */
  myRank: number | null;
}

/**
 * The terms a tracked competitor converts on (conversion share ≥ 10% in the newest week) that this
 * product neither targets in its ads (any match type) nor has in its listing (title, Item Highlights,
 * bullets or backend), leaving out terms marked not relevant. Sorted by search frequency rank (most
 * searched first).
 */
export function opportunities(rows: TopRow[], x: { asin: string; competitors: Set<string>; targeted: Map<string, string[]>; listing: ListingText | null; dismissed: { term: string }[]; week?: string | null }): { week: string | null; items: Opportunity[] } {
  const week = x.week === undefined ? latestWeeks(rows).week : x.week;
  if (!week) return { week: null, items: [] };
  const gone = new Set(x.dismissed.map((d) => termKey(d.term)));
  const byTerm = new Map<string, Opportunity>();
  const cur = rows.filter((r) => r.week === week);
  for (const r of cur) {
    if (!x.competitors.has(r.asin) || r.conversionShare == null || r.conversionShare < OPPORTUNITY_CONVERSION) continue;
    if (gone.has(termKey(r.term))) continue;
    if ((x.targeted.get(r.term) ?? []).length) continue;
    if (inListing(x.listing, r.term)?.any) continue;
    const o = byTerm.get(r.term) ?? { term: r.term, frequencyRank: r.frequencyRank, competitors: [], myRank: cur.find((m) => m.term === r.term && m.asin === x.asin)?.clickRank ?? null };
    o.competitors.push({ asin: r.asin, clickRank: r.clickRank, clickShare: r.clickShare, conversionShare: r.conversionShare });
    byTerm.set(r.term, o);
  }
  const items = [...byTerm.values()];
  for (const o of items) o.competitors.sort((p, q) => p.clickRank - q.clickRank);
  items.sort((p, q) => (p.frequencyRank ?? Infinity) - (q.frequencyRank ?? Infinity) || p.term.localeCompare(q.term));
  return { week, items };
}

/* ===================== defence ===================== */

export interface DefenceAlert { term: string; kind: "entered" | "dropped"; competitor: string | null; before: string; after: string }

/**
 * Week against week on the product's top converting terms: a product not yours newly in the top 3,
 * or the product itself dropping out of the top 3. A term with no rows the week before has nothing
 * to compare and raises nothing.
 */
export function defenceAlerts(cur: TopRow[], prev: TopRow[], x: { asin: string; own: Set<string>; terms: string[] }): DefenceAlert[] {
  const out: DefenceAlert[] = [];
  const rank = (rows: TopRow[], a: string) => rows.find((r) => r.asin === a)?.clickRank ?? null;
  for (const raw of x.terms) {
    const term = normTerm(raw);
    const c = cur.filter((r) => r.term === term), p = prev.filter((r) => r.term === term);
    if (!c.length || !p.length) continue;
    const was = new Set(p.map((r) => r.asin));
    for (const r of c) {
      if (x.own.has(r.asin) || was.has(r.asin)) continue;
      out.push({ term, kind: "entered", competitor: r.asin, before: "not in the top 3", after: `#${r.clickRank} (${pctTxt(r.clickShare)} of clicks)` });
    }
    const before = rank(p, x.asin), now = rank(c, x.asin);
    if (before != null && now == null) out.push({ term, kind: "dropped", competitor: null, before: `#${before}`, after: "out of the top 3" });
  }
  return out;
}

export const pctTxt = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
