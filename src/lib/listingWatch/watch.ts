/**
 * Hijacker and Buy Box watch (Step 6.5), the pure part: reading getItemOffers' payload into a
 * snapshot, and deciding which alerts a new snapshot raises or closes. No I/O here.
 */

import { ALERT_TITLE, CONDITION_KINDS, type AlertKind } from "./kinds";
export { ALERT_TITLE, type AlertKind };

export type ProductType = "own_brand" | "wholesale";

/** One New-condition offer on the listing. landed = item price + shipping, GBP. */
export interface Offer { sellerId: string; fba: boolean; landed: number | null; buyBox: boolean; me: boolean }

export interface Snapshot {
  asin: string;
  checkedAt: string;
  offers: Offer[];
  /** Amazon's total count (the offers list holds at most 20). */
  offerCount: number;
  buyBoxSellerId: string | null;
  buyBoxPrice: number | null;
  /** Offers exist but nobody has the Buy Box (suppressed). */
  noBuyBox: boolean;
  myPrice: number | null;
  lowestOtherPrice: number | null;
}

export const DEFAULT_UNDERCUT_PCT = 5;
/** Wholesale: alert when your Buy Box share over 24 h is below this (%). */
export const DEFAULT_SHARE_MIN_PCT = 30;
/** Wholesale: alert when the 24 h share is this many points below the 7 days before. */
export const DEFAULT_SHARE_DROP_PTS = 25;
/** Checks with your offer needed before a share counts: 24 h and the 7 days before it. */
export const MIN_CHECKS_24H = 6;
export const MIN_CHECKS_PREV = 24;
/** Checks in a row the Buy Box must be lost (or a seller gone) before it counts: a blip isn't an alert. */
export const CHECKS_IN_A_ROW = 2;

const money = (m: { Amount?: number | string } | undefined) => (m?.Amount == null || m.Amount === "" ? null : Number(m.Amount));
const round2 = (n: number) => Math.round(n * 100) / 100;

interface RawOffer {
  SellerId?: string; MyOffer?: boolean; IsFulfilledByAmazon?: boolean; IsBuyBoxWinner?: boolean;
  ListingPrice?: { Amount?: number }; Shipping?: { Amount?: number }; SubCondition?: string;
}
export interface RawPayload {
  ASIN?: string;
  Summary?: { TotalOfferCount?: number; BuyBoxPrices?: { condition?: string; LandedPrice?: { Amount?: number } }[] };
  Offers?: RawOffer[];
}

/** A getItemOffers payload (New condition asked for) as a snapshot. mySellerId: SPAPI_SELLER_ID. */
export function parseOffers(asin: string, p: RawPayload, mySellerId: string, checkedAt: string): Snapshot {
  const offers: Offer[] = (p.Offers ?? []).filter((o) => o.SellerId).map((o) => {
    const price = money(o.ListingPrice);
    const ship = money(o.Shipping) ?? 0;
    return {
      sellerId: o.SellerId!, fba: !!o.IsFulfilledByAmazon, landed: price == null ? null : round2(price + ship),
      buyBox: !!o.IsBuyBoxWinner, me: o.SellerId === mySellerId || o.MyOffer === true,
    };
  });
  const winner = offers.find((o) => o.buyBox) ?? null;
  const bbPrice = (p.Summary?.BuyBoxPrices ?? []).find((b) => !b.condition || b.condition.toLowerCase() === "new")?.LandedPrice;
  const offerCount = Math.max(p.Summary?.TotalOfferCount ?? 0, offers.length);
  const mine = offers.filter((o) => o.me && o.landed != null).map((o) => o.landed!);
  const others = offers.filter((o) => !o.me && o.landed != null).map((o) => o.landed!);
  return {
    asin, checkedAt, offers, offerCount,
    buyBoxSellerId: winner?.sellerId ?? null,
    buyBoxPrice: winner?.landed ?? money(bbPrice),
    noBuyBox: offerCount > 0 && !winner && money(bbPrice) == null,
    myPrice: mine.length ? Math.min(...mine) : null,
    lowestOtherPrice: others.length ? Math.min(...others) : null,
  };
}

export interface OpenAlert { id: string; kind: AlertKind; sellerId: string | null }
export interface NewAlert { kind: AlertKind; sellerId: string | null; price: number | null; fba: boolean | null; detail: string }
export interface Evaluation {
  /** Sellers (not me) on the listing now that weren't recorded as present. */
  joined: Offer[];
  /** Recorded sellers missing from this check and the one before. */
  left: string[];
  alerts: NewAlert[];
  /** Open alerts to close. */
  resolve: string[];
}

