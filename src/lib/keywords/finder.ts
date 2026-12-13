/**
 * Keyword finder (Step 6.3): the pure parts. Brand Analytics weeks and parsers (Search Query
 * Performance, Top Search Terms read as a stream), Amazon Ads keyword recommendations, search-term
 * windows (7/30/60 days) and each keyword's mark against the product's targeting.
 */
import { normTerm } from "../ads/lists";

/* ===================== Brand Analytics weeks ===================== */

const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/**
 * Brand Analytics weeks run Sunday to Saturday. The latest complete one, given today's UK date: the
 * last Saturday at least `lagDays` before today (Amazon publishes a week a day or two after it ends).
 */
export function lastCompleteWeek(today: string, lagDays = 2): { start: string; end: string } {
  let end = addDays(today, -lagDays);
  while (dow(end) !== 6) end = addDays(end, -1);
  return { start: addDays(end, -6), end };
}

/** The last `n` complete weeks, newest first. */
export function recentWeeks(today: string, n: number, lagDays = 2): { start: string; end: string }[] {
  const last = lastCompleteWeek(today, lagDays);
  return Array.from({ length: n }, (_, i) => ({ start: addDays(last.start, -7 * i), end: addDays(last.end, -7 * i) }));
}

/* ===================== Search Query Performance ===================== */

export interface SqpRow {
  asin: string; weekStart: string; weekEnd: string; query: string; queryScore: number | null; volume: number | null;
  impressionsTotal: number | null; impressionsAsin: number | null; impressionsShare: number | null;
  clicksTotal: number | null; clicksAsin: number | null; clicksShare: number | null; clickRate: number | null;
  cartAddsTotal: number | null; cartAddsAsin: number | null; cartAddsShare: number | null;
  purchasesTotal: number | null; purchasesAsin: number | null; purchasesShare: number | null; purchaseRate: number | null;
  medianPrice: number | null; asinMedianPrice: number | null;
}

const n = (v: unknown): number | null => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const price = (v: unknown) => n(obj(v).amount);

/** The SQP report (GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT, JSON) as rows. Shares are percentages (25 = 25%). No rank field. */
// @amazon-rule ba.sqp.fields
export function parseSqp(json: unknown): SqpRow[] {
  const rows = obj(json).dataByAsin;
  if (!Array.isArray(rows)) return [];
  const out: SqpRow[] = [];
  for (const raw of rows) {
    const r = obj(raw), q = obj(r.searchQueryData), imp = obj(r.impressionData), cl = obj(r.clickData), ca = obj(r.cartAddData), pu = obj(r.purchaseData);
    const query = typeof q.searchQuery === "string" ? q.searchQuery.trim() : "";
    const asin = typeof r.asin === "string" ? r.asin.toUpperCase() : "";
    if (!query || !/^[A-Z0-9]{10}$/.test(asin) || typeof r.startDate !== "string") continue;
    out.push({
      asin, weekStart: r.startDate.slice(0, 10), weekEnd: String(r.endDate ?? addDays(r.startDate.slice(0, 10), 6)).slice(0, 10), query,
      queryScore: n(q.searchQueryScore), volume: n(q.searchQueryVolume),
      impressionsTotal: n(imp.totalQueryImpressionCount), impressionsAsin: n(imp.asinImpressionCount), impressionsShare: n(imp.asinImpressionShare),
      clicksTotal: n(cl.totalClickCount), clicksAsin: n(cl.asinClickCount), clicksShare: n(cl.asinClickShare), clickRate: n(cl.totalClickRate),
      cartAddsTotal: n(ca.totalCartAddCount), cartAddsAsin: n(ca.asinCartAddCount), cartAddsShare: n(ca.asinCartAddShare),
      purchasesTotal: n(pu.totalPurchaseCount), purchasesAsin: n(pu.asinPurchaseCount), purchasesShare: n(pu.asinPurchaseShare), purchaseRate: n(pu.totalPurchaseRate),
      medianPrice: price(cl.totalMedianClickPrice), asinMedianPrice: price(cl.asinMedianClickPrice),
    });
  }
  return out;
}

/* ===================== Top Search Terms (streamed) ===================== */

