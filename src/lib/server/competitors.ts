import "server-only";
/**
 * Competitor tracker (Step 7.5). Per product, up to 10 competitor ASINs you approve (suggested from your product-targeting
 * campaigns and Brand Analytics' Top Search Terms, or typed in). Once a day from 07:00 UK one batch run reads each ASIN:
 * Product Pricing getCompetitiveSummary (20 a request, one request a watchdog minute, under Amazon's 0.033/s), Catalog
 * Items (20 a request) and, when the key is set, Keepa (no Buy Box data: the fewest tokens). Snapshots are kept one per
 * ASIN a day; changes between them become alerts (Competitors tab, one Today line per product, the "Competitors" email,
 * off by default). Read-only on Amazon: nothing here writes to Amazon or changes a bid.
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import {
  ALERT_LABEL, CATALOG_BATCH, DEFAULT_ALERT_SETTINGS, MAX_TRACKED, OPPORTUNITY, SUMMARY_BATCH, SPARK_DAYS,
  backoffMs, competitorAlerts, emptySnapshot, isAsin, parseCatalogSnap, parseCompetitiveSummary, parseItemOffersV0, priceSeries, suggestCandidates, targetAsin, weekAgoOf,
  type Alert, type AlertKind, type AlertSettings, type Candidate, type CandidateSource, type Snapshot,
} from "../competitors";
import { getKeepa, type KeepaClient } from "../keepa/client";
import { getSpApi, SpApiError, type SpApiClient } from "../spapi/client";
import { db, must, selectAll } from "./db";
import { appUrl } from "./email";
import { listingTerms } from "./listingOptimiser";
import { defenceLine, markDefenceEmailed, pendingDefenceEmail } from "./reverseAsin";
import { notify } from "./notify";

/** The daily run starts at 07:00 UK (after the 06:00 Amazon changes job). */
export const RUN_AT = 7 * 60;
/** v0 getItemOffers fallbacks at most per tick (0.5/s each). */
const FALLBACK_PER_TICK = 5;
/** A batch item Amazon throttled is tried again this many times in the run. */
const RETRIES_PER_ASIN = 2;

const iso = (d: Date) => d.toISOString();
const daysBack = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

/* ===================== settings ===================== */

export async function competitorSettings(): Promise<AlertSettings> {
  const r = await db().from("competitor_settings").select("key, value");
  const v = Object.fromEntries(((r.error ? [] : r.data) as { key: string; value: unknown }[]).map((x) => [x.key, Number(x.value)]));
  const pick = (k: keyof AlertSettings) => (Number.isFinite(v[k]) && v[k] > 0 ? v[k] : DEFAULT_ALERT_SETTINGS[k]);
  return { priceChangePct: pick("priceChangePct"), bsrMovePct: pick("bsrMovePct"), reviewJump: pick("reviewJump"), ratingChange: pick("ratingChange") };
}

export async function saveCompetitorSettings(x: Partial<AlertSettings>): Promise<AlertSettings> {
  const bounds: Record<keyof AlertSettings, [number, number]> = { priceChangePct: [1, 50], bsrMovePct: [5, 90], reviewJump: [1, 1000], ratingChange: [0.1, 2] };
  const rows: { key: string; value: number; updated_at: string }[] = [];
  for (const k of Object.keys(bounds) as (keyof AlertSettings)[]) {
    if (x[k] === undefined) continue;
    const n = Number(x[k]), [lo, hi] = bounds[k];
    if (!(n >= lo && n <= hi)) throw new Error(`${k} must be ${lo}–${hi}`);
    rows.push({ key: k, value: n, updated_at: iso(new Date()) });
  }
  if (rows.length) must(await db().from("competitor_settings").upsert(rows, { onConflict: "key" }), "competitor settings");
  return competitorSettings();
}

/* ===================== tracked, candidates ===================== */

interface TrackedRow { asin: string; competitor_asin: string; source: "manual" | "suggested"; added_at: string }
interface CandidateRow { asin: string; competitor_asin: string; sources: CandidateSource[]; evidence: string[]; score: number; status: "suggested" | "approved" | "rejected"; suggested_at: string; decided_at: string | null }

const tracked = async (asin: string) => (must(await db().from("competitor_tracked").select("*").eq("asin", asin), "tracked") as TrackedRow[]);

