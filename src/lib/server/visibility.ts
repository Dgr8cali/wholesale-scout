import "server-only";
/**
 * Search visibility (Step 7.8), read from the stored Search Query Performance weeks (kw_sqp_weekly;
 * the keyword finder asks Amazon for your own-brand ASINs each week, 13 weeks kept). Amazon doesn't
 * share organic rank: this is your share of each search's impressions, clicks and purchases. Nothing
 * here sends anything to Amazon.
 */
import { normTerm } from "../ads/lists";
import type { VisWeekRow } from "../ads/rules";
import { ukDate } from "../adsapi/reports";
import { recentWeeks } from "../keywords/finder";
import { inListing, type InListing, type ListingText } from "../keywords/reverseAsin";
import {
  alertLine, arrow, bigAdChange, markersFor, trackedTerms, visibilityAlerts, visibilityScore, VISIBILITY_WEEKS,
  type Arrow, type Marker, type VisAlert, type VisRow,
} from "../keywords/visibility";
import { chunks, db, must, selectAll } from "./db";
import { appUrl, escapeHtml } from "./email";
import { storedContent } from "./listingOptimiser";
import { notify } from "./notify";

export const VISIBILITY_LABEL = "Amazon doesn't share organic rank. This is your share of search impressions, clicks and purchases from Brand Analytics.";
// @amazon-rule ads.sp-search-term.columns
export const TOP_OF_SEARCH_NOTE = "Amazon's Ads search-term report has no top-of-search impression share (it's given only per campaign), so none is shown per term.";

const day = (v: unknown) => String(v).slice(0, 10);
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const iso = (d: Date) => d.toISOString();
const num = (v: unknown) => (v == null ? null : Number(v));

type SqpRaw = { asin: string; week_start: string; query: string; volume: number | null; impressions_asin: number | null; impressions_share: number | null; clicks_share: number | null; purchases_asin: number | null; purchases_share: number | null };
const SQP_COLS = "asin, week_start, query, volume, impressions_asin, impressions_share, clicks_share, purchases_asin, purchases_share";
const toVis = (r: SqpRaw): VisRow => ({
  week: day(r.week_start), query: normTerm(r.query), volume: num(r.volume), impressionsShare: num(r.impressions_share), clicksShare: num(r.clicks_share),
  purchasesShare: num(r.purchases_share), impressionsAsin: num(r.impressions_asin), purchasesAsin: num(r.purchases_asin),
});

async function sqpRows(asin: string, from: string): Promise<VisRow[]> {
  return (await selectAll<SqpRaw>("kw_sqp_weekly", SQP_COLS, ["week_start", "query"], (q) => q.eq("asin", asin).gte("week_start", from)).catch(() => [] as SqpRaw[])).map(toVis);
}

/**
 * The visibility rules' input (Step 7.8b): each product's stored SQP rows over the last `weeks` weeks
 * (with the search's own impressions, so a thin week is left alone) and its pins. A product with no
 * rows is left out: the rules say "no Brand Analytics data" for it.
 */
export async function visibilityInput(asins: string[], weeks = 9, now = new Date()): Promise<Record<string, { rows: VisWeekRow[]; pins: string[] }>> {
  const list = [...new Set(asins.map((a) => a.toUpperCase()))];
  if (!list.length) return {};
  const from = addDays(ukDate(now), -7 * (weeks + 1));
  const rows: (SqpRaw & { impressions_total: number | null })[] = [];
  for (const c of chunks(list, 50)) rows.push(...(await selectAll<SqpRaw & { impressions_total: number | null }>("kw_sqp_weekly", `${SQP_COLS}, impressions_total`, ["asin", "week_start", "query"], (q) => q.in("asin", c).gte("week_start", from)).catch(() => [])));
  const pins = await selectAll<{ asin: string; term: string }>("kw_visibility_pins", "asin, term", ["asin", "term"], (q) => q.in("asin", list)).catch(() => [] as { asin: string; term: string }[]);
  const out: Record<string, { rows: VisWeekRow[]; pins: string[] }> = {};
  for (const r of rows) {
    const v = toVis(r);
    (out[r.asin] ??= { rows: [], pins: [] }).rows.push({ week: v.week, query: v.query, volume: v.volume, queryImpressions: num(r.impressions_total), impressionsShare: v.impressionsShare, purchasesShare: v.purchasesShare, impressionsAsin: v.impressionsAsin });
  }
  for (const p of pins) if (out[p.asin]) out[p.asin].pins.push(p.term);
  return out;
}

