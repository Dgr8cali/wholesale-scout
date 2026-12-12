/**
 * Dayparting, pure: the heatmap (hour of day × day of week), the proposed schedule per campaign (which hours to
 * cut or raise, and what it would have saved over the last 30 days), the windows a schedule makes, the bid a
 * window sets (within the floor and ceiling, always from the base bid) and what to do at a window's end.
 * Hours are the marketplace's own (UK: Europe/London), as Amazon's hourly report gives them.
 */

export interface DaypartSettings {
  /** Propose (false, the default) or Apply: WS's hourly job changes bids (also needs the kill switch and the product's switch). */
  apply: boolean;
  /** A cut, % of the base bid (default 30, at most 50). */
  cutPct: number;
  /** A raise for hours that convert well, % (0 = off, the default; at most 20). */
  boostPct: number;
  /** Days of hourly data the schedule is based on: 14, 30 or 60. */
  lookbackDays: number;
  /** An hour is judged only with at least this many clicks over the lookback. */
  minClicks: number;
  /** "Far over target": the hour's ACoS at least this many times the target (no sales counts as over). */
  acosFactor: number;
  /** "No or few orders": at most this many orders in the hour over the lookback. */
  maxOrders: number;
}
export const DAYPART_DEFAULTS: DaypartSettings = { apply: false, cutPct: 30, boostPct: 0, lookbackDays: 30, minClicks: 10, acosFactor: 1.5, maxOrders: 1 };
export const MAX_CUT_PCT = 50;
export const MAX_BOOST_PCT = 20;
export const LOOKBACKS = [14, 30, 60] as const;
/** A campaign needs this much hourly data before any hour is judged. */
export const MIN_DAYS = 14;
export const MIN_CAMPAIGN_CLICKS = 50;
/** More cut hours than this: the campaign is poor all day, and its base bid is the thing to lower. */
export const MAX_CUT_HOURS = 16;
/** A raise needs at least this many orders in the hour, an ACoS within this share of target and a conversion at or above the campaign's. */
export const BOOST_MIN_ORDERS = 2;
export const BOOST_ACOS_SHARE = 0.7;
/** Heatmap cells with fewer clicks are shown as too little data. */
export const CELL_MIN_CLICKS = 5;

export function validSettings(x: Partial<Record<keyof DaypartSettings, unknown>>, cur: DaypartSettings = DAYPART_DEFAULTS): DaypartSettings {
  const n = (v: unknown, d: number) => (v === undefined ? d : Number(v));
  const s: DaypartSettings = {
    apply: x.apply === undefined ? cur.apply : x.apply === true,
    cutPct: n(x.cutPct, cur.cutPct), boostPct: n(x.boostPct, cur.boostPct), lookbackDays: n(x.lookbackDays, cur.lookbackDays),
    minClicks: n(x.minClicks, cur.minClicks), acosFactor: n(x.acosFactor, cur.acosFactor), maxOrders: n(x.maxOrders, cur.maxOrders),
  };
  if (!(Number.isFinite(s.cutPct) && s.cutPct >= 1 && s.cutPct <= MAX_CUT_PCT)) throw new Error(`The cut must be 1–${MAX_CUT_PCT}%`);
  if (!(Number.isFinite(s.boostPct) && s.boostPct >= 0 && s.boostPct <= MAX_BOOST_PCT)) throw new Error(`The raise must be 0–${MAX_BOOST_PCT}% (0 = off)`);
  if (!(LOOKBACKS as readonly number[]).includes(s.lookbackDays)) throw new Error("The lookback must be 14, 30 or 60 days");
  if (!(Number.isInteger(s.minClicks) && s.minClicks >= 3 && s.minClicks <= 500)) throw new Error("Minimum clicks must be a whole number, 3–500");
  if (!(Number.isFinite(s.acosFactor) && s.acosFactor >= 1 && s.acosFactor <= 5)) throw new Error("The ACoS factor must be 1–5× the target");
  if (!(Number.isInteger(s.maxOrders) && s.maxOrders >= 0 && s.maxOrders <= 10)) throw new Error("Few orders must be a whole number, 0–10");
  return s;
}

/* ===================== data ===================== */

export interface HourRow { campaign_id: string; date: string; hour: number; impressions: number; clicks: number; cost: number; orders: number; sales: number }
export interface Totals { impressions: number; clicks: number; cost: number; orders: number; sales: number }
export interface HourStat extends Totals { hour: number }

const zero = (): Totals => ({ impressions: 0, clicks: 0, cost: 0, orders: 0, sales: 0 });
const r2 = (n: number) => Math.round(n * 100) / 100;
function add(t: Totals, r: Totals) {
  t.impressions += Number(r.impressions) || 0; t.clicks += Number(r.clicks) || 0; t.cost = r2(t.cost + (Number(r.cost) || 0));
  t.orders += Number(r.orders) || 0; t.sales = r2(t.sales + (Number(r.sales) || 0));
}
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** ISO weekday of a calendar date: 1 = Monday … 7 = Sunday. */
export const weekdayOf = (iso: string) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
/** The last `days` days of data, ending on its newest date: [from, to]. */
export function windowOf(rows: { date: string }[], days: number): { from: string; to: string } | null {
  if (!rows.length) return null;
  const to = rows.reduce((a, r) => (r.date > a ? r.date : a), rows[0].date);
  return { from: addDays(to, -(days - 1)), to };
}