/** Your own ASINs (Ads products, campaigns, launch plans, FBA inventory, watched listings): never suggested as competitors. */
export async function ownAsins(): Promise<Set<string>> {
  const [p, c, l, inv, w] = await Promise.all([
    selectAll<{ asin: string }>("ads_products", "asin", ["asin"]).catch(() => []),
    selectAll<{ asin: string | null; asins: string[] | null }>("ads_campaigns", "id, asin, asins", ["id"]).catch(() => []),
    selectAll<{ asin: string }>("ads_launch_plans", "asin", ["asin"]).catch(() => []),
    selectAll<{ asin: string | null }>("amazon_inventory", "sku, asin", ["sku"]).catch(() => []),
    selectAll<{ asin: string }>("listing_watch_products", "asin", ["asin"]).catch(() => []),
  ]);
  return new Set([...p.map((x) => x.asin), ...c.flatMap((x) => [x.asin, ...(x.asins ?? [])]), ...l.map((x) => x.asin), ...inv.map((x) => x.asin), ...w.map((x) => x.asin)]
    .filter((a): a is string => !!a).map((a) => a.toUpperCase()));
}

/** The inputs for suggestions: ASINs your product-targeting ads target, and ASINs winning clicks on your top converting terms. */
async function candidateInputs(asin: string, now: Date) {
  const camps = await selectAll<{ id: string; name: string | null; asin: string | null; asins: string[] | null; archived: boolean | null }>("ads_campaigns", "id, name, asin, asins, archived", ["id"]).catch(() => []);
  const mine = camps.filter((c) => !c.archived && (c.asin === asin || (!c.asin && (c.asins ?? []).includes(asin))));
  const targets = mine.length
    ? await selectAll<{ campaign: string; expression: string | null; clicks: number; orders: number; state: string | null }>("ads_product_targets", "target_id, campaign, expression, clicks, orders, state", ["target_id"], (q) => q.in("campaign", mine.map((c) => c.id))).catch(() => [])
    : [];
  const name = new Map(mine.map((c) => [c.id, c.name ?? "campaign"]));
  const byTarget = new Map<string, { asin: string; clicks: number; orders: number; campaign: string }>();
  for (const t of targets) {
    const a = targetAsin(t.expression);
    if (!a || /archived/i.test(t.state ?? "")) continue;
    const k = `${a}|${t.campaign}`, cur = byTarget.get(k) ?? { asin: a, clicks: 0, orders: 0, campaign: name.get(t.campaign) ?? "campaign" };
    cur.clicks += Number(t.clicks) || 0; cur.orders += Number(t.orders) || 0;
    byTarget.set(k, cur);
  }
  // Your top converting search terms (ads and Brand Analytics, 90 days), then the ASINs Amazon shows winning their clicks (latest week).
  const terms = (await listingTerms(asin, now).catch(() => [])).filter((t) => t.purchases > 0).slice(0, 10).map((t) => t.term.toLowerCase());
  const top = terms.length
    ? await selectAll<{ week_start: string; search_term: string; click_rank: number; clicked_asin: string; click_share: number | null }>("kw_top_terms", "week_start, search_term, click_rank, clicked_asin, click_share", ["week_start", "search_term", "click_rank"], (q) => q.in("search_term", terms)).catch(() => [])
    : [];
  const latest = new Map<string, string>();
  for (const r of top) if (!latest.has(r.search_term) || String(r.week_start) > latest.get(r.search_term)!) latest.set(r.search_term, String(r.week_start));
  const clicked = top.filter((r) => String(r.week_start) === latest.get(r.search_term)).map((r) => ({ asin: r.clicked_asin, term: r.search_term, clickShare: r.click_share == null ? null : Number(r.click_share), rank: r.click_rank }));
  return { targets: [...byTarget.values()], clicked, termsChecked: terms.length };
}

/**
 * Suggest competitors for one product: saved as "suggested" for you to approve or turn down (unless `save` is false).
 * Keepa related products aren't used: Keepa only returns "frequently bought together" with its offers data, which costs
 * many tokens a product.
 */
