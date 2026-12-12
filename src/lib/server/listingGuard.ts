import "server-only";
/**
 * Listing guard (Step 6.6). Once a day from 07:30 UK (and on Check now), each of your ASINs is read
 * from SP-API, read-only: your listing for its SKU (getListingsItem: status, issues, price, last
 * updated) and the catalog (getCatalogItem: title, brand, main image, bullets, category). A snapshot
 * is stored and compared with the last; alerts go through Notifications kind "listing" (at most one
 * email per product and alert type every 6 hours; the app lists all).
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import { evaluateGuard, parseGuard, suppressedOf, type GuardAlert, type GuardOpen, type GuardSnapshot, type Issue, type RawCatalog, type RawListing } from "../listingWatch/guard";
import { ALERT_TITLE, type GuardKind } from "../listingWatch/kinds";
import { getSpApi, isSpTokenRejected, SpApiError, type SpApiClient } from "../spapi/client";
import { db, must } from "./db";
import { appUrl, escapeHtml } from "./email";
import { activeAsins, titles, watchSettings } from "./listingWatch";
import { notify, notifySystem } from "./notify";
import { skuAsins } from "./profit";

export const GUARD_AT = 7 * 60 + 30;
/** ASINs read a tick (two calls each). */
export const GUARD_BATCH = 8;
export const KEEP_DAYS = 180;
const EMAIL_EVERY_HOURS = 6;
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString();
const plusMin = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

interface State { last_run_on: string | null; run_started_at: string | null; pending: string[] | null; next_attempt_at: string | null; last_finished_at: string | null; last_error: string | null }
async function state(): Promise<State | null> {
  const r = await db().from("listing_guard_state").select("last_run_on, run_started_at, pending, next_attempt_at, last_finished_at, last_error").eq("id", 1).maybeSingle();
  if (r.error) return null;
  return (r.data as State | null) ?? { last_run_on: null, run_started_at: null, pending: [], next_attempt_at: null, last_finished_at: null, last_error: null };
}
const patchState = async (p: Partial<State>) => { must(await db().from("listing_guard_state").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "listing guard state"); };

/** ASIN → your SKU: the FBA inventory's (most stock first), else the stock items' or the ads'. */
export async function skusByAsin(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const inv = await db().from("amazon_inventory").select("sku, asin, fulfillable");
  for (const r of ((inv.error ? [] : inv.data ?? []) as { sku: string; asin: string; fulfillable: number | null }[]).sort((a, b) => (Number(b.fulfillable) || 0) - (Number(a.fulfillable) || 0))) if (!out.has(r.asin)) out.set(r.asin, r.sku);
  for (const [sku, asin] of await skuAsins()) if (!out.has(asin)) out.set(asin, sku);
  return out;
}

/** Every ASIN of yours: the watched ones and any with a SKU of yours. */
export async function guardAsins(now = new Date()): Promise<string[]> {
  const [active, skus] = await Promise.all([activeAsins(now), skusByAsin()]);
  return [...new Set([...active, ...skus.keys()])].filter((a) => /^[A-Z0-9]{10}$/.test(a)).sort();
}

type Row = { asin: string; sku: string | null; checked_at: string; status: string[] | null; issues: Issue[]; price: number | null; listing_updated_at: string | null; title: string | null; brand: string | null; main_image: string | null; bullets: string[]; category: string | null; error: string | null };
const toSnap = (r: Row): GuardSnapshot => ({
  asin: r.asin, sku: r.sku, checkedAt: r.checked_at, status: r.status, issues: r.issues ?? [], price: r.price == null ? null : Number(r.price),
  listingUpdatedAt: r.listing_updated_at, title: r.title, brand: r.brand, mainImage: r.main_image, bullets: r.bullets ?? [], category: r.category,
});

function guardEmail(asin: string, title: string | null, a: GuardAlert) {
  const url = `${appUrl()}/ads/dashboard?asin=${asin}`;
  const name = title ? `${title.slice(0, 50)}${title.length > 50 ? "…" : ""} (${asin})` : asin;
  const html = [`<p>${escapeHtml(a.detail.split("\n")[0])}</p>`];
  if (a.before != null || a.after != null) html.push(`<table cellpadding="4" style="border-collapse:collapse"><tr><th align="left">Before</th><td>${escapeHtml(a.before ?? "—")}</td></tr><tr><th align="left">After</th><td>${escapeHtml(a.after ?? "—")}</td></tr></table>`);
  else if (a.detail.includes("\n")) html.push(`<p>${escapeHtml(a.detail.split("\n").slice(1).join(" "))}</p>`);
  html.push(`<p><a href="${escapeHtml(url)}">Listing guard in Wholesale Scout</a></p>`);
  const lead = a.notByMe ? "Changed, not by you: " : "";
  return { subject: `${lead}${ALERT_TITLE[a.kind]}: ${name}`, text: `${a.detail}\n\n${url}`, html: html.join("") };
}

