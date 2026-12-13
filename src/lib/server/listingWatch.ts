import "server-only";
/**
 * Hijacker and Buy Box alerts (Step 6.5). Every hour the watchdog reads each active ASIN's New
 * offers (SP-API getItemOffersBatch, 20 ASINs a request, one request a minute; read-only), stores a
 * snapshot, keeps the list of sellers on each listing, and raises alerts through Notifications
 * (kind "hijacker": at most one email per product and alert type every 6 hours; the app lists all).
 * Active: FBA stock now, or ad impressions or spend in the last 30 days.
 */
import { ALERT_TITLE, buyBoxShare, DEFAULT_SHARE_DROP_PTS, DEFAULT_SHARE_MIN_PCT, DEFAULT_UNDERCUT_PCT, evaluate, parseOffers, type AlertKind, type NewAlert, type Offer, type OpenAlert, type ProductType, type RawPayload, type Shares, type Snapshot } from "../listingWatch/watch";
import { FOLLOW_UP_KINDS } from "../listingWatch/kinds";
import { feeCost, saleValue } from "../profit/calc";
import { ukDate } from "../adsapi/reports";
import { landedCosts, profitSettings, skuAsins } from "./profit";
import { getSpApi, isSpTokenRejected, SpApiError, type SpApiClient } from "../spapi/client";
import { db, must, selectAll } from "./db";
import { appUrl } from "./email";
import { productGoals } from "./adsGoals";
import type { Goal } from "../ads/goals";
import { buildAlertEmail, namedDetail, type SellerInfo } from "../alertEmail";
import { cachedSellerNames, sellerNames } from "./sellerNames";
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

/** ASINs with FBA stock, ad impressions or spend in the last 30 days, or sales in the last 30 days (Finances). */
export async function activeAsins(now = new Date()): Promise<string[]> {
  const since = new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 10);
  const sold = await db().from("fin_order_lines").select("sku").eq("kind", "sale").gte("posted_at", iso(new Date(now.getTime() - 30 * DAY)));
  const soldSkus = [...new Set(((sold.error ? [] : sold.data ?? []) as { sku: string | null }[]).map((x) => x.sku).filter((x): x is string => !!x))];
  const skuMap = soldSkus.length ? await skuAsins() : new Map<string, string>();
  const [inv, days, camps] = await Promise.all([
    selectAll<{ sku: string; asin: string; total: number | null; fulfillable: number | null; inbound: number | null }>("amazon_inventory", "sku, asin, total, fulfillable, inbound", ["sku"]),
    selectAll<{ campaign: string; date: string; impressions: number | null; cost: number | null }>("ads_campaign_daily", "campaign, date, impressions, cost", ["campaign", "date"], (q) => q.gte("date", since)),
    selectAll<{ id: string; asin: string | null }>("ads_campaigns", "id, asin", ["id"]),
  ]);
  const out = new Set<string>();
  for (const sku of soldSkus) { const a = skuMap.get(sku); if (a) out.add(a); }
  for (const r of inv) if ((r.total ?? 0) > 0 || (r.fulfillable ?? 0) > 0 || (r.inbound ?? 0) > 0) out.add(r.asin);
  const asinOf = new Map(camps.map((c) => [c.id, c.asin]));
  for (const d of days) {
    const a = asinOf.get(d.campaign);
    if (a && ((d.impressions ?? 0) > 0 || Number(d.cost ?? 0) > 0)) out.add(a);
  }
  return [...out].filter((a) => /^[A-Z0-9]{10}$/.test(a)).sort();
}

export interface WatchSettings {
  asin: string; type: ProductType; typeSource: "set" | "launch plan" | "Brand Registry" | "default"; undercutPct: number; undercutSet: boolean;
  /** Wholesale Buy Box share: alert below this % over 24 h, or down more than these points on the 7 days before. */
  shareMinPct: number; shareMinSet: boolean; shareDropPts: number; shareDropSet: boolean;
}

