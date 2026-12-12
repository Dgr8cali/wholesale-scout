import { describe, expect, it } from "vitest";
import { evaluateGuard, parseGuard, suppressedOf, type GuardSnapshot, type RawCatalog, type RawListing } from "./guard";

const MP = "A1F83G8C2ARO7P";
export function listing(o: { status?: string[]; updated?: string; price?: number | null; issues?: RawListing["issues"] } = {}): RawListing {
  return {
    sku: "SKU1",
    summaries: [{ marketplaceId: MP, asin: "B0TEST0001", status: o.status ?? ["BUYABLE", "DISCOVERABLE"], itemName: "Listing title", lastUpdatedDate: o.updated ?? "2026-12-01T10:00:00Z" }],
    issues: o.issues ?? [],
    offers: o.price === null ? [] : [{ offerType: "B2C", price: { amount: o.price ?? 12.99 } }],
  };
}
export function catalog(o: { title?: string; brand?: string; image?: string; bullets?: string[]; category?: string } = {}): RawCatalog {
  return {
    summaries: [{ marketplaceId: MP, itemName: o.title ?? "Algae Tablets 50g", brand: o.brand ?? "Tetra", browseClassification: { displayName: o.category ?? "Fish Food", classificationId: "123" } }],
    attributes: { bullet_point: (o.bullets ?? ["Controls algae", "Safe for fish"]).map((value) => ({ value, marketplace_id: MP })) },
    images: [{ marketplaceId: MP, images: [{ variant: "MAIN", link: o.image ?? "https://m.media-amazon.com/images/I/aaa.jpg", height: 500 }, { variant: "PT01", link: "https://x/pt.jpg", height: 500 }] }],
  };
}
const snap = (l: RawListing | null, c: RawCatalog | null, at = "2026-12-21T07:30:00Z"): GuardSnapshot => parseGuard({ asin: "B0TEST0001", sku: l ? "SKU1" : null, checkedAt: at, listing: l, catalog: c, marketplaceId: MP });
const run = (current: GuardSnapshot, previous: GuardSnapshot | null = null, type: "own_brand" | "wholesale" = "own_brand", open: Parameters<typeof evaluateGuard>[0]["open"] = []) => evaluateGuard({ type, current, previous, open });

describe("parseGuard", () => {
  it("reads the listing and the catalog", () => {
    expect(snap(listing(), catalog())).toMatchObject({
      status: ["BUYABLE", "DISCOVERABLE"], price: 12.99, listingUpdatedAt: "2026-12-01T10:00:00Z", issues: [],
      title: "Algae Tablets 50g", brand: "Tetra", mainImage: "https://m.media-amazon.com/images/I/aaa.jpg", bullets: ["Controls algae", "Safe for fish"], category: "Fish Food (123)",
    });
  });
  it("catalog only without a SKU: no status, no price", () => {
    expect(snap(null, catalog())).toMatchObject({ status: null, price: null, title: "Algae Tablets 50g" });
  });
});

describe("evaluateGuard", () => {
  it("first read: nothing for a healthy listing (the baseline)", () => {
    expect(run(snap(listing(), catalog()))).toEqual({ alerts: [], resolve: [] });
  });

  it("issue severities: an ERROR alerts, warnings and info don't", () => {
    const warn = snap(listing({ issues: [{ code: "90220", message: "Missing bullet", severity: "WARNING" }, { code: "1", message: "fyi", severity: "INFO" }] }), catalog());
    expect(run(warn).alerts).toEqual([]);
    const err = snap(listing({ issues: [{ code: "8541", message: "Conflicting value", severity: "ERROR" }, { code: "90220", message: "Missing bullet", severity: "WARNING" }] }), catalog());
    const e = run(err);
    expect(e.alerts).toMatchObject([{ kind: "listing_issue", key: "8541" }]);
    expect(e.alerts[0].detail).toContain("Conflicting value");
    expect(run(err, null, "own_brand", [{ id: "i1", kind: "listing_issue", key: "8541" }]).alerts).toEqual([]);
    expect(run(warn, null, "own_brand", [{ id: "i1", kind: "listing_issue", key: "8541" }]).resolve).toEqual(["i1"]);
  });

  it("a suppressed or inactive listing", () => {
    const supp = snap(listing({ status: ["DISCOVERABLE"], issues: [{ code: "18027", message: "Missing image", severity: "ERROR", enforcements: { actions: [{ action: "SEARCH_SUPPRESSED" }] } }] }), catalog());
    expect(suppressedOf(supp)).toContain("search suppressed");
    expect(run(supp).alerts.map((a) => a.kind).sort()).toEqual(["listing_issue", "listing_suppressed"]);
    const inactive = snap(listing({ status: [] }), catalog());
    expect(suppressedOf(inactive)).toContain("inactive");
    expect(run(snap(listing(), catalog()), null, "own_brand", [{ id: "s1", kind: "listing_suppressed", key: null }]).resolve).toEqual(["s1"]);
  });

  it("status change (BUYABLE → not buyable) and a missing price", () => {
    const before = snap(listing(), catalog());
    const after = snap(listing({ status: ["DISCOVERABLE"], price: null }), catalog());
    const kinds = run(after, before).alerts.map((a) => [a.kind, a.before, a.after]);
    expect(kinds).toEqual(expect.arrayContaining([["listing_status", "BUYABLE, DISCOVERABLE", "DISCOVERABLE"], ["listing_price_missing", null, null], ["listing_suppressed", null, null]]));
  });

  it("title and main image changed while your listing wasn't updated: not by you", () => {
    const before = snap(listing(), catalog());
    const after = snap(listing(), catalog({ title: "CHEAP algae tabs", image: "https://m.media-amazon.com/images/I/zzz.jpg" }));
    const e = run(after, before);
    expect(e.alerts).toMatchObject([
      { kind: "listing_title", before: "Algae Tablets 50g", after: "CHEAP algae tabs", notByMe: true },
      { kind: "listing_image", before: "https://m.media-amazon.com/images/I/aaa.jpg", after: "https://m.media-amazon.com/images/I/zzz.jpg", notByMe: true },
    ]);
    expect(e.alerts[0].detail.startsWith("Changed, not by you")).toBe(true);
    // Wholesale: shown, but it doesn't lead with it.
    expect(run(after, before, "wholesale").alerts[0].detail.startsWith("The title changed")).toBe(true);
  });

  it("a change after your own listing update isn't flagged", () => {
    const before = snap(listing(), catalog());
    const after = snap(listing({ updated: "2026-12-20T09:00:00Z" }), catalog({ bullets: ["Controls algae", "Safe for all fish"] }));
    expect(run(after, before).alerts).toMatchObject([{ kind: "listing_bullets", notByMe: false }]);
  });

  it("brand and category changes", () => {
    const e = run(snap(listing(), catalog({ brand: "Tetrra", category: "Pond" })), snap(listing(), catalog()));
    expect(e.alerts.map((a) => a.kind)).toEqual(["listing_brand", "listing_category"]);
  });
});
