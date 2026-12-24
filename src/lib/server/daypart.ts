import "server-only";
/**
 * Dayparting, the engine. WS's own job (the watchdog, every minute) changes the bids; no Amazon schedule rules.
 *
 * Every run, in this order:
 * 1. Fail-safe restore: every cut or raise whose window has ended (also windows missed while WS was down), and every
 *    one whose product switch, the Apply mode or the kill switch is off, is put back before anything else. Amazon
 *    still has dayparting's bid → the base bid goes back; Amazon has another bid (changed by hand, or another tool,
 *    during the window) → that bid is kept as the new base. A bid that can't be put back is emailed at once (and
 *    again each hour it stays), and retried every minute.
 * 2. Once a UK day: the proposed schedules are refreshed from the hourly data, and the bids of every campaign with a
 *    schedule are read (read-only) so a change made outside WS is noticed: such a campaign is left alone for 7 days,
 *    and none is touched before 7 days of watching.
 * 3. Once a UK hour, only in Apply mode with the kill switch on: each switched-on product's campaigns in a window get
 *    their enabled keyword and target bids moved from the base bid (never from a moved bid: an entity already moved
 *    is skipped), within the bid floor and ceiling. The row in ads_daypart_active is written before the bid is sent,
 *    so a crash mid-send still has something to put back.
 * 4. 17:50 UK: one summary notification (the daily digest's line) of the last 24 hours.
 */
import { daypartAllows, daypartModes } from "./adsGoals";
import {
  DAYPART_DEFAULTS, daypartBid, heatmap, proposeSchedule, restoreDecision, validSettings, windowAt, windowsOf,
  type DaypartSettings, type Heatmap, type HourRow, type HourStat, type ScheduleHour,
} from "../ads/daypart";
import { ukDate, ukMinutes } from "../adsapi/reports";
import { spList, spListByCampaigns, spWrite, type SpContext } from "../adsapi/sp";
import { adsSettings } from "./ads";
import { applySettings } from "./adsApply";
import { adsRefusal, adsSession } from "./adsConnection";
import { chunks, db, must, selectAll } from "./db";
import { appUrl, escapeHtml } from "./email";
import { notify, notifySystem } from "./notify";

const DAY = 86_400_000, HOUR = 3_600_000;
const iso = (d: Date) => d.toISOString();
const n = (v: unknown) => (v == null || v === "" ? null : Number(v));
const same = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.005;
export const WATCH_DAYS = 7;
export const FOREIGN_DAYS = 7;
const LEASE_MS = 5 * 60_000;
export const MAX_APPLY_ERRORS = 3;
/** At most this many bids moved in one hour's run. */
export const MAX_MOVES_PER_RUN = 500;
export const SUMMARY_AT = 17 * 60 + 50;
const OBSERVE_FROM = 6 * 60;

type Entity = "keywords" | "targets";
export interface ActiveRow {
  entity_type: Entity; entity_id: string; campaign_id: string; asin: string | null;
  base_bid: number; applied_bid: number; pct: number; window_start: string; window_end: string; applied_at: string;
  restore_attempts: number; last_error: string | null; alerted_at: string | null;
}
interface StateRow { last_apply_hour: string | null; last_observe_on: string | null; last_refresh_on: string | null; last_summary_on: string | null; off_reason: string | null; off_at: string | null; lease_until: string | null }
export interface ScheduleRow {
  campaign_id: string; asin: string | null; campaign_name: string | null; hours: ScheduleHour[]; stats: HourStat[]; lookback_days: number;
  data_from: string | null; data_to: string | null; target_acos: number | null; enough_data: boolean; note: string | null;
  saving30: number; extra_spend30: number; sales_at_risk30: number; computed_at: string;
}

/* ===================== settings ===================== */

const KEYS: Record<keyof DaypartSettings, string> = {
  apply: "daypartApply", cutPct: "daypartCutPct", boostPct: "daypartBoostPct", lookbackDays: "daypartLookback",
  minClicks: "daypartMinClicks", acosFactor: "daypartAcosFactor", maxOrders: "daypartMaxOrders",
};

export async function daypartSettings(): Promise<DaypartSettings> {
  const res = await db().from("ads_settings").select("key, value");
  const v = Object.fromEntries(((res.data ?? []) as { key: string; value: number }[]).map((r) => [r.key, Number(r.value)]));
  const d = DAYPART_DEFAULTS;
  return {
    apply: (v[KEYS.apply] ?? 0) >= 1, cutPct: v[KEYS.cutPct] ?? d.cutPct, boostPct: v[KEYS.boostPct] ?? d.boostPct, lookbackDays: v[KEYS.lookbackDays] ?? d.lookbackDays,
    minClicks: v[KEYS.minClicks] ?? d.minClicks, acosFactor: v[KEYS.acosFactor] ?? d.acosFactor, maxOrders: v[KEYS.maxOrders] ?? d.maxOrders,
  };
}

/** Saves the settings; switching Apply on clears why it last switched itself off. Schedules are recomputed. */
export async function saveDaypartSettings(input: Partial<Record<keyof DaypartSettings, unknown>>, now = new Date()): Promise<DaypartSettings> {
  const s = validSettings(input, await daypartSettings());
  const rows = (Object.keys(KEYS) as (keyof DaypartSettings)[]).filter((k) => input[k] !== undefined)
    .map((k) => ({ key: KEYS[k], value: k === "apply" ? (s.apply ? 1 : 0) : (s[k] as number), updated_at: iso(now) }));
  if (rows.length) must(await db().from("ads_settings").upsert(rows, { onConflict: "key" }), "dayparting settings");
  if (input.apply === true) await patchState({ off_reason: null, off_at: null });
  await refreshSchedules(now, s);
  return s;
}

/** The per-product Dayparting switch (off by default). Switching it off puts the product's moved bids back on the next run. */
export async function setProductDaypart(asin: string, on: boolean): Promise<void> {
  const r = must(await db().from("ads_products").update({ daypart: on }).eq("asin", asin).select("asin"), "dayparting switch") as { asin: string }[];
  if (!r.length) throw new Error(`${asin} isn't one of your ads products`);
}

/* ===================== state ===================== */

