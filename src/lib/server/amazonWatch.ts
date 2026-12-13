import "server-only";
/**
 * Amazon changes watch (Step 7.6). Once a day from 06:00 UK (and on Check now): the SP-API deprecation schedule,
 * the SP-API release notes, the Ads API release notes (RSS) and the Product Type Definitions of every product type
 * you sell are fetched (public pages, plus read-only getDefinitionsProductType), compared with the last snapshot,
 * and any difference is stored, shown on Today and in Settings → Amazon → Rules we depend on, and emailed
 * (Notifications kind "amazon_changes", on by default). The first fetch of a source only stores the baseline.
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import { AMAZON_RULES, ruleFlags, type AmazonRule } from "../amazonRules";
import { changesEmail, diffLines, hashLines, isEmptyDiff, normaliseMarkdown, ptdLines, PTD_PREFIX, rssLines, sourceLabel, sourceUrl, WATCH_SOURCES, type LineDiff, type WatchChange } from "../amazonWatch";
import { getSpApi, type SpApiClient } from "../spapi/client";
import { db, must } from "./db";
import { appUrl } from "./email";
import { notify } from "./notify";

export const WATCH_AT = 6 * 60;
const FETCH_TIMEOUT_MS = 30_000;
const iso = (d: Date) => d.toISOString();

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
interface State { last_run_on: string | null; last_finished_at: string | null; last_error: string | null }
async function state(): Promise<State | null> {
  const r = await db().from("amazon_watch_state").select("last_run_on, last_finished_at, last_error").eq("id", 1).maybeSingle();
  if (r.error) return null;
  return (r.data as State | null) ?? { last_run_on: null, last_finished_at: null, last_error: null };
}
const patchState = async (p: Partial<State>) => { must(await db().from("amazon_watch_state").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "amazon watch state"); };

/** The product types of your listings (the listing optimiser's content). */
async function productTypes(): Promise<string[]> {
  const r = await db().from("listing_content").select("product_type");
  return [...new Set(((r.error ? [] : r.data ?? []) as { product_type: string | null }[]).map((x) => x.product_type).filter((x): x is string => !!x && /^[A-Z0-9_]+$/.test(x)))].sort();
}

