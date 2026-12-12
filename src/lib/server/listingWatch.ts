import "server-only";
/**
 * Hijacker and Buy Box alerts (Step 6.5). Every hour the watchdog reads each active ASIN's New
 * offers (SP-API getItemOffersBatch, 20 ASINs a request, one request a minute; read-only), stores a
 * snapshot, keeps the list of sellers on each listing, and raises alerts through Notifications
 * (kind "hijacker": at most one email per product and alert type every 6 hours; the app lists all).
 * Active: FBA stock now, or ad impressions or spend in the last 30 days.
 */
import { ALERT_TITLE, buyBoxShare, DEFAULT_UNDERCUT_PCT, evaluate, OPEN_KINDS, parseOffers, storefront, type AlertKind, type NewAlert, type Offer, type OpenAlert, type ProductType, type RawPayload, type Snapshot } from "../listingWatch/watch";
import { getSpApi, isSpTokenRejected, SpApiError, type SpApiClient } from "../spapi/client";
import { db, must, selectAll } from "./db";
import { appUrl, escapeHtml } from "./email";
import { notify, notifySystem } from "./notify";

export const RUN_EVERY_MIN = 60;
export const BATCH = 20;
export const EMAIL_EVERY_HOURS = 6;
export const KEEP_DAYS = 90;
export const BRAND_REGISTRY_URL = "https://brandregistry.amazon.co.uk";
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString();
const plusMin = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

interface State { run_started_at: string | null; pending: string[] | null; next_attempt_at: string | null; last_finished_at: string | null; last_error: string | null }

async function state(): Promise<State | null> {
  const r = await db().from("listing_watch_state").select("run_started_at, pending, next_attempt_at, last_finished_at, last_error").eq("id", 1).maybeSingle();
  if (r.error) return null; // before the migration
  return (r.data as State | null) ?? { run_started_at: null, pending: [], next_attempt_at: null, last_finished_at: null, last_error: null };
}
const patchState = async (p: Partial<State>) => {
  must(await db().from("listing_watch_state").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "listing watch state");
};

/** ASINs with FBA stock, or ad impressions or spend in the last 30 days. */
export async function activeAsins(now = new Date()): Promise<string[]> {
  const since = new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 10);
  const [inv, days, camps] = await Promise.all([
    selectAll<{ sku: string; asin: string; total: number | null; fulfillable: number | null; inbound: number | null }>("amazon_inventory", "sku, asin, total, fulfillable, inbound", ["sku"]),
    selectAll<{ campaign: string; date: string; impressions: number | null; cost: number | null }>("ads_campaign_daily", "campaign, date, impressions, cost", ["campaign", "date"], (q) => q.gte("date", since)),
    selectAll<{ id: string; asin: string | null }>("ads_campaigns", "id, asin", ["id"]),
  ]);
  const out = new Set<string>();
  for (const r of inv) if ((r.total ?? 0) > 0 || (r.fulfillable ?? 0) > 0 || (r.inbound ?? 0) > 0) out.add(r.asin);
  const asinOf = new Map(camps.map((c) => [c.id, c.asin]));
  for (const d of days) {
    const a = asinOf.get(d.campaign);
    if (a && ((d.impressions ?? 0) > 0 || Number(d.cost ?? 0) > 0)) out.add(a);
  }
  return [...out].filter((a) => /^[A-Z0-9]{10}$/.test(a)).sort();
}

export interface WatchSettings { asin: string; type: ProductType; typeSource: "set" | "launch plan" | "Brand Registry" | "default"; undercutPct: number; undercutSet: boolean }

/** Own brand or wholesale, per ASIN: as set, else own brand with a launch plan or Brand Analytics (Brand Registry) data, else wholesale. */
export async function watchSettings(asins: string[]): Promise<Map<string, WatchSettings>> {
  const d = db();
  const [set, plans, sqp] = await Promise.all([
    d.from("listing_watch_products").select("asin, product_type, undercut_pct").in("asin", asins),
    d.from("ads_launch_plans").select("asin").in("asin", asins),
    d.from("kw_reports").select("asin, rows").eq("kind", "sqp").eq("status", "DONE").in("asin", asins),
  ]);
  const rows = new Map(((set.error ? [] : set.data) as { asin: string; product_type: ProductType | null; undercut_pct: number | null }[]).map((r) => [r.asin, r]));
  const planned = new Set(((plans.error ? [] : plans.data) as { asin: string }[]).map((r) => r.asin));
  const branded = new Set(((sqp.error ? [] : sqp.data) as { asin: string; rows: number | null }[]).filter((r) => (r.rows ?? 0) > 0).map((r) => r.asin));
  return new Map(asins.map((asin) => {
    const r = rows.get(asin);
    const typeSource: WatchSettings["typeSource"] = r?.product_type ? "set" : planned.has(asin) ? "launch plan" : branded.has(asin) ? "Brand Registry" : "default";
    const type: ProductType = r?.product_type ?? (typeSource === "default" ? "wholesale" : "own_brand");
    const pct = r?.undercut_pct != null ? Number(r.undercut_pct) : null;
    return [asin, { asin, type, typeSource, undercutPct: pct ?? DEFAULT_UNDERCUT_PCT, undercutSet: pct != null }];
  }));
}