async function state(): Promise<StateRow> {
  const r = await db().from("ads_daypart_state").select("last_apply_hour, last_observe_on, last_refresh_on, last_summary_on, off_reason, off_at, lease_until").eq("id", 1).maybeSingle();
  return (r.data as StateRow | null) ?? { last_apply_hour: null, last_observe_on: null, last_refresh_on: null, last_summary_on: null, off_reason: null, off_at: null, lease_until: null };
}
async function patchState(p: Partial<StateRow>) {
  must(await db().from("ads_daypart_state").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "dayparting state");
}

/** The UK hour now: "2026-12-24T15", its hour (0–23) and the instant it began. */
export function ukHour(now: Date): { key: string; hour: number; start: Date } {
  const m = ukMinutes(now);
  const hour = Math.floor(m / 60);
  const start = new Date(now.getTime() - (m % 60) * 60_000 - now.getUTCSeconds() * 1000 - now.getUTCMilliseconds());
  return { key: `${ukDate(now)}T${String(hour).padStart(2, "0")}`, hour, start };
}

/* ===================== schedules ===================== */

async function targetsByAsin(): Promise<(asin: string | null) => number> {
  const [prods, tgts, settings] = await Promise.all([
    db().from("ads_products").select("asin, phase"),
    db().from("ads_targets").select("asin, target_acos_launch, target_acos_steady"),
    adsSettings(),
  ]);
  const phase = new Map(((prods.data ?? []) as { asin: string; phase: string | null }[]).map((p) => [p.asin, p.phase ?? "launch"]));
  const t = new Map(((tgts.data ?? []) as { asin: string; target_acos_launch: number | null; target_acos_steady: number | null }[]).map((x) => [x.asin, x]));
  return (asin) => {
    const x = asin ? t.get(asin) : undefined;
    const v = asin && phase.get(asin) === "steady" ? x?.target_acos_steady : x?.target_acos_launch;
    return (v != null ? Number(v) : settings.targetAcos) / 100;
  };
}

async function hourlyRows(sinceDays: number, now: Date, campaignIds?: string[]): Promise<HourRow[]> {
  const since = new Date(now.getTime() - sinceDays * DAY).toISOString().slice(0, 10);
  const rows = await selectAll<HourRow>("ads_hourly", "campaign_id, date, hour, impressions, clicks, cost, orders, sales", ["campaign_id", "date", "hour"],
    (q) => (campaignIds ? q.gte("date", since).in("campaign_id", campaignIds) : q.gte("date", since)));
  return rows.map((r) => ({ ...r, hour: Number(r.hour), impressions: Number(r.impressions), clicks: Number(r.clicks), cost: Number(r.cost), orders: Number(r.orders), sales: Number(r.sales) }));
}

/** Recomputes every campaign's proposed schedule from the hourly data (after an hourly import, daily, and on settings change). */
export async function refreshSchedules(now = new Date(), s?: DaypartSettings): Promise<number> {
  const settings = s ?? (await daypartSettings());
  const rows = await hourlyRows(Math.max(settings.lookbackDays, 30) + 3, now);
  const camps = ((await db().from("ads_campaigns").select("campaign_id, asin, name")).data ?? []) as { campaign_id: string | null; asin: string | null; name: string }[];
  const info = new Map(camps.filter((c) => c.campaign_id).map((c) => [c.campaign_id!, c]));
  const target = await targetsByAsin();
  const byCampaign = new Map<string, HourRow[]>();
  for (const r of rows) byCampaign.set(r.campaign_id, [...(byCampaign.get(r.campaign_id) ?? []), r]);
  const out = [...byCampaign].map(([id, rs]) => {
    const c = info.get(id);
    const t = target(c?.asin ?? null);
    const p = proposeSchedule(rs, t, settings);
    return {
      campaign_id: id, asin: c?.asin ?? null, campaign_name: c?.name ?? null, hours: p.hours, stats: p.stats, lookback_days: settings.lookbackDays,
      data_from: p.from, data_to: p.to, target_acos: t, enough_data: p.enoughData, note: p.note,
      saving30: p.saving30, extra_spend30: p.extraSpend30, sales_at_risk30: p.salesAtRisk30, computed_at: iso(now),
    };
  });
  for (const c of chunks(out, 100)) must(await db().from("ads_daypart_schedules").upsert(c, { onConflict: "campaign_id" }), "dayparting schedules");
  return out.length;
}

/* ===================== Amazon ===================== */

async function session(f?: typeof fetch, sleep?: (ms: number) => Promise<void>): Promise<SpContext> {
  const s = await adsSession(f);
  if (!s.profileId) throw new Error("Choose the UK profile in Settings → Amazon Ads first");
  return { env: s.env, token: s.token, profileId: s.profileId, f, sleep };
}
const bidOf = (x: Record<string, unknown> | undefined) => (x ? n(x.bid) : undefined);
const idKey = (e: Entity) => (e === "keywords" ? "keywordId" : "targetId");

async function log(rows: Record<string, unknown>[]) {
  for (const c of chunks(rows, 200)) if (c.length) {
    const r = await db().from("ads_change_log").insert(c);
    if (r.error) console.error(`[daypart] change log: ${r.error.message}`);
  }
}
const logRow = (runId: string, a: { entity_type: Entity; entity_id: string; asin: string | null }, rule: string, oldV: number, newV: number, ok: boolean, error: string | null, change: Record<string, unknown>, now: Date) => ({
  applied_at: iso(now), run_id: runId, proposal_id: null, product_asin: a.asin, rule, entity_type: a.entity_type, entity_id: a.entity_id, field: "bid",
  old_value: oldV.toFixed(2), new_value: newV.toFixed(2), api_status: ok ? "applied" : "error", api_error: error?.slice(0, 1000) ?? null, source: "dayparting", change,
});

/** The app's own copy of a bid (ads_keywords / ads_product_targets): the base, which the other rules read. */
async function setLocalBid(entity: Entity, id: string, bid: number) {
  const r = await db().from(entity === "keywords" ? "ads_keywords" : "ads_product_targets").update({ bid }).eq(entity === "keywords" ? "keyword_id" : "target_id", id);
  if (r.error) console.error(`[daypart] local bid: ${r.error.message}`);
}

