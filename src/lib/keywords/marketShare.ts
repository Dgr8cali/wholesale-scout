/**
 * Market share (Step 7.9): the pure parts. Per normalised search term, merged:
 * - paid: the account's Sponsored Products impression share and rank (Ads API v1, weekly). Amazon gives it
 *   per search term for the whole account, not per product or campaign, so two products on the same term
 *   show the same paid share;
 * - total: the product's impression, click and purchase share (Brand Analytics Search Query Performance);
 * - the top 3 clicked products (Brand Analytics Top Search Terms) and whether one is yours;
 * - the top-of-search impression share of the product's campaigns that matched the term (a campaign
 *   figure from the daily campaign pull: Amazon has none per search term).
 * Plus a product summary (weighted paid and total share, 13 weeks) and plain-English insights. Nothing
 * here changes anything: an insight can only lead to a proposal you raise yourself (Propose mode).
 *
 * Shares are percentages (25 = 25%).
 */
import { normTerm } from "../ads/lists";

export const MARKET_WEEKS = 13;
/** "High" paid share, for Ads carry you and Organic strong. */
export const HIGH_PAID = 10;
/** Organic share (Brand Analytics' impression share minus the paid share) under this is "low". */
export const LOW_ORGANIC = 5;
/** Under-exposed winner: paid share under this. */
export const LOW_PAID = 5;
/** Under-exposed winner: at least this many of your clicks on the term over the 4 weeks (a conversion rate on fewer is noise). */
export const MIN_CLICKS = 10;
/** Losing the top slot: a campaign's top-of-search share down at least this many points week on week. */
export const TOS_DROP_POINTS = 20;
/** Weeks the minimum-share guard averages over (as the visibility rules). */
export const GUARD_WEEKS = 4;

export const BA_UNAVAILABLE = "Brand Analytics unavailable for this brand – needs Brand Registry";
export const PAID_NOTE = "Paid share is Amazon's Sponsored Products search term impression share for your whole ads account (Ads API v1): Amazon gives it per search term, not per product, so products on the same term show the same paid share.";
export const ORGANIC_NOTE = "Organic share here is Brand Analytics' impression share minus the paid share: an estimate (the two shares come from different reports with different totals).";
export const TOS_NOTE = "Top-of-search share is per campaign (Amazon gives none per search term): the campaigns of this product whose ads matched the term.";

export interface SqpWeek {
  week: string; query: string; volume: number | null;
  impressionsShare: number | null; clicksShare: number | null; purchasesShare: number | null;
  clicksAsin: number | null; clicksTotal: number | null; purchasesAsin: number | null; purchasesTotal: number | null;
}
export interface PaidWeek { week: string; term: string; share: number | null; rank: number | null }
export interface TopClicked { rank: number; asin: string; clickShare: number | null; conversionShare: number | null; own: boolean }
export interface CampaignDay { campaign: string; name: string; date: string; impressions: number | null; tos: number | null }
export interface AdTermWeek { week: string; term: string; campaign: string; impressions: number; clicks: number; orders: number }
export interface LiveKeyword { keywordId: string; term: string; matchType: string; bid: number | null; campaign: string }

const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The Sunday that starts the week a date falls in (Brand Analytics weeks: Sunday to Saturday). */
export const weekOf = (date: string) => addDays(date.slice(0, 10), -new Date(`${date.slice(0, 10)}T00:00:00Z`).getUTCDay());
const round = (v: number | null, dp = 2) => (v == null ? null : Math.round(v * 10 ** dp) / 10 ** dp);
const avg = (xs: (number | null | undefined)[]) => { const ok = xs.filter((x): x is number => x != null); return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null; };

/* ===================== top of search, by campaign and week ===================== */

export type TosScale = "fraction" | "percent";
/**
 * Amazon types topOfSearchImpressionShare as a decimal "percentage" without saying whether 25% comes as
 * 0.25 or 25 (not yet seen live): when every stored value is at most 1 they're read as fractions (×100).
 */