export const storefront = (sellerId: string) => `https://www.amazon.co.uk/sp?seller=${encodeURIComponent(sellerId)}`;
const gbp = (n: number | null) => (n == null ? "no price" : `£${n.toFixed(2)}`);
const how = (fba: boolean | null) => (fba == null ? "" : fba ? "FBA" : "FBM");
const lostBox = (s: Snapshot | null) => !!s && s.offers.some((o) => o.me) && !!s.buyBoxSellerId && !s.offers.some((o) => o.me && o.buyBox);

/**
 * What a new check means. present: the other sellers recorded as on the listing; open: unresolved
 * alerts (dismissed ones too, so a dismissed alert isn't raised again while it lasts).
 */
export interface Share { share: number | null; checks: number }
export interface Shares { last24h: Share; prev7d: Share }

export function evaluate(x: {
  type: ProductType; undercutPct: number | null; current: Snapshot; previous: Snapshot | null;
  present: string[]; open: OpenAlert[];
  /** Wholesale: the Buy Box share over the last 24 h (this check included) and the 7 days before. */
  shares?: Shares; shareMinPct?: number | null; shareDropPts?: number | null;
}): Evaluation {
  const { current: cur, previous: prev } = x;
  const out: Evaluation = { joined: [], left: [], alerts: [], resolve: [] };
  const others = cur.offers.filter((o) => !o.me);
  const otherIds = new Set(others.map((o) => o.sellerId));
  const prevIds = new Set((prev?.offers ?? []).filter((o) => !o.me).map((o) => o.sellerId));
  const openOf = (kind: AlertKind, sellerId?: string) => x.open.find((a) => a.kind === kind && (sellerId === undefined || a.sellerId === sellerId));

  // Sellers: who joined, and who's been gone for two checks in a row.
  const present = new Set(x.present);
  out.joined = others.filter((o) => !present.has(o.sellerId));
  out.left = x.present.filter((id) => !otherIds.has(id) && !!prev && !prevIds.has(id));

  // Own brand: every other seller on the listing is a possible hijacker, alerted once while they stay.
  if (x.type === "own_brand") {
    for (const o of others) {
      if (openOf("hijacker", o.sellerId)) continue;
      out.alerts.push({
        kind: "hijacker", sellerId: o.sellerId, price: o.landed, fba: o.fba,
        detail: `Seller ${o.sellerId} is offering your own-brand listing at ${gbp(o.landed)} (${how(o.fba)}). Storefront: ${storefront(o.sellerId)}`,
      });
    }
  }
  for (const id of out.left) {
    const a = openOf("hijacker", id);
    if (!a) continue;
    out.resolve.push(a.id);
    out.alerts.push({ kind: "hijacker_gone", sellerId: id, price: null, fba: null, detail: `Seller ${id} is no longer on the listing (gone for ${CHECKS_IN_A_ROW} checks in a row).` });
  }

  // Own brand: the Buy Box lost for two checks in a row while you have an offer; back when you win it again.
  // Wholesale listings are shared and the Buy Box rotates, so they're judged on the share instead.
  const winner = cur.offers.find((o) => o.buyBox) ?? null;
  const lost = openOf("buybox_lost");
  if (x.type === "wholesale") {
    if (lost) out.resolve.push(lost.id);
    shareRules(x, winner, openOf, out);
  } else if (lostBox(cur) && lostBox(prev) && !lost && winner) {
    out.alerts.push({
      kind: "buybox_lost", sellerId: winner.sellerId, price: winner.landed, fba: winner.fba,
      detail: `You've lost the Buy Box (${CHECKS_IN_A_ROW} checks in a row). Seller ${winner.sellerId} has it at ${gbp(winner.landed)} (${how(winner.fba)}); yours is ${gbp(cur.myPrice)}.`,
    });
  } else if (lost && winner?.me) {
    out.resolve.push(lost.id);
    out.alerts.push({ kind: "buybox_regained", sellerId: winner.sellerId, price: winner.landed, fba: winner.fba, detail: `You have the Buy Box back at ${gbp(winner.landed)}.` });
  }

  // Wholesale: a competitor more than X% below your price.
  const pct = x.undercutPct ?? DEFAULT_UNDERCUT_PCT;
  const cheapest = others.filter((o) => o.landed != null).sort((a, b) => a.landed! - b.landed!)[0];
  const undercut = x.type === "wholesale" && cur.myPrice != null && !!cheapest && cheapest.landed! < cur.myPrice * (1 - pct / 100);
  const openUndercut = openOf("undercut");
  if (undercut && !openUndercut) {
    const below = ((cur.myPrice! - cheapest.landed!) / cur.myPrice!) * 100;
    out.alerts.push({
      kind: "undercut", sellerId: cheapest.sellerId, price: cheapest.landed, fba: cheapest.fba,
      detail: `Seller ${cheapest.sellerId} is at ${gbp(cheapest.landed)} (${how(cheapest.fba)}), ${below.toFixed(1)}% below your ${gbp(cur.myPrice)} (alert at more than ${pct}%).`,
    });
  } else if (!undercut && openUndercut) out.resolve.push(openUndercut.id);

  // No Buy Box at all.
  const openNone = openOf("no_buy_box");
  if (cur.noBuyBox && !openNone) {
    out.alerts.push({ kind: "no_buy_box", sellerId: null, price: null, fba: null, detail: `The listing has ${cur.offerCount} offer${cur.offerCount === 1 ? "" : "s"} but no Buy Box: Amazon has suppressed it (often a price it thinks is too high, or a listing problem).` });
  } else if (!cur.noBuyBox && openNone) out.resolve.push(openNone.id);

  return out;
}