export async function saveWatchSettings(asin: string, x: { type?: unknown; undercutPct?: unknown }) {
  if (!/^[A-Z0-9]{10}$/.test(asin)) throw new Error("An ASIN is 10 letters and digits");
  const row: Record<string, unknown> = { asin, updated_at: iso(new Date()) };
  if (x.type !== undefined) {
    if (x.type !== null && x.type !== "own_brand" && x.type !== "wholesale") throw new Error("Product type: own brand or wholesale");
    row.product_type = x.type;
  }
  if (x.undercutPct !== undefined) {
    const v = x.undercutPct === null || x.undercutPct === "" ? null : Number(x.undercutPct);
    if (v != null && !(v > 0 && v < 100)) throw new Error("Undercut alert: between 0 and 100%");
    row.undercut_pct = v;
  }
  must(await db().from("listing_watch_products").upsert(row, { onConflict: "asin" }), "listing watch settings");
}

const titles = async (asins: string[]) => {
  const r = await db().from("ads_products").select("asin, title").in("asin", asins);
  return new Map(((r.error ? [] : r.data) as { asin: string; title: string | null }[]).map((p) => [p.asin, p.title]));
};
const nameOf = (asin: string, title: string | null | undefined) => (title ? `${title.slice(0, 50)}${title.length > 50 ? "…" : ""} (${asin})` : asin);

type SnapRow = { asin: string; checked_at: string; offers: Offer[]; offer_count: number; buy_box_seller_id: string | null; buy_box_price: number | null; no_buy_box: boolean; my_price: number | null; lowest_other_price: number | null };
const toSnap = (r: SnapRow): Snapshot => ({
  asin: r.asin, checkedAt: r.checked_at, offers: r.offers ?? [], offerCount: r.offer_count, buyBoxSellerId: r.buy_box_seller_id,
  buyBoxPrice: r.buy_box_price == null ? null : Number(r.buy_box_price), noBuyBox: r.no_buy_box,
  myPrice: r.my_price == null ? null : Number(r.my_price), lowestOtherPrice: r.lowest_other_price == null ? null : Number(r.lowest_other_price),
});

/** The emails' checklist for a possible hijacker on your own brand. Nothing is sent to the seller. */
export const HIJACK_CHECKLIST = [
  "Test-buy one unit from that seller to see what they ship.",
  `Report it in Brand Registry: Report a violation (${BRAND_REGISTRY_URL}).`,
  "Keep the evidence: screenshots of the offer and storefront, the order, photos of what arrives.",
];

function alertEmail(asin: string, title: string | null, a: NewAlert) {
  const url = `${appUrl()}/ads/dashboard?asin=${asin}`;
  const lines = [a.detail];
  if (a.kind === "hijacker" && a.sellerId) lines.push("", "What to do:", ...HIJACK_CHECKLIST.map((c) => `- ${c}`), "", "The app doesn't contact sellers.");
  const html = [`<p>${escapeHtml(a.detail)}</p>`];
  if (a.sellerId && ["hijacker", "buybox_lost", "undercut"].includes(a.kind)) html.push(`<p><a href="${escapeHtml(storefront(a.sellerId))}">Seller's storefront</a></p>`);
  if (a.kind === "hijacker") html.push(`<p><b>What to do:</b></p><ul>${HIJACK_CHECKLIST.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul><p>The app doesn't contact sellers.</p>`);
  html.push(`<p><a href="${escapeHtml(url)}">Listing watch in Wholesale Scout</a></p>`);
  return { subject: `${ALERT_TITLE[a.kind]}: ${nameOf(asin, title)}`, text: `${lines.join("\n")}\n\n${url}`, html: html.join("") };
}

