import { describe, expect, it } from "vitest";
import { buyBoxShare, evaluate, parseOffers, type OpenAlert, type RawPayload, type Snapshot } from "./watch";

const ME = "MYSELLER";
const T = "2026-12-21T10:00:00.000Z";
type O = { fba?: boolean; bb?: boolean; ship?: number };
const offer = (id: string, price: number, o: O = {}) => ({ SellerId: id, ListingPrice: { Amount: price }, Shipping: { Amount: o.ship ?? 0 }, IsFulfilledByAmazon: o.fba ?? true, IsBuyBoxWinner: !!o.bb });
const payload = (offers: ReturnType<typeof offer>[], bb = true): RawPayload => {
  const w = offers.find((x) => x.IsBuyBoxWinner);
  return { ASIN: "B0TEST0001", Summary: { TotalOfferCount: offers.length, BuyBoxPrices: bb && w ? [{ condition: "New", LandedPrice: { Amount: w.ListingPrice.Amount + w.Shipping.Amount } }] : [] }, Offers: offers };
};
const snap = (offers: ReturnType<typeof offer>[], bb = true): Snapshot => parseOffers("B0TEST0001", payload(offers, bb), ME, T);
const run = (x: Partial<Parameters<typeof evaluate>[0]> & { current: Snapshot }) =>
  evaluate({ type: "own_brand", undercutPct: null, previous: null, present: [], open: [], ...x });

describe("parseOffers", () => {
  it("reads sellers, FBA/FBM, landed price, the Buy Box and you", () => {
    const s = snap([offer(ME, 12, { bb: true }), offer("OTHER", 10, { fba: false, ship: 2.5 })]);
    expect(s.offers).toEqual([
      { sellerId: ME, fba: true, landed: 12, buyBox: true, me: true },
      { sellerId: "OTHER", fba: false, landed: 12.5, buyBox: false, me: false },
    ]);
    expect(s).toMatchObject({ offerCount: 2, buyBoxSellerId: ME, buyBoxPrice: 12, noBuyBox: false, myPrice: 12, lowestOtherPrice: 12.5 });
  });

  it("knows a suppressed Buy Box from an empty listing", () => {
    expect(snap([offer(ME, 12), offer("X", 13)], false).noBuyBox).toBe(true);
    expect(snap([], false).noBuyBox).toBe(false);
  });

  it("takes MyOffer as you when the seller ID differs", () => {
    const s = parseOffers("B0TEST0001", { Offers: [{ SellerId: "ALIAS", MyOffer: true, ListingPrice: { Amount: 9 } }] }, ME, T);
    expect(s.offers[0].me).toBe(true);
  });
});