const pctTxt = (v: number) => `${Math.round(v * 100)}%`;

/** Wholesale: share over 24 h below the minimum; share down by more than Y points on the 7 days before. */
function shareRules(
  x: { shares?: Shares; shareMinPct?: number | null; shareDropPts?: number | null; current: Snapshot },
  winner: Offer | null, openOf: (kind: AlertKind) => OpenAlert | undefined, out: Evaluation,
) {
  const s24 = x.shares?.last24h, prev = x.shares?.prev7d;
  const min = (x.shareMinPct ?? DEFAULT_SHARE_MIN_PCT) / 100;
  const drop = (x.shareDropPts ?? DEFAULT_SHARE_DROP_PTS) / 100;
  const who = winner ? (winner.me ? "You have it now" : `Seller ${winner.sellerId} has it now at ${gbp(winner.landed)} (${how(winner.fba)})`) : "Nobody has it now";
  const enough24 = !!s24 && s24.share != null && s24.checks >= MIN_CHECKS_24H;
  const low = enough24 && s24!.share! < min;
  const openLow = openOf("share_low");
  if (low && !openLow) {
    out.alerts.push({ kind: "share_low", sellerId: winner && !winner.me ? winner.sellerId : null, price: winner?.landed ?? null, fba: winner?.fba ?? null,
      detail: `Your Buy Box share over the last 24 hours is ${pctTxt(s24!.share!)} (${s24!.checks} checks), below ${pctTxt(min)}. ${who}; yours is ${gbp(x.current.myPrice)}.` });
  } else if (openLow && enough24 && !low) out.resolve.push(openLow.id);

  const enoughPrev = !!prev && prev.share != null && prev.checks >= MIN_CHECKS_PREV;
  const dropped = enough24 && enoughPrev && prev!.share! - s24!.share! > drop;
  const openDrop = openOf("share_drop");
  if (dropped && !openDrop) {
    out.alerts.push({ kind: "share_drop", sellerId: winner && !winner.me ? winner.sellerId : null, price: winner?.landed ?? null, fba: winner?.fba ?? null,
      detail: `Your Buy Box share fell to ${pctTxt(s24!.share!)} over the last 24 hours from ${pctTxt(prev!.share!)} over the 7 days before (down ${Math.round((prev!.share! - s24!.share!) * 100)} points; alert at more than ${Math.round(drop * 100)}). ${who}.` });
  } else if (openDrop && enough24 && enoughPrev && !dropped) out.resolve.push(openDrop.id);
}

/** Share of checks (with your offer on the listing) where you had the Buy Box. */
export function buyBoxShare(snaps: Pick<Snapshot, "offers">[]): { share: number | null; checks: number } {
  const withMe = snaps.filter((s) => s.offers.some((o) => o.me));
  if (!withMe.length) return { share: null, checks: 0 };
  return { share: withMe.filter((s) => s.offers.some((o) => o.me && o.buyBox)).length / withMe.length, checks: withMe.length };
}

/** Kinds that stay open until the condition ends. */
export const OPEN_KINDS: AlertKind[] = CONDITION_KINDS;