export async function pinsOf(asin: string): Promise<string[]> {
  return (await selectAll<{ term: string }>("kw_visibility_pins", "term", ["term"], (q) => q.eq("asin", asin)).catch(() => [] as { term: string }[])).map((p) => p.term);
}

export async function setPin(asin: string, term: string, on: boolean, now = new Date()) {
  const a = asin.toUpperCase(), t = normTerm(term);
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error("An ASIN is 10 letters and digits");
  if (!t || t.length > 200) throw new Error("Pick a search term (up to 200 characters)");
  if (on) must(await db().from("kw_visibility_pins").upsert({ asin: a, term: t, created_at: iso(now) }, { onConflict: "asin,term" }), "pin");
  else must(await db().from("kw_visibility_pins").delete().eq("asin", a).eq("term", t), "unpin");
}

/** The product's live keywords (not archived or paused) by term: match type and bid. */
async function adsByTerm(asin: string): Promise<Map<string, { matchType: string; bid: number | null }[]>> {
  const camps = await selectAll<{ id: string; asin: string | null; asins: string[] | null; archived: boolean | null }>("ads_campaigns", "id, asin, asins, archived", ["id"]).catch(() => []);
  const ids = camps.filter((c) => !c.archived && (c.asin === asin || (!c.asin && (c.asins ?? []).includes(asin)))).map((c) => c.id);
  const out = new Map<string, { matchType: string; bid: number | null }[]>();
  for (const c of chunks(ids, 200)) {
    if (!c.length) continue;
    const kws = await selectAll<{ keyword_text: string; match_type: string; state: string | null; bid: number | null; keyword_id: string }>("ads_keywords", "keyword_text, match_type, state, bid, keyword_id", ["keyword_id"], (q) => q.in("campaign", c)).catch(() => []);
    for (const k of kws) {
      if (/archived|paused/i.test(k.state ?? "")) continue;
      const t = normTerm(k.keyword_text);
      const list = out.get(t) ?? [];
      const mt = k.match_type.toLowerCase();
      if (!list.some((x) => x.matchType === mt && x.bid === num(k.bid))) list.push({ matchType: mt, bid: num(k.bid) });
      out.set(t, list);
    }
  }
  return out;
}

async function listingOf(asin: string): Promise<ListingText | null> {
  const c = await storedContent(asin).catch(() => null);
  return c ? { title: c.title, highlights: c.highlights ?? null, bullets: c.bullets, backend: c.backend } : null;
}

/** Listing changes sent (from the listing optimiser) and big ad changes (bids or budgets ±30%, states, new) for the product. */
async function events(asin: string, from: string): Promise<{ date: string; kind: "listing" | "ads"; label: string }[]> {
  const [lc, ac] = await Promise.all([
    selectAll<{ status: string; changes: { label?: string; field?: string }[] | null; created_at: string; submitted_at: string | null; live_at: string | null }>("listing_changes", "status, changes, created_at, submitted_at, live_at", ["created_at"], (q) => q.eq("asin", asin).gte("created_at", from)).catch(() => []),
    selectAll<{ applied_at: string; entity_type: string; field: string; old_value: string | null; new_value: string | null; api_status: string; undo_of: string | null }>("ads_change_log", "applied_at, entity_type, field, old_value, new_value, api_status, undo_of", ["applied_at"], (q) => q.eq("product_asin", asin).gte("applied_at", from)).catch(() => []),
  ]);
  const out: { date: string; kind: "listing" | "ads"; label: string }[] = [];
  for (const c of lc) {
    if (!["submitted", "accepted", "live"].includes(c.status)) continue;
    const fields = [...new Set((c.changes ?? []).map((x) => x.label ?? x.field).filter(Boolean))];
    out.push({ date: day(c.live_at ?? c.submitted_at ?? c.created_at), kind: "listing", label: `Listing: ${fields.join(", ") || "changed"}` });
  }
  for (const a of ac) {
    if (a.api_status !== "applied" || !bigAdChange(a.field, a.old_value, a.new_value)) continue;
    const what = a.field === "create" ? `New ${a.entity_type.replace(/s$/, "")}` : `${a.field} ${a.old_value ?? "—"} → ${a.new_value ?? "—"}`;
    out.push({ date: day(a.applied_at), kind: "ads", label: `Ads: ${what}${a.undo_of ? " (undo)" : ""}` });
  }
  return out;
}