export async function suggestCompetitors(asin: string, opts: { now?: Date; save?: boolean } = {}): Promise<{ candidates: Candidate[]; termsChecked: number }> {
  const now = opts.now ?? new Date();
  const [own, t, decided] = await Promise.all([
    ownAsins(), tracked(asin),
    db().from("competitor_candidates").select("competitor_asin, status").eq("asin", asin).in("status", ["approved", "rejected"]),
  ]);
  const exclude = new Set([...own, asin, ...t.map((x) => x.competitor_asin), ...((decided.data ?? []) as { competitor_asin: string }[]).map((x) => x.competitor_asin)]);
  const inputs = await candidateInputs(asin, now);
  const candidates = suggestCandidates({ exclude, targets: inputs.targets, clicked: inputs.clicked });
  if (opts.save !== false) {
    // Suggestions are replaced; decisions are kept.
    must(await db().from("competitor_candidates").delete().eq("asin", asin).eq("status", "suggested"), "old suggestions");
    if (candidates.length) must(await db().from("competitor_candidates").upsert(candidates.map((c) => ({ asin, competitor_asin: c.asin, sources: c.sources, evidence: c.evidence, score: c.score, status: "suggested", suggested_at: iso(now), decided_at: null })), { onConflict: "asin,competitor_asin" }), "suggestions");
  }
  return { candidates, termsChecked: inputs.termsChecked };
}

async function addTracked(asin: string, comp: string, source: TrackedRow["source"], now: Date) {
  const c = comp.trim().toUpperCase();
  if (!isAsin(c)) throw new Error(`${comp} isn't an ASIN (10 letters and digits, e.g. B0H9ZKYYHZ)`);
  if (c === asin) throw new Error("That's this product");
  const t = await tracked(asin);
  if (t.some((x) => x.competitor_asin === c)) return;
  if (t.length >= MAX_TRACKED) throw new Error(`Up to ${MAX_TRACKED} competitors a product: remove one first`);
  must(await db().from("competitor_tracked").insert({ asin, competitor_asin: c, source, added_at: iso(now) }), "track");
}

/** Approve a suggestion: it's tracked from the next daily run. */
export async function approveCandidate(asin: string, comp: string, now = new Date()) {
  await addTracked(asin, comp, "suggested", now);
  must(await db().from("competitor_candidates").update({ status: "approved", decided_at: iso(now) }).eq("asin", asin).eq("competitor_asin", comp.toUpperCase()), "approve");
  return competitorsView(asin, now);
}
/** Turn a suggestion down: it isn't suggested again. */
export async function rejectCandidate(asin: string, comp: string, now = new Date()) {
  must(await db().from("competitor_candidates").update({ status: "rejected", decided_at: iso(now) }).eq("asin", asin).eq("competitor_asin", comp.toUpperCase()), "reject");
  return competitorsView(asin, now);
}
export async function addCompetitor(asin: string, comp: string, now = new Date()) {
  await addTracked(asin, comp, "manual", now);
  return competitorsView(asin, now);
}
/** Stop tracking (its snapshots stay for the history). */
export async function removeCompetitor(asin: string, comp: string, now = new Date()) {
  must(await db().from("competitor_tracked").delete().eq("asin", asin).eq("competitor_asin", comp.toUpperCase()), "untrack");
  return competitorsView(asin, now);
}

/* ===================== the daily run ===================== */

interface RunRow {
  day: string; pending: string[]; done: number; attempts: number; backoff_until: string | null; summary_calls: number; fallback_calls: number; fallback_asins: string[];
  catalog_calls: number; keepa_tokens: number; errors: string[]; started_at: string; finished_at: string | null; emailed_at: string | null;
}
export type CompetitorTick =
  | { state: "idle" | "not yet" | "nothing tracked" | "no Amazon connection" }
  | { state: "backoff"; until: string }
  | { state: "batch"; asins: number; left: number; fallbacks: number; keepaTokens: number }
  | { state: "done"; day: string; alerts: number; emailed: string | null };

/** Every ASIN the run reads: the competitors tracked, and the products that have any (for the comparison). */
async function runAsins(): Promise<string[]> {
  const t = await selectAll<TrackedRow>("competitor_tracked", "asin, competitor_asin", ["asin", "competitor_asin"]).catch(() => [] as TrackedRow[]);
  return [...new Set([...t.map((x) => x.asin), ...t.map((x) => x.competitor_asin)])].sort();
}