/** Own brand or wholesale, per ASIN: as set, else own brand with a launch plan or Brand Analytics (Brand Registry) data, else wholesale. */
export async function watchSettings(asins: string[]): Promise<Map<string, WatchSettings>> {
  const d = db();
  const [set, plans, sqp] = await Promise.all([
    d.from("listing_watch_products").select("*").in("asin", asins),
    d.from("ads_launch_plans").select("asin").in("asin", asins),
    // SQP reports cover several ASINs since Step 7.8 (asins, rows per ASIN in asin_rows); one each before.
    d.from("kw_reports").select("asin, asins, rows, asin_rows").eq("kind", "sqp").eq("status", "DONE"),
  ]);
  const rows = new Map(((set.error ? [] : set.data) as { asin: string; product_type: ProductType | null; undercut_pct: number | null; share_min_pct?: number | null; share_drop_pts?: number | null }[]).map((r) => [r.asin, r]));
  const planned = new Set(((plans.error ? [] : plans.data) as { asin: string }[]).map((r) => r.asin));
  const branded = new Set<string>();
  for (const r of (sqp.error ? [] : sqp.data) as { asin: string; asins: string[] | null; rows: number | null; asin_rows: Record<string, number> | null }[]) {
    if (r.asin_rows) { for (const [a, n] of Object.entries(r.asin_rows)) if (n > 0) branded.add(a); }
    else if (!r.asins?.length && (r.rows ?? 0) > 0) branded.add(r.asin);
  }
  return new Map(asins.map((asin) => {
    const r = rows.get(asin);
    const typeSource: WatchSettings["typeSource"] = r?.product_type ? "set" : planned.has(asin) ? "launch plan" : branded.has(asin) ? "Brand Registry" : "default";
    const type: ProductType = r?.product_type ?? (typeSource === "default" ? "wholesale" : "own_brand");
    const pct = r?.undercut_pct != null ? Number(r.undercut_pct) : null;
    const min = r?.share_min_pct != null ? Number(r.share_min_pct) : null;
    const drop = r?.share_drop_pts != null ? Number(r.share_drop_pts) : null;
    return [asin, {
      asin, type, typeSource, undercutPct: pct ?? DEFAULT_UNDERCUT_PCT, undercutSet: pct != null,
      shareMinPct: min ?? DEFAULT_SHARE_MIN_PCT, shareMinSet: min != null, shareDropPts: drop ?? DEFAULT_SHARE_DROP_PTS, shareDropSet: drop != null,
    }];
  }));
}

export async function saveWatchSettings(asin: string, x: { type?: unknown; undercutPct?: unknown; shareMinPct?: unknown; shareDropPts?: unknown }) {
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
  if (x.shareMinPct !== undefined) {
    const v = x.shareMinPct === null || x.shareMinPct === "" ? null : Number(x.shareMinPct);
    if (v != null && !(v >= 0 && v <= 100)) throw new Error("Buy Box share alert: between 0 and 100%");
    row.share_min_pct = v;
  }
  if (x.shareDropPts !== undefined) {
    const v = x.shareDropPts === null || x.shareDropPts === "" ? null : Number(x.shareDropPts);
    if (v != null && !(v > 0 && v <= 100)) throw new Error("Buy Box share drop: between 1 and 100 points");
    row.share_drop_pts = v;
  }
  must(await db().from("listing_watch_products").upsert(row, { onConflict: "asin" }), "listing watch settings");
}

/** Product names: the Ads product's, else the catalog title the Listing guard last read. */
export const titles = async (asins: string[]) => {
  const r = await db().from("ads_products").select("asin, title").in("asin", asins);
  const out = new Map(((r.error ? [] : r.data) as { asin: string; title: string | null }[]).map((p) => [p.asin, p.title]));
  const missing = asins.filter((a) => !out.get(a));
  if (missing.length) {
    const g = await db().from("listing_guard_snapshots").select("asin, title, checked_at").in("asin", missing).order("checked_at", { ascending: false });
    for (const x of ((g.error ? [] : g.data ?? []) as { asin: string; title: string | null }[])) if (!out.get(x.asin) && x.title) out.set(x.asin, x.title);
  }
  return out;
};