export interface TopTermRow { searchTerm: string; frequencyRank: number | null; clickRank: number; asin: string; title: string | null; clickShare: number | null; conversionShare: number | null }

// @amazon-rule ba.search-terms.fields
const TERM_RE = /"searchTerm"\s*:\s*"((?:[^"\\]|\\.)*)"/;

/**
 * Reads the Top Search Terms report (GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT, JSON, often gigabytes
 * for the UK) a chunk at a time, keeping only the rows for the wanted terms. Each row is a flat object
 * inside the top-level array; strings may hold braces, so string and escape state are tracked.
 */
export class TopTermsScanner {
  private buf = "";
  private pos = 0;
  private depth = 0;
  private inStr = false;
  private esc = false;
  private start = -1;
  readonly rows: TopTermRow[] = [];
  scanned = 0;
  /** Characters read in all. */
  chars = 0;
  /** The most text held at once (the memory the scan needs: a chunk plus one unfinished row). */
  maxBuffered = 0;
  /**
   * Keeps a row when its search term is wanted, or (Step 7.7) when the clicked ASIN is: yours or a
   * competitor you track, so its terms show in Reverse ASIN whatever the term.
   */
  constructor(private readonly wanted: Set<string>, private readonly wantedAsins: Set<string> = new Set()) {}

  push(text: string) {
    this.chars += text.length;
    this.buf += text;
    if (this.buf.length > this.maxBuffered) this.maxBuffered = this.buf.length;
    const b = this.buf;
    for (let i = this.pos; i < b.length; i++) {
      const c = b.charCodeAt(i);
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (c === 92) this.esc = true; // backslash
        else if (c === 34) this.inStr = false; // quote
        continue;
      }
      if (c === 34) this.inStr = true;
      else if (c === 123) { this.depth++; if (this.depth === 2) this.start = i; } // {
      else if (c === 125) { // }
        if (this.depth === 2 && this.start >= 0) { this.take(b.slice(this.start, i + 1)); this.start = -1; }
        this.depth--;
      }
    }
    // Keep only an object still open; drop the rest.
    if (this.start >= 0) { this.buf = b.slice(this.start); this.pos = b.length - this.start; this.start = 0; }
    else { this.buf = ""; this.pos = 0; }
  }

  private take(s: string) {
    const m = TERM_RE.exec(s);
    if (!m) return;
    this.scanned++;
    let term: string;
    try { term = JSON.parse(`"${m[1]}"`) as string; } catch { return; }
    const termWanted = this.wanted.has(normTerm(term));
    if (!termWanted && !this.asinWanted(s)) return;
    let r: Record<string, unknown>;
    try { r = JSON.parse(s) as Record<string, unknown>; } catch { return; }
    const rank = n(r.clickShareRank), asin = typeof r.clickedAsin === "string" ? r.clickedAsin.toUpperCase() : "";
    if (!termWanted && !this.wantedAsins.has(asin)) return;
    if (!rank || rank < 1 || rank > 3 || !asin) return;
    this.rows.push({
      searchTerm: normTerm(term), frequencyRank: n(r.searchFrequencyRank), clickRank: rank, asin,
      title: typeof r.clickedItemName === "string" ? r.clickedItemName.slice(0, 300) : null, clickShare: n(r.clickShare), conversionShare: n(r.conversionShare),
    });
  }

  /** A cheap look at the row's clickedAsin before parsing it whole. */
  private asinWanted(s: string): boolean {
    if (!this.wantedAsins.size) return false;
    const m = ASIN_FIELD_RE.exec(s);
    return !!m && this.wantedAsins.has(m[1].toUpperCase());
  }
}

const ASIN_FIELD_RE = /"clickedAsin"\s*:\s*"([A-Za-z0-9]{10})"/;

/* ===================== Amazon Ads keyword recommendations ===================== */

export interface KeywordRec { keyword: string; matchType: string; rank: number | null; bid: number | null; bidLow: number | null; bidHigh: number | null; impressionShare: number | null; impressionRank: number | null }

