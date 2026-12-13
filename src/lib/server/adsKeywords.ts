import "server-only";
import { bankStatus, buildBank, headTermsFromBank, type BankRow, type BankSource } from "../ads/bank";
import type { BulkChange } from "../ads/bulk";
import { harvestDestination, type HarvestDestination } from "../ads/destination";
import { listsFor, normTerm, parseList, type KeywordLists, type ProductLists } from "../ads/lists";
import { conversionTxt, priorConversion, smoothedConversion } from "../ads/smooth";
import { adsDashboard, adsSettings, loadAll } from "./ads";
import { rankHistory } from "./adsOps";
import { ngramReport } from "./adsRules";
import { db, must, selectAll } from "./db";

const isAsin = (s: string) => /^[A-Z0-9]{10}$/.test(s);
const now = () => new Date().toISOString();

/* ===================== whitelist and blacklist ===================== */

/** The account's lists and each product's (its own terms, and whether the account's apply). */
export async function keywordLists(): Promise<{ account: KeywordLists; products: Record<string, ProductLists> }> {
  const res = await db().from("ads_keyword_lists").select("scope, kind, terms, use_account");
  const rows = (res.error ? [] : res.data) as { scope: string; kind: "whitelist" | "blacklist"; terms: string[]; use_account: boolean }[];
  const account: KeywordLists = { whitelist: [], blacklist: [] };
  const products: Record<string, ProductLists> = {};
  for (const r of rows) {
    if (r.scope === "account") account[r.kind] = r.terms ?? [];
    else {
      const p = (products[r.scope] ??= { whitelist: [], blacklist: [], useAccount: true });
      p[r.kind] = r.terms ?? [];
      if (r.kind === "whitelist" || r.use_account === false) p.useAccount = r.use_account !== false;
    }
  }
  return { account, products };
}

/** Each product's lists as the rules use them: its own plus the account's (unless it leaves them out). */
export async function listsByAsin(asins: string[]): Promise<Record<string, KeywordLists>> {
  const { account, products } = await keywordLists();
  return Object.fromEntries(asins.map((a) => [a, listsFor(account, products[a] ?? null)]));
}

/** Save a list: scope "account" or an ASIN; terms one a line (or comma). */
export async function saveKeywordLists(scope: string, x: { whitelist?: string | string[]; blacklist?: string | string[]; useAccount?: boolean }) {
  const s = scope === "account" ? "account" : scope.toUpperCase();
  if (s !== "account" && !isAsin(s)) throw new Error("Scope: account or an ASIN");
  const rows: Record<string, unknown>[] = [];
  for (const kind of ["whitelist", "blacklist"] as const) {
    if (x[kind] === undefined && x.useAccount === undefined) continue;
    const cur = (await keywordLists());
    const existing = s === "account" ? cur.account[kind] : cur.products[s]?.[kind] ?? [];
    rows.push({ scope: s, kind, terms: x[kind] !== undefined ? parseList(x[kind]!) : existing, use_account: s === "account" ? true : x.useAccount ?? cur.products[s]?.useAccount ?? true, updated_at: now() });
  }
  if (rows.length) must(await db().from("ads_keyword_lists").upsert(rows, { onConflict: "scope,kind" }), "save keyword lists");
  return keywordLists();
}

/* ===================== the keyword bank ===================== */

