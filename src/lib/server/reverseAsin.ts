import "server-only";
/**
 * Reverse ASIN keywords (Step 7.7), read from the stored Brand Analytics Top Search Terms weeks
 * (kw_top_terms: rows for your terms, your ASINs and tracked competitors; the keyword finder fills
 * it). Amazon's top-3 clicked products only: positions below 3 and ad-only wins aren't in it.
 * Nothing here sends anything to Amazon: "Add as keyword proposal" raises a proposal in Propose mode
 * that is never applied automatically.
 */
import { normTerm } from "../ads/lists";
import { ukDate } from "../adsapi/reports";
import {
  defenceAlerts, opportunities, reverseAsin, targetingMap, type ListingText, type Opportunity, type ReverseItem, type TopRow,
} from "../keywords/reverseAsin";
import { queueExact } from "./adsKeywords";
import { chunks, db, must, selectAll } from "./db";
import { dismissedTerms, dismissTerm, listingTerms, storedContent } from "./listingOptimiser";

const day = (v: unknown) => String(v).slice(0, 10);
const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const iso = (d: Date) => d.toISOString();
const num = (v: unknown) => (v == null ? null : Number(v));

/** The grp of proposals raised here: never applied automatically (adsAuto leaves it out). */
export const REVERSE_ASIN_GRP = "Reverse ASIN";

type Raw = { week_start: string; search_term: string; frequency_rank: number | null; click_rank: number; clicked_asin: string; click_share: number | null; conversion_share: number | null };
const toRow = (r: Raw): TopRow => ({ week: day(r.week_start), term: r.search_term, frequencyRank: num(r.frequency_rank), clickRank: Number(r.click_rank), asin: String(r.clicked_asin).toUpperCase(), clickShare: num(r.click_share), conversionShare: num(r.conversion_share) });
const COLS = "week_start, search_term, frequency_rank, click_rank, clicked_asin, click_share, conversion_share";

/** The newest stored week and the one before it, if that is stored too. */
export async function storedWeeks(): Promise<{ week: string | null; prev: string | null }> {
  const r = must(await db().from("kw_top_terms").select("week_start").order("week_start", { ascending: false }).limit(1), "top terms") as { week_start: string }[];
  const week = r[0] ? day(r[0].week_start) : null;
  if (!week) return { week: null, prev: null };
  const p = must(await db().from("kw_top_terms").select("week_start").eq("week_start", addDays(week, -7)).limit(1), "top terms") as unknown[];
  return { week, prev: p.length ? addDays(week, -7) : null };
}

async function rowsFor(weeks: string[], f: { asins?: string[]; terms?: string[] }): Promise<TopRow[]> {
  if (!weeks.length) return [];
  const out: Raw[] = [];
  if (f.asins?.length) out.push(...await selectAll<Raw>("kw_top_terms", COLS, ["week_start", "search_term", "click_rank"], (q) => q.in("week_start", weeks).in("clicked_asin", f.asins!)));
  for (const c of chunks(f.terms ?? [], 200)) if (c.length) out.push(...await selectAll<Raw>("kw_top_terms", COLS, ["week_start", "search_term", "click_rank"], (q) => q.in("week_start", weeks).in("search_term", c)));
  const seen = new Set<string>();
  return out.filter((r) => { const k = `${day(r.week_start)}|${r.search_term}|${r.click_rank}`; if (seen.has(k)) return false; seen.add(k); return true; }).map(toRow);
}

async function ownAsins(): Promise<Set<string>> {
  return new Set((await selectAll<{ asin: string }>("ads_products", "asin", ["asin"])).map((x) => x.asin.toUpperCase()));
}

/** A product's campaigns (or every campaign) → its live keywords' match types by term. */
async function targeting(product: string | null): Promise<Map<string, string[]>> {
  const camps = await selectAll<{ id: string; asin: string | null; asins: string[] | null; archived: boolean | null }>("ads_campaigns", "id, asin, asins, archived", ["id"]);
  const ids = camps.filter((c) => !c.archived && (!product || c.asin === product || (!c.asin && (c.asins ?? []).includes(product)))).map((c) => c.id);
  const kws: { keyword_text: string; match_type: string; state: string | null }[] = [];
  for (const c of chunks(ids, 200)) if (c.length) kws.push(...await selectAll<{ keyword_text: string; match_type: string; state: string | null; keyword_id: string }>("ads_keywords", "keyword_text, match_type, state, keyword_id", ["keyword_id"], (q) => q.in("campaign", c)));
  return targetingMap(kws.map((k) => ({ text: k.keyword_text, matchType: k.match_type, state: k.state })));
}