/**
 * An import (bulk sheet or API pull) taken during a window brings dayparting's temporary bid into the app's own copy:
 * set back to the base, so the other rules, the stale check and the cool-off never work from a moved bid.
 */
export async function keepLocalBase(): Promise<number> {
  const rows = await activeRows();
  let fixed = 0;
  for (const entity of ["keywords", "targets"] as Entity[]) {
    const mine = rows.filter((r) => r.entity_type === entity);
    if (!mine.length) continue;
    const table = entity === "keywords" ? "ads_keywords" : "ads_product_targets", key = entity === "keywords" ? "keyword_id" : "target_id";
    for (const c of chunks(mine)) {
      const local = ((await db().from(table).select(`${key}, bid`).in(key, c.map((r) => r.entity_id))).data ?? []) as Record<string, unknown>[];
      for (const l of local) {
        const a = c.find((r) => r.entity_id === String(l[key]));
        if (a && same(n(l.bid), a.applied_bid) && !same(a.applied_bid, a.base_bid)) { await setLocalBid(entity, a.entity_id, a.base_bid); fixed++; }
      }
    }
  }
  return fixed;
}

/* ===================== 1. restore ===================== */

export interface RestoreResult { restored: number; kept: number; already: number; gone: number; failed: number }

async function activeRows(): Promise<ActiveRow[]> {
  const r = await db().from("ads_daypart_active").select("*");
  if (r.error) return []; // before the migration
  return ((r.data ?? []) as ActiveRow[]).map((a) => ({ ...a, base_bid: Number(a.base_bid), applied_bid: Number(a.applied_bid), pct: Number(a.pct) }));
}

/** Which moved bids must go back now, and why (window over, or a switch off). */
async function dueForRestore(rows: ActiveRow[], now: Date, all: boolean): Promise<{ row: ActiveRow; why: string }[]> {
  if (!rows.length) return [];
  if (all) return rows.map((row) => ({ row, why: "Revert all" }));
  const [s, apply, prods] = await Promise.all([
    daypartSettings(), applySettings(),
    db().from("ads_products").select("asin, daypart").eq("daypart", true),
  ]);
  const on = new Set(((prods.data ?? []) as { asin: string }[]).map((p) => p.asin));
  const modes = await daypartModes([...on]);
  return rows.flatMap((row) => {
    const why = Date.parse(row.window_end) <= now.getTime() ? "window ended"
      : !s.apply ? "dayparting set to Propose" : !apply.enabled ? "the Apply kill switch is off"
      : !row.asin || !on.has(row.asin) ? "the product's Dayparting switch is off"
      : !daypartAllows(modes.get(row.asin), row.pct) ? "the product's goal doesn't allow it" : null;
    return why ? [{ row, why }] : [];
  });
}

/**
 * Puts the base bids back for every due moved bid (all of them with `all`). Never throws: a failure is kept on the
 * row, retried next minute and emailed at once (then hourly while it lasts).
 */
export async function restoreDue(now: Date, opts: { all?: boolean; f?: typeof fetch; sleep?: (ms: number) => Promise<void>; runId?: string } = {}): Promise<RestoreResult> {
  const out: RestoreResult = { restored: 0, kept: 0, already: 0, gone: 0, failed: 0 };
  const due = await dueForRestore(await activeRows(), now, !!opts.all);
  if (!due.length) return out;
  const runId = opts.runId ?? crypto.randomUUID();
  const fail = async (rows: ActiveRow[], error: string) => {
    out.failed += rows.length;
    for (const r of rows) must(await db().from("ads_daypart_active").update({ restore_attempts: r.restore_attempts + 1, last_error: error.slice(0, 500) }).eq("entity_type", r.entity_type).eq("entity_id", r.entity_id), "restore attempt");
    await alertRestore(rows.map((r) => ({ ...r, last_error: error })), now);
  };
  /**
   * A refused call. The ad account not shared: the reason is kept on the rows, with no alert (one email says so when
   * it starts), and the bids are put back once the account is back. True: stop here.
   */
  const refused = async (e: unknown, rows: ActiveRow[], prefix = ""): Promise<boolean> => {
    const r = await adsRefusal(e, opts.f);
    if (r.kind !== "not_shared") { await fail(rows, prefix + r.message); return false; }
    out.failed += rows.length;
    for (const x of rows) must(await db().from("ads_daypart_active").update({ last_error: r.message }).eq("entity_type", x.entity_type).eq("entity_id", x.entity_id), "restore attempt");
    return true;
  };
  let ctx: SpContext;
  try { ctx = await session(opts.f, opts.sleep); } catch (e) {
    await refused(e, due.map((d) => d.row));
    return out;
  }
  const logs: Record<string, unknown>[] = [];
  for (const entity of ["keywords", "targets"] as Entity[]) {
    const mine = due.filter((d) => d.row.entity_type === entity);
    if (!mine.length) continue;
    let live: Map<string, Record<string, unknown>>;
    try { live = await spList(ctx, entity, mine.map((d) => d.row.entity_id)); } catch (e) {
      if (await refused(e, mine.map((d) => d.row), "Couldn't read the bids from Amazon: ")) break;
      continue;
    }
    const puts: { row: ActiveRow; why: string }[] = [];
    for (const d of mine) {
      const x = live.get(d.row.entity_id);
      const dec = restoreDecision(x ? bidOf(x) ?? null : undefined, d.row.applied_bid, d.row.base_bid);
      if (dec.kind === "restore") { puts.push(d); continue; }
      if (dec.kind === "changed") {
        // Changed at Amazon during the window: that bid is the new base, never overwritten.
        out.kept++;
        await setLocalBid(entity, d.row.entity_id, dec.bid);
        logs.push(logRow(runId, d.row, "dayparting_restore", d.row.applied_bid, dec.bid, true, null, { kept: true, note: `Changed at Amazon to £${dec.bid.toFixed(2)} during the window: kept as the new base (not set back to £${d.row.base_bid.toFixed(2)})`, campaignId: d.row.campaign_id }, now));
        await markForeign(d.row.campaign_id, now, `${entity === "keywords" ? "keyword" : "target"} ${d.row.entity_id}: bid changed outside WS to £${dec.bid.toFixed(2)} during a dayparting window`);
        await watchBid(entity, d.row.entity_id, d.row.campaign_id, dec.bid, now);
      } else if (dec.kind === "already") out.already++;
      else out.gone++;
      await dropActive(d.row);
    }
    if (!puts.length) continue;
    let res;
    try { res = await spWrite(ctx, entity, "PUT", puts.map((d) => ({ [idKey(entity)]: d.row.entity_id, bid: d.row.base_bid }))); } catch (e) {
      if (await refused(e, puts.map((d) => d.row))) break;
      continue;
    }
    const failed: ActiveRow[] = [];
    for (const [i, d] of puts.entries()) {
      const r = res[i];
      logs.push(logRow(runId, d.row, "dayparting_restore", d.row.applied_bid, d.row.base_bid, r.ok, r.ok ? null : r.error, { why: d.why, campaignId: d.row.campaign_id }, now));
      if (r.ok) { out.restored++; await dropActive(d.row); await setLocalBid(entity, d.row.entity_id, d.row.base_bid); await watchBid(entity, d.row.entity_id, d.row.campaign_id, d.row.base_bid, now); }
      else failed.push({ ...d.row, last_error: r.error });
    }
    if (failed.length) {
      out.failed += failed.length;
      for (const r of failed) must(await db().from("ads_daypart_active").update({ restore_attempts: r.restore_attempts + 1, last_error: (r.last_error ?? "").slice(0, 500) }).eq("entity_type", r.entity_type).eq("entity_id", r.entity_id), "restore attempt");
      await alertRestore(failed, now);
    }
  }
  await log(logs);
  return out;
}