/** Store one check of one ASIN and act on it: sellers, alerts, emails. */
export async function recordCheck(asin: string, snap: Snapshot, s: WatchSettings, title: string | null, now: Date): Promise<NewAlert[]> {
  const d = db();
  const [prevRes, sellersRes, openRes] = await Promise.all([
    d.from("listing_offer_snapshots").select("*").eq("asin", asin).order("checked_at", { ascending: false }).limit(1),
    d.from("listing_sellers").select("seller_id, first_seen").eq("asin", asin).eq("present", true),
    d.from("listing_alerts").select("id, kind, seller_id").eq("asin", asin).is("resolved_at", null),
  ]);
  const previous = ((must(prevRes, "snapshots") as SnapRow[])[0]) ? toSnap((prevRes.data as SnapRow[])[0]) : null;
  const present = must(sellersRes, "sellers") as { seller_id: string; first_seen: string }[];
  const open = (must(openRes, "alerts") as { id: string; kind: AlertKind; seller_id: string | null }[]).map((a): OpenAlert => ({ id: a.id, kind: a.kind, sellerId: a.seller_id }));
  const ev = evaluate({ type: s.type, undercutPct: s.undercutPct, current: snap, previous, present: present.map((p) => p.seller_id), open });

  must(await d.from("listing_offer_snapshots").insert({
    asin, checked_at: iso(now), offer_count: snap.offerCount, offers: snap.offers, buy_box_seller_id: snap.buyBoxSellerId, buy_box_price: snap.buyBoxPrice,
    no_buy_box: snap.noBuyBox, my_price: snap.myPrice, lowest_other_price: snap.lowestOtherPrice,
  }), "snapshot");
  for (const o of ev.joined) must(await d.from("listing_sellers").insert({ asin, seller_id: o.sellerId, first_seen: iso(now), last_seen: iso(now), present: true, fba: o.fba, price: o.landed }), "seller");
  for (const o of snap.offers.filter((x) => !x.me && !ev.joined.includes(x))) {
    const p = present.find((x) => x.seller_id === o.sellerId);
    if (p) must(await d.from("listing_sellers").update({ last_seen: iso(now), fba: o.fba, price: o.landed }).eq("asin", asin).eq("seller_id", o.sellerId).eq("first_seen", p.first_seen), "seller");
  }
  for (const id of ev.left) must(await d.from("listing_sellers").update({ present: false, gone_at: iso(now) }).eq("asin", asin).eq("seller_id", id).eq("present", true), "seller");
  if (ev.resolve.length) must(await d.from("listing_alerts").update({ resolved_at: iso(now) }).in("id", ev.resolve), "alerts");

  for (const a of ev.alerts) {
    const r = await notify("hijacker", alertEmail(asin, title, a), { dedupeKey: `listing:${asin}:${a.kind}`, dedupeHours: EMAIL_EVERY_HOURS, now });
    must(await d.from("listing_alerts").insert({
      asin, kind: a.kind, seller_id: a.sellerId, price: a.price, fba: a.fba, detail: a.detail, created_at: iso(now),
      // Follow-ups are closed as they're raised; the conditions stay open until they end.
      resolved_at: OPEN_KINDS.includes(a.kind) ? null : iso(now),
      emailed: r.state === "sent" || r.state === "queued",
    }), "alert");
  }
  return ev.alerts;
}

export type WatchTick =
  | { state: "not configured" | "idle" | "waiting"; reason?: string }
  | { state: "checked"; asins: number; alerts: number; throttled: number; failed: number; left: number }
  | { state: "error" | "needs reconnect"; error: string };