async function listingOf(asin: string | null): Promise<ListingText | null> {
  if (!asin) return null;
  const c = await storedContent(asin).catch(() => null);
  return c ? { title: c.title, highlights: c.highlights ?? null, bullets: c.bullets, backend: c.backend } : null;
}

export interface ReverseAsinView {
  asin: string; forProduct: string | null; week: string | null; prevWeek: string | null; items: ReverseItem[];
  note: string;
}

export const TOP3_NOTE = "Amazon's top-3 clicked products only. Positions below 3 and ad-only wins aren't shown.";

/**
 * Every search term where `asin` is in Amazon's top 3 clicked products in the newest stored week,
 * compared with you: your products' rank on the term, your ads' keywords for it (`forProduct`'s
 * campaigns, else all of them) and where it is in `forProduct`'s listing.
 */
export async function reverseAsinView(asin: string, forProduct: string | null = null): Promise<ReverseAsinView> {
  const a = asin.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error(`${asin} isn't an ASIN (10 letters and digits)`);
  const weeks = await storedWeeks();
  const ws = [weeks.week, weeks.prev].filter(Boolean) as string[];
  const mine = await rowsFor(ws, { asins: [a] });
  const terms = [...new Set(mine.filter((r) => r.week === weeks.week).map((r) => r.term))];
  const others = weeks.week ? await rowsFor([weeks.week], { terms }) : [];
  const [own, targeted, listing] = await Promise.all([ownAsins(), targeting(forProduct), listingOf(forProduct ?? null)]);
  const r = reverseAsin([...mine, ...others.filter((o) => o.asin !== a)], a, { own, targeted, listing, weeks });
  return { asin: a, forProduct, week: r.week, prevWeek: r.prevWeek, items: r.items, note: TOP3_NOTE };
}

export interface OpportunitiesView { asin: string; week: string | null; competitors: string[]; items: Opportunity[]; note: string }

/**
 * Terms a tracked competitor converts on (≥ 10% conversion share) that this product neither targets
 * in its ads nor has in its listing, terms marked not relevant left out. Most searched first.
 */
export async function keywordOpportunities(product: string): Promise<OpportunitiesView> {
  const p = product.toUpperCase();
  const tracked = (await selectAll<{ competitor_asin: string }>("competitor_tracked", "competitor_asin", ["competitor_asin"], (q) => q.eq("asin", p)).catch(() => [])).map((x) => x.competitor_asin.toUpperCase());
  const weeks = await storedWeeks();
  if (!tracked.length || !weeks.week) return { asin: p, week: weeks.week, competitors: tracked, items: [], note: TOP3_NOTE };
  const comp = await rowsFor([weeks.week], { asins: tracked });
  const mineRows = await rowsFor([weeks.week], { asins: [p] });
  const [targeted, listing, dismissed] = await Promise.all([targeting(p), listingOf(p), dismissedTerms(p).catch(() => [])]);
  const r = opportunities([...comp, ...mineRows], { asin: p, competitors: new Set(tracked), targeted, listing, dismissed, week: weeks.week });
  return { asin: p, week: r.week, competitors: tracked, items: r.items, note: TOP3_NOTE };
}

/** "Add as keyword proposal": exact-match proposals in Propose mode (open), never applied automatically. */
export async function addOpportunityProposals(product: string, terms: string[]) {
  return queueExact(product.toUpperCase(), terms, { origin: "reverse_asin" });
}

/** "Mark not relevant": the listing optimiser's list (Step 7.5), so the term leaves coverage, drafts and opportunities. */
export async function dismissOpportunity(product: string, term: string, reason: string) {
  return dismissTerm(product.toUpperCase(), normTerm(term), reason);
}

/* ===================== defence ===================== */

/** The product's top converting terms (a purchase in the window, top 10). */
async function topTerms(asin: string, now: Date): Promise<string[]> {
  return (await listingTerms(asin, now).catch(() => [])).filter((t) => t.purchases > 0).sort((a, b) => b.purchases - a.purchases || b.clicks - a.clicks).slice(0, 10).map((t) => normTerm(t.term));
}

/**
 * After a week is stored: when the newest week and the one before are both held, compare them on
 * each product's top 10 converting terms and keep the alerts (once each).
 */