const MATCH = (v: unknown) => { const s = String(v ?? "").toLowerCase(); return s.includes("exact") ? "exact" : s.includes("phrase") ? "phrase" : s.includes("broad") ? "broad" : ""; };
/** Amazon returns bids in the currency's minor unit in some versions (pence), in pounds in others. */
const bidOf = (v: unknown, minor: boolean) => { const x = n(v); return x == null ? null : minor ? x / 100 : x; };

/**
 * The answer of POST /sp/targets/keywords/recommendations (KEYWORDS_FOR_ASINS): either
 * `keywordTargetList: [{ keyword, bidInfo: [{ matchType, rank, bid, suggestedBid: { rangeStart, rangeMedian, rangeEnd } }], searchTermImpressionShare, searchTermImpressionRank }]`
 * (v4/v5) or a flat list `[{ keyword, matchType, rank, bid }]` (v3). One row per keyword and match type.
 */
export function parseKeywordRecs(json: unknown, opts: { minorUnits?: boolean } = {}): KeywordRec[] {
  const o = obj(json);
  const list = Array.isArray(json) ? json : Array.isArray(o.keywordTargetList) ? o.keywordTargetList : Array.isArray(o.recommendations) ? o.recommendations : Array.isArray(o.keywords) ? o.keywords : [];
  const minor = !!opts.minorUnits;
  const out = new Map<string, KeywordRec>();
  for (const raw of list) {
    const r = obj(raw);
    const keyword = String(r.keyword ?? r.keywordText ?? "").trim();
    if (!keyword) continue;
    const share = n(r.searchTermImpressionShare), srank = n(r.searchTermImpressionRank);
    const infos = Array.isArray(r.bidInfo) && r.bidInfo.length ? r.bidInfo.map(obj) : [r];
    for (const b of infos) {
      const sb = obj(b.suggestedBid);
      const rec: KeywordRec = {
        keyword, matchType: MATCH(b.matchType), rank: n(b.rank ?? r.rank),
        bid: bidOf(sb.rangeMedian ?? b.bid ?? b.suggestedBid, minor), bidLow: bidOf(sb.rangeStart, minor), bidHigh: bidOf(sb.rangeEnd, minor),
        impressionShare: share, impressionRank: srank,
      };
      const k = `${normTerm(keyword)}|${rec.matchType}`;
      const cur = out.get(k);
      if (!cur || (rec.rank ?? 1e9) < (cur.rank ?? 1e9)) out.set(k, rec);
    }
  }
  return [...out.values()];
}

/* ===================== search terms over windows ===================== */

export interface TermFact { term: string; dateFrom: string; dateTo: string; impressions: number | null; clicks: number; cost: number; orders: number; sales: number; source: "api" | "import" }
export interface AdsWindow { impressions: number; clicks: number; orders: number; cost: number; sales: number; acos: number | null }
export const WINDOWS = [7, 30, 60] as const;
export type WindowDays = (typeof WINDOWS)[number];

/** A product-targeting search term (the customer clicked through from another product's page), not a keyword. */
export const isAsinTerm = (t: string) => /^b0[a-z0-9]{8}$/i.test(t.trim());

/**
 * The product's search terms summed over the last 7, 30 and 60 days (ending yesterday). Daily rows
 * from Amazon's API count by day; bulk-import rows cover a range, and count only when the whole
 * range is inside the window and ends before the API's first day (so nothing is counted twice).
 */
