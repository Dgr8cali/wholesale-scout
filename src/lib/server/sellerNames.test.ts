import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import type { KeepaClient, SellerProfile } from "../keepa/types";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { alertEmail } from "./listingWatch";
import { cachedSellerNames, sellerNames } from "./sellerNames";
import { guardEmail } from "./listingGuard";
import { reviewEmail } from "./reviewTracker";

const NOW = new Date("2026-12-23T10:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const profile = (id: string, name: string | null): SellerProfile => ({ sellerId: id, name, ratingPct: null, ratingCount: null, storefrontSize: null, brands: [] });

/** A mocked Keepa: answers each seller request from `known`, records the ids asked for. */
function keepa(known: Record<string, string | null>, opts: { fail?: boolean } = {}) {
  const calls: string[][] = [];
  const client = {
    available: true,
    lookupSellers: vi.fn(async (ids: string[]) => {
      calls.push(ids);
      if (opts.fail) throw new Error("Keepa 500");
      const profiles = new Map<string, SellerProfile>();
      for (const id of ids) if (id in known) profiles.set(id, profile(id, known[id]));
      return { profiles, tokensUsed: ids.length };
    }),
  } as unknown as KeepaClient;
  return { client, calls };
}

let db: FakeDb;
beforeEach(() => { db = new FakeDb(); __setDbForTests(db as never); });

describe("seller names from Keepa", () => {
  it("one batched request for the new sellers; names cached and reused without Keepa", async () => {
    const k = keepa({ S1: "Fish Direct Ltd", S2: null });
    const names = await sellerNames(["S1", "S2", "S3", "S1", null], { now: NOW, keepa: k.client });
    expect(k.calls).toEqual([["S1", "S2", "S3"]]);
    expect([...names]).toEqual([["S1", "Fish Direct Ltd"], ["S2", null], ["S3", null]]);
    expect(db.tables.seller_names.map((r) => [r.seller_id, r.name])).toEqual([["S1", "Fish Direct Ltd"], ["S2", null], ["S3", null]]);

    // An hour later: S1 from the cache, S2 and S3 not asked again the same day.
    const again = await sellerNames(["S1", "S2", "S3"], { now: new Date(NOW.getTime() + 3_600_000), keepa: k.client });
    expect(k.calls).toHaveLength(1);
    expect(again.get("S1")).toBe("Fish Direct Ltd");
    expect(again.get("S2")).toBeNull();
  });

  it("unknown sellers are tried again after a day; a name is refreshed after 30 days", async () => {
    db.tables.seller_names = [
      { seller_id: "OLD", name: "Old Name", checked_at: hoursAgo(31 * 24), named_at: hoursAgo(31 * 24) },
      { seller_id: "NONE", name: null, checked_at: hoursAgo(25), named_at: null },
      { seller_id: "RECENT", name: "Recent Ltd", checked_at: hoursAgo(29 * 24), named_at: hoursAgo(29 * 24) },
    ];
    const k = keepa({ OLD: "New Name", NONE: "Found Later" });
    const names = await sellerNames(["OLD", "NONE", "RECENT"], { now: NOW, keepa: k.client });
    expect(k.calls).toEqual([["OLD", "NONE"]]);
    expect(Object.fromEntries(names)).toEqual({ OLD: "New Name", NONE: "Found Later", RECENT: "Recent Ltd" });
  });

  it("an old name is kept when Keepa no longer has one", async () => {
    db.tables.seller_names = [{ seller_id: "OLD", name: "Old Name", checked_at: hoursAgo(31 * 24), named_at: hoursAgo(31 * 24) }];
    const names = await sellerNames(["OLD"], { now: NOW, keepa: keepa({ OLD: null }).client });
    expect(names.get("OLD")).toBe("Old Name");
    expect(db.tables.seller_names[0]).toMatchObject({ name: "Old Name", checked_at: NOW.toISOString() });
  });

  it("names the sourcing screen already fetched cost nothing", async () => {
    db.tables.keepa_sellers = [{ seller_id: "K1", name: "From Sourcing", fetched_at: hoursAgo(48) }];
    const k = keepa({});
    expect((await sellerNames(["K1"], { now: NOW, keepa: k.client })).get("K1")).toBe("From Sourcing");
    expect(k.calls).toHaveLength(0);
  });

  it("a failed lookup leaves the ids; pages never call Keepa", async () => {
    const k = keepa({}, { fail: true });
    expect([...(await sellerNames(["S1"], { now: NOW, keepa: k.client }))]).toEqual([["S1", null]]);
    db.tables.seller_names = [{ seller_id: "S2", name: "Cached", checked_at: hoursAgo(1), named_at: hoursAgo(1) }];
    expect(Object.fromEntries(await cachedSellerNames(["S2", "S3"]))).toEqual({ S2: "Cached", S3: null });
  });
});

describe("alert emails", () => {
  const TITLE = "Tetra AlguMin 250ml Algae Control for Healthy Aquarium Water";
  const undercut = { kind: "undercut" as const, sellerId: "A2W", price: 4, fba: true, detail: "Seller A2W is at £4.00 (FBA), 12.1% below your £4.55 (alert at more than 5%)." };

  it("Listing watch: undercut with a seller name", () => {
    const m = alertEmail("B000LXUWU4", TITLE, undercut, "Fish Direct");
    expect(m.subject).toBe("Undercut by a competitor: Tetra AlguMin 250ml Algae Control for… (B000LXUWU4)");
    expect(m.text).toContain("Seller Fish Direct (A2W) is at £4.00");
    expect(m.text).toContain("Cheapest other offer: Fish Direct\n  Seller ID: A2W\n  Storefront: https://www.amazon.co.uk/sp?seller=A2W\n  Fulfilment: FBA\n  Price: £4.00");
    expect(m.text).toContain("See all offers: https://www.amazon.co.uk/gp/offer-listing/B000LXUWU4");
    expect(m.text).toMatch(/Listing watch in Wholesale Scout: https:\/\/.+\/products\/B000LXUWU4\?tab=listing$/);
    expect(m.html).toContain(">Listing watch in Wholesale Scout</a>");
  });

  it("Listing watch: without a seller name, and a hijacker's checklist", () => {
    const m = alertEmail("B0OWN", "My own thing", { kind: "hijacker", sellerId: "HIJ", price: 9.99, fba: false, detail: "Seller HIJ is offering your own-brand listing at £9.99 (FBM)." });
    expect(m.subject).toBe("Possible hijacker: My own thing (B0OWN)");
    expect(m.text).toContain("Seller on your listing: Seller name unknown\n  Seller ID: HIJ");
    expect(m.text).toContain("What to do:\n- Test-buy one unit");
    expect(m.html).toContain("<i>Seller name unknown</i>");
  });

  it("no seller block when the alert names no other seller", () => {
    const m = alertEmail("B0X", null, { kind: "no_buy_box", sellerId: null, price: null, fba: null, detail: "No Buy Box." });
    expect(m.text).not.toContain("Seller ID");
    expect(m.subject).toBe("No Buy Box: B0X");
  });

  it("Listing guard and Reviews use the same layout", () => {
    const g = guardEmail("B0OWN", "My own thing", { kind: "listing_title", detail: "Changed, not by you: the title changed.", before: "Old", after: "New", notByMe: true });
    expect(g.subject).toBe("Changed, not by you: Title changed: My own thing (B0OWN)");
    expect(g.text).toContain("View on Amazon: https://www.amazon.co.uk/dp/B0OWN");
    expect(g.text).toContain("Before: Old\nAfter: New");
    const r = reviewEmail("B0REV", "Pill organiser", [{ kind: "low_rating", detail: "A new 1-star rating." }]);
    expect(r.subject).toBe("New 1- or 2-star rating: Pill organiser (B0REV)");
    expect(r.text).toContain("See all offers: https://www.amazon.co.uk/gp/offer-listing/B0REV");
  });
});