export async function checkDefence(storedWeek: string, now = new Date()): Promise<number> {
  const w = await storedWeeks();
  if (!w.week || !w.prev || (storedWeek !== w.week && storedWeek !== w.prev)) return 0;
  const own = await ownAsins();
  let n = 0;
  for (const asin of own) {
    const terms = await topTerms(asin, now);
    if (!terms.length) continue;
    const rows = await rowsFor([w.week, w.prev], { terms });
    const alerts = defenceAlerts(rows.filter((r) => r.week === w.week), rows.filter((r) => r.week === w.prev), { asin, own, terms });
    if (!alerts.length) continue;
    must(await db().from("kw_defence_alerts").upsert(alerts.map((a) => ({ asin, week_start: w.week, term: a.term, kind: a.kind, competitor_asin: a.competitor ?? "", before: a.before, after: a.after })), { onConflict: "asin,week_start,term,kind,competitor_asin", ignoreDuplicates: true }), "defence alerts");
    n += alerts.length;
  }
  return n;
}

export interface DefenceView { id: number; asin: string; week: string; term: string; kind: "entered" | "dropped"; competitor: string | null; before: string | null; after: string | null; seen: boolean; emailed: boolean }

type DefRow = { id: number; asin: string; week_start: string; term: string; kind: "entered" | "dropped"; competitor_asin: string; before: string | null; after: string | null; seen_at: string | null; emailed_at: string | null };
const toDef = (r: DefRow): DefenceView => ({ id: Number(r.id), asin: r.asin, week: day(r.week_start), term: r.term, kind: r.kind, competitor: r.competitor_asin || null, before: r.before, after: r.after, seen: !!r.seen_at, emailed: !!r.emailed_at });

export async function defenceAlertsFor(asin: string | null, sinceDays = 28, now = new Date()): Promise<DefenceView[]> {
  const since = addDays(ukDate(now), -sinceDays);
  const rows = await selectAll<DefRow>("kw_defence_alerts", "*", ["id"], (q) => (asin ? q.eq("asin", asin).gte("week_start", since) : q.gte("week_start", since))).catch(() => [] as DefRow[]);
  return rows.map(toDef).sort((a, b) => b.week.localeCompare(a.week) || a.asin.localeCompare(b.asin) || a.term.localeCompare(b.term));
}

export const defenceLine = (a: DefenceView) => a.kind === "entered" ? `${a.competitor} entered the top 3 on "${a.term}": ${a.after}` : `you dropped out of the top 3 on "${a.term}" (was ${a.before})`;

/** Today: one grouped line per product with unseen defence alerts. */
export async function defenceFacts(now = new Date()): Promise<{ asin: string; title: string | null; count: number; summary: string }[]> {
  const open = (await defenceAlertsFor(null, 14, now)).filter((a) => !a.seen);
  if (!open.length) return [];
  const titles = new Map((await selectAll<{ asin: string; title: string | null }>("ads_products", "asin, title", ["asin"])).map((p) => [p.asin, p.title]));
  const by = new Map<string, DefenceView[]>();
  for (const a of open) by.set(a.asin, [...(by.get(a.asin) ?? []), a]);
  return [...by.entries()].map(([asin, list]) => {
    const terms = [...new Set(list.map((a) => `"${a.term}"`))];
    const entered = list.filter((a) => a.kind === "entered").length, dropped = list.filter((a) => a.kind === "dropped").length;
    const parts = [entered ? `${entered} competitor${entered === 1 ? "" : "s"} newly in the top 3` : "", dropped ? `you dropped out of the top 3 on ${dropped} term${dropped === 1 ? "" : "s"}` : ""].filter(Boolean);
    return { asin, title: titles.get(asin) ?? null, count: list.length, summary: `${parts.join("; ")} (${terms.slice(0, 3).join(", ")}${terms.length > 3 ? "…" : ""})` };
  });
}

export async function markDefenceSeen(asin: string, now = new Date()) {
  must(await db().from("kw_defence_alerts").update({ seen_at: iso(now) }).eq("asin", asin).is("seen_at", null), "defence seen");
}

/** Not yet in an email: for the Competitors digest. */
export async function pendingDefenceEmail(): Promise<DefenceView[]> {
  return (await selectAll<DefRow>("kw_defence_alerts", "*", ["id"], (q) => q.is("emailed_at", null)).catch(() => [] as DefRow[])).map(toDef);
}

export async function markDefenceEmailed(ids: number[], now = new Date()) {
  for (const c of chunks(ids, 200)) if (c.length) must(await db().from("kw_defence_alerts").update({ emailed_at: iso(now) }).in("id", c), "defence emailed");
}