export const tosScale = (values: (number | null)[]): TosScale => (values.some((v) => v != null && v > 1) ? "percent" : "fraction");

export interface CampaignTosWeek { campaign: string; name: string; week: string; share: number | null; impressions: number }
/** Each campaign's top-of-search share per week: the days' shares weighted by their impressions (a plain mean when none had impressions). In %. */
export function weeklyTos(days: CampaignDay[]): CampaignTosWeek[] {
  const k = tosScale(days.map((d) => d.tos)) === "fraction" ? 100 : 1;
  const by = new Map<string, { campaign: string; name: string; week: string; num: number; den: number; plain: number[]; impressions: number }>();
  for (const d of days) {
    const week = weekOf(d.date);
    const key = `${d.campaign}|${week}`;
    const cur = by.get(key) ?? { campaign: d.campaign, name: d.name, week, num: 0, den: 0, plain: [], impressions: 0 };
    const imp = Math.max(0, d.impressions ?? 0);
    cur.impressions += imp;
    if (d.tos != null) { cur.num += d.tos * k * imp; cur.den += imp; cur.plain.push(d.tos * k); }
    by.set(key, cur);
  }
  return [...by.values()].map((x) => ({ campaign: x.campaign, name: x.name, week: x.week, impressions: x.impressions, share: round(x.den > 0 ? x.num / x.den : avg(x.plain), 2) }))
    .sort((a, b) => a.week.localeCompare(b.week) || a.name.localeCompare(b.name));
}

/* ===================== the merged view ===================== */

export interface MarketTerm {
  term: string; volume: number | null;
  paid: { share: number | null; rank: number | null; prevShare: number | null; series: (number | null)[] };
  total: { impressions: number | null; clicks: number | null; purchases: number | null; series: (number | null)[] } | null;
  /** Brand Analytics' impression share minus the paid share (≥ 0); null without both. */
  organic: number | null;
  top3: TopClicked[] | null; mineInTop3: boolean | null; topWeek: string | null;
  tos: { share: number | null; prevShare: number | null; campaigns: { name: string; share: number | null }[] } | null;
  conversion: { mine: number | null; category: number | null; clicks: number } | null;
  ads: { matchType: string; bid: number | null }[];
  adImpressions: number;
}
export type InsightKind = "ads_carry" | "organic_strong" | "under_exposed" | "losing_top";
export const INSIGHT_LABEL: Record<InsightKind, string> = {
  ads_carry: "Ads carry you", organic_strong: "Organic strong, ads redundant", under_exposed: "Under-exposed winner", losing_top: "Losing the top slot",
};
export interface Insight { kind: InsightKind; term: string | null; campaign: string | null; text: string; action: "propose_bid" | null }
export interface MarketSummary {
  week: string | null; prevWeek: string | null;
  weightedPaid: number | null; weightedTotal: number | null;
  trend: { week: string; paid: number | null; total: number | null }[];
  weights: string;
}

export interface MarketInput {
  weeks: string[]; // oldest → newest, MARKET_WEEKS of them
  hasBrandAnalytics: boolean;
  sqp: SqpWeek[]; paid: PaidWeek[]; paidWeeks: string[];
  top: Map<string, { week: string; rows: TopClicked[] }>;
  tos: CampaignTosWeek[]; adTerms: AdTermWeek[]; keywords: LiveKeyword[];
  /** The visibility rules' minimum average impression share (default 1%). */
  minShare: number;
  /** The Strong organic visibility rule's purchase share threshold (default 10%). */
  minPurchaseShare: number;
  /** How many terms to show. */
  limit?: number;
}

/** Merge everything per normalised search term, the summary and the insights. Pure. */
/** An ASIN the ads matched as a product target (it comes in the search term reports like a search): not a shopper's search. */
export const isProductTarget = (term: string) => /^b0[a-z0-9]{8}$/i.test(term.trim());