/** The watchdog's tick: from the hour, one batch of 20 ASINs a minute until all are checked. */
export async function advanceListingWatch(opts: { now?: Date; sp?: SpApiClient | null; force?: boolean } = {}): Promise<WatchTick> {
  const now = opts.now ?? new Date();
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp) return { state: "not configured", reason: "SP-API isn't set up" };
  const mine = sp.config.sellerId;
  if (!mine) return { state: "not configured", reason: "SPAPI_SELLER_ID isn't set: without it every seller would look like someone else" };
  const s = await state();
  if (!s) return { state: "not configured", reason: "the listing watch migration isn't applied" };

  let pending = s.pending ?? [];
  let runStarted = s.run_started_at;
  if (!pending.length) {
    const due = opts.force || !s.run_started_at || now.getTime() - Date.parse(s.run_started_at) >= RUN_EVERY_MIN * 60_000;
    if (!due) return { state: "idle" };
    pending = await activeAsins(now);
    runStarted = iso(now);
    await patchState({ run_started_at: iso(now), pending, next_attempt_at: null, last_error: null, ...(pending.length ? {} : { last_finished_at: iso(now) }) });
    // Once a run, drop what's older than 90 days.
    await db().from("listing_offer_snapshots").delete().lt("checked_at", iso(new Date(now.getTime() - KEEP_DAYS * DAY)));
    if (!pending.length) return { state: "idle" };
  } else if (s.next_attempt_at && Date.parse(s.next_attempt_at) > now.getTime()) return { state: "waiting" };

  const batch = pending.slice(0, BATCH);
  let res: Awaited<ReturnType<SpApiClient["itemOffersRaw"]>>;
  try {
    res = await sp.itemOffersRaw(batch);
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    if (isSpTokenRejected(e)) {
      await patchState({ last_error: `Amazon rejected the SP-API token: ${msg}`, next_attempt_at: iso(plusMin(now, 60)) });
      await notifySystem("sp-token", "Amazon Seller Central connection rejected", `Amazon rejected the SP-API token while checking offers for the listing watch (${msg.slice(0, 200)}). Hijacker and Buy Box checks stop until it's authorised again.`, "/ads/dashboard");
      return { state: "needs reconnect", error: msg };
    }
    // Still throttled after the client's backoff: wait a few minutes before the same batch again.
    const throttled = e instanceof SpApiError && e.status === 429;
    await patchState({ last_error: throttled ? "Amazon is throttling offer checks (429): trying again shortly" : msg, next_attempt_at: iso(plusMin(now, throttled ? 3 : 5)) });
    return { state: "error", error: msg };
  }

  const settings = await watchSettings(batch);
  const names = await titles(batch);
  let alerts = 0;
  for (const [asin, payload] of res.payloads) {
    const snap = parseOffers(asin, payload as RawPayload, mine, iso(now));
    alerts += (await recordCheck(asin, snap, settings.get(asin)!, names.get(asin) ?? null, now)).length;
  }
  // Throttled entries go to the back of this run's queue (dropped if the hour runs out); failed ones wait for the next run.
  const stillInHour = !!runStarted && now.getTime() - Date.parse(runStarted) < (RUN_EVERY_MIN - 5) * 60_000;
  const rest = [...pending.slice(BATCH), ...(stillInHour || opts.force ? res.throttled : [])];
  await patchState({
    pending: rest, next_attempt_at: res.throttled.length ? iso(plusMin(now, 1)) : null,
    last_error: res.failed.length ? `Couldn't read ${res.failed.map((f) => `${f.asin} (${f.error})`).join(", ").slice(0, 280)}` : null,
    ...(rest.length ? {} : { last_finished_at: iso(now) }),
  });
  return { state: "checked", asins: res.payloads.size, alerts, throttled: res.throttled.length, failed: res.failed.length, left: rest.length };
}

/* ---------- reading it back ---------- */

export interface ListingAlert { id: string; asin: string; title: string | null; kind: AlertKind; sellerId: string | null; price: number | null; fba: boolean | null; detail: string; createdAt: string; resolvedAt: string | null; dismissedAt: string | null; emailed: boolean }
type AlertRow = { id: string; asin: string; kind: AlertKind; seller_id: string | null; price: number | null; fba: boolean | null; detail: string; created_at: string; resolved_at: string | null; dismissed_at: string | null; emailed: boolean };
const toAlert = (r: AlertRow, title: string | null): ListingAlert => ({
  id: r.id, asin: r.asin, title, kind: r.kind, sellerId: r.seller_id, price: r.price == null ? null : Number(r.price), fba: r.fba,
  detail: r.detail, createdAt: r.created_at, resolvedAt: r.resolved_at, dismissedAt: r.dismissed_at, emailed: !!r.emailed,
});

/** Open alerts, not dismissed: Today's next steps. */
export async function openListingAlerts(): Promise<ListingAlert[]> {
  const r = await db().from("listing_alerts").select("*").is("resolved_at", null).is("dismissed_at", null).order("created_at", { ascending: false });
  if (r.error) return []; // before the migration
  const rows = r.data as AlertRow[];
  const t = await titles([...new Set(rows.map((x) => x.asin))]);
  return rows.map((x) => toAlert(x, t.get(x.asin) ?? null));
}