export const acosOf = (t: Totals) => (t.sales > 0 ? t.cost / t.sales : t.cost > 0 ? Infinity : null);
export const cvrOf = (t: Totals) => (t.clicks > 0 ? t.orders / t.clicks : null);

/** Per hour of day (0–23), over rows between from and to. */
export function byHour(rows: HourRow[], from: string, to: string): HourStat[] {
  const out = Array.from({ length: 24 }, (_, hour) => ({ hour, ...zero() }));
  for (const r of rows) if (r.date >= from && r.date <= to && r.hour >= 0 && r.hour < 24) add(out[r.hour], r);
  return out;
}

export interface HeatCell extends Totals { weekday: number; hour: number; acos: number | null; cvr: number | null; thin: boolean }
export interface Heatmap { from: string | null; to: string | null; days: number; cells: HeatCell[]; totals: Totals; warning: string | null }

/** Hour of day × day of week over the last `days` days of data (the rows of one campaign or a product's campaigns). */
export function heatmap(rows: HourRow[], days: number): Heatmap {
  const w = windowOf(rows, days);
  const cells: HeatCell[] = [];
  const totals = zero();
  const grid = new Map<string, Totals>();
  const dates = new Set<string>();
  for (const r of rows) {
    if (!w || r.date < w.from || r.date > w.to) continue;
    dates.add(r.date);
    const k = `${weekdayOf(r.date)}|${r.hour}`;
    const t = grid.get(k) ?? zero();
    add(t, r); add(totals, r);
    grid.set(k, t);
  }
  for (let weekday = 1; weekday <= 7; weekday++) for (let hour = 0; hour < 24; hour++) {
    const t = grid.get(`${weekday}|${hour}`) ?? zero();
    cells.push({ weekday, hour, ...t, acos: acosOf(t), cvr: cvrOf(t), thin: t.clicks < CELL_MIN_CLICKS });
  }
  const warning = !dates.size ? "No hourly data in this range."
    : dates.size < MIN_DAYS || totals.clicks < MIN_CAMPAIGN_CLICKS
      ? `Little data: ${dates.size} day${dates.size === 1 ? "" : "s"} and ${totals.clicks} clicks. Patterns need at least ${MIN_DAYS} days and ${MIN_CAMPAIGN_CLICKS} clicks; cells under ${CELL_MIN_CLICKS} clicks are greyed out.`
      : null;
  return { from: w?.from ?? null, to: w?.to ?? null, days: dates.size, cells, totals, warning };
}

/* ===================== the proposed schedule ===================== */

export interface ScheduleHour { hour: number; pct: number; reason: string }
export interface Proposal {
  hours: ScheduleHour[];
  stats: HourStat[];
  from: string | null; to: string | null;
  enoughData: boolean;
  note: string | null;
  /** Over the last 30 days: cut hours' spend × cut %, raised hours' spend × raise %, and the cut hours' sales. */
  saving30: number; extraSpend30: number; salesAtRisk30: number;
}

const pctTxt = (x: number) => (x === Infinity ? "no sales" : `${Math.round(x * 100)}% ACoS`);

/**
 * One campaign's schedule from its hourly rows: an hour with enough clicks, at most `maxOrders` orders and an ACoS
 * at least `acosFactor` × the target is cut; with raises on, an hour with 2+ orders, ACoS within 70% of the target
 * and a conversion at or above the campaign's is raised. Too little data, or poor nearly all day: nothing proposed.
 */