/** Read one ASIN (listing + catalog), store it, raise and close alerts. */
export async function guardOne(sp: SpApiClient, asin: string, sku: string | null, now: Date): Promise<GuardAlert[]> {
  const [listing, catalog] = await Promise.all([sku ? sp.listingsItem(sku) : Promise.resolve(null), sp.catalogItem(asin)]);
  const snap = parseGuard({ asin, sku, checkedAt: iso(now), listing: listing as RawListing | null, catalog: catalog as RawCatalog | null, marketplaceId: sp.config.marketplaceId });
  return recordGuard(snap, now);
}

export async function recordGuard(snap: GuardSnapshot, now: Date): Promise<GuardAlert[]> {
  const d = db();
  const asin = snap.asin;
  const [prevRes, openRes, settings, names] = await Promise.all([
    d.from("listing_guard_snapshots").select("*").eq("asin", asin).is("error", null).order("checked_at", { ascending: false }).limit(1),
    d.from("listing_alerts").select("id, kind, alert_key").eq("asin", asin).is("resolved_at", null).like("kind", "listing_%"),
    watchSettings([asin]), titles([asin]),
  ]);
  const prev = ((prevRes.error ? [] : prevRes.data ?? []) as Row[])[0];
  const open = ((openRes.error ? [] : openRes.data ?? []) as { id: string; kind: GuardKind; alert_key: string | null }[]).map((a): GuardOpen => ({ id: a.id, kind: a.kind, key: a.alert_key }));
  const ev = evaluateGuard({ type: settings.get(asin)!.type, current: snap, previous: prev ? toSnap(prev) : null, open });
  must(await d.from("listing_guard_snapshots").insert({
    asin, sku: snap.sku, checked_at: iso(now), status: snap.status, issues: snap.issues, price: snap.price, listing_updated_at: snap.listingUpdatedAt,
    title: snap.title, brand: snap.brand, main_image: snap.mainImage, bullets: snap.bullets, category: snap.category,
  }), "guard snapshot");
  if (ev.resolve.length) must(await d.from("listing_alerts").update({ resolved_at: iso(now) }).in("id", ev.resolve), "alerts");
  const title = snap.title ?? names.get(asin) ?? null;
  for (const a of ev.alerts) {
    const r = await notify("listing", guardEmail(asin, title, a), { dedupeKey: `guard:${asin}:${a.kind}`, dedupeHours: EMAIL_EVERY_HOURS, now });
    must(await d.from("listing_alerts").insert({
      asin, kind: a.kind, detail: a.detail, created_at: iso(now), before_value: a.before, after_value: a.after, not_by_me: a.notByMe, alert_key: a.key ?? null,
      emailed: r.state === "sent" || r.state === "queued",
    }), "alert");
  }
  return ev.alerts;
}

export type GuardTick =
  | { state: "not configured" | "idle" | "waiting"; reason?: string }
  | { state: "checked"; asins: number; alerts: number; failed: number; left: number }
  | { state: "error" | "needs reconnect"; error: string };