/** Every source for a product's bank, and what the ads say about each term. */
export async function keywordBank(asin: string): Promise<{ asin: string; rows: BankRow[]; counts: Record<BankSource, number>; candidate: string | null; headTerms: string[] }> {
  const a = asin.toUpperCase();
  if (!isAsin(a)) throw new Error("An ASIN is 10 letters and digits");
  const d = db();
  const [prod, harvested, manual, tracked, all, ranks, ngrams] = await Promise.all([
    d.from("ads_products").select("pl_candidate_id").eq("asin", a).maybeSingle(),
    d.from("ads_proposals").select("entity, rule").eq("asin", a).in("rule", ["harvest", "ngram_winner"]),
    d.from("ads_keyword_bank").select("text").eq("asin", a),
    d.from("ads_rank_keywords").select("keyword").eq("asin", a),
    loadAll(), rankHistory(), ngramReport(),
  ]);
  const candidate = (prod.data as { pl_candidate_id: string | null } | null)?.pl_candidate_id ?? null;
  const poe = candidate
    ? (((await d.from("pl_poe_snapshots").select("search_terms").eq("candidate_id", candidate).order("captured_at", { ascending: false }).limit(1)).data ?? []) as { search_terms: { term: string; volume: number }[] | null }[])[0]?.search_terms ?? []
    : [];
  const myCampaigns = new Set(all.campaigns.filter((c) => c.asin === a).map((c) => c.id));
  const mine = [...myCampaigns];
  const kws = (mine.length ? await selectAll<{ campaign: string; keyword_text: string; match_type: string; state: string | null }>("ads_keywords", "campaign, keyword_text, match_type, state", ["keyword_id"], (q) => q.in("campaign", mine)) : []).filter((k) => !/archived/i.test(k.state ?? ""));
  const negs = mine.length ? await selectAll<{ campaign: string; keyword_text: string; match_type: string }>("ads_negative_keywords", "campaign, keyword_text, match_type", ["keyword_id"], (q) => q.in("campaign", mine)) : [];
  const myRanks = ranks[a] ?? {};
  const sources: { text: string; source: BankSource; searches?: number | null }[] = [
    ...poe.map((t) => ({ text: t.term, source: "poe" as const, searches: t.volume })),
    ...((harvested.data ?? []) as { entity: { label: string; type: string } }[]).filter((p) => p.entity.type === "search term").map((p) => ({ text: p.entity.label, source: "harvested" as const })),
    ...ngrams.rows.filter((g) => g.asin === a && g.trigger === "winner").map((g) => ({ text: g.gram, source: "ngram" as const })),
    ...[...new Set([...Object.keys(myRanks), ...((tracked.data ?? []) as { keyword: string }[]).map((t) => t.keyword)])].map((k) => ({ text: k, source: "rank" as const })),
    ...((manual.data ?? []) as { text: string }[]).map((m) => ({ text: m.text, source: "manual" as const })),
  ];
  const rows = buildBank({
    sources,
    terms: (all.terms as Record<string, unknown>[]).filter((t) => myCampaigns.has(t.campaign as string)).map((t) => ({ term: t.term as string, clicks: Number(t.clicks), cost: Number(t.cost), orders: Number(t.orders), sales: Number(t.sales) })),
    keywords: kws.map((k) => ({ text: k.keyword_text, matchType: k.match_type, state: k.state })),
    negatives: negs.map((n) => ({ text: n.keyword_text, matchType: n.match_type })),
    ranks: Object.fromEntries(Object.entries(myRanks).map(([k, hs]) => [normTerm(k), hs.at(-1)!])),
    tracked: ((tracked.data ?? []) as { keyword: string }[]).map((t) => t.keyword),
  });
  const counts = { poe: 0, harvested: 0, ngram: 0, rank: 0, manual: 0 } as Record<BankSource, number>;
  for (const r of rows) for (const s of r.sources) counts[s]++;
  return { asin: a, rows, counts, candidate, headTerms: headTermsFromBank(rows) };
}

export async function addBankTerms(asin: string, texts: string[], note?: string | null) {
  const a = asin.toUpperCase();
  if (!isAsin(a)) throw new Error("An ASIN is 10 letters and digits");
  const rows = parseList(texts).map((t) => ({ asin: a, text: t, norm: normTerm(t), source: "manual", note: note ?? null }));
  if (rows.length) must(await db().from("ads_keyword_bank").upsert(rows, { onConflict: "asin,norm", ignoreDuplicates: true }), "add to the keyword bank");
  return { added: rows.length };
}

export async function removeBankTerm(asin: string, norm: string) {
  must(await db().from("ads_keyword_bank").delete().eq("asin", asin.toUpperCase()).eq("norm", normTerm(norm)), "remove from the keyword bank");
}

/* ===================== bank actions: queued as approved proposals ===================== */

const gbp = (v: number) => `£${v.toFixed(2)}`;
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;