export async function dismissListingAlert(id: string) {
  must(await db().from("listing_alerts").update({ dismissed_at: iso(new Date()) }).eq("id", id), "listing alert");
}

export interface SellerHistory { sellerId: string; firstSeen: string; lastSeen: string; present: boolean; goneAt: string | null; fba: boolean | null; price: number | null }
export interface ListingWatch {
  asin: string; settings: WatchSettings; active: boolean;
  latest: Snapshot | null; share7: { share: number | null; checks: number };
  sellers: SellerHistory[]; alerts: ListingAlert[];
  run: { lastFinishedAt: string | null; lastError: string | null; configured: boolean; reason?: string };
  checklist: string[]; brandRegistryUrl: string;
}

export async function listingWatch(asin: string, now = new Date()): Promise<ListingWatch> {
  const d = db();
  const [settings, s, snaps, sellers, alerts, names, active] = await Promise.all([
    watchSettings([asin]), state(),
    d.from("listing_offer_snapshots").select("*").eq("asin", asin).gte("checked_at", iso(new Date(now.getTime() - 7 * DAY))).order("checked_at", { ascending: false }),
    d.from("listing_sellers").select("seller_id, first_seen, last_seen, present, gone_at, fba, price").eq("asin", asin).order("first_seen", { ascending: false }).limit(40),
    d.from("listing_alerts").select("*").eq("asin", asin).order("created_at", { ascending: false }).limit(50),
    titles([asin]), activeAsins(now),
  ]);
  const snapRows = (snaps.error ? [] : snaps.data) as SnapRow[];
  let latest = snapRows[0] ? toSnap(snapRows[0]) : null;
  if (!latest) {
    const last = await d.from("listing_offer_snapshots").select("*").eq("asin", asin).order("checked_at", { ascending: false }).limit(1);
    latest = !last.error && last.data?.[0] ? toSnap(last.data[0] as SnapRow) : null;
  }
  const sp = getSpApi();
  return {
    asin, settings: settings.get(asin)!, active: active.includes(asin), latest, share7: buyBoxShare(snapRows.map(toSnap)),
    sellers: ((sellers.error ? [] : sellers.data) as { seller_id: string; first_seen: string; last_seen: string; present: boolean; gone_at: string | null; fba: boolean | null; price: number | null }[])
      .map((r) => ({ sellerId: r.seller_id, firstSeen: r.first_seen, lastSeen: r.last_seen, present: r.present, goneAt: r.gone_at, fba: r.fba, price: r.price == null ? null : Number(r.price) })),
    alerts: ((alerts.error ? [] : alerts.data) as AlertRow[]).map((r) => toAlert(r, names.get(asin) ?? null)),
    run: {
      lastFinishedAt: s?.last_finished_at ?? null, lastError: s?.last_error ?? null, configured: !!sp?.config.sellerId,
      reason: !sp ? "SP-API isn't set up" : !sp.config.sellerId ? "SPAPI_SELLER_ID isn't set" : !s ? "the migration isn't applied" : undefined,
    },
    checklist: HIJACK_CHECKLIST, brandRegistryUrl: BRAND_REGISTRY_URL,
  };
}

/** "Check now" for one product: one read of its offers, recorded like the hourly run's. */
export async function checkListingNow(asin: string, opts: { now?: Date; sp?: SpApiClient | null } = {}): Promise<{ ok: boolean; alerts: number; error?: string }> {
  const now = opts.now ?? new Date();
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp?.config.sellerId) return { ok: false, alerts: 0, error: !sp ? "SP-API isn't set up" : "SPAPI_SELLER_ID isn't set" };
  try {
    const res = await sp.itemOffersRaw([asin]);
    const payload = res.payloads.get(asin);
    if (!payload) return { ok: false, alerts: 0, error: res.throttled.length ? "Amazon is throttling offer checks: try again in a minute" : `Amazon couldn't return the offers (${res.failed[0]?.error ?? "no answer"})` };
    const settings = await watchSettings([asin]);
    const alerts = await recordCheck(asin, parseOffers(asin, payload as RawPayload, sp.config.sellerId, iso(now)), settings.get(asin)!, (await titles([asin])).get(asin) ?? null, now);
    return { ok: true, alerts: alerts.length };
  } catch (e) {
    return { ok: false, alerts: 0, error: (e as Error).message.slice(0, 300) };
  }
}