/**
 * One step of the day's run (the watchdog calls it each minute): one getCompetitiveSummary batch of up to 20 ASINs (a
 * minute apart keeps under Amazon's 0.033/s), their catalog items and Keepa data, the snapshots and alerts. A whole-batch
 * 429 backs off 2, 4, 8… minutes; an ASIN throttled inside the batch goes to the back of the queue (twice at most); an
 * ASIN the batch failed on is read with v0 getItemOffers instead, and the snapshot says so.
 */
export async function advanceCompetitors(opts: { now?: Date; force?: boolean; sp?: SpApiClient | null; keepa?: KeepaClient } = {}): Promise<CompetitorTick> {
  const now = opts.now ?? new Date();
  const day = ukDate(now);
  if (!opts.force && ukMinutes(now) < RUN_AT) return { state: "not yet" };
  const d = db();
  let run = ((await d.from("competitor_runs").select("*").eq("day", day).maybeSingle()).data ?? null) as RunRow | null;
  if (run?.finished_at) return { state: "idle" };
  if (!run) {
    const asins = await runAsins();
    if (!asins.length) {
      // No competitors tracked: the digest still carries Reverse ASIN's defence alerts, once a day.
      if ((await pendingDefenceEmail().catch(() => [])).length) await emailDigest(day, now);
      return { state: "nothing tracked" };
    }
    run = { day, pending: asins, done: 0, attempts: 0, backoff_until: null, summary_calls: 0, fallback_calls: 0, fallback_asins: [], catalog_calls: 0, keepa_tokens: 0, errors: [], started_at: iso(now), finished_at: null, emailed_at: null };
    must(await d.from("competitor_runs").upsert(run, { onConflict: "day" }), "competitor run");
  }
  if (run.backoff_until && Date.parse(run.backoff_until) > now.getTime()) return { state: "backoff", until: run.backoff_until };
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp) return { state: "no Amazon connection" };
  const save = (patch: Partial<RunRow>) => d.from("competitor_runs").update(patch).eq("day", day);

  const batch = run.pending.slice(0, SUMMARY_BATCH);
  let rest = run.pending.slice(batch.length);
  const errors = [...(run.errors ?? [])];
  // Pricing: the batch call, one request.
  const pricing = new Map<string, ReturnType<typeof parseCompetitiveSummary> & { source: Snapshot["pricingSource"] }>();
  const failed: string[] = [];
  try {
    const r = await sp.competitiveSummary(batch);
    run.summary_calls++;
    (r.responses ?? []).forEach((x, i) => {
      const body = x.body as { asin?: string } | undefined;
      const asin = (body?.asin ?? batch[i])?.toUpperCase();
      if (!asin) return;
      const code = x.status?.statusCode ?? 200;
      if (code === 200 && body) pricing.set(asin, { ...parseCompetitiveSummary(body), source: "competitive_summary" });
      else if (code === 429) {
        const tries = errors.filter((e) => e.startsWith(`${asin} throttled`)).length;
        if (tries < RETRIES_PER_ASIN) { rest = [...rest, asin]; errors.push(`${asin} throttled in the batch (${tries + 1})`); } else failed.push(asin);
      } else failed.push(asin);
    });
    for (const a of batch) if (!pricing.has(a) && !rest.includes(a) && !failed.includes(a)) failed.push(a);
    run.attempts = 0;
  } catch (e) {
    if (e instanceof SpApiError && e.status === 429) {
      const attempts = run.attempts + 1, until = iso(new Date(now.getTime() + backoffMs(run.attempts)));
      must(await save({ attempts, backoff_until: until, summary_calls: run.summary_calls + 1, errors: [...errors, `429 on the batch at ${iso(now)}: waiting until ${until}`].slice(-50) }), "backoff");
      return { state: "backoff", until };
    }
    errors.push(`getCompetitiveSummary failed: ${(e as Error).message.slice(0, 200)}`);
    failed.push(...batch);
  }
  // v0 fallback for what the batch couldn't read (a few a tick).
  let fallbacks = 0;
  for (const a of failed) {
    if (fallbacks >= FALLBACK_PER_TICK) { errors.push(`${a}: no price today (fallback limit reached)`); continue; }
    try {
      fallbacks++;
      pricing.set(a, { ...parseItemOffersV0(await sp.itemOffersV0(a)), source: "item_offers_v0" });
    } catch (e) { errors.push(`${a}: getItemOffers fallback failed: ${(e as Error).message.slice(0, 160)}`); }
  }
  const handled = batch.filter((a) => !rest.includes(a));
  // Catalog: title, image, brand, ranks, variations (20 a request).
  const catalog = new Map<string, ReturnType<typeof parseCatalogSnap>>();
  try {
    for (let i = 0; i < handled.length; i += CATALOG_BATCH) {
      const items = await sp.catalogItemsRaw(handled.slice(i, i + CATALOG_BATCH));
      run.catalog_calls++;
      for (const raw of items) { const c = parseCatalogSnap(raw, sp.config.marketplaceId); if (c.asin) catalog.set(c.asin.toUpperCase(), c); }
    }
  } catch (e) { errors.push(`Catalog Items failed: ${(e as Error).message.slice(0, 200)}`); }
  // Keepa, when the key is set: rating, reviews, coupon, deal, monthly sold, and 90 days of prices. No Buy Box data (fewest tokens).
  const keepa = opts.keepa ?? getKeepa();
  const kp = new Map<string, { rating: number | null; reviews: number | null; coupon: boolean | null; deal: boolean | null; monthlySold: number | null; points: [number, number][] }>();
  let tokens = 0;
  if (keepa.available && handled.length) {
    try {
      const l = await keepa.lookupByAsins(handled, undefined, { buyBox: false, rating: true });
      tokens = l.tokensUsed;
      const from = now.getTime() - SPARK_DAYS * 86_400_000;
      for (const [a, p] of l.byAsin) kp.set(a.toUpperCase(), {
        rating: p.ratingNow ?? null, reviews: p.reviewsNow ?? null, coupon: p.couponNow ?? null, deal: p.dealNow ?? null,
        monthlySold: p.summary.monthlySold != null && p.summary.monthlySold > 0 ? p.summary.monthlySold : null,
        points: p.series.newPrice.filter(([t]) => t >= from),
      });
      if (l.exhausted) errors.push(`Keepa ran out of tokens: ${l.exhausted.skipped} not read`);
    } catch (e) { errors.push(`Keepa failed: ${(e as Error).message.slice(0, 200)}`); }
  }
  // Snapshots (one per ASIN a day: replaced if run again) and alerts.
  const settings = await competitorSettings();
  const comps = new Set((await selectAll<TrackedRow>("competitor_tracked", "asin, competitor_asin", ["asin", "competitor_asin"]).catch(() => [] as TrackedRow[])).map((t) => t.competitor_asin));
  const history = handled.length ? (must(await d.from("competitor_snapshots").select("asin, day, snap").in("asin", handled).gte("day", daysBack(day, 12)).neq("day", day), "history") as { asin: string; day: string; snap: Snapshot }[]) : [];
  const alerts: Alert[] = [];
  for (const a of handled) {
    const p = pricing.get(a), c = catalog.get(a), k = kp.get(a);
    const snap: Snapshot = {
      ...emptySnapshot(a, day),
      ...(p ? { ...p, pricingSource: p.source } : {}),
      ...(c ? { title: c.title, image: c.image, brand: c.brand, ranks: c.ranks, mainRank: c.mainRank, variations: c.variations } : {}),
      ...(k ? { rating: k.rating, reviews: k.reviews, coupon: k.coupon, deal: k.deal, monthlySold: k.monthlySold } : {}),
    };
    delete (snap as { source?: unknown }).source;
    must(await d.from("competitor_snapshots").upsert({ asin: a, day, snap, captured_at: iso(now) }, { onConflict: "asin,day" }), "snapshot");
    if (k?.points.length) must(await d.from("competitor_keepa_history").upsert({ asin: a, points: k.points, updated_at: iso(now) }, { onConflict: "asin" }), "keepa history");
    if (!comps.has(a)) continue;
    const prior = history.filter((h) => h.asin === a).map((h) => ({ ...h.snap, day: String(h.day).slice(0, 10) })).sort((x, y) => y.day.localeCompare(x.day));
    alerts.push(...competitorAlerts(snap, prior[0] ?? null, weekAgoOf(prior, day), settings));
  }
  if (alerts.length) {
    // One per ASIN, kind and day: a second run the same day doesn't repeat it.
    must(await d.from("competitor_alerts").upsert(alerts.map((x) => ({ competitor_asin: x.asin, day: x.day, kind: x.kind, before: x.before, after: x.after, detail: x.detail })), { onConflict: "competitor_asin,kind,day", ignoreDuplicates: true }), "alerts");
  }
  const fallbackAsins = [...run.fallback_asins, ...[...pricing.entries()].filter(([, v]) => v.source === "item_offers_v0").map(([a]) => a)];
  const patch: Partial<RunRow> = {
    pending: rest, done: run.done + handled.length, attempts: run.attempts, backoff_until: null, summary_calls: run.summary_calls, fallback_calls: run.fallback_calls + fallbacks,
    fallback_asins: fallbackAsins, catalog_calls: run.catalog_calls, keepa_tokens: run.keepa_tokens + tokens, errors: errors.slice(-50),
  };
  if (rest.length) {
    must(await save(patch), "competitor run");
    return { state: "batch", asins: handled.length, left: rest.length, fallbacks, keepaTokens: tokens };
  }
  must(await save({ ...patch, finished_at: iso(now) }), "competitor run done");
  const emailed = await emailDigest(day, now);
  const count = (await d.from("competitor_alerts").select("id", { count: "exact", head: true }).eq("day", day)).count ?? 0;
  return { state: "done", day, alerts: count, emailed };
}