export function termWindows(facts: TermFact[], today: string): { byTerm: Map<string, Record<WindowDays, AdsWindow>>; coverage: Record<WindowDays, { from: string; to: string; covered: string | null }> } {
  const to = addDays(today, -1);
  const apiFrom = facts.filter((f) => f.source === "api").map((f) => f.dateFrom).sort()[0] ?? null;
  const byTerm = new Map<string, Record<WindowDays, AdsWindow>>();
  const coverage = {} as Record<WindowDays, { from: string; to: string; covered: string | null }>;
  const empty = (): AdsWindow => ({ impressions: 0, clicks: 0, orders: 0, cost: 0, sales: 0, acos: null });
  for (const w of WINDOWS) {
    const from = addDays(to, -(w - 1));
    let covered: string | null = null;
    for (const f of facts) {
      if (isAsinTerm(f.term)) continue;
      const inside = f.dateFrom >= from && f.dateTo <= to && (f.source === "api" || !apiFrom || f.dateTo < apiFrom);
      if (!inside) continue;
      if (!covered || f.dateFrom < covered) covered = f.dateFrom;
      const k = normTerm(f.term);
      if (!k) continue;
      const rec = byTerm.get(k) ?? { 7: empty(), 30: empty(), 60: empty() };
      const x = rec[w];
      x.impressions += f.impressions ?? 0; x.clicks += f.clicks; x.orders += f.orders; x.cost += f.cost; x.sales += f.sales;
      byTerm.set(k, rec);
    }
    coverage[w] = { from, to, covered };
  }
  for (const rec of byTerm.values()) for (const w of WINDOWS) {
    const x = rec[w];
    x.cost = Math.round(x.cost * 100) / 100; x.sales = Math.round(x.sales * 100) / 100;
    x.acos = x.sales > 0 ? x.cost / x.sales : x.cost > 0 ? Infinity : null;
  }
  return { byTerm, coverage };
}

/* ===================== marks ===================== */

export type Mark = "targeted" | "harvested" | "negative" | "new";
export const MARK_LABEL: Record<Mark, string> = { targeted: "Already targeted", harvested: "Harvested", negative: "Negative", new: "New opportunity" };

const has = (hay: string, needle: string) => ` ${hay} `.includes(` ${needle} `);

/**
 * A keyword's mark for the product: targeted (with its live match types: exact, phrase, broad),
 * else negative (a negative exact on it, or a negative phrase inside it), else harvested (queued,
 * exported or applied as a harvest but not live yet), else a new opportunity.
 */
export function markKeyword(norm: string, x: { keywords: { text: string; matchType: string; state: string | null }[]; negatives: { text: string; matchType: string }[]; harvested: Set<string> }): { mark: Mark; matchTypes: string[]; negatived: boolean } {
  const live = x.keywords.filter((k) => !/archived|paused/i.test(k.state ?? "") && normTerm(k.text) === norm);
  const matchTypes = [...new Set(live.map((k) => MATCH(k.matchType)).filter(Boolean))].sort((a, b) => ["exact", "phrase", "broad"].indexOf(a) - ["exact", "phrase", "broad"].indexOf(b));
  const negatived = x.negatives.some((ng) => (/exact/i.test(ng.matchType) && normTerm(ng.text) === norm) || (/phrase/i.test(ng.matchType) && has(norm, normTerm(ng.text))));
  if (matchTypes.length) return { mark: "targeted", matchTypes, negatived };
  if (negatived) return { mark: "negative", matchTypes, negatived };
  if (x.harvested.has(norm)) return { mark: "harvested", matchTypes, negatived };
  return { mark: "new", matchTypes, negatived };
}

/* ===================== the finder's rows ===================== */

export type FinderSource = "search_terms" | "recommendation" | "sqp";
export const FINDER_SOURCE_LABEL: Record<FinderSource, string> = { search_terms: "My search terms", recommendation: "Amazon recommends", sqp: "Brand Analytics" };

export interface SqpFacts { week: string; volume: number | null; score: number | null; impressionsShare: number | null; clicksShare: number | null; cartAddsShare: number | null; purchasesShare: number | null; impressionsTotal: number | null; clicksTotal: number | null; cartAddsTotal: number | null; purchasesTotal: number | null; impressionsAsin: number | null; clicksAsin: number | null; cartAddsAsin: number | null; purchasesAsin: number | null }
export interface FinderRow {
  keyword: string; norm: string; sources: FinderSource[]; mark: Mark; matchTypes: string[]; negatived: boolean;
  ads: Record<WindowDays, AdsWindow> | null;
  rec: { rank: number | null; bid: number | null; bidLow: number | null; bidHigh: number | null; matchType: string; impressionShare: number | null } | null;
  sqp: SqpFacts | null;
  top: { rank: number; asin: string; title: string | null; clickShare: number | null; conversionShare: number | null; own: boolean }[];
}

