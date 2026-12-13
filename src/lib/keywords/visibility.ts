/**
 * Search visibility (Step 7.8): the pure parts. Amazon doesn't share organic rank. Brand Analytics'
 * Search Query Performance report (SQP) gives, per ASIN, week and search query, the query's volume and
 * your share of its impressions, clicks, cart adds and purchases. From the weeks WS keeps: the terms
 * to track, each term's weekly shares with week-on-week arrows, a visibility score per product, the
 * alerts, and markers for listing and big ad changes on the sparklines.
 *
 * Shares are percentages as Amazon sends them (25 = 25%).
 */
import { normTerm } from "../ads/lists";

/* ===================== asking for SQP ===================== */

/** Amazon's limit on the asin option: a space-separated list of at most 200 characters (18 ASINs). */
// @amazon-rule ba.sqp.asin-option
export const SQP_ASIN_CHARS = 200;
/** Weeks kept: the latest closed week and the 12 before it (a backfill, then one a week). */
export const VISIBILITY_WEEKS = 13;

/**
 * Own ASINs split into requests whose asin option (space-separated) stays within 200 characters.
 * Sorted and de-duplicated so the same ASINs make the same batches every week.
 */
// @amazon-rule ba.sqp.asin-option
export function sqpBatches(asins: string[], max = SQP_ASIN_CHARS): string[][] {
  const list = [...new Set(asins.map((a) => a.trim().toUpperCase()).filter((a) => /^[A-Z0-9]{10}$/.test(a)))].sort();
  const out: string[][] = [];
  let cur: string[] = [];
  for (const a of list) {
    const len = cur.length ? cur.join(" ").length + 1 + a.length : a.length;
    if (cur.length && len > max) { out.push(cur); cur = []; }
    cur.push(a);
  }
  if (cur.length) out.push(cur);
  return out;
}

/** The asin option for a batch (what Amazon is sent). */
export const asinOption = (batch: string[]) => batch.join(" ");

/* ===================== rows ===================== */

export interface VisRow {
  week: string; query: string; volume: number | null;
  impressionsShare: number | null; clicksShare: number | null; purchasesShare: number | null;
  impressionsAsin: number | null; purchasesAsin: number | null;
}

/** The terms to show: the top 20 by search volume where you had impressions in the week, plus every pinned term. */
export const DEFAULT_TRACKED = 20;
export function trackedTerms(week: VisRow[], pins: string[], n = DEFAULT_TRACKED): string[] {
  const top = week.filter((r) => (r.impressionsAsin ?? 0) > 0 || (r.impressionsShare ?? 0) > 0)
    .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0) || a.query.localeCompare(b.query))
    .slice(0, n).map((r) => normTerm(r.query));
  return [...new Set([...top, ...pins.map(normTerm)])];
}

/**
 * Visibility score for a week: the tracked terms' impression share, weighted by each term's search
 * volume: Σ(volume × impression share) ÷ Σ(volume), in % (0–100). A term not in the week's report
 * counts as 0% share at no volume (it adds nothing). Null when no tracked term has volume.
 */
export function visibilityScore(rows: { volume: number | null; impressionsShare: number | null }[]): number | null {
  let num = 0, den = 0;
  for (const r of rows) {
    const v = r.volume ?? 0;
    if (v <= 0) continue;
    num += v * (r.impressionsShare ?? 0);
    den += v;
  }
  return den > 0 ? num / den : null;
}

export type Arrow = "up" | "down" | "same" | "new" | null;
/** Week on week, in percentage points: a move under 0.1 point is "same"; no week before: "new". */
export function arrow(cur: number | null, prev: number | null): Arrow {
  if (cur == null) return null;
  if (prev == null) return "new";
  const d = cur - prev;
  return Math.abs(d) < 0.1 ? "same" : d > 0 ? "up" : "down";
}

/* ===================== alerts ===================== */

/** A pinned term's impression share down this much or more (relative) week on week. */
export const PIN_DROP = 0.3;
/** A term with at least this purchase share (%) last week that falls to 0. */
export const PURCHASE_SHARE_MIN = 1;

export interface VisAlert { term: string; kind: "pinned_drop" | "purchases_lost"; before: number; after: number }

/**
 * Week on week: a pinned term whose impression share fell 30% or more (relative, e.g. 10% → 7%), and
 * any term with 1% purchase share or more last week that has none this week. A term missing from this
 * week's report counts as 0. Only for a week whose report covered the ASIN.
 */
export function visibilityAlerts(cur: VisRow[], prev: VisRow[], pins: string[]): VisAlert[] {
  const by = (rows: VisRow[]) => new Map(rows.map((r) => [normTerm(r.query), r]));
  const c = by(cur), p = by(prev);
  const out: VisAlert[] = [];
  for (const t of new Set(pins.map(normTerm))) {
    const before = p.get(t)?.impressionsShare ?? null;
    if (before == null || before <= 0) continue;
    const after = c.get(t)?.impressionsShare ?? 0;
    if (after <= before * (1 - PIN_DROP) + 1e-9) out.push({ term: t, kind: "pinned_drop", before, after });
  }
  for (const [t, r] of p) {
    const before = r.purchasesShare ?? 0;
    if (before < PURCHASE_SHARE_MIN) continue;
    const after = c.get(t)?.purchasesShare ?? 0;
    if (after <= 0) out.push({ term: t, kind: "purchases_lost", before, after: 0 });
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || b.before - a.before || a.term.localeCompare(b.term));
}

const pct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
export function alertLine(a: VisAlert): string {
  return a.kind === "pinned_drop"
    ? `impression share on "${a.term}" fell from ${pct(a.before)} to ${pct(a.after)}`
    : `purchase share on "${a.term}" fell from ${pct(a.before)} to 0`;
}

/* ===================== change markers ===================== */

export interface Marker { week: string; date: string; kind: "listing" | "ads"; label: string }

const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The Sunday that starts the Brand Analytics week a UK date is in. */
export function weekOf(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  return addDays(date.slice(0, 10), -d.getUTCDay());
}

/** A bid or budget move of this much or more (relative) is a big ad change; so are state changes and new keywords or targets. */
export const BIG_AD_CHANGE = 0.3;
export function bigAdChange(field: string, oldV: string | null, newV: string | null): boolean {
  const f = field.toLowerCase();
  if (f === "state" || f === "create") return true;
  if (f === "bid" || f === "budget" || f.startsWith("placement")) {
    const a = Number(oldV), b = Number(newV);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
    if (a === 0) return b !== 0;
    return Math.abs(b - a) / Math.abs(a) >= BIG_AD_CHANGE;
  }
  return false;
}

/** Markers within the weeks shown, one per kind and week (several changes in a week are counted). */
export function markersFor(events: { date: string; kind: "listing" | "ads"; label: string }[], weeks: string[]): Marker[] {
  const shown = new Set(weeks);
  const by = new Map<string, { m: Marker; n: number }>();
  for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
    const w = weekOf(e.date);
    if (!shown.has(w)) continue;
    const k = `${w}|${e.kind}`;
    const cur = by.get(k);
    if (cur) { cur.n++; cur.m.label = `${cur.n} ${e.kind === "listing" ? "listing changes" : "ad changes"}`; }
    else by.set(k, { m: { week: w, date: e.date.slice(0, 10), kind: e.kind, label: e.label }, n: 1 });
  }
  return [...by.values()].map((x) => x.m).sort((a, b) => a.week.localeCompare(b.week) || a.kind.localeCompare(b.kind));
}