/** The day's alerts, by your product: one "Competitors" email (off by default; joins the 18:00 digest when that's on). */
async function emailDigest(day: string, now: Date): Promise<string | null> {
  const [groups, defence] = await Promise.all([alertsByProduct(day), pendingDefenceEmail().catch(() => [])]);
  if (!groups.length && !defence.length) return null;
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const head = groups.length ? `Competitor changes on ${day}:` : `Top-3 changes for your products (${day}):`;
  const text: string[] = [head, ""];
  const html: string[] = [`<p>${head}</p>`];
  for (const g of groups) {
    text.push(`${g.title ?? g.asin} (${g.asin}):`);
    html.push(`<p><b>${esc(g.title ?? g.asin)}</b> (${g.asin}) · <a href="${appUrl()}/products/${g.asin}?tab=competitors">Competitors tab</a></p><ul>`);
    for (const a of g.alerts) {
      const line = `${a.competitor} ${ALERT_LABEL[a.kind]}: ${a.before} → ${a.after}${a.detail ? ` (${a.detail})` : ""}${OPPORTUNITY.includes(a.kind) ? " · Opportunity: check your ads" : ""}`;
      text.push(`- ${line}`);
      html.push(`<li>${esc(line)}</li>`);
    }
    html.push("</ul>");
    text.push("");
  }
  if (defence.length) {
    // Reverse ASIN (Brand Analytics, weekly): your top converting terms.
    const by = new Map<string, typeof defence>();
    for (const a of defence) by.set(a.asin, [...(by.get(a.asin) ?? []), a]);
    text.push("Top-3 changes on your top converting terms (Brand Analytics, week on week):", "");
    html.push("<p>Top-3 changes on your top converting terms (Brand Analytics, week on week):</p>");
    for (const [asin, list] of by) {
      text.push(`${asin} (week of ${list[0].week}):`);
      html.push(`<p><b>${asin}</b> (week of ${list[0].week}) · <a href="${appUrl()}/ads/keywords?tab=reverse-asin&asin=${asin}">Reverse ASIN</a></p><ul>`);
      for (const a of list) { text.push(`- ${defenceLine(a)}`); html.push(`<li>${esc(defenceLine(a))}</li>`); }
      html.push("</ul>");
      text.push("");
    }
  }
  text.push("WS only suggests: no bid changes are made from competitor events.");
  html.push(`<p style="color:#666">WS only suggests: no bid changes are made from competitor events.</p>`);
  const changes = groups.reduce((a, g) => a + g.alerts.length, 0);
  const subject = groups.length
    ? `Competitors: ${changes} changes on ${groups.length} product${groups.length === 1 ? "" : "s"}${defence.length ? `, ${defence.length} top-3 change${defence.length === 1 ? "" : "s"}` : ""}`
    : `Competitors: ${defence.length} top-3 change${defence.length === 1 ? "" : "s"} on your top search terms`;
  const r = await notify("competitors", { subject, text: text.join("\n"), html: html.join("") }, { dedupeKey: `competitors:${day}`, now });
  if ((r as { state?: string }).state === "sent" || (r as { state?: string }).state === "queued") {
    must(await db().from("competitor_runs").update({ emailed_at: iso(now) }).eq("day", day), "emailed");
    if (defence.length) await markDefenceEmailed(defence.map((a) => a.id), now);
  }
  return (r as { state?: string }).state ?? null;
}