export function proposeSchedule(rows: HourRow[], targetAcos: number, s: DaypartSettings): Proposal {
  const w = windowOf(rows, s.lookbackDays);
  const empty = (note: string, stats: HourStat[] = []): Proposal => ({ hours: [], stats, from: w?.from ?? null, to: w?.to ?? null, enoughData: false, note, saving30: 0, extraSpend30: 0, salesAtRisk30: 0 });
  if (!w) return empty("No hourly data yet.");
  const stats = byHour(rows, w.from, w.to);
  const total = zero();
  for (const h of stats) add(total, h);
  const days = new Set(rows.filter((r) => r.date >= w.from && r.date <= w.to).map((r) => r.date)).size;
  if (days < MIN_DAYS || total.clicks < MIN_CAMPAIGN_CLICKS) {
    return empty(`Not enough data yet: ${days} day${days === 1 ? "" : "s"} and ${total.clicks} clicks in the last ${s.lookbackDays} days (needs ${MIN_DAYS} days and ${MIN_CAMPAIGN_CLICKS} clicks).`, stats);
  }
  const campaignCvr = cvrOf(total) ?? 0;
  const hours: ScheduleHour[] = [];
  for (const h of stats) {
    if (h.clicks < s.minClicks) continue;
    const acos = acosOf(h);
    const facts = `${h.clicks} clicks, £${h.cost.toFixed(2)} spend, ${h.orders} order${h.orders === 1 ? "" : "s"}`;
    if (h.orders <= s.maxOrders && acos != null && acos >= s.acosFactor * targetAcos) {
      hours.push({ hour: h.hour, pct: -s.cutPct, reason: `${pctTxt(acos)} against a ${Math.round(targetAcos * 100)}% target; ${facts}` });
    } else if (s.boostPct > 0 && h.orders >= BOOST_MIN_ORDERS && acos != null && acos <= BOOST_ACOS_SHARE * targetAcos && (cvrOf(h) ?? 0) >= campaignCvr) {
      hours.push({ hour: h.hour, pct: s.boostPct, reason: `${pctTxt(acos)}, converting ${Math.round((cvrOf(h) ?? 0) * 100)}% (campaign ${Math.round(campaignCvr * 100)}%); ${facts}` });
    }
  }
  const cuts = hours.filter((h) => h.pct < 0).length;
  if (cuts > MAX_CUT_HOURS) return empty(`Over target in ${cuts} of 24 hours: the whole campaign is the problem, so lower its bids (Bid down) rather than daypart it.`, stats);
  const w30 = windowOf(rows, 30)!;
  const s30 = byHour(rows, w30.from, w30.to);
  let saving30 = 0, extraSpend30 = 0, salesAtRisk30 = 0;
  for (const h of hours) {
    const t = s30[h.hour];
    if (h.pct < 0) { saving30 += t.cost * (-h.pct / 100); salesAtRisk30 += t.sales; } else extraSpend30 += t.cost * (h.pct / 100);
  }
  return {
    hours, stats, from: w.from, to: w.to, enoughData: true,
    note: hours.length ? null : "Every hour is within the rules: nothing to change.",
    saving30: r2(saving30), extraSpend30: r2(extraSpend30), salesAtRisk30: r2(salesAtRisk30),
  };
}

/* ===================== windows and bids ===================== */

export interface Window { start: number; end: number; pct: number }

/** The schedule as windows of consecutive hours with the same change, within one day (end is exclusive, ≤ 24). */
export function windowsOf(hours: ScheduleHour[]): Window[] {
  const pctAt = new Map(hours.map((h) => [h.hour, h.pct]));
  const out: Window[] = [];
  for (let h = 0; h < 24; h++) {
    const p = pctAt.get(h);
    if (!p) continue;
    const last = out[out.length - 1];
    if (last && last.end === h && last.pct === p) last.end = h + 1;
    else out.push({ start: h, end: h + 1, pct: p });
  }
  return out;
}

/** The window covering this UK hour, if any. */
export const windowAt = (hours: ScheduleHour[], hour: number): Window | null => windowsOf(hours).find((w) => hour >= w.start && hour < w.end) ?? null;

/**
 * The bid a window sets, always from the base bid (never from a bid dayparting already moved): a cut stops at the
 * floor, a raise at the ceiling; a bid already at (or past) that limit, or one that wouldn't move, is left alone.
 */
export function daypartBid(base: number | null, pct: number, floor: number, ceiling: number): { bid: number } | { skip: string } {
  if (base == null || !(base > 0)) return { skip: "no bid of its own (uses the ad group's default)" };
  if (pct < 0) {
    if (base <= floor) return { skip: `already at or below the £${floor.toFixed(2)} floor` };
    const bid = Math.max(floor, r2(base * (1 + pct / 100)));
    return bid < base ? { bid } : { skip: "wouldn't move" };
  }
  if (base >= ceiling) return { skip: `already at or above the £${ceiling.toFixed(2)} ceiling` };
  const bid = Math.min(ceiling, r2(base * (1 + pct / 100)));
  return bid > base ? { bid } : { skip: "wouldn't move" };
}

const same = (a: number | null, b: number | null) => a != null && b != null && Math.abs(a - b) < 0.005;

/**
 * At a window's end: Amazon still has dayparting's bid → put the base back; Amazon has the base already (an undo) →
 * nothing to send; anything else was changed by hand (or by another tool) during the window → keep it, it's the new base.
 */
export function restoreDecision(live: number | null | undefined, applied: number, base: number): { kind: "restore" } | { kind: "already" } | { kind: "changed"; bid: number } | { kind: "gone" } {
  if (live === undefined) return { kind: "gone" };
  if (same(live, applied)) return { kind: "restore" };
  if (same(live, base)) return { kind: "already" };
  if (live == null) return { kind: "gone" };
  return { kind: "changed", bid: live };
}

/** "01:00–04:00 −30%" */
export const windowText = (w: Window) => `${String(w.start).padStart(2, "0")}:00–${String(w.end % 24).padStart(2, "0")}:00 ${w.pct < 0 ? "−" : "+"}${Math.abs(w.pct)}%`;