export function buildFinder(x: {
  terms: Map<string, Record<WindowDays, AdsWindow>>;
  recs: KeywordRec[];
  sqp: SqpRow[];
  top: TopTermRow[];
  ownAsins: Set<string>;
  keywords: { text: string; matchType: string; state: string | null }[];
  negatives: { text: string; matchType: string }[];
  harvested: Set<string>;
}): FinderRow[] {
  const rows = new Map<string, FinderRow>();
  const row = (text: string, source: FinderSource) => {
    const norm = normTerm(text);
    if (!norm || isAsinTerm(norm)) return null;
    let r = rows.get(norm);
    if (!r) {
      const m = markKeyword(norm, x);
      r = { keyword: text.trim().toLowerCase(), norm, sources: [], ...m, ads: null, rec: null, sqp: null, top: [] };
      rows.set(norm, r);
    }
    if (!r.sources.includes(source)) r.sources.push(source);
    return r;
  };
  for (const [term, w] of x.terms) { const r = row(term, "search_terms"); if (r) r.ads = w; }
  // The best-ranked recommendation per keyword (its match type with the best rank).
  for (const rec of [...x.recs].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))) {
    const r = row(rec.keyword, "recommendation");
    if (r && !r.rec) r.rec = { rank: rec.rank, bid: rec.bid, bidLow: rec.bidLow, bidHigh: rec.bidHigh, matchType: rec.matchType, impressionShare: rec.impressionShare };
  }
  // The latest week of SQP per query.
  for (const s of [...x.sqp].sort((a, b) => b.weekStart.localeCompare(a.weekStart))) {
    const r = row(s.query, "sqp");
    if (r && !r.sqp) r.sqp = {
      week: s.weekStart, volume: s.volume, score: s.queryScore, impressionsShare: s.impressionsShare, clicksShare: s.clicksShare, cartAddsShare: s.cartAddsShare, purchasesShare: s.purchasesShare,
      impressionsTotal: s.impressionsTotal, clicksTotal: s.clicksTotal, cartAddsTotal: s.cartAddsTotal, purchasesTotal: s.purchasesTotal,
      impressionsAsin: s.impressionsAsin, clicksAsin: s.clicksAsin, cartAddsAsin: s.cartAddsAsin, purchasesAsin: s.purchasesAsin,
    };
  }
  for (const t of x.top) {
    const r = rows.get(t.searchTerm);
    if (r && !r.top.some((y) => y.rank === t.clickRank)) r.top.push({ rank: t.clickRank, asin: t.asin, title: t.title, clickShare: t.clickShare, conversionShare: t.conversionShare, own: x.ownAsins.has(t.asin) });
  }
  for (const r of rows.values()) r.top.sort((a, b) => a.rank - b.rank);
  const score = (r: FinderRow) => (r.sqp?.volume ?? 0) * 10 + (r.ads?.[30].orders ?? 0) * 1000 + (r.ads?.[30].clicks ?? 0) * 20 + (r.rec?.rank != null ? Math.max(0, 200 - r.rec.rank) : 0);
  return [...rows.values()].sort((a, b) => score(b) - score(a) || a.norm.localeCompare(b.norm));
}

/* ===================== "Too broad?": negatives that block buyers ===================== */

export interface NegativeIn { text: string; matchType: string; campaign: string; level: string | null }
export interface BlockedSearch { search: string; sqpPurchases: number; sqpMine: number; sqpWeeks: number; adOrders: number; reachedBy: string | null }
export interface TooBroad { negative: string; matchType: "exact" | "phrase"; campaigns: string[]; blocked: BlockedSearch[]; lost: number }
export interface LiveKeyword { text: string; matchType: string; campaign: string; state: string | null }

/** Whether a keyword can match a search: exact the same words; phrase its words in order inside; broad all its words anywhere. */
export function keywordReaches(k: { text: string; matchType: string }, search: string): boolean {
  const t = normTerm(k.text), s = normTerm(search);
  if (!t || !s) return false;
  if (/exact/i.test(k.matchType)) return t === s;
  if (/phrase/i.test(k.matchType)) return has(s, t);
  const words = new Set(s.split(" "));
  return t.split(" ").every((w) => words.has(w));
}