export interface VisPoint { week: string; impressionsShare: number | null; clicksShare: number | null; purchasesShare: number | null }
export interface VisTerm {
  term: string; pinned: boolean; volume: number | null;
  impressionsShare: number | null; clicksShare: number | null; purchasesShare: number | null;
  arrows: { impressions: Arrow; clicks: Arrow; purchases: Arrow };
  series: VisPoint[];
  listing: InListing | null;
  ads: { matchType: string; bid: number | null }[];
}
export interface VisibilityView {
  asin: string; label: string; formula: string; topOfSearch: string;
  weeks: string[]; week: string | null; prevWeek: string | null;
  score: number | null; scoreArrow: Arrow; scores: { week: string; score: number | null }[];
  terms: VisTerm[]; pins: string[]; markers: Marker[];
  alerts: { week: string; term: string; kind: VisAlert["kind"]; before: number | null; after: number | null; seen: boolean }[];
}

export const SCORE_FORMULA = "Visibility score = Σ(search volume × your impression share) ÷ Σ(search volume), over the terms shown, for the week.";

/** The product's Visibility section: tracked terms (top 20 by volume where you had impressions, plus pins), 13 weeks. */
export async function visibilityView(asin: string, now = new Date()): Promise<VisibilityView> {
  const a = asin.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error(`${asin} isn't an ASIN (10 letters and digits)`);
  const weeks = recentWeeks(ukDate(now), VISIBILITY_WEEKS).map((w) => w.start).reverse();
  const [rows, pins, listing, ads, ev, alerts] = await Promise.all([sqpRows(a, weeks[0]), pinsOf(a), listingOf(a), adsByTerm(a), events(a, weeks[0]), alertsFor(a, 35, now)]);
  const held = [...new Set(rows.map((r) => r.week))].filter((w) => weeks.includes(w)).sort();
  const week = held.at(-1) ?? null;
  const prevWeek = week && held.includes(addDays(week, -7)) ? addDays(week, -7) : null;
  const byWeek = new Map<string, Map<string, VisRow>>();
  for (const r of rows) {
    const m = byWeek.get(r.week) ?? new Map<string, VisRow>();
    m.set(r.query, r);
    byWeek.set(r.week, m);
  }
  const tracked = week ? trackedTerms([...(byWeek.get(week)?.values() ?? [])], pins) : pins.map(normTerm);
  const pinned = new Set(pins.map(normTerm));
  const at = (w: string | null, t: string) => (w ? byWeek.get(w)?.get(t) ?? null : null);
  const terms: VisTerm[] = tracked.map((t) => {
    const cur = at(week, t), prev = at(prevWeek, t);
    return {
      term: t, pinned: pinned.has(t), volume: cur?.volume ?? null,
      impressionsShare: cur?.impressionsShare ?? null, clicksShare: cur?.clicksShare ?? null, purchasesShare: cur?.purchasesShare ?? null,
      arrows: prevWeek
        ? { impressions: arrow(cur?.impressionsShare ?? (cur ? 0 : null), prev?.impressionsShare ?? null), clicks: arrow(cur?.clicksShare ?? (cur ? 0 : null), prev?.clicksShare ?? null), purchases: arrow(cur?.purchasesShare ?? (cur ? 0 : null), prev?.purchasesShare ?? null) }
        : { impressions: null, clicks: null, purchases: null },
      series: weeks.map((w) => { const r = at(w, t); return { week: w, impressionsShare: r?.impressionsShare ?? null, clicksShare: r?.clicksShare ?? null, purchasesShare: r?.purchasesShare ?? null }; }),
      listing: inListing(listing, t),
      ads: ads.get(t) ?? [],
    };
  });
  const scoreOf = (w: string) => (held.includes(w) ? visibilityScore(tracked.map((t) => ({ volume: at(w, t)?.volume ?? null, impressionsShare: at(w, t)?.impressionsShare ?? null }))) : null);
  const scores = weeks.map((w) => ({ week: w, score: scoreOf(w) }));
  const score = week ? scoreOf(week) : null;
  return {
    asin: a, label: VISIBILITY_LABEL, formula: SCORE_FORMULA, topOfSearch: TOP_OF_SEARCH_NOTE,
    weeks, week, prevWeek, score, scoreArrow: prevWeek ? arrow(score, scoreOf(prevWeek)) : null, scores,
    terms, pins: [...pinned], markers: markersFor(ev, weeks),
    alerts: alerts.map((x) => ({ week: x.week, term: x.term, kind: x.kind, before: x.before, after: x.after, seen: x.seen })),
  };
}