/* ===================== reading ===================== */

export interface AlertView { id: number; competitor: string; day: string; kind: AlertKind; label: string; before: string | null; after: string | null; detail: string | null; opportunity: boolean; seen: boolean }

/** A day's alerts (or since a day), grouped by your product that tracks the competitor. */
export async function alertsByProduct(fromDay: string): Promise<{ asin: string; title: string | null; alerts: AlertView[] }[]> {
  const [rows, t] = await Promise.all([
    db().from("competitor_alerts").select("*").gte("day", fromDay).order("day", { ascending: false }),
    selectAll<TrackedRow>("competitor_tracked", "asin, competitor_asin", ["asin", "competitor_asin"]).catch(() => [] as TrackedRow[]),
  ]);
  const alerts = ((rows.error ? [] : rows.data) as { id: number; competitor_asin: string; day: string; kind: AlertKind; before: string | null; after: string | null; detail: string | null; seen_at: string | null }[]);
  if (!alerts.length) return [];
  const titles = await latestTitles([...new Set(t.map((x) => x.asin))]);
  const out = new Map<string, AlertView[]>();
  for (const tr of t) for (const a of alerts.filter((x) => x.competitor_asin === tr.competitor_asin)) {
    out.set(tr.asin, [...(out.get(tr.asin) ?? []), view(a)]);
  }
  return [...out.entries()].map(([asin, list]) => ({ asin, title: titles.get(asin) ?? null, alerts: list }));
}
const view = (a: { id: number; competitor_asin: string; day: string; kind: AlertKind; before: string | null; after: string | null; detail: string | null; seen_at: string | null }): AlertView => ({
  id: a.id, competitor: a.competitor_asin, day: String(a.day).slice(0, 10), kind: a.kind, label: ALERT_LABEL[a.kind] ?? a.kind, before: a.before, after: a.after, detail: a.detail,
  opportunity: OPPORTUNITY.includes(a.kind), seen: !!a.seen_at,
});