async function dropActive(r: ActiveRow) {
  must(await db().from("ads_daypart_active").delete().eq("entity_type", r.entity_type).eq("entity_id", r.entity_id), "drop moved bid");
}

/** Emails at once (urgent, past the digest) the bids that couldn't be put back; again each hour they stay. */
async function alertRestore(rows: ActiveRow[], now: Date) {
  const due = rows.filter((r) => !r.alerted_at || now.getTime() - Date.parse(r.alerted_at) >= HOUR);
  if (!due.length) return;
  const overdue = due.filter((r) => now.getTime() > Date.parse(r.window_end) + HOUR).length;
  const lines = due.map((r) => `${r.entity_type === "keywords" ? "Keyword" : "Target"} ${r.entity_id} (campaign ${r.campaign_id}${r.asin ? `, ${r.asin}` : ""}): at £${r.applied_bid.toFixed(2)}, base £${r.base_bid.toFixed(2)}, window ended ${new Date(r.window_end).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}. ${r.last_error ?? ""}`.trim());
  const url = `${appUrl()}/ads/automation?tab=dayparting`;
  const subject = `Dayparting couldn't put ${due.length} bid${due.length === 1 ? "" : "s"} back${overdue ? ` (${overdue} over an hour late)` : ""}`;
  const detail = `These bids are still at dayparting's value. WS keeps trying every minute. To fix by hand, set them to the base bid in Amazon Ads; WS will then keep yours.`;
  await notify("system", {
    subject,
    text: `${detail}\n\n${lines.join("\n")}\n\n${url}`,
    html: `<p>${escapeHtml(detail)}</p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul><p><a href="${escapeHtml(url)}">Dayparting in Wholesale Scout</a></p>`,
  }, { urgent: true, dedupeKey: `daypart-restore:${ukHour(now).key}`, dedupeHours: 1, now });
  for (const r of due) must(await db().from("ads_daypart_active").update({ alerted_at: iso(now) }).eq("entity_type", r.entity_type).eq("entity_id", r.entity_id), "alerted");
}

/* ===================== 2. watching for other tools ===================== */

async function watchBid(entity: Entity, id: string, campaignId: string, bid: number | null, now: Date) {
  const r = await db().from("ads_daypart_watch").upsert({ entity_type: entity, entity_id: id, campaign_id: campaignId, bid, seen_at: iso(now) }, { onConflict: "entity_type,entity_id" });
  if (r.error) console.error(`[daypart] watch: ${r.error.message}`);
}

async function markForeign(campaignId: string, now: Date, note: string) {
  const cur = (await db().from("ads_daypart_campaigns").select("campaign_id").eq("campaign_id", campaignId).maybeSingle()).data;
  must(await db().from("ads_daypart_campaigns").upsert({ campaign_id: campaignId, foreign_change_at: iso(now), foreign_note: note.slice(0, 300), ...(cur ? {} : { first_seen_at: iso(now) }) }, { onConflict: "campaign_id" }), "other tool");
}

/**
 * Compares the bids read now with the last ones seen: a change WS didn't make (no change-log row with that value
 * since, and not dayparting's own bid) marks the campaign as changed by another tool (or by hand). New campaigns
 * start their 7 days of watching.
 */