async function queue(p: { rule: "harvest" | "negative"; key: string; asin: string; campaign: { id: string; name: string; state: string | null; campaign_id: string | null } | null; label: string; current: string; proposed: string; reason: string; effect: string; changes: BulkChange[]; clicks: number; orders: number; destination?: HarvestDestination; grp?: string; status?: "approved" | "open" }) {
  const d = db();
  const dup = must(await d.from("ads_proposals").select("id").eq("rule", p.rule).eq("entity_key", p.key).in("status", ["open", "approved", "exported"]), "existing") as unknown[];
  if (dup.length) return false;
  must(await d.from("ads_proposals").insert({
    rule: p.rule, entity_key: p.key, status: p.status ?? "approved", asin: p.asin, campaign: p.campaign?.id ?? null, campaign_name: p.campaign?.name ?? null, campaign_state: p.campaign?.state ?? null,
    entity: { type: "search term", label: p.label, campaignId: p.campaign?.campaign_id ?? null, adGroupId: null, keywordId: null, targetId: null, ...(p.destination ? { destination: p.destination } : {}) },
    current_value: p.current, proposed_value: p.proposed, reason: p.reason, confidence: "medium", effect: p.effect, changes: p.changes, grp: p.grp ?? "keyword bank",
    clicks: p.clicks, orders: p.orders, decided_at: p.status === "open" ? null : now(), updated_at: now(),
  }), "queue proposal");
  return true;
}

/**
 * Keyword bank actions: "Add as exact" (into the product's harvest destination at the bid for the target
 * at the term's smoothed conversion), "Add as negative" (negative exact in its broad and auto
 * campaigns). Both are queued as approved proposals: they go out with the next bulk sheet from
 * Proposals. (Rank checks were removed in Step 7.8: WS never fetches Amazon search pages.)
 */
export async function bankAction(asin: string, action: "exact" | "negative", texts: string[]) {
  const a = asin.toUpperCase();
  const terms = parseList(texts);
  if (!terms.length) throw new Error("Pick a term");
  if (action === "exact") return queueExact(a, terms, { origin: "bank" });
  const [dash, all] = await Promise.all([adsDashboard(), loadAll()]);
  const product = dash.asins.find((x) => x.asin === a);
  if (!product) throw new Error(`${a} has no ad campaigns yet: launch it on Ads → Launch first`);
  const camps = all.campaigns.filter((c) => c.asin === a && !/archived/i.test(c.state ?? ""));
  const campIds = camps.map((c) => c.id);
  const kws = campIds.length ? await selectAll<{ campaign: string; ad_group_id: string; keyword_text: string; match_type: string; state: string | null }>("ads_keywords", "campaign, ad_group_id, keyword_text, match_type, state", ["keyword_id"], (q) => q.in("campaign", campIds)) : [];
  const negs = campIds.length ? await selectAll<{ campaign: string; keyword_text: string; match_type: string }>("ads_negative_keywords", "campaign, keyword_text, match_type", ["keyword_id"], (q) => q.in("campaign", campIds)) : [];
  const kwIn = (cid: string) => kws.filter((k) => k.campaign === cid && !/archived/i.test(k.state ?? ""));
  const skipped: string[] = [];
  let done = 0;
  const broad = camps.filter((c) => c.campaign_id && (/auto/i.test(c.targeting ?? "") || kwIn(c.id).some((k) => !/^exact$/i.test(k.match_type))));
  if (!broad.length) throw new Error(`${a} has no broad or auto campaign to add negatives to`);
  for (const t of terms) {
    const changes: BulkChange[] = [];
    for (const c of broad) if (!negs.some((n) => n.campaign === c.id && /exact/i.test(n.match_type) && normTerm(n.keyword_text) === t)) changes.push({ kind: "create_negative", campaignId: c.campaign_id!, adGroupId: null, text: t, matchType: "Negative exact" });
    if (!changes.length) { skipped.push(`"${t}" is already negatived`); continue; }
    const ok = await queue({
      rule: "negative", key: `bank:negative:${a}:${t}`, asin: a, campaign: broad[0], label: t, current: "showing", proposed: `negative exact in ${changes.length} campaign${changes.length === 1 ? "" : "s"}`,
      reason: `Added from the keyword bank: "${t}" as a campaign-level negative exact in ${broad.filter((c) => changes.some((x) => x.kind === "create_negative" && x.campaignId === c.campaign_id)).map((c) => c.name).join(", ")}.`,
      effect: "No more clicks bought on this search", changes, clicks: 0, orders: 0,
    });
    if (ok) done++; else skipped.push(`"${t}" is already queued`);
  }
  return { done, skipped };
}