describe("evaluate", () => {
  it("only you on the listing: nothing", () => {
    expect(run({ current: snap([offer(ME, 12, { bb: true })]) })).toEqual({ joined: [], left: [], alerts: [], resolve: [] });
  });

  it("own brand: another seller is a possible hijacker, once while they stay", () => {
    const cur = snap([offer(ME, 12, { bb: true }), offer("HIJ", 9.5, { fba: false })]);
    const e = run({ current: cur });
    expect(e.joined.map((o) => o.sellerId)).toEqual(["HIJ"]);
    expect(e.alerts).toMatchObject([{ kind: "hijacker", sellerId: "HIJ", price: 9.5, fba: false }]);
    expect(e.alerts[0].detail).toContain("https://www.amazon.co.uk/sp?seller=HIJ");
    const open: OpenAlert[] = [{ id: "a1", kind: "hijacker", sellerId: "HIJ" }];
    expect(run({ current: cur, previous: cur, present: ["HIJ"], open }).alerts).toEqual([]);
  });

  it("wholesale: other sellers aren't hijackers", () => {
    expect(run({ type: "wholesale", current: snap([offer(ME, 12, { bb: true }), offer("HIJ", 12)]) }).alerts).toEqual([]);
  });

  it("a seller gone for two checks in a row gets a follow-up and closes the alert", () => {
    const without = snap([offer(ME, 12, { bb: true })]);
    const withHij = snap([offer(ME, 12, { bb: true }), offer("HIJ", 9.5)]);
    const open: OpenAlert[] = [{ id: "a1", kind: "hijacker", sellerId: "HIJ" }];
    expect(run({ current: without, previous: withHij, present: ["HIJ"], open })).toMatchObject({ left: [], alerts: [], resolve: [] });
    const e = run({ current: without, previous: without, present: ["HIJ"], open });
    expect(e.left).toEqual(["HIJ"]);
    expect(e.resolve).toEqual(["a1"]);
    expect(e.alerts).toMatchObject([{ kind: "hijacker_gone", sellerId: "HIJ" }]);
  });

  it("own brand: Buy Box lost only after two checks in a row, then back", () => {
    const lost = snap([offer(ME, 12), offer("COMP", 11.5, { bb: true })]);
    const mine = snap([offer(ME, 12, { bb: true }), offer("COMP", 11.5)]);
    const hij: OpenAlert = { id: "h1", kind: "hijacker", sellerId: "COMP" };
    const bb = (e: ReturnType<typeof run>) => e.alerts.filter((a) => a.kind.startsWith("buybox"));
    expect(bb(run({ current: lost, previous: mine, open: [hij] }))).toEqual([]);
    expect(bb(run({ current: lost, previous: lost, open: [hij] }))).toMatchObject([{ kind: "buybox_lost", sellerId: "COMP", price: 11.5 }]);
    expect(bb(run({ current: lost, previous: lost, open: [hij, { id: "b1", kind: "buybox_lost", sellerId: "COMP" }] }))).toEqual([]);
    const back = run({ current: mine, previous: lost, open: [hij, { id: "b1", kind: "buybox_lost", sellerId: "COMP" }] });
    expect(back.resolve).toEqual(["b1"]);
    expect(bb(back)).toMatchObject([{ kind: "buybox_regained" }]);
  });

  it("wholesale: no 2-check Buy Box alert on a shared listing (an old one is closed quietly)", () => {
    const lost = snap([offer(ME, 12), offer("COMP", 11.9, { bb: true })]);
    expect(run({ type: "wholesale", current: lost, previous: lost }).alerts).toEqual([]);
    expect(run({ type: "wholesale", current: lost, previous: lost, open: [{ id: "b1", kind: "buybox_lost", sellerId: "COMP" }] })).toMatchObject({ alerts: [], resolve: ["b1"] });
  });

  it("wholesale: a rotating Buy Box is fine while the 24 h share holds", () => {
    // You win 4 of 10 checks: 40%, above 30%.
    const rotating = Array.from({ length: 10 }, (_, i) => snap(i % 5 < 2 ? [offer(ME, 12, { bb: true }), offer("COMP", 12)] : [offer(ME, 12), offer("COMP", 12, { bb: true })]));
    const shares = { last24h: buyBoxShare(rotating), prev7d: { share: 0.45, checks: 100 } };
    expect(shares.last24h).toEqual({ share: 0.4, checks: 10 });
    expect(run({ type: "wholesale", current: rotating[9], previous: rotating[8], shares }).alerts).toEqual([]);
  });

  it("wholesale: share over 24 h below the minimum, closed when it recovers", () => {
    const cur = snap([offer(ME, 12), offer("COMP", 11.8, { bb: true })]);
    const low = { last24h: { share: 0.2, checks: 12 }, prev7d: { share: 0.3, checks: 150 } };
    const e = run({ type: "wholesale", current: cur, shares: low });
    expect(e.alerts).toMatchObject([{ kind: "share_low", sellerId: "COMP", price: 11.8 }]);
    expect(e.alerts[0].detail).toContain("20%");
    expect(run({ type: "wholesale", current: cur, shares: low, shareMinPct: 15 }).alerts).toEqual([]);
    expect(run({ type: "wholesale", current: cur, shares: { ...low, last24h: { share: 0.1, checks: 3 } } }).alerts).toEqual([]); // too few checks
    expect(run({ type: "wholesale", current: cur, shares: { ...low, last24h: { share: 0.5, checks: 12 } }, open: [{ id: "s1", kind: "share_low", sellerId: null }] }).resolve).toEqual(["s1"]);
  });

  it("wholesale: share down more than Y points on the 7 days before", () => {
    const cur = snap([offer(ME, 12), offer("COMP", 11.8, { bb: true })]);
    const drop = { last24h: { share: 0.35, checks: 20 }, prev7d: { share: 0.7, checks: 150 } };
    expect(run({ type: "wholesale", current: cur, shares: drop }).alerts).toMatchObject([{ kind: "share_drop" }]);
    expect(run({ type: "wholesale", current: cur, shares: drop, shareDropPts: 40 }).alerts).toEqual([]);
    expect(run({ type: "wholesale", current: cur, shares: { ...drop, prev7d: { share: 0.7, checks: 10 } } }).alerts).toEqual([]); // too little history
    expect(run({ type: "wholesale", current: cur, shares: { ...drop, last24h: { share: 0.6, checks: 20 } }, open: [{ id: "d1", kind: "share_drop", sellerId: null }] }).resolve).toEqual(["d1"]);
  });

  it("no Buy Box lost alert without your offer on the listing", () => {
    const s = snap([offer("COMP", 11.5, { bb: true })]);
    expect(run({ type: "wholesale", current: s, previous: s }).alerts).toEqual([]);
  });

  it("wholesale: a competitor more than X% below your price, closed quietly when it ends", () => {
    const under = snap([offer(ME, 10, { bb: true }), offer("COMP", 9.4)]); // 6% below
    expect(run({ type: "wholesale", current: under }).alerts).toMatchObject([{ kind: "undercut", sellerId: "COMP", price: 9.4 }]);
    expect(run({ type: "wholesale", undercutPct: 10, current: under }).alerts).toEqual([]);
    expect(run({ type: "wholesale", current: snap([offer(ME, 10, { bb: true }), offer("COMP", 9.6)]) }).alerts).toEqual([]);
    const ended = run({ type: "wholesale", current: snap([offer(ME, 10, { bb: true }), offer("COMP", 9.9)]), open: [{ id: "u1", kind: "undercut", sellerId: "COMP" }] });
    expect(ended).toMatchObject({ alerts: [], resolve: ["u1"] });
  });

  it("no Buy Box at all: alerted once, closed when it's back", () => {
    const none = snap([offer(ME, 12), offer("X", 13)], false);
    expect(run({ type: "wholesale", current: none }).alerts).toMatchObject([{ kind: "no_buy_box" }]);
    expect(run({ type: "wholesale", current: none, open: [{ id: "n1", kind: "no_buy_box", sellerId: null }] }).alerts).toEqual([]);
    expect(run({ type: "wholesale", current: snap([offer(ME, 12, { bb: true })]), open: [{ id: "n1", kind: "no_buy_box", sellerId: null }] }).resolve).toEqual(["n1"]);
  });

  it("Buy Box share counts checks with your offer", () => {
    expect(buyBoxShare([snap([offer(ME, 1, { bb: true })]), snap([offer(ME, 1), offer("X", 1, { bb: true })]), snap([offer("X", 1, { bb: true })])])).toEqual({ share: 0.5, checks: 2 });
    expect(buyBoxShare([])).toEqual({ share: null, checks: 0 });
  });
});