async function latestTitles(asins: string[]): Promise<Map<string, string>> {
  if (!asins.length) return new Map();
  const r = await db().from("competitor_snapshots").select("asin, day, snap").in("asin", asins).order("day", { ascending: false }).limit(asins.length * 3);
  const out = new Map<string, string>();
  for (const x of ((r.error ? [] : r.data) as { asin: string; snap: Snapshot }[])) if (x.snap?.title && !out.has(x.asin)) out.set(x.asin, x.snap.title);
  return out;
}

export interface CompetitorRowView {
  asin: string; mine: boolean; source: "manual" | "suggested" | null; addedAt: string | null;
  snap: Snapshot | null; spark: { day: string; price: number }[];
}
export interface CompetitorsView {
  asin: string; max: number; settings: AlertSettings;
  rows: CompetitorRowView[];
  candidates: { asin: string; sources: CandidateSource[]; evidence: string[]; suggestedAt: string }[];
  alerts: AlertView[];
  run: { day: string; done: number; pending: number; finishedAt: string | null; summaryCalls: number; fallbackCalls: number; fallbackAsins: string[]; catalogCalls: number; keepaTokens: number; errors: string[] } | null;
  keepaTokensByDay: { day: string; tokens: number }[];
  keepaAvailable: boolean;
}