/** Where an exact keyword came from: the keyword bank (bid from the target and conversion) or the keyword finder (Amazon's suggested bid). */
export interface ExactOpts {
  /** "mcp": Claude asked (add_keyword_proposal): an open proposal for you to approve, never an approved one. */
  /** "reverse_asin": Reverse ASIN's opportunities (Step 7.7): open, in Propose mode, never applied automatically. */
  /** "market_share": an Under-exposed winner on Market share (Step 7.9): open, Propose mode only, never applied automatically. */
  origin: "bank" | "finder" | "mcp" | "reverse_asin" | "market_share";
  /** Amazon's suggested bid per term (normalised); a term without one gets the bank's bid. */
  bids?: Record<string, number | null>;
  /** Keep the bid inside these (the product's Apply floor and ceiling, else the account's). */
  limits?: { floor: number; ceiling: number };
}

/**
 * Queue exact keywords for a product as approved harvest proposals: into its harvest destination
 * campaign, at the bid for the target at the term's smoothed conversion (bank) or at Amazon's
 * suggested bid kept within the Apply limits (finder). Nothing goes to Amazon here: the proposal
 * waits on Proposals for Apply now (with its safety limits) or the bulk sheet.
 */
export async function queueExact(asin: string, texts: string[], opts: ExactOpts): Promise<{ done: number; skipped: string[] }> {
  const a = asin.toUpperCase();
  const terms = parseList(texts);
  if (!terms.length) throw new Error("Pick a term");
  const [dash, all, settings] = await Promise.all([adsDashboard(), loadAll(), adsSettings()]);
  const product = dash.asins.find((x) => x.asin === a);
  if (!product) throw new Error(`${a} has no ad campaigns yet: launch it on Ads → Launch first`);
  const camps = all.campaigns.filter((c) => c.asin === a && !/archived/i.test(c.state ?? ""));
  const campIds = camps.map((c) => c.id);
  const kws = campIds.length ? await selectAll<{ campaign: string; ad_group_id: string; keyword_text: string; match_type: string; state: string | null }>("ads_keywords", "campaign, ad_group_id, keyword_text, match_type, state", ["keyword_id"], (q) => q.in("campaign", campIds)) : [];
  const kwIn = (cid: string) => kws.filter((k) => k.campaign === cid && !/archived/i.test(k.state ?? ""));
  const skipped: string[] = [];
  let done = 0;
  const groups = campIds.length ? await selectAll<{ ad_group_id: string; campaign: string; state: string | null }>("ads_ad_groups", "ad_group_id, campaign, state", ["ad_group_id"], (q) => q.in("campaign", campIds)) : [];
  const dest = harvestDestination(a, {
    campaigns: camps.map((c) => ({ ...c, campaignId: c.campaign_id, startDate: c.start_date, firstSeen: c.first_seen })),
    keywords: kws.map((k) => ({ campaign: k.campaign, adGroupId: k.ad_group_id, matchType: k.match_type, state: k.state })),
    adGroups: groups.map((g) => ({ adGroupId: g.ad_group_id, campaign: g.campaign, state: g.state })),
  }, product.harvestCampaignId);
  if (!dest.campaign) throw new Error(`No destination: ${dest.why}. Enable or launch one, or pick one in Harvest into campaign (the product's page → Price, costs and target)`);
  const exact = dest.campaign;
  const price = product.economics.price;
  const k = settings.smoothingK;
  const prior = priorConversion({ clicks: product.totals.clicks, orders: product.totals.orders }, null, k);
  for (const t of terms) {
    if (bankStatus(t, kwIn(exact.id).map((x) => ({ text: x.keyword_text, matchType: x.match_type, state: x.state })), []) === "targeted exact") { skipped.push(`"${t}" is already exact`); continue; }
    const st = (all.terms as Record<string, unknown>[]).filter((x) => normTerm(x.term as string) === t && camps.some((c) => c.id === x.campaign)).reduce<{ clicks: number; orders: number }>((s, x) => ({ clicks: s.clicks + Number(x.clicks), orders: s.orders + Number(x.orders) }), { clicks: 0, orders: 0 });
    const conv = smoothedConversion(st.orders, st.clicks, prior.value, k);
    const formula = Math.max(0.1, Math.round(product.targetAcos * price * conv * 100) / 100);
    const formulaTxt = `${gbp(formula)} = the ${pct(product.targetAcos)} target × ${gbp(price)} × ${(conv * 100).toFixed(1)}% smoothed conversion (${conversionTxt(st.orders, st.clicks, conv, prior)})`;
    const suggested = opts.bids?.[t] ?? null;
    const { bid, why } = exactBid(suggested, formula, opts.limits);
    const reason = opts.origin === "bank"
      ? `Added from the keyword bank. Bid ${formulaTxt}.`
      : opts.origin === "reverse_asin"
      ? `From Reverse ASIN: a tracked competitor converts on this term (Brand Analytics, ≥ 10% conversion share) and you neither target it nor have it in your listing. Bid ${gbp(bid)}: ${suggested != null ? `Amazon's suggested bid ${gbp(suggested)}` : formulaTxt}${why ? `, ${why}` : ""}. A proposal only: never applied automatically.`
      : opts.origin === "market_share"
      ? `From Market share: an under-exposed winner (your conversion at or above the search's, Brand Analytics, but under 5% paid impression share) and no live keyword on it. Bid ${gbp(bid)}: ${formulaTxt}${why ? `, ${why}` : ""}. A proposal only: never applied automatically.`
      : opts.origin === "mcp"
      ? `Suggested by Claude (MCP). Bid ${gbp(bid)}: ${suggested != null ? "the bid asked for" : formulaTxt}${why ? `, ${why}` : ""}.`
      : `Added from the keyword finder. Bid ${gbp(bid)}: ${suggested != null ? `Amazon's suggested bid ${gbp(suggested)}` : `no suggested bid from Amazon, so ${formulaTxt}`}${why ? `, ${why}` : ""}.`;
    const ok = await queue({
      // The same key from the bank and the finder: a term is queued once, whichever page asked.
      rule: "harvest", key: `bank:exact:${a}:${t}`, asin: a, campaign: exact, destination: dest.to, label: t, current: "not targeted exact", proposed: `exact in ${exact.name} at ${gbp(bid)}`,
      reason, effect: "The term gets its own exact bid", changes: [{ kind: "create_keyword", campaignId: dest.to.campaignId, adGroupId: dest.adGroupId, text: t, matchType: "Exact", bid }],
      clicks: st.clicks, orders: st.orders, grp: opts.origin === "bank" ? "keyword bank" : opts.origin === "mcp" ? "Claude (MCP)" : opts.origin === "reverse_asin" ? "Reverse ASIN" : opts.origin === "market_share" ? "Market share" : "keyword finder",
      status: opts.origin === "mcp" || opts.origin === "reverse_asin" || opts.origin === "market_share" ? "open" : "approved",
    });
    if (ok) done++; else skipped.push(`"${t}" is already queued`);
  }
  return { done, skipped };
}

/** The finder's bid: Amazon's suggestion (else the bank's), kept inside the Apply floor and ceiling. Pure. */
export function exactBid(suggested: number | null, formula: number, limits?: { floor: number; ceiling: number }): { bid: number; why: string | null } {
  let bid = Math.round((suggested ?? formula) * 100) / 100;
  if (limits && bid > limits.ceiling) return { bid: limits.ceiling, why: `capped at the ${gbp(limits.ceiling)} bid ceiling` };
  if (limits && bid < limits.floor) return { bid: limits.floor, why: `raised to the ${gbp(limits.floor)} bid floor` };
  bid = Math.max(0.02, bid);
  return { bid, why: null };
}