/* ===================== alerts ===================== */

type AlertRow = { id: number; asin: string; week_start: string; term: string; kind: VisAlert["kind"]; before: number | null; after: number | null; seen_at: string | null; emailed_at: string | null };
export interface VisAlertView { id: number; asin: string; week: string; term: string; kind: VisAlert["kind"]; before: number | null; after: number | null; seen: boolean; emailed: boolean }
const toAlert = (r: AlertRow): VisAlertView => ({ id: Number(r.id), asin: r.asin, week: day(r.week_start), term: r.term, kind: r.kind, before: num(r.before), after: num(r.after), seen: !!r.seen_at, emailed: !!r.emailed_at });

export async function alertsFor(asin: string | null, sinceDays = 28, now = new Date()): Promise<VisAlertView[]> {
  const since = addDays(ukDate(now), -sinceDays);
  const rows = await selectAll<AlertRow>("kw_visibility_alerts", "*", ["id"], (q) => (asin ? q.eq("asin", asin).gte("week_start", since) : q.gte("week_start", since))).catch(() => [] as AlertRow[]);
  return rows.map(toAlert).sort((x, y) => y.week.localeCompare(x.week) || x.asin.localeCompare(y.asin) || x.term.localeCompare(y.term));
}

/** The ASINs a week's DONE SQP reports covered (from the rows read per ASIN). */
async function coveredAsins(week: string): Promise<Set<string>> {
  const r = await selectAll<{ asin: string; asins: string[] | null; asin_rows: Record<string, number> | null }>("kw_reports", "asin, asins, asin_rows", ["report_id"], (q) => q.eq("kind", "sqp").eq("status", "DONE").eq("week_start", week)).catch(() => []);
  return new Set(r.flatMap((x) => (x.asin_rows ? Object.keys(x.asin_rows) : x.asins?.length ? x.asins : x.asin.split(/\s+/)).filter(Boolean).map((a) => a.toUpperCase())));
}

/**
 * After an SQP week is stored: compare it with the week before for every ASIN both weeks cover and keep
 * the alerts (once each). Only for the latest complete week or the one before, so a backfill raises none.
 */
export async function checkVisibility(week: string, now = new Date()): Promise<number> {
  const latest = recentWeeks(ukDate(now), 1)[0].start;
  if (week !== latest && week !== addDays(latest, -7)) return 0;
  const prev = addDays(week, -7);
  const [cur, before] = await Promise.all([coveredAsins(week), coveredAsins(prev)]);
  let n = 0;
  for (const asin of [...cur].filter((x) => before.has(x)).sort()) {
    const [rows, pins] = await Promise.all([sqpRows(asin, prev), pinsOf(asin)]);
    const alerts = visibilityAlerts(rows.filter((r) => r.week === week), rows.filter((r) => r.week === prev), pins);
    if (!alerts.length) continue;
    must(await db().from("kw_visibility_alerts").upsert(alerts.map((x) => ({ asin, week_start: week, term: x.term, kind: x.kind, before: x.before, after: x.after, created_at: iso(now) })), { onConflict: "asin,week_start,term,kind", ignoreDuplicates: true }), "visibility alerts");
    n += alerts.length;
  }
  return n;
}

const titlesOf = async () => {
  const [p, l] = await Promise.all([
    selectAll<{ asin: string; title: string | null }>("ads_products", "asin, title", ["asin"]).catch(() => []),
    selectAll<{ asin: string; title: string | null }>("listing_content", "asin, title", ["asin"]).catch(() => []),
  ]);
  return new Map([...l, ...p].filter((x) => x.title).map((x) => [x.asin, x.title]));
};

/** Today: one grouped line per product with unseen visibility alerts. */
export async function visibilityFacts(now = new Date()): Promise<{ asin: string; title: string | null; count: number; summary: string }[]> {
  const open = (await alertsFor(null, 14, now)).filter((x) => !x.seen);
  if (!open.length) return [];
  const titles = await titlesOf();
  const by = new Map<string, VisAlertView[]>();
  for (const x of open) by.set(x.asin, [...(by.get(x.asin) ?? []), x]);
  return [...by.entries()].map(([asin, list]) => {
    const drops = list.filter((x) => x.kind === "pinned_drop"), lost = list.filter((x) => x.kind === "purchases_lost");
    const quote = (xs: VisAlertView[]) => xs.slice(0, 3).map((x) => `"${x.term}"`).join(", ") + (xs.length > 3 ? "…" : "");
    const parts = [drops.length ? `impression share down 30% or more on ${drops.length} pinned term${drops.length === 1 ? "" : "s"} (${quote(drops)})` : "", lost.length ? `purchase share down to 0 on ${lost.length} term${lost.length === 1 ? "" : "s"} (${quote(lost)})` : ""].filter(Boolean);
    return { asin, title: titles.get(asin) ?? null, count: list.length, summary: parts.join("; ") };
  });
}