/** The Competitors tab: you and the tracked competitors side by side, suggestions to approve, the alerts, the last run. */
export async function competitorsView(asin: string, now = new Date()): Promise<CompetitorsView> {
  const d = db();
  const today = ukDate(now);
  const [t, cands, settings, runs] = await Promise.all([
    tracked(asin),
    d.from("competitor_candidates").select("*").eq("asin", asin).eq("status", "suggested").order("score", { ascending: false }),
    competitorSettings(),
    d.from("competitor_runs").select("*").order("day", { ascending: false }).limit(14),
  ]);
  const asins = [asin, ...t.map((x) => x.competitor_asin)];
  const [snaps, kh, al] = await Promise.all([
    d.from("competitor_snapshots").select("asin, day, snap").in("asin", asins).gte("day", daysBack(today, SPARK_DAYS)).order("day", { ascending: false }),
    d.from("competitor_keepa_history").select("asin, points").in("asin", asins),
    t.length ? d.from("competitor_alerts").select("*").in("competitor_asin", t.map((x) => x.competitor_asin)).gte("day", daysBack(today, 30)).order("day", { ascending: false }) : Promise.resolve({ data: [], error: null }),
  ]);
  const snapRows = ((snaps.error ? [] : snaps.data) as { asin: string; day: string; snap: Snapshot }[]).map((x) => ({ ...x, day: String(x.day).slice(0, 10) }));
  const keepaPts = new Map(((kh.error ? [] : kh.data) as { asin: string; points: [number, number][] }[]).map((x) => [x.asin, x.points]));
  const row = (a: string, tr: TrackedRow | null): CompetitorRowView => {
    const mine = snapRows.filter((s) => s.asin === a);
    return {
      asin: a, mine: !tr, source: tr?.source ?? null, addedAt: tr?.added_at ?? null, snap: mine[0]?.snap ?? null,
      spark: priceSeries(mine.map((s) => ({ day: s.day, price: s.snap?.price ?? null })), keepaPts.get(a) ?? null, today),
    };
  };
  const runRows = ((runs.error ? [] : runs.data) as RunRow[]);
  const r = runRows[0] ?? null;
  return {
    asin, max: MAX_TRACKED, settings,
    rows: [row(asin, null), ...t.sort((x, y) => x.added_at.localeCompare(y.added_at)).map((x) => row(x.competitor_asin, x))],
    candidates: ((cands.error ? [] : cands.data) as CandidateRow[]).map((c) => ({ asin: c.competitor_asin, sources: c.sources, evidence: c.evidence, suggestedAt: c.suggested_at })),
    alerts: ((al.error ? [] : al.data) as Parameters<typeof view>[0][]).map(view),
    run: r ? { day: String(r.day).slice(0, 10), done: r.done, pending: r.pending.length, finishedAt: r.finished_at, summaryCalls: r.summary_calls, fallbackCalls: r.fallback_calls, fallbackAsins: r.fallback_asins ?? [], catalogCalls: r.catalog_calls, keepaTokens: r.keepa_tokens, errors: r.errors ?? [] } : null,
    keepaTokensByDay: runRows.map((x) => ({ day: String(x.day).slice(0, 10), tokens: x.keepa_tokens })),
    keepaAvailable: getKeepa().available,
  };
}

export async function markAlertsSeen(asin: string, now = new Date()) {
  const t = await tracked(asin);
  if (t.length) must(await db().from("competitor_alerts").update({ seen_at: iso(now) }).in("competitor_asin", t.map((x) => x.competitor_asin)).is("seen_at", null), "seen");
  return competitorsView(asin, now);
}

/** Tracked competitors per product, for All products' Competitors column. */
export async function competitorCounts(): Promise<Map<string, number>> {
  const t = await selectAll<TrackedRow>("competitor_tracked", "asin, competitor_asin", ["asin", "competitor_asin"]).catch(() => [] as TrackedRow[]);
  const out = new Map<string, number>();
  for (const x of t) out.set(x.asin, (out.get(x.asin) ?? 0) + 1);
  return out;
}

/** Today: one line per product with unseen competitor changes in the last 2 days. */
export async function competitorFacts(now = new Date()): Promise<{ asin: string; title: string | null; count: number; summary: string; opportunity: boolean }[]> {
  const groups = await alertsByProduct(daysBack(ukDate(now), 1));
  return groups.map((g) => {
    const open = g.alerts.filter((a) => !a.seen);
    const kinds = [...new Set(open.map((a) => a.label.toLowerCase()))];
    return { asin: g.asin, title: g.title, count: open.length, summary: kinds.slice(0, 3).join(", ") + (kinds.length > 3 ? "…" : ""), opportunity: open.some((a) => a.opportunity) };
  }).filter((g) => g.count > 0);
}