export async function observe(live: { entity: Entity; id: string; campaignId: string; bid: number | null }[], now: Date): Promise<string[]> {
  if (!live.length) return [];
  const d = db();
  const campaigns = [...new Set(live.map((l) => l.campaignId))];
  const [seen, known, active] = await Promise.all([
    selectAll<{ entity_type: Entity; entity_id: string; bid: number | null; seen_at: string }>("ads_daypart_watch", "entity_type, entity_id, bid, seen_at", ["entity_type", "entity_id"], (q) => q.in("campaign_id", campaigns)),
    d.from("ads_daypart_campaigns").select("campaign_id").in("campaign_id", campaigns),
    activeRows(),
  ]);
  const prev = new Map(seen.map((s) => [`${s.entity_type}:${s.entity_id}`, s]));
  const moved = new Map(active.map((a) => [`${a.entity_type}:${a.entity_id}`, a]));
  const changedIds = live.filter((l) => { const p = prev.get(`${l.entity}:${l.id}`); return p && !same(n(p.bid), l.bid) && !(p.bid == null && l.bid == null); });
  const wsValues = new Map<string, { value: number; at: string }[]>();
  for (const c of chunks(changedIds.map((l) => l.id))) {
    if (!c.length) continue;
    const r = await d.from("ads_change_log").select("entity_type, entity_id, new_value, applied_at").eq("api_status", "applied").in("entity_id", c).eq("field", "bid").gte("applied_at", iso(new Date(now.getTime() - 30 * DAY)));
    for (const x of (r.data ?? []) as { entity_type: string; entity_id: string; new_value: string | null; applied_at: string }[]) {
      const k = `${x.entity_type}:${x.entity_id}`;
      wsValues.set(k, [...(wsValues.get(k) ?? []), { value: Number(x.new_value), at: x.applied_at }]);
    }
  }
  const foreign = new Map<string, string>();
  for (const l of changedIds) {
    const k = `${l.entity}:${l.id}`, p = prev.get(k)!, a = moved.get(k);
    const byWs = (a && (same(a.applied_bid, l.bid) || same(a.base_bid, l.bid))) || (wsValues.get(k) ?? []).some((w) => w.at >= p.seen_at && same(w.value, l.bid));
    if (!byWs && !foreign.has(l.campaignId)) foreign.set(l.campaignId, `${l.entity === "keywords" ? "keyword" : "target"} ${l.id}: bid £${n(p.bid)?.toFixed(2) ?? "—"} → £${l.bid?.toFixed(2) ?? "—"}, not changed by WS`);
  }
  for (const c of chunks(live, 200)) must(await d.from("ads_daypart_watch").upsert(c.map((l) => ({ entity_type: l.entity, entity_id: l.id, campaign_id: l.campaignId, bid: l.bid, seen_at: iso(now) })), { onConflict: "entity_type,entity_id" }), "bid watch");
  const have = new Set(((known.data ?? []) as { campaign_id: string }[]).map((x) => x.campaign_id));
  const fresh = campaigns.filter((c) => !have.has(c) && !foreign.has(c));
  if (fresh.length) must(await d.from("ads_daypart_campaigns").upsert(fresh.map((c) => ({ campaign_id: c, first_seen_at: iso(now) })), { onConflict: "campaign_id" }), "watched campaigns");
  for (const [c, note] of foreign) await markForeign(c, now, note);
  return [...foreign.keys()];
}

/** Why a campaign can't be dayparted now (watching under 7 days, or changed outside WS in the last 7), or null. */
export function campaignBlock(row: { first_seen_at: string; foreign_change_at: string | null; foreign_note: string | null } | undefined, now: Date): string | null {
  if (!row) return "Not watched yet: WS reads its bids once a day and needs 7 days without changes from other tools first";
  if (row.foreign_change_at && now.getTime() - Date.parse(row.foreign_change_at) < FOREIGN_DAYS * DAY) {
    const until = new Date(Date.parse(row.foreign_change_at) + FOREIGN_DAYS * DAY).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short" });
    return `Bids changed outside WS (another tool such as AdPilotPro, or by hand) on ${new Date(row.foreign_change_at).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short" })}${row.foreign_note ? ` (${row.foreign_note})` : ""}: left alone until ${until}`;
  }
  const watched = Math.floor((now.getTime() - Date.parse(row.first_seen_at)) / DAY);
  if (watched < WATCH_DAYS) return `Watching for other tools' changes: ${watched} of ${WATCH_DAYS} days`;
  return null;
}

async function readCampaignBids(ctx: SpContext, campaignIds: string[]) {
  const out: { entity: Entity; id: string; campaignId: string; bid: number | null }[] = [];
  for (const entity of ["keywords", "targets"] as Entity[]) {
    const m = await spListByCampaigns(ctx, entity, campaignIds);
    for (const [id, x] of m) if (String(x.state ?? "").toUpperCase() === "ENABLED") out.push({ entity, id, campaignId: String(x.campaignId), bid: n(x.bid) });
  }
  return out;
}

/* ===================== 3. applying ===================== */

export interface ApplyResult { status: "done" | "skipped" | "stopped"; reason: string | null; moved: number; skipped: number; errors: number; campaigns: { campaignId: string; window: string | null; moved: number; note: string | null }[] }