export async function markVisibilitySeen(asin: string, now = new Date()) {
  must(await db().from("kw_visibility_alerts").update({ seen_at: iso(now) }).eq("asin", asin.toUpperCase()).is("seen_at", null), "visibility seen");
}

/* ===================== the weekly digest ===================== */

/** The email for a week: each product's score and change, and the alerts. Terms and shares only (no buyer data). */
export function digestEmail(week: string, products: { asin: string; title: string | null; score: number | null; prev: number | null; alerts: VisAlert[] }[], url: string) {
  const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);
  const head = (p: (typeof products)[number]) => `${p.title ? `${p.title.slice(0, 70)} (${p.asin})` : p.asin}: visibility score ${pct(p.score)}${p.prev != null ? ` (week before ${pct(p.prev)})` : ""}`;
  const alerts = products.reduce((n, p) => n + p.alerts.length, 0);
  return {
    subject: `Visibility, week of ${week}${alerts ? `: ${alerts} alert${alerts === 1 ? "" : "s"}` : ""}`,
    text: `${VISIBILITY_LABEL}\n\n${products.map((p) => [head(p), ...p.alerts.map((x) => `  - ${alertLine(x)}`)].join("\n")).join("\n\n")}\n\n${SCORE_FORMULA}\n\n${url}`,
    html: `<p>${escapeHtml(VISIBILITY_LABEL)}</p>${products.map((p) => `<p><b>${escapeHtml(head(p))}</b></p>${p.alerts.length ? `<ul>${p.alerts.map((x) => `<li>${escapeHtml(alertLine(x))}</li>`).join("")}</ul>` : ""}`).join("")}<p style="color:#666">${escapeHtml(SCORE_FORMULA)}</p><p><a href="${escapeHtml(url)}">Open in Wholesale Scout</a></p>`,
  };
}

/**
 * Once a week, when every own ASIN's latest SQP week has settled: the Visibility digest (off until you
 * switch it on in Settings → Notifications). Remembers the week either way.
 */
export async function sendVisibilityDigest(week: string, now = new Date()): Promise<string | null> {
  const st = must(await db().from("kw_finder_state").select("visibility_digest_week").eq("id", 1).maybeSingle(), "keyword finder") as { visibility_digest_week: string | null } | null;
  if (st?.visibility_digest_week && day(st.visibility_digest_week) >= week) return null;
  const asins = [...await coveredAsins(week)].sort();
  if (!asins.length) return null;
  const [titles, alerts] = await Promise.all([titlesOf(), selectAll<AlertRow>("kw_visibility_alerts", "*", ["id"], (q) => q.eq("week_start", week)).catch(() => [] as AlertRow[])]);
  const products = [];
  for (const asin of asins) {
    const v = await visibilityView(asin, now).catch(() => null);
    const prev = v?.prevWeek ? v.scores.find((s) => s.week === v.prevWeek)?.score ?? null : null;
    const mine = alerts.filter((x) => x.asin === asin).map((x) => ({ term: x.term, kind: x.kind, before: Number(x.before ?? 0), after: Number(x.after ?? 0) }));
    products.push({ asin, title: titles.get(asin) ?? null, score: v?.week === week ? v.score : null, prev, alerts: mine });
  }
  const r = await notify("visibility", digestEmail(week, products, `${appUrl()}/products/${asins[0]}?tab=keywords`), { dedupeKey: `visibility:${week}`, dedupeHours: 24 * 8, now });
  if (r.state === "sent" || r.state === "queued") {
    const ids = alerts.filter((x) => !x.emailed_at).map((x) => x.id);
    for (const c of chunks(ids, 200)) if (c.length) must(await db().from("kw_visibility_alerts").update({ emailed_at: iso(now) }).in("id", c), "visibility emailed");
  }
  must(await db().from("kw_finder_state").upsert({ id: 1, visibility_digest_week: week }, { onConflict: "id" }), "keyword finder");
  return r.state;
}