export function marketShare(x: MarketInput): { terms: MarketTerm[]; productTargets: MarketTerm[]; summary: MarketSummary; insights: Insight[]; guarded: string[] } {
  const sqpBy = new Map<string, Map<string, SqpWeek>>(); // week → term → row
  for (const r of x.sqp) { const t = normTerm(r.query); const m = sqpBy.get(r.week) ?? new Map(); m.set(t, { ...r, query: t }); sqpBy.set(r.week, m); }
  const paidBy = new Map<string, Map<string, PaidWeek>>();
  for (const r of x.paid) { const t = normTerm(r.term); const m = paidBy.get(r.week) ?? new Map(); m.set(t, { ...r, term: t }); paidBy.set(r.week, m); }
  const paidWeeks = new Set(x.paidWeeks);
  const adBy = new Map<string, Map<string, AdTermWeek[]>>();
  for (const r of x.adTerms) { const t = normTerm(r.term); const m = adBy.get(r.week) ?? new Map(); m.set(t, [...(m.get(t) ?? []), { ...r, term: t }]); adBy.set(r.week, m); }

  const held = [...new Set([...sqpBy.keys(), ...paidBy.keys(), ...adBy.keys(), ...x.tos.map((r) => r.week)])].filter((w) => x.weeks.includes(w)).sort();
  const week = held.at(-1) ?? null;
  const prevWeek = week ? addDays(week, -7) : null;
  const guardWeeks = week ? Array.from({ length: GUARD_WEEKS }, (_, i) => addDays(week, -7 * i)) : [];

  /** Paid share for a term and week: the row's share; 0 when that week's report is stored and the term isn't in it; else null. */
  const paidAt = (w: string | null, t: string) => (!w ? null : paidBy.get(w)?.get(t)?.share ?? (paidWeeks.has(w) ? 0 : null));
  const sqpAt = (w: string | null, t: string) => (w ? sqpBy.get(w)?.get(t) ?? null : null);
  const adImp = (w: string | null, t: string) => (w ? (adBy.get(w)?.get(t) ?? []).reduce((a, r) => a + r.impressions, 0) : 0);

  // Terms: the product's Brand Analytics terms with impressions in the latest week, its ad search terms of the
  // last 4 weeks with impressions, and its live keywords.
  const kwBy = new Map<string, LiveKeyword[]>();
  for (const k of x.keywords) { const t = normTerm(k.term); kwBy.set(t, [...(kwBy.get(t) ?? []), k]); }
  const cand = new Set<string>();
  if (week) {
    for (const r of sqpBy.get(week)?.values() ?? []) if ((r.impressionsShare ?? 0) > 0) cand.add(r.query);
    for (const w of guardWeeks) for (const [t, rs] of adBy.get(w) ?? []) if (rs.some((r) => r.impressions > 0)) cand.add(t);
  }
  for (const t of kwBy.keys()) cand.add(t);

  const tosByCampWeek = new Map(x.tos.map((r) => [`${r.campaign}|${r.week}`, r]));
  const campsFor = (t: string) => [...new Set(guardWeeks.flatMap((w) => (adBy.get(w)?.get(t) ?? []).filter((r) => r.impressions > 0).map((r) => r.campaign)))];
  const tosFor = (t: string, w: string | null) => {
    if (!w) return null;
    const rows = campsFor(t).map((c) => tosByCampWeek.get(`${c}|${w}`)).filter((r): r is CampaignTosWeek => !!r && r.share != null);
    if (!rows.length) return null;
    const den = rows.reduce((a, r) => a + r.impressions, 0);
    return { share: round(den > 0 ? rows.reduce((a, r) => a + r.share! * r.impressions, 0) / den : avg(rows.map((r) => r.share))), rows };
  };

  const terms: MarketTerm[] = [...cand].map((t) => {
    const s = sqpAt(week, t);
    const four = guardWeeks.map((w) => sqpAt(w, t)).filter((r): r is SqpWeek => !!r);
    const clicks = four.reduce((a, r) => a + (r.clicksAsin ?? 0), 0), purchases = four.reduce((a, r) => a + (r.purchasesAsin ?? 0), 0);
    const clicksAll = four.reduce((a, r) => a + (r.clicksTotal ?? 0), 0), purchasesAll = four.reduce((a, r) => a + (r.purchasesTotal ?? 0), 0);
    const paid = paidAt(week, t);
    const top = x.top.get(t) ?? null;
    const cur = tosFor(t, week), prev = tosFor(t, prevWeek);
    return {
      term: t, volume: s?.volume ?? null,
      paid: { share: paid, rank: week ? paidBy.get(week)?.get(t)?.rank ?? null : null, prevShare: paidAt(prevWeek, t), series: x.weeks.map((w) => paidAt(w, t)) },
      total: x.hasBrandAnalytics ? { impressions: s?.impressionsShare ?? null, clicks: s?.clicksShare ?? null, purchases: s?.purchasesShare ?? null, series: x.weeks.map((w) => sqpAt(w, t)?.impressionsShare ?? null) } : null,
      organic: x.hasBrandAnalytics && s?.impressionsShare != null && paid != null ? round(Math.max(0, s.impressionsShare - paid)) : null,
      top3: x.hasBrandAnalytics && top ? [...top.rows].sort((a, b) => a.rank - b.rank) : null,
      mineInTop3: x.hasBrandAnalytics && top ? top.rows.some((r) => r.own) : null, topWeek: top?.week ?? null,
      tos: cur || prev ? { share: cur?.share ?? null, prevShare: prev?.share ?? null, campaigns: (cur?.rows ?? []).map((r) => ({ name: r.name, share: r.share })) } : null,
      conversion: x.hasBrandAnalytics && four.length ? { mine: clicks > 0 ? round((purchases / clicks) * 100) : null, category: clicksAll > 0 ? round((purchasesAll / clicksAll) * 100) : null, clicks } : null,
      ads: [...new Map((kwBy.get(t) ?? []).map((k) => [`${k.matchType.toLowerCase()}|${k.bid}`, { matchType: k.matchType.toLowerCase(), bid: k.bid }])).values()],
      adImpressions: guardWeeks.reduce((a, w) => a + adImp(w, t), 0),
    };
  });
  // Step 7.9a: ranked by the product's ad impressions on the term (last 4 weeks), then Brand Analytics' searches,
  // not by raw share (100% on a term searched twice isn't a top term). ASIN "terms" (product targeting) are kept apart.
  terms.sort((a, b) => b.adImpressions - a.adImpressions || (b.volume ?? 0) - (a.volume ?? 0) || (b.paid.share ?? -1) - (a.paid.share ?? -1) || a.term.localeCompare(b.term));
  const productTargets = terms.filter((m) => isProductTarget(m.term)).slice(0, x.limit ?? 50);
  const shown = terms.filter((m) => !isProductTarget(m.term)).slice(0, x.limit ?? 50);

  // Summary: weighted by searches (Brand Analytics), else by the product's ad impressions on the term.
  const weightOf = (w: string, t: string) => (x.hasBrandAnalytics ? sqpAt(w, t)?.volume ?? 0 : adImp(w, t));
  const weighted = (w: string, get: (t: string) => number | null) => {
    let num = 0, den = 0;
    for (const t of shown.map((m) => m.term)) {
      const v = get(t), wt = weightOf(w, t);
      if (v == null || wt <= 0) continue;
      num += v * wt; den += wt;
    }
    return den > 0 ? round(num / den) : null;
  };
  const trend = x.weeks.map((w) => ({
    week: w,
    paid: paidWeeks.has(w) || paidBy.has(w) ? weighted(w, (t) => paidAt(w, t)) : null,
    total: x.hasBrandAnalytics && sqpBy.has(w) ? weighted(w, (t) => sqpAt(w, t)?.impressionsShare ?? 0) : null,
  }));
  const latest = trend.find((p) => p.week === week);
  const summary: MarketSummary = {
    week, prevWeek, weightedPaid: latest?.paid ?? null, weightedTotal: latest?.total ?? null, trend,
    weights: x.hasBrandAnalytics ? "Each term weighted by its searches that week (Brand Analytics)." : "Each term weighted by your ad impressions on it that week (no Brand Analytics for this brand).",
  };

  /* ---- insights ---- */
  const insights: Insight[] = [];
  const guarded: string[] = [];
  const pct = (v: number | null) => (v == null ? "—" : `${v.toFixed(Math.abs(v) < 1 && v !== 0 ? 2 : 1)}%`);
  /** The visibility rules' guard: the term's 4-week average impression share (Brand Analytics, else paid) must reach the minimum. */
  const passes = (t: string) => {
    const a = x.hasBrandAnalytics ? avg(guardWeeks.map((w) => sqpAt(w, t)?.impressionsShare)) : avg(guardWeeks.map((w) => paidAt(w, t)));
    if (a == null || a < x.minShare) { guarded.push(`"${t}": share too small to act on (${GUARD_WEEKS}-week average ${x.hasBrandAnalytics ? "impression" : "paid"} share ${pct(a ?? 0)}, under ${x.minShare}%)`); return false; }
    return true;
  };
  for (const m of shown) {
    const p = m.paid.share;
    const ok = (m.total || p != null) && passes(m.term);
    if (!ok) continue;
    if (m.total && p != null && m.organic != null && p >= HIGH_PAID && m.organic < LOW_ORGANIC) {
      insights.push({ kind: "ads_carry", term: m.term, campaign: null, action: null,
        text: `"${m.term}": ads carry you. Paid share ${pct(p)}, organic about ${pct(m.organic)} (Brand Analytics' ${pct(m.total.impressions)} minus paid). Work on the listing and SEO for this term (title, bullets, backend search terms) so it doesn't depend on ads.` });
    }
    const exact = m.ads.some((a) => a.matchType === "exact");
    if (m.total && p != null && (m.total.purchases ?? 0) >= x.minPurchaseShare && p >= HIGH_PAID && exact) {
      insights.push({ kind: "organic_strong", term: m.term, campaign: null, action: null,
        text: `"${m.term}": organic strong, ads may be redundant. Purchase share ${pct(m.total.purchases)} and paid share ${pct(p)} on a term you bid on exact: a candidate for the "Strong organic visibility" rule (Rules), which proposes a lower bid once it holds for the weeks it asks.` });
    }
    const c = m.conversion;
    if (c && c.mine != null && c.category != null && c.clicks >= MIN_CLICKS && c.mine >= c.category && p != null && p < LOW_PAID) {
      insights.push({ kind: "under_exposed", term: m.term, campaign: null, action: "propose_bid",
        text: `"${m.term}": under-exposed winner. Your conversion ${pct(c.mine)} is at or above the search's ${pct(c.category)} (Brand Analytics, last ${GUARD_WEEKS} weeks, ${c.clicks} of your clicks), but your paid share is only ${pct(p)}. Worth a higher bid: Propose a bid raises a proposal for you to review (nothing changes on Amazon until you approve and apply it).` });
    }
  }
  // Losing the top slot: per campaign of the product, the week's top-of-search share against the week before.
  if (week && prevWeek) {
    const camps = new Set(x.tos.map((r) => r.campaign));
    for (const cid of camps) {
      const cur = tosByCampWeek.get(`${cid}|${week}`), prev = tosByCampWeek.get(`${cid}|${prevWeek}`);
      if (cur?.share == null || prev?.share == null) continue;
      if (prev.share < x.minShare) { guarded.push(`${cur.name}: top-of-search share ${pct(prev.share)} the week before, under ${x.minShare}%`); continue; }
      const drop = prev.share - cur.share;
      if (drop >= TOS_DROP_POINTS) {
        insights.push({ kind: "losing_top", term: null, campaign: cur.name, action: null,
          text: `${cur.name}: losing the top slot. Top-of-search share ${pct(prev.share)} → ${pct(cur.share)} week on week (down ${drop.toFixed(1)} points). Check its top-of-search placement adjustment, bids and budget; a competitor may be bidding harder.` });
      }
    }
  }
  return { terms: shown, productTargets, summary, insights, guarded };
}