async function fetchText(f: Fetch, url: string): Promise<string> {
  const res = await f(url, { headers: { "user-agent": "rules-watch/1.0", accept: "text/markdown, application/rss+xml, text/xml;q=0.9, */*;q=0.5" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.text();
}

/** Every source's lines today; a source that fails is reported and left as it was. */
async function readSources(f: Fetch, sp: SpApiClient | null): Promise<{ lines: Map<string, string[]>; errors: string[] }> {
  const lines = new Map<string, string[]>(), errors: string[] = [];
  for (const s of WATCH_SOURCES) {
    try {
      const body = await fetchText(f, s.url);
      lines.set(s.id, s.kind === "rss" ? rssLines(body) : normaliseMarkdown(body));
    } catch (e) { errors.push(`${s.label}: ${(e as Error).message.slice(0, 160)}`); }
  }
  if (sp) {
    for (const pt of await productTypes()) {
      try { lines.set(`${PTD_PREFIX}${pt}`, ptdLines((await sp.productTypeSchema(pt)).schema)); } catch (e) { errors.push(`Product Type Definitions ${pt}: ${(e as Error).message.slice(0, 160)}`); }
    }
  }
  for (const [id, l] of lines) if (!l.length) { lines.delete(id); errors.push(`${sourceLabel(id)}: nothing read`); }
  return { lines, errors };
}

export type WatchTick = { state: "not configured" | "idle"; reason?: string } | { state: "checked"; sources: number; changes: number; baselines: number; errors: string[]; email: string | null };

/** The watchdog's tick: once a day from 06:00 UK. `fetchImpl` and `sp` for tests. */
export async function advanceAmazonWatch(opts: { now?: Date; force?: boolean; fetchImpl?: Fetch; sp?: SpApiClient | null } = {}): Promise<WatchTick> {
  const now = opts.now ?? new Date();
  const s = await state();
  if (!s) return { state: "not configured", reason: "the Amazon compliance migration isn't applied" };
  const today = ukDate(now);
  if (!opts.force && !(ukMinutes(now) >= WATCH_AT && s.last_run_on !== today)) return { state: "idle" };
  // Claimed first: a slow source can't start a second run on the next tick.
  await patchState({ last_run_on: today });
  const { lines, errors } = await readSources(opts.fetchImpl ?? fetch, opts.sp === undefined ? getSpApi() : opts.sp);
  const before = new Map(((await db().from("amazon_watch_snapshots").select("source, lines, hash")).data ?? []).map((r) => [String(r.source), r as { lines: string[]; hash: string }]));
  const changes: WatchChange[] = [];
  let baselines = 0;
  for (const [source, l] of lines) {
    const hash = hashLines(l), old = before.get(source);
    if (old && old.hash !== hash) {
      const diff = diffLines(old.lines ?? [], l);
      if (!isEmptyDiff(diff)) {
        changes.push({ source, diff });
        must(await db().from("amazon_watch_changes").insert({ source, detected_at: iso(now), diff }), "amazon change");
      }
    }
    if (!old) baselines++;
    must(await db().from("amazon_watch_snapshots").upsert({ source, lines: l, hash, fetched_at: old?.hash === hash ? undefined : iso(now), checked_at: iso(now) }, { onConflict: "source" }), "amazon snapshot");
  }
  let email: string | null = null;
  if (changes.length) {
    const r = await notify("amazon_changes", changesEmail(changes, dueRecheck(now), appUrl()), { dedupeKey: `amazon-changes:${today}:${changes.map((c) => c.source).join(",")}`, now });
    email = r.state;
  }
  await patchState({ last_finished_at: iso(now), last_error: errors.length ? errors.join("; ").slice(0, 500) : null });
  return { state: "checked", sources: lines.size, changes: changes.length, baselines, errors, email };
}

/** Register rows over 90 days old or never checked. */
export const dueRecheck = (now: Date) => AMAZON_RULES.filter((r) => ruleFlags(r, now).includes("re-check")).map((r) => ({ id: r.id, rule: r.rule }));

export interface WatchChangeRow { id: string; source: string; label: string; url: string | null; detectedAt: string; diff: LineDiff; seenAt: string | null }
export interface AmazonRulesView {
  rules: (AmazonRule & { flags: ("re-check" | "add source")[] })[];
  watch: {
    configured: boolean; lastRunOn: string | null; lastFinishedAt: string | null; lastError: string | null;
    sources: { id: string; label: string; url: string | null; fetchedAt: string | null; checkedAt: string | null; lines: number }[];
    changes: WatchChangeRow[];
  };
}

const toChange = (r: { id: string; source: string; detected_at: string; diff: LineDiff; seen_at: string | null }): WatchChangeRow => ({
  id: r.id, source: r.source, label: sourceLabel(r.source), url: sourceUrl(r.source), detectedAt: r.detected_at, diff: r.diff, seenAt: r.seen_at,
});

export async function amazonRulesView(now = new Date()): Promise<AmazonRulesView> {
  const s = await state();
  const snaps = await db().from("amazon_watch_snapshots").select("source, lines, fetched_at, checked_at");
  const ch = await db().from("amazon_watch_changes").select("id, source, detected_at, diff, seen_at").order("detected_at", { ascending: false }).limit(30);
  const snapRows = (snaps.error ? [] : snaps.data ?? []) as { source: string; lines: string[] | null; fetched_at: string | null; checked_at: string | null }[];
  return {
    rules: AMAZON_RULES.map((r) => ({ ...r, flags: ruleFlags(r, now) })),
    watch: {
      configured: !!s, lastRunOn: s?.last_run_on ?? null, lastFinishedAt: s?.last_finished_at ?? null, lastError: s?.last_error ?? null,
      sources: snapRows.map((r) => ({ id: r.source, label: sourceLabel(r.source), url: sourceUrl(r.source), fetchedAt: r.fetched_at, checkedAt: r.checked_at, lines: (r.lines ?? []).length })).sort((a, b) => a.label.localeCompare(b.label)),
      changes: ((ch.error ? [] : ch.data ?? []) as Parameters<typeof toChange>[0][]).map(toChange),
    },
  };
}

/** Mark changes as read (all unseen ones when no ids are given): they leave Today. */
export async function markChangesSeen(ids: string[] | null, now = new Date()): Promise<number> {
  let q = db().from("amazon_watch_changes").update({ seen_at: iso(now) }).is("seen_at", null);
  if (ids?.length) q = q.in("id", ids);
  const r = must(await q.select("id"), "mark seen") as { id: string }[];
  return r.length;
}

/** Today: unseen changes and rows due a re-check. */
export async function amazonWatchFacts(now = new Date()): Promise<{ changes: { id: string; source: string; label: string; detectedAt: string; added: number; removed: number }[]; recheck: { id: string; rule: string }[] }> {
  const r = await db().from("amazon_watch_changes").select("id, source, detected_at, diff, seen_at").is("seen_at", null).order("detected_at", { ascending: false }).limit(20);
  const rows = (r.error ? [] : r.data ?? []) as Parameters<typeof toChange>[0][];
  return {
    changes: rows.map((x) => ({ id: x.id, source: x.source, label: sourceLabel(x.source), detectedAt: x.detected_at, added: x.diff?.added?.length ?? 0, removed: x.diff?.removed?.length ?? 0 })),
    recheck: dueRecheck(now),
  };
}