/** The watchdog's tick: from 07:30 UK, once a day, a few ASINs a minute. */
export async function advanceListingGuard(opts: { now?: Date; sp?: SpApiClient | null; force?: boolean } = {}): Promise<GuardTick> {
  const now = opts.now ?? new Date();
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp) return { state: "not configured", reason: "SP-API isn't set up" };
  if (!sp.config.sellerId) return { state: "not configured", reason: "SPAPI_SELLER_ID isn't set" };
  const s = await state();
  if (!s) return { state: "not configured", reason: "the listing guard migration isn't applied" };
  const today = ukDate(now);
  let pending = s.pending ?? [];
  if (!pending.length) {
    const due = opts.force || (ukMinutes(now) >= GUARD_AT && s.last_run_on !== today);
    if (!due) return { state: "idle" };
    pending = await guardAsins(now);
    await patchState({ last_run_on: today, run_started_at: iso(now), pending, next_attempt_at: null, last_error: null, ...(pending.length ? {} : { last_finished_at: iso(now) }) });
    await db().from("listing_guard_snapshots").delete().lt("checked_at", iso(new Date(now.getTime() - KEEP_DAYS * DAY)));
    if (!pending.length) return { state: "idle" };
  } else if (s.next_attempt_at && Date.parse(s.next_attempt_at) > now.getTime()) return { state: "waiting" };

  const batch = pending.slice(0, GUARD_BATCH);
  const skus = await skusByAsin();
  let alerts = 0, failed = 0, done = 0;
  const errors: string[] = [];
  for (const asin of batch) {
    try {
      alerts += (await guardOne(sp, asin, skus.get(asin) ?? null, now)).length;
      done++;
    } catch (e) {
      const msg = (e as Error).message.slice(0, 200);
      if (isSpTokenRejected(e)) {
        await patchState({ pending: pending.slice(done), last_error: `Amazon rejected the SP-API token: ${msg}`, next_attempt_at: iso(plusMin(now, 60)) });
        await notifySystem("sp-token", "Amazon Seller Central connection rejected", `Amazon rejected the SP-API token while reading listings for the Listing guard (${msg}). Listing checks stop until it's authorised again.`, "/ads/listings");
        return { state: "needs reconnect", error: msg };
      }
      if (e instanceof SpApiError && e.status === 429) {
        // Still throttled after the client's retries: carry on with this ASIN in a few minutes.
        await patchState({ pending: pending.slice(done), last_error: "Amazon is throttling listing reads (429): trying again shortly", next_attempt_at: iso(plusMin(now, 3)) });
        return { state: "error", error: msg };
      }
      failed++; done++;
      errors.push(`${asin}: ${msg}`);
      must(await db().from("listing_guard_snapshots").insert({ asin, sku: skus.get(asin) ?? null, checked_at: iso(now), error: msg }), "guard snapshot");
    }
  }
  const rest = pending.slice(done);
  await patchState({ pending: rest, next_attempt_at: null, last_error: errors.length ? errors.join("; ").slice(0, 300) : null, ...(rest.length ? {} : { last_finished_at: iso(now) }) });
  return { state: "checked", asins: done - failed, alerts, failed, left: rest.length };
}

/** Check now for one product. */
export async function guardNow(asin: string, opts: { now?: Date; sp?: SpApiClient | null } = {}): Promise<{ ok: boolean; alerts: number; error?: string }> {
  const now = opts.now ?? new Date();
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp?.config.sellerId) return { ok: false, alerts: 0, error: !sp ? "SP-API isn't set up" : "SPAPI_SELLER_ID isn't set" };
  try {
    const sku = (await skusByAsin()).get(asin) ?? null;
    return { ok: true, alerts: (await guardOne(sp, asin, sku, now)).length };
  } catch (e) {
    return { ok: false, alerts: 0, error: (e as Error).message.slice(0, 300) };
  }
}

export interface GuardChange { id: string; kind: GuardKind; detail: string; before: string | null; after: string | null; notByMe: boolean | null; createdAt: string; resolvedAt: string | null; dismissedAt: string | null; emailed: boolean }
export interface ListingGuard {
  asin: string; sku: string | null; latest: GuardSnapshot | null; lastError: string | null; suppressed: string | null;
  changes: GuardChange[]; run: { lastFinishedAt: string | null; lastError: string | null; reason?: string };
}

export async function listingGuard(asin: string): Promise<ListingGuard> {
  const d = db();
  const [snaps, alerts, s, skus] = await Promise.all([
    d.from("listing_guard_snapshots").select("*").eq("asin", asin).order("checked_at", { ascending: false }).limit(5),
    d.from("listing_alerts").select("*").eq("asin", asin).like("kind", "listing_%").order("created_at", { ascending: false }).limit(60),
    state(), skusByAsin(),
  ]);
  const rows = (snaps.error ? [] : snaps.data ?? []) as Row[];
  const ok = rows.find((r) => !r.error);
  const latest = ok ? toSnap(ok) : null;
  const sp = getSpApi();
  return {
    asin, sku: skus.get(asin) ?? null, latest, lastError: rows[0]?.error ?? null, suppressed: latest ? suppressedOf(latest) : null,
    changes: ((alerts.error ? [] : alerts.data ?? []) as { id: string; kind: GuardKind; detail: string; before_value: string | null; after_value: string | null; not_by_me: boolean | null; created_at: string; resolved_at: string | null; dismissed_at: string | null; emailed: boolean }[])
      .map((a) => ({ id: a.id, kind: a.kind, detail: a.detail, before: a.before_value, after: a.after_value, notByMe: a.not_by_me, createdAt: a.created_at, resolvedAt: a.resolved_at, dismissedAt: a.dismissed_at, emailed: !!a.emailed })),
    run: { lastFinishedAt: s?.last_finished_at ?? null, lastError: s?.last_error ?? null, reason: !sp ? "SP-API isn't set up" : !sp.config.sellerId ? "SPAPI_SELLER_ID isn't set" : !s ? "the migration isn't applied" : undefined },
  };
}