type SnapRow = { asin: string; checked_at: string; offers: Offer[]; offer_count: number; buy_box_seller_id: string | null; buy_box_price: number | null; no_buy_box: boolean; my_price: number | null; lowest_other_price: number | null };
const toSnap = (r: SnapRow): Snapshot => ({
  asin: r.asin, checkedAt: r.checked_at, offers: r.offers ?? [], offerCount: r.offer_count, buyBoxSellerId: r.buy_box_seller_id,
  buyBoxPrice: r.buy_box_price == null ? null : Number(r.buy_box_price), noBuyBox: r.no_buy_box,
  myPrice: r.my_price == null ? null : Number(r.my_price), lowestOtherPrice: r.lowest_other_price == null ? null : Number(r.lowest_other_price),
});

/** Buy Box share over the last 24 h, and over the 7 days before that. */
export function sharesOf(rows: { checked_at: string; offers: Offer[] }[], now: Date): Shares {
  const t = now.getTime();
  const at = (r: { checked_at: string }) => t - Date.parse(r.checked_at);
  return {
    last24h: buyBoxShare(rows.filter((r) => at(r) < DAY).map((r) => ({ offers: r.offers ?? [] }))),
    prev7d: buyBoxShare(rows.filter((r) => at(r) >= DAY && at(r) < 8 * DAY).map((r) => ({ offers: r.offers ?? [] }))),
  };
}

/** The emails' checklist for a possible hijacker on your own brand. Nothing is sent to the seller. */
export const HIJACK_CHECKLIST = [
  "Test-buy one unit from that seller to see what they ship.",
  `Report it in Brand Registry: Report a violation (${BRAND_REGISTRY_URL}).`,
  "Keep the evidence: screenshots of the offer and storefront, the order, photos of what arrives.",
];

const SELLER_ROLE: Partial<Record<AlertKind, string>> = {
  hijacker: "Seller on your listing", hijacker_gone: "Seller who left", buybox_lost: "Buy Box winner", undercut: "Cheapest other offer",
  share_low: "Buy Box winner now", share_drop: "Buy Box winner now",
};

/** One alert's email: the product and its Amazon links, the alert, the seller's details, the app link. */
export function alertEmail(asin: string, title: string | null, a: NewAlert, sellerName: string | null = null) {
  const seller: SellerInfo | null = a.sellerId && SELLER_ROLE[a.kind] ? { sellerId: a.sellerId, name: sellerName, fba: a.fba, price: a.price, role: SELLER_ROLE[a.kind] } : null;
  return buildAlertEmail({
    label: ALERT_TITLE[a.kind], asin, title,
    body: [namedDetail(a.detail, a.sellerId, sellerName)],
    sellers: seller ? [seller] : [],
    list: a.kind === "hijacker" && a.sellerId ? { heading: "What to do:", items: HIJACK_CHECKLIST, after: "The app doesn't contact sellers." } : undefined,
    link: { label: "Listing watch in Wholesale Scout", url: `${appUrl()}/products/${asin}?tab=listing` },
  });
}