async function applyHour(now: Date, opts: { f?: typeof fetch; sleep?: (ms: number) => Promise<void>; runId: string }): Promise<ApplyResult> {
  const res: ApplyResult = { status: "done", reason: null, moved: 0, skipped: 0, errors: 0, campaigns: [] };
  const s = await daypartSettings();
  if (!s.apply) return { ...res, status: "skipped", reason: "Propose mode" };
  const limits = await applySettings();
  if (!limits.enabled) return { ...res, status: "skipped", reason: "the Apply kill switch is off" };
  const prods = ((await db().from("ads_products").select("asin, daypart").eq("daypart", true)).data ?? []) as { asin: string }[];
  if (!prods.length) return { ...res, status: "skipped", reason: "no product has Dayparting on" };
  const scheds = must(await db().from("ads_daypart_schedules").select("*").in("asin", prods.map((p) => p.asin)).eq("enough_data", true), "schedules") as ScheduleRow[];
  const h = ukHour(now);
  // Under the switch, the goal: Launch has no dayparting, Profit cuts only.
  const modes = await daypartModes(prods.map((p) => p.asin));
  const inWindow = scheds.map((sc) => ({ sc, w: windowAt(sc.hours ?? [], h.hour) })).filter((x) => x.w && daypartAllows(x.sc.asin ? modes.get(x.sc.asin) : undefined, x.w.pct));
  if (!inWindow.length) return { ...res, status: "skipped", reason: "no schedule has a window this hour" };

  let ctx: SpContext;
  try { ctx = await session(opts.f, opts.sleep); } catch (e) {
    return { ...res, status: "stopped", reason: (await adsRefusal(e, opts.f)).message, errors: 1 };
  }
  const ids = inWindow.map((x) => x.sc.campaign_id);
  let live: Awaited<ReturnType<typeof readCampaignBids>>;
  try { live = await readCampaignBids(ctx, ids); } catch (e) {
    return { ...res, status: "stopped", reason: `Couldn't read the bids: ${(await adsRefusal(e, opts.f)).message}`, errors: 1 };
  }
  // A change made outside WS since the last look blocks the campaign now, before anything is sent.
  await observe(live, now);
  const guard = new Map((((await db().from("ads_daypart_campaigns").select("campaign_id, first_seen_at, foreign_change_at, foreign_note").in("campaign_id", ids)).data ?? []) as { campaign_id: string; first_seen_at: string; foreign_change_at: string | null; foreign_note: string | null }[]).map((g) => [g.campaign_id, g]));
  const moved = new Set((await activeRows()).map((a) => `${a.entity_type}:${a.entity_id}`));
  const limit = (asin: string | null) => { const p = limits.products.find((x) => x.asin === asin); return { floor: p?.floor ?? limits.floor, ceiling: p?.ceiling ?? limits.ceiling }; };

  const plan: { row: ActiveRow; entity: Entity }[] = [];
  for (const { sc, w } of inWindow) {
    const block = campaignBlock(guard.get(sc.campaign_id), now);
    if (block) { res.campaigns.push({ campaignId: sc.campaign_id, window: null, moved: 0, note: block }); continue; }
    const end = new Date(h.start.getTime() + Math.min(24, w!.end - h.hour) * HOUR);
    const { floor, ceiling } = limit(sc.asin);
    let count = 0;
    for (const l of live.filter((x) => x.campaignId === sc.campaign_id)) {
      // Never compound: a bid dayparting has already moved waits for its restore.
      if (moved.has(`${l.entity}:${l.id}`)) { res.skipped++; continue; }
      const b = daypartBid(l.bid, w!.pct, floor, ceiling);
      if ("skip" in b) { res.skipped++; continue; }
      if (plan.length >= MAX_MOVES_PER_RUN) { res.skipped++; continue; }
      plan.push({ entity: l.entity, row: { entity_type: l.entity, entity_id: l.id, campaign_id: sc.campaign_id, asin: sc.asin, base_bid: l.bid!, applied_bid: b.bid, pct: w!.pct, window_start: iso(now), window_end: iso(end), applied_at: iso(now), restore_attempts: 0, last_error: null, alerted_at: null } });
      count++;
    }
    res.campaigns.push({ campaignId: sc.campaign_id, window: `${String(w!.start).padStart(2, "0")}:00–${String(w!.end % 24).padStart(2, "0")}:00 ${w!.pct < 0 ? "−" : "+"}${Math.abs(w!.pct)}%`, moved: count, note: null });
  }
  if (!plan.length) return res;
  // Recorded before sending: whatever happens next, the restore knows the base.
  for (const c of chunks(plan.map((p) => p.row), 200)) must(await db().from("ads_daypart_active").insert(c), "moved bids");
  const logs: Record<string, unknown>[] = [];
  let stayOn = false;
  for (const entity of ["keywords", "targets"] as Entity[]) {
    const mine = plan.filter((p) => p.entity === entity);
    if (!mine.length) continue;
    let out;
    try { out = await spWrite(ctx, entity, "PUT", mine.map((p) => ({ [idKey(entity)]: p.row.entity_id, bid: p.row.applied_bid }))); } catch (e) {
      const refusal = await adsRefusal(e, opts.f);
      res.errors += mine.length;
      // Kept: the restore checks Amazon's bid and finds the base there ("already"), so nothing is lost.
      for (const p of mine) logs.push(logRow(opts.runId, p.row, "dayparting", p.row.base_bid, p.row.applied_bid, false, refusal.message, {}, now));
      if (refusal.kind) {
        // Nothing more is sent. The account not shared (or not known) isn't dayparting's fault: it stays on for when it's back.
        res.status = "stopped"; res.reason = refusal.message;
        stayOn = refusal.kind === "not_shared" || refusal.kind === "unknown";
        break;
      }
      continue;
    }
    for (const [i, p] of mine.entries()) {
      const r = out[i];
      logs.push(logRow(opts.runId, p.row, "dayparting", p.row.base_bid, p.row.applied_bid, r.ok, r.ok ? null : r.error, { campaignId: p.row.campaign_id, pct: p.row.pct, windowStart: p.row.window_start, windowEnd: p.row.window_end }, now));
      if (r.ok) res.moved++;
      else res.errors++;
    }
  }
  await log(logs);
  if (res.errors >= MAX_APPLY_ERRORS && !stayOn) {
    res.status = "stopped";
    res.reason = `${res.errors} API errors`;
    await switchOff(`${res.errors} API errors while moving bids (${now.toLocaleString("en-GB", { timeZone: "Europe/London" })})`, now);
  }
  return res;
}

async function switchOff(reason: string, now: Date) {
  must(await db().from("ads_settings").upsert({ key: KEYS.apply, value: 0, updated_at: iso(now) }, { onConflict: "key" }), "dayparting off");
  await patchState({ off_reason: reason, off_at: iso(now) });
  await notifySystem("daypart-off", "Dayparting switched itself to Propose", `Dayparting stopped moving bids: ${reason}. Bids already moved are put back at their window's end as usual.`, "/ads/automation?tab=dayparting");
}

/* ===================== the watchdog ===================== */

export interface DaypartTick { restore: RestoreResult; refreshed?: number; observed?: number; apply?: ApplyResult; summary?: string }