/** Whether a negative blocks a search: negative exact the same search; negative phrase its words in order inside it. */
export function negativeBlocks(neg: { text: string; matchType: string }, search: string): boolean {
  const n = normTerm(neg.text), s = normTerm(search);
  if (!n || !s) return false;
  if (/exact/i.test(neg.matchType)) return n === s;
  if (/phrase/i.test(neg.matchType)) return has(s, n);
  return false;
}

/**
 * For each negative (phrase or exact; the same text and match type across campaigns is one), the
 * searches it blocks that had purchases in Brand Analytics (any stored week, the search's in all and
 * yours) or orders in the ad search terms (any stored days, typically from before the negative or in
 * another campaign). Only negatives that block at least one such search, most buyers first.
 */
export function tooBroad(negatives: NegativeIn[], sqp: { query: string; purchasesTotal: number | null; purchasesAsin: number | null; weekStart: string }[], terms: { term: string; orders: number }[], keywords: LiveKeyword[] = []): TooBroad[] {
  const buyers = new Map<string, BlockedSearch>();
  const at = (q: string) => { const k = normTerm(q); let b = buyers.get(k); if (!b) buyers.set(k, (b = { search: k, sqpPurchases: 0, sqpMine: 0, sqpWeeks: 0, adOrders: 0, reachedBy: null })); return b; };
  const live = keywords.filter((k) => !/archived|paused/i.test(k.state ?? ""));
  const weeks = new Map<string, Set<string>>();
  for (const r of sqp) {
    if (!(r.purchasesTotal ?? 0) && !(r.purchasesAsin ?? 0)) continue;
    const b = at(r.query);
    b.sqpPurchases += r.purchasesTotal ?? 0; b.sqpMine += r.purchasesAsin ?? 0;
    const w = weeks.get(b.search) ?? new Set(); w.add(r.weekStart); weeks.set(b.search, w); b.sqpWeeks = w.size;
  }
  for (const t of terms) if (t.orders > 0 && !isAsinTerm(t.term)) at(t.term).adOrders += t.orders;
  const byNeg = new Map<string, TooBroad>();
  for (const n of negatives) {
    const mt = /exact/i.test(n.matchType) ? "exact" : /phrase/i.test(n.matchType) ? "phrase" : null;
    const text = normTerm(n.text);
    if (!mt || !text) continue;
    const key = `${mt}|${text}`;
    const cur: TooBroad = byNeg.get(key) ?? { negative: text, matchType: mt, campaigns: [], blocked: [], lost: 0 };
    if (!cur.campaigns.includes(n.campaign)) cur.campaigns.push(n.campaign);
    byNeg.set(key, cur);
  }
  const out: TooBroad[] = [];
  for (const t of byNeg.values()) {
    // A blocked search is still reached when a live keyword in a campaign without this negative can match it
    // (the usual routing: negative exact in broad and auto, the keyword in the exact campaign).
    const elsewhere = live.filter((k) => !t.campaigns.includes(k.campaign));
    t.blocked = [...buyers.values()].filter((b) => negativeBlocks({ text: t.negative, matchType: t.matchType }, b.search)).map((b) => {
      const k = elsewhere.filter((x) => keywordReaches(x, b.search)).sort((x, y) => ["exact", "phrase", "broad"].findIndex((m) => new RegExp(m, "i").test(x.matchType)) - ["exact", "phrase", "broad"].findIndex((m) => new RegExp(m, "i").test(y.matchType)))[0];
      return { ...b, reachedBy: k ? `${MATCH(k.matchType) || "broad"} "${normTerm(k.text)}" in ${k.campaign}` : null };
    }).sort((a, b) => Number(!!a.reachedBy) - Number(!!b.reachedBy) || b.sqpPurchases + b.adOrders * 10 - (a.sqpPurchases + a.adOrders * 10) || a.search.localeCompare(b.search));
    t.lost = t.blocked.filter((b) => !b.reachedBy).length;
    if (t.blocked.length) { t.campaigns.sort(); out.push(t); }
  }
  const weight = (t: TooBroad) => t.blocked.filter((b) => !b.reachedBy).reduce((s, b) => s + b.sqpPurchases + b.adOrders * 10, 0);
  return out.sort((a, b) => Number(!a.lost) - Number(!b.lost) || weight(b) - weight(a) || a.negative.localeCompare(b.negative));
}