/** Store one check of one ASIN and act on it: sellers, alerts, emails. */
export async function recordCheck(asin: string, snap: Snapshot, s: WatchSettings, title: string | null, now: Date): Promise<NewAlert[]> {
  const d = db();
  const [prevRes, sellersRes, openRes, weekRes] = await Promise.all([
    d.from("listing_offer_snapshots").select("*").eq("asin", asin).order("checked_at", { ascending: false }).limit(1),
    d.from("listing_sellers").select("seller_id, first_seen").eq("asin", asin).eq("present", true),
    d.from("listing_alerts").select("id, kind, seller_id").eq("asin", asin).is("resolved_at", null),
    s.type === "wholesale" ? d.from("listing_offer_snapshots").select("checked_at, offers").eq("asin", asin).gte("checked_at", iso(new Date(now.getTime() - 8 * DAY))) : Promise.resolve({ data: [], error: null }),
  ]);
  const previous = ((must(prevRes, "snapshots") as SnapRow[])[0]) ? toSnap((prevRes.data as SnapRow[])[0]) : null;
  const present = must(sellersRes, "sellers") as { seller_id: string; first_seen: string }[];
  const open = (must(openRes, "alerts") as { id: string; kind: AlertKind; seller_id: string | null }[]).map((a): OpenAlert => ({ id: a.id, kind: a.kind, sellerId: a.seller_id }));
  const week = [...((weekRes.error ? [] : weekRes.data ?? []) as { checked_at: string; offers: Offer[] }[]), { checked_at: iso(now), offers: snap.offers }];
  const ev = evaluate({
    type: s.type, undercutPct: s.undercutPct, current: snap, previous, present: present.map((p) => p.seller_id), open,
    shares: sharesOf(week, now), shareMinPct: s.shareMinPct, shareDropPts: s.shareDropPts,
  });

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

  const named = ev.alerts.some((a) => a.sellerId && SELLER_ROLE[a.kind]) ? await sellerNames(ev.alerts.map((a) => (SELLER_ROLE[a.kind] ? a.sellerId : null)), { now }) : new Map<string, string | null>();
  for (const a of ev.alerts) {
    const r = await notify("hijacker", alertEmail(asin, title, a, a.sellerId ? named.get(a.sellerId) ?? null : null), { dedupeKey: `listing:${asin}:${a.kind}`, dedupeHours: EMAIL_EVERY_HOURS, now });
    must(await d.from("listing_alerts").insert({
      asin, kind: a.kind, seller_id: a.sellerId, price: a.price, fba: a.fba, detail: a.detail, created_at: iso(now),
      // Follow-ups are closed as they're raised; the conditions stay open until they end.
      resolved_at: FOLLOW_UP_KINDS.includes(a.kind) ? iso(now) : null,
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
      await notifySystem("sp-token", "Amazon Seller Central connection rejected", `Amazon rejected the SP-API token while checking offers for the listing watch (${msg.slice(0, 200)}). Hijacker and Buy Box checks stop until it's authorised again.`, "/products");
      return { state: "needs reconnect", error: msg };
    }
    // Still throttled after the client's backoff: wait a few minutes before the same batch again.
    const throttled = e instanceof SpApiError && e.status === 429;
    await patchState({ last_error: throttled ? "Amazon is throttling offer checks (429): trying again shortly" : msg, next_attempt_at: iso(plusMin(now, throttled ? 3 : 5)) });
    return { state: "error", error: msg };
  }

  const settings = await watchSettings(batch);
  const names = await titles(batch);
  const snaps = [...res.payloads].map(([asin, payload]) => parseOffers(asin, payload as RawPayload, mine, iso(now)));
  // Every other seller in this batch in one Keepa request (cached 30 days, at most once a day each): names for the panel and emails.
  await sellerNames(snaps.flatMap((x) => x.offers.filter((o) => !o.me).map((o) => o.sellerId)), { now });
  let alerts = 0;
  for (const snap of snaps) alerts += (await recordCheck(snap.asin, snap, settings.get(snap.asin)!, names.get(snap.asin) ?? null, now)).length;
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

export interface ListingAlert { id: string; asin: string; title: string | null; kind: AlertKind; sellerId: string | null; sellerName: string | null; price: number | null; fba: boolean | null; detail: string; createdAt: string; resolvedAt: string | null; dismissedAt: string | null; emailed: boolean }
type AlertRow = { id: string; asin: string; kind: AlertKind; seller_id: string | null; price: number | null; fba: boolean | null; detail: string; created_at: string; resolved_at: string | null; dismissed_at: string | null; emailed: boolean };
const toAlert = (r: AlertRow, title: string | null, sellers: Map<string, string | null>): ListingAlert => ({
  id: r.id, asin: r.asin, title, kind: r.kind, sellerId: r.seller_id, sellerName: r.seller_id ? sellers.get(r.seller_id) ?? null : null,
  price: r.price == null ? null : Number(r.price), fba: r.fba,
  detail: namedDetail(r.detail, r.seller_id, r.seller_id ? sellers.get(r.seller_id) : null), createdAt: r.created_at, resolvedAt: r.resolved_at, dismissedAt: r.dismissed_at, emailed: !!r.emailed,
});

/** Open alerts, not dismissed: Today's next steps. */
export async function openListingAlerts(): Promise<ListingAlert[]> {
  const r = await db().from("listing_alerts").select("*").is("resolved_at", null).is("dismissed_at", null).order("created_at", { ascending: false });
  if (r.error) return []; // before the migration
  const rows = r.data as AlertRow[];
  const [t, sellers] = await Promise.all([titles([...new Set(rows.map((x) => x.asin))]), cachedSellerNames(rows.map((x) => x.seller_id))]);
  return rows.map((x) => toAlert(x, t.get(x.asin) ?? null, sellers));
}

export async function dismissListingAlert(id: string) {
  must(await db().from("listing_alerts").update({ dismissed_at: iso(new Date()) }).eq("id", id), "listing alert");
}

export interface SellerHistory { sellerId: string; firstSeen: string; lastSeen: string; present: boolean; goneAt: string | null; fba: boolean | null; price: number | null }
export interface ListingWatch {
  asin: string; settings: WatchSettings; active: boolean;
  latest: Snapshot | null; share7: { share: number | null; checks: number }; share24: { share: number | null; checks: number };
  /** Wholesale: the price to match the Buy Box and the profit a unit there (read-only: nothing is repriced). */
  economics: MatchEconomics | null;
  sellers: SellerHistory[]; alerts: ListingAlert[];
  /** Seller names known for the sellers shown (from Keepa, cached); null: "Seller name unknown". */
  sellerNames: Record<string, string | null>;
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
  const sellerRows = (sellers.error ? [] : sellers.data) as { seller_id: string; first_seen: string; last_seen: string; present: boolean; gone_at: string | null; fba: boolean | null; price: number | null }[];
  const alertRows = (alerts.error ? [] : alerts.data) as AlertRow[];
  const known = await cachedSellerNames([...(latest?.offers ?? []).filter((o) => !o.me).map((o) => o.sellerId), ...sellerRows.map((r) => r.seller_id), ...alertRows.map((r) => r.seller_id)]);
  return {
    asin, settings: settings.get(asin)!, active: active.includes(asin), latest, share7: buyBoxShare(snapRows.map(toSnap)),
    share24: buyBoxShare(snapRows.filter((r) => now.getTime() - Date.parse(r.checked_at) < DAY).map(toSnap)),
    economics: latest ? (await matchEconomics([latest], now)).get(asin) ?? null : null,
    sellers: sellerRows
      .map((r) => ({ sellerId: r.seller_id, firstSeen: r.first_seen, lastSeen: r.last_seen, present: r.present, goneAt: r.gone_at, fba: r.fba, price: r.price == null ? null : Number(r.price) })),
    alerts: alertRows.map((r) => toAlert(r, names.get(asin) ?? null, known)),
    sellerNames: Object.fromEntries(known),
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

/* ---------- matching the Buy Box: is it worth it? ---------- */

export interface MatchEconomics {
  /** The landed price to match: the Buy Box's when someone else has it, else the lowest other offer's. */
  matchPrice: number | null;
  matchOf: "buy box" | "lowest other" | null;
  myPrice: number | null;
  profitAtMatch: number | null;
  profitAtMine: number | null;
  /** From your sales in the last 90 days (Finances): referral as a share of the price, FBA and other fees a unit. */
  fees: { referralRate: number; fbaPerUnit: number; otherPerUnit: number; units: number } | null;
  landed: number | null;
  /** What's missing for a profit figure. */
  needs: string[];
}

/** Per ASIN: fees a unit from your own recent sales, landed cost, VAT as on the Profit page. */
export async function matchEconomics(snaps: Snapshot[], now = new Date()): Promise<Map<string, MatchEconomics>> {
  const asins = snaps.map((x) => x.asin);
  if (!asins.length) return new Map();
  const [map, costs, vat, lines] = await Promise.all([
    skuAsins(), landedCosts(), profitSettings(),
    selectAll<{ sku: string | null; quantity: number; principal: number; shipping: number; referral: number; fba_fee: number; other_fees: number }>(
      "fin_order_lines", "sku, quantity, principal, shipping, referral, fba_fee, other_fees", ["posted_at", "id"], (q) => q.eq("kind", "sale").gte("posted_at", iso(new Date(now.getTime() - 90 * DAY)))),
  ]);
  const agg = new Map<string, { units: number; gross: number; referral: number; fba: number; other: number }>();
  for (const l of lines) {
    const a = l.sku ? map.get(l.sku) : null;
    if (!a || !asins.includes(a)) continue;
    const g = agg.get(a) ?? { units: 0, gross: 0, referral: 0, fba: 0, other: 0 };
    g.units += Number(l.quantity) || 0; g.gross += Number(l.principal) + Number(l.shipping);
    g.referral += -Number(l.referral); g.fba += -Number(l.fba_fee); g.other += -Number(l.other_fees);
    agg.set(a, g);
  }
  const today = ukDate(now);
  return new Map(snaps.map((sn) => {
    const g = agg.get(sn.asin);
    const fees = g && g.units > 0 && g.gross > 0 ? { referralRate: g.referral / g.gross, fbaPerUnit: g.fba / g.units, otherPerUnit: g.other / g.units, units: g.units } : null;
    const landed = costs.landed.get(sn.asin) ?? null;
    const winner = sn.offers.find((o) => o.buyBox);
    const matchOf: MatchEconomics["matchOf"] = winner && !winner.me ? "buy box" : sn.lowestOtherPrice != null && !winner ? "lowest other" : null;
    const matchPrice = matchOf === "buy box" ? winner!.landed : matchOf === "lowest other" ? sn.lowestOtherPrice : null;
    const profit = (p: number | null) => (p == null || !fees || landed == null ? null
      : Math.round((saleValue(p, today, vat) - feeCost(fees.referralRate * p + fees.fbaPerUnit + fees.otherPerUnit, today, vat) - landed) * 100) / 100);
    const needs = [...(fees ? [] : ["fees from sales in the last 90 days"]), ...(landed == null ? ["a landed cost (Price, costs and target, or the stock item)"] : [])];
    return [sn.asin, { matchPrice, matchOf, myPrice: sn.myPrice, profitAtMatch: profit(matchPrice), profitAtMine: profit(sn.myPrice), fees, landed, needs }];
  }));
}

/* ---------- All products: every watched ASIN in one table ---------- */

export interface ListingRow {
  asin: string; title: string | null; type: ProductType; myPrice: number | null; lowestPrice: number | null;
  buyBox: { owner: "me" | "other" | "none" | null; sellerId: string | null; sellerName: string | null; price: number | null };
  share24: { share: number | null; checks: number }; share7: { share: number | null; checks: number };
  offers: number | null; fbaStock: number; lastCheck: string | null; lastGuardCheck: string | null;
  openAlerts: number; alertKinds: AlertKind[]; needsAttention: boolean; reasons: string[];
  economics: MatchEconomics | null;
  /** Its Ads goal (custom when none is set). */
  goal?: Goal;
}

export async function listingsOverview(now = new Date()): Promise<{ rows: ListingRow[]; run: { lastFinishedAt: string | null; lastError: string | null } }> {
  const asins = await activeAsins(now);
  const d = db();
  const [settings, names, snaps, inv, alerts, st, guard] = await Promise.all([
    watchSettings(asins), titles(asins),
    selectAll<SnapRow>("listing_offer_snapshots", "asin, checked_at, offers, offer_count, buy_box_seller_id, buy_box_price, no_buy_box, my_price, lowest_other_price", ["checked_at", "id"], (q) => q.gte("checked_at", iso(new Date(now.getTime() - 7 * DAY)))),
    selectAll<{ sku: string; asin: string; fulfillable: number | null }>("amazon_inventory", "sku, asin, fulfillable", ["sku"]),
    d.from("listing_alerts").select("asin, kind").is("resolved_at", null).is("dismissed_at", null),
    state(),
    d.from("listing_guard_snapshots").select("asin, checked_at").gte("checked_at", iso(new Date(now.getTime() - 8 * DAY))),
  ]);
  const byAsin = new Map<string, SnapRow[]>();
  for (const r of snaps) { const l = byAsin.get(r.asin) ?? []; l.push(r); byAsin.set(r.asin, l); }
  const latest = new Map<string, Snapshot>();
  for (const [a, l] of byAsin) latest.set(a, toSnap(l.sort((x, y) => y.checked_at.localeCompare(x.checked_at))[0]));
  // An ASIN not checked for a week still shows its last check.
  for (const a of asins.filter((x) => !latest.has(x))) {
    const r = await d.from("listing_offer_snapshots").select("*").eq("asin", a).order("checked_at", { ascending: false }).limit(1);
    if (!r.error && r.data?.[0]) latest.set(a, toSnap(r.data[0] as SnapRow));
  }
  const econ = await matchEconomics([...latest.values()].filter((x) => settings.get(x.asin)?.type === "wholesale"), now);
  const open = (alerts.error ? [] : alerts.data ?? []) as { asin: string; kind: AlertKind }[];
  const bbNames = await cachedSellerNames([...latest.values()].map((l) => l.offers.find((o) => o.buyBox && !o.me)?.sellerId));
  const guardAt = new Map<string, string>();
  for (const g of ((guard.error ? [] : guard.data ?? []) as { asin: string; checked_at: string }[])) if (!guardAt.has(g.asin) || g.checked_at > guardAt.get(g.asin)!) guardAt.set(g.asin, g.checked_at);
  const rows = asins.map((asin): ListingRow => {
    const s = settings.get(asin)!;
    const l = latest.get(asin) ?? null;
    const recent = (byAsin.get(asin) ?? []).map(toSnap);
    const share24 = buyBoxShare(recent.filter((x) => now.getTime() - Date.parse(x.checkedAt) < DAY));
    const share7 = buyBoxShare(recent);
    const w = l?.offers.find((o) => o.buyBox);
    const kinds = open.filter((a) => a.asin === asin).map((a) => a.kind);
    const reasons = [
      ...(kinds.length ? [`${kinds.length} open alert${kinds.length === 1 ? "" : "s"}`] : []),
      ...(l?.noBuyBox ? ["no Buy Box"] : []),
      ...(s.type === "wholesale" && share24.share != null && share24.share * 100 < s.shareMinPct ? [`Buy Box share ${Math.round(share24.share * 100)}% (24 h)`] : []),
      ...(s.type === "own_brand" && w && !w.me && l?.myPrice != null ? ["someone else has the Buy Box"] : []),
      ...(!l ? ["not checked yet"] : []),
    ];
    return {
      asin, title: names.get(asin) ?? null, type: s.type, myPrice: l?.myPrice ?? null, lowestPrice: l?.lowestOtherPrice ?? null,
      buyBox: { owner: !l ? null : l.noBuyBox || !w ? "none" : w.me ? "me" : "other", sellerId: w && !w.me ? w.sellerId : null, sellerName: w && !w.me ? bbNames.get(w.sellerId) ?? null : null, price: l?.buyBoxPrice ?? null },
      share24, share7, offers: l?.offerCount ?? null,
      fbaStock: inv.filter((i) => i.asin === asin).reduce((t, i) => t + (Number(i.fulfillable) || 0), 0),
      lastCheck: l?.checkedAt ?? null, lastGuardCheck: guardAt.get(asin) ?? null,
      openAlerts: kinds.length, alertKinds: kinds, needsAttention: reasons.length > 0 && !(reasons.length === 1 && reasons[0] === "not checked yet"), reasons,
      economics: econ.get(asin) ?? null,
    };
  });
  // Titles for products without ads: the guard's catalog title.
  const missing = rows.filter((r) => !r.title).map((r) => r.asin);
  if (missing.length) {
    const g = await d.from("listing_guard_snapshots").select("asin, title, checked_at").in("asin", missing).order("checked_at", { ascending: false });
    for (const x of ((g.error ? [] : g.data ?? []) as { asin: string; title: string | null }[])) { const row = rows.find((r) => r.asin === x.asin); if (row && !row.title && x.title) row.title = x.title; }
  }
  const goals = await productGoals(rows.map((r) => r.asin)).catch(() => new Map());
  for (const r of rows) r.goal = goals.get(r.asin)?.goal ?? "custom";
  return { rows, run: { lastFinishedAt: st?.last_finished_at ?? null, lastError: st?.last_error ?? null } };
}