/** Every minute (the watchdog): restore first, then the daily refresh and watch, the hourly apply, the 17:50 summary. */
export async function advanceDayparting(opts: { now?: Date; f?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): Promise<DaypartTick | { skipped: string }> {
  const now = opts.now ?? new Date();
  const st = await state();
  if (st.lease_until && Date.parse(st.lease_until) > now.getTime()) return { skipped: "another run is going" };
  await patchState({ lease_until: iso(new Date(now.getTime() + LEASE_MS)) });
  const runId = crypto.randomUUID();
  try {
    const out: DaypartTick = { restore: await restoreDue(now, { ...opts, runId }) };
    await keepLocalBase();
    const today = ukDate(now), minutes = ukMinutes(now);
    if (st.last_refresh_on !== today) {
      out.refreshed = await refreshSchedules(now);
      await patchState({ last_refresh_on: today });
    }
    if (st.last_observe_on !== today && minutes >= OBSERVE_FROM) {
      out.observed = await observeScheduled(now, opts).catch(async (e: Error) => { console.error(`[daypart] watch: ${(await adsRefusal(e, opts.f)).message}`); return 0; });
      await patchState({ last_observe_on: today });
    }
    const h = ukHour(now);
    if (st.last_apply_hour !== h.key) {
      out.apply = await applyHour(now, { ...opts, runId });
      await patchState({ last_apply_hour: h.key });
    }
    if (st.last_summary_on !== today && minutes >= SUMMARY_AT) {
      out.summary = await sendSummary(now);
      await patchState({ last_summary_on: today });
    }
    return out;
  } finally {
    await patchState({ lease_until: null });
  }
}

/**
 * The run's lease, for a hand edit of a moved bid: while it's held no restore runs, so the restore can't take the
 * edit's window bid for a change made outside WS. False when a run holds it now.
 */
export async function holdDaypartLease(now = new Date()): Promise<boolean> {
  const st = await state();
  if (st.lease_until && Date.parse(st.lease_until) > now.getTime()) return false;
  await patchState({ lease_until: iso(new Date(now.getTime() + LEASE_MS)) });
  return true;
}
export async function releaseDaypartLease(): Promise<void> { await patchState({ lease_until: null }); }

/** Once a day: read the bids of every campaign with a schedule, so other tools' changes are seen (read-only). */
async function observeScheduled(now: Date, opts: { f?: typeof fetch; sleep?: (ms: number) => Promise<void> }): Promise<number> {
  const scheds = ((await db().from("ads_daypart_schedules").select("campaign_id, enough_data")).data ?? []) as { campaign_id: string; enough_data: boolean }[];
  const ids = scheds.filter((s) => s.enough_data).map((s) => s.campaign_id);
  if (!ids.length) return 0;
  const ctx = await session(opts.f, opts.sleep);
  const live = await readCampaignBids(ctx, ids);
  await observe(live, now);
  return ids.length;
}

/** Revert all dayparting now: every moved bid back to its base, and dayparting set to Propose so nothing moves again. */
export async function revertAllDayparting(opts: { now?: Date; f?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): Promise<RestoreResult> {
  const now = opts.now ?? new Date();
  must(await db().from("ads_settings").upsert({ key: KEYS.apply, value: 0, updated_at: iso(now) }, { onConflict: "key" }), "dayparting off");
  return restoreDue(now, { ...opts, all: true });
}

/* ===================== 4. the daily summary ===================== */

interface LogRowLite { rule: string; product_asin: string | null; entity_id: string | null; old_value: string | null; new_value: string | null; api_status: string; change: Record<string, unknown> | null; applied_at: string }

/** The last 24 hours: what moved, what went back, and an estimate of the saving (pure). */
export function summaryOf(rows: LogRowLite[], scheds: Pick<ScheduleRow, "campaign_id" | "stats" | "data_from" | "data_to" | "campaign_name">[]): { text: string; saving: number } | null {
  if (!rows.length) return null;
  const cuts = rows.filter((r) => r.rule === "dayparting" && r.api_status === "applied" && Number(r.new_value) < Number(r.old_value));
  const raises = rows.filter((r) => r.rule === "dayparting" && r.api_status === "applied" && Number(r.new_value) > Number(r.old_value));
  const restores = rows.filter((r) => r.rule === "dayparting_restore" && r.api_status === "applied" && !r.change?.kept);
  const kept = rows.filter((r) => r.rule === "dayparting_restore" && r.change?.kept);
  const errors = rows.filter((r) => r.api_status === "error");
  // Saving: per campaign and window cut, the hours' average daily spend (over the schedule's data) × the cut.
  const windows = new Map<string, { campaignId: string; start: string; end: string; pct: number }>();
  for (const r of cuts) {
    const c = r.change ?? {};
    if (c.campaignId && c.windowStart && c.windowEnd) windows.set(`${c.campaignId}|${c.windowStart}`, { campaignId: String(c.campaignId), start: String(c.windowStart), end: String(c.windowEnd), pct: Number(c.pct) });
  }
  let saving = 0;
  for (const w of windows.values()) {
    const sc = scheds.find((s) => s.campaign_id === w.campaignId);
    if (!sc?.data_from || !sc.data_to) continue;
    const days = Math.round((Date.parse(sc.data_to) - Date.parse(sc.data_from)) / DAY) + 1;
    for (let t = Date.parse(w.start); t < Date.parse(w.end); t += HOUR) {
      const hour = ukHour(new Date(t)).hour;
      const st = (sc.stats ?? []).find((x) => x.hour === hour);
      if (st) saving += (st.cost / days) * (-w.pct / 100);
    }
  }
  saving = Math.round(saving * 100) / 100;
  const campaigns = new Set([...windows.values()].map((w) => w.campaignId)).size;
  const parts = [
    cuts.length ? `${cuts.length} bid${cuts.length === 1 ? "" : "s"} cut in ${campaigns} campaign${campaigns === 1 ? "" : "s"}` : null,
    raises.length ? `${raises.length} raised` : null,
    restores.length ? `${restores.length} put back` : null,
    kept.length ? `${kept.length} changed at Amazon during a window and kept as the new base` : null,
    errors.length ? `${errors.length} API error${errors.length === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return { text: `Dayparting, last 24 hours: ${parts.join(", ")}. Estimated saving: £${saving.toFixed(2)} (the cut hours' usual spend × the cut).`, saving };
}

async function sendSummary(now: Date): Promise<string> {
  const rows = must(await db().from("ads_change_log").select("rule, product_asin, entity_id, old_value, new_value, api_status, change, applied_at").eq("source", "dayparting").gte("applied_at", iso(new Date(now.getTime() - DAY))), "dayparting log") as LogRowLite[];
  const scheds = must(await db().from("ads_daypart_schedules").select("campaign_id, stats, data_from, data_to, campaign_name"), "schedules") as ScheduleRow[];
  const s = summaryOf(rows, scheds);
  if (!s) return "nothing changed";
  const url = `${appUrl()}/ads/automation?tab=dayparting`;
  const log = `${appUrl()}/ads/proposals?tab=log`;
  await notify("dayparting", {
    subject: `Dayparting: est. £${s.saving.toFixed(2)} saved in the last 24 hours`,
    text: `${s.text}\n\nDayparting: ${url}\nChange log: ${log}`,
    html: `<p>${escapeHtml(s.text)}</p><p><a href="${escapeHtml(url)}">Dayparting</a> · <a href="${escapeHtml(log)}">Change log</a></p>`,
  }, { dedupeKey: `daypart-summary:${ukDate(now)}`, now });
  return s.text;
}

/* ===================== for the other rules (adsApply) ===================== */

/** Bids dayparting has moved now, by "keywords:<id>" / "targets:<id>": the base is what the other rules and checks use. */
export async function movedBids(): Promise<Map<string, ActiveRow>> {
  return new Map((await activeRows()).map((a) => [`${a.entity_type}:${a.entity_id}`, a]));
}

/* ===================== the page ===================== */

export interface DaypartOverview {
  settings: DaypartSettings;
  killSwitch: boolean;
  offReason: string | null; offAt: string | null;
  lastApplyHour: string | null;
  products: { asin: string; title: string | null; daypart: boolean; campaigns: number; proposed: number; saving30: number }[];
  schedules: (ScheduleRow & { status: string; tone: "good" | "warn" | "bad" | "neutral" | "info"; moved: number; daypart: boolean })[];
  active: ActiveRow[];
  log: { applied_at: string; rule: string; product_asin: string | null; entity_type: string; entity_id: string | null; old_value: string | null; new_value: string | null; api_status: string; api_error: string | null; change: Record<string, unknown> | null }[];
}

export async function daypartOverview(now = new Date()): Promise<DaypartOverview> {
  const d = db();
  const [settings, apply, st, prods, scheds, guards, active, log] = await Promise.all([
    daypartSettings(), applySettings(), state(),
    d.from("ads_products").select("asin, title, daypart"),
    d.from("ads_daypart_schedules").select("*"),
    d.from("ads_daypart_campaigns").select("campaign_id, first_seen_at, foreign_change_at, foreign_note"),
    activeRows(),
    d.from("ads_change_log").select("applied_at, rule, product_asin, entity_type, entity_id, old_value, new_value, api_status, api_error, change").eq("source", "dayparting").order("applied_at", { ascending: false }).limit(100),
  ]);
  const products = ((prods.data ?? []) as { asin: string; title: string | null; daypart: boolean | null }[]);
  const on = new Set(products.filter((p) => p.daypart).map((p) => p.asin));
  const guard = new Map((((guards.data ?? []) as { campaign_id: string; first_seen_at: string; foreign_change_at: string | null; foreign_note: string | null }[])).map((g) => [g.campaign_id, g]));
  const rows = ((scheds.data ?? []) as ScheduleRow[]).map((s) => {
    const movedHere = active.filter((a) => a.campaign_id === s.campaign_id).length;
    const block = campaignBlock(guard.get(s.campaign_id), now);
    const daypart = !!s.asin && on.has(s.asin);
    const [status, tone]: [string, DaypartOverview["schedules"][number]["tone"]] =
      !s.enough_data ? [s.note ?? "Not enough data", "neutral"]
      : !s.hours.length ? [s.note ?? "Nothing to change", "neutral"]
      : block && /outside WS/.test(block) ? [block, "bad"]
      : movedHere ? [`Applying: ${movedHere} bid${movedHere === 1 ? "" : "s"} moved now`, "good"]
      : !daypart ? ["Proposed (the product's Dayparting switch is off)", "info"]
      : !settings.apply ? ["Proposed (Propose mode)", "info"]
      : !apply.enabled ? ["Proposed (the Apply kill switch is off)", "warn"]
      : block ? [block, "warn"] : ["Ready: applies in its next window", "good"];
    return { ...s, hours: s.hours ?? [], stats: s.stats ?? [], saving30: Number(s.saving30), extra_spend30: Number(s.extra_spend30), sales_at_risk30: Number(s.sales_at_risk30), status, tone, moved: movedHere, daypart };
  }).sort((a, b) => b.saving30 - a.saving30 || (a.campaign_name ?? "").localeCompare(b.campaign_name ?? ""));
  const withData = new Set(rows.map((r) => r.asin).filter(Boolean));
  return {
    settings, killSwitch: apply.enabled, offReason: st.off_reason, offAt: st.off_at, lastApplyHour: st.last_apply_hour,
    products: products.filter((p) => withData.has(p.asin) || p.daypart).map((p) => {
      const mine = rows.filter((r) => r.asin === p.asin);
      return { asin: p.asin, title: p.title, daypart: !!p.daypart, campaigns: mine.length, proposed: mine.filter((r) => r.hours.length).length, saving30: Math.round(mine.reduce((a, r) => a + r.saving30, 0) * 100) / 100 };
    }).sort((a, b) => a.asin.localeCompare(b.asin)),
    schedules: rows, active, log: (log.data ?? []) as DaypartOverview["log"],
  };
}

/** The heatmap for a product (all its campaigns) or one campaign, over the last 14, 30 or 60 days of data. */
export async function daypartHeatmap(q: { asin?: string | null; campaignId?: string | null; days: number }, now = new Date()): Promise<Heatmap & { campaigns: { campaignId: string; name: string | null }[]; schedule: ScheduleHour[] }> {
  const camps = ((await db().from("ads_campaigns").select("campaign_id, name, asin")).data ?? []) as { campaign_id: string | null; name: string; asin: string | null }[];
  const mine = camps.filter((c) => c.campaign_id && (q.campaignId ? c.campaign_id === q.campaignId : q.asin ? c.asin === q.asin : true));
  const ids = mine.map((c) => c.campaign_id!);
  const rows = ids.length ? await hourlyRows(q.days + 3, now, ids) : [];
  const sched = q.campaignId ? ((await db().from("ads_daypart_schedules").select("hours").eq("campaign_id", q.campaignId).maybeSingle()).data as { hours: ScheduleHour[] } | null)?.hours ?? [] : [];
  const withData = new Set(rows.map((r) => r.campaign_id));
  return { ...heatmap(rows, q.days), campaigns: mine.filter((c) => withData.has(c.campaign_id!)).map((c) => ({ campaignId: c.campaign_id!, name: c.name })), schedule: sched };
}

export { windowsOf };
