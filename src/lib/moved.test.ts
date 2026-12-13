import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MOVED, movedTo } from "./moved";
import { NAV_ITEMS } from "./workspaces";

const pageAt = (path: string) => existsSync(`src/app${path === "/" ? "" : path}/page.tsx`);

describe("merged pages", () => {
  it("send every old address to a page that exists, and the old page is gone", () => {
    for (const m of MOVED) {
      expect(pageAt(m.to.split("?")[0].replace(":asin", "[asin]")), m.to).toBe(true);
      if (!m.tab) expect(pageAt(m.from), m.from).toBe(false);
    }
  });

  it("keep the old query string, with the new tab winning", () => {
    expect(movedTo("/check", "?asins=B0HM8FBX3T")).toBe("/new-run?tab=check&asins=B0HM8FBX3T");
    expect(movedTo("/sellers/scan", "?seller=A1B2C3")).toBe("/new-run?tab=seller&seller=A1B2C3");
    expect(movedTo("/upload/", "")).toBe("/new-run?tab=upload");
    expect(movedTo("/runs", "")).toBeNull();
    // A tab that moved on its own: only that ?tab= redirects.
    expect(movedTo("/settings", "?tab=ads")).toBe("/ads/automation?tab=settings");
    expect(movedTo("/settings", "?tab=amazon-ads")).toBeNull(); // the Amazon Ads tab is its own page, not the old Ads settings
    expect(movedTo("/settings", "?tab=business")).toBeNull();
  });

  it("open a candidate from the old list address on its own page, keeping the rest of the query", () => {
    expect(movedTo("/pl/candidates", "?c=aed5a06e-1715-4197-9812-29aef4303174")).toBe("/pl/candidates/aed5a06e-1715-4197-9812-29aef4303174");
    expect(movedTo("/pl/candidates", "?c=abc&tab=suppliers")).toBe("/pl/candidates/abc?tab=suppliers");
    expect(existsSync("src/app/pl/candidates/[id]/page.tsx")).toBe(true);
    // The list itself, and New candidate, stay.
    expect(movedTo("/pl/candidates", "")).toBeNull();
    expect(movedTo("/pl/candidates", "?new=1")).toBeNull();
    expect(movedTo("/pl/candidates", "?c=../../etc")).toBeNull();
  });

  it("send every old Ads, Suppliers and Products address to its new home, keeping asin, tab, run and the rest", () => {
    const cases: [string, string, string | null][] = [
      // The Ads dashboard: a product → its page; the import → Campaigns and launch; the rest → All products.
      ["/ads/dashboard", "", "/products"],
      ["/ads/dashboard", "?asin=B0H9ZKYYHZ", "/products/B0H9ZKYYHZ"],
      ["/ads/dashboard", "?asin=b0h9zkyyhz&tab=overview", "/products/B0H9ZKYYHZ"],
      ["/ads/dashboard", "?asin=B0H9ZKYYHZ&run=r1", "/products/B0H9ZKYYHZ?run=r1"],
      ["/ads/dashboard", "?asin=not-an-asin", "/products"],
      ["/ads/dashboard", "?tab=imports", "/ads/launch?tab=imports"],
      ["/ads/dashboard", "?import=1", "/ads/launch?tab=imports&import=1"],
      ["/ads/dashboard", "?tab=overview&import=1", "/ads/launch?tab=imports&import=1"],
      ["/ads/imports", "", "/ads/launch?tab=imports"],
      ["/ads/listings", "", "/products"],
      // Rules, Ad settings, Dayparting and the monthly review → Automation.
      ["/ads/rules", "", "/ads/automation"],
      ["/ads/rules", "?tab=rules", "/ads/automation"],
      ["/ads/rules", "?tab=settings", "/ads/automation?tab=settings"],
      ["/ads/rules", "?tab=settings&asin=B0H9ZKYYHZ", "/ads/automation?tab=settings&asin=B0H9ZKYYHZ"],
      ["/settings", "?tab=ads", "/ads/automation?tab=settings"],
      ["/ads/dayparting", "", "/ads/automation?tab=dayparting"],
      ["/ads/dayparting", "?asin=B0H9ZKYYHZ", "/ads/automation?tab=dayparting&asin=B0H9ZKYYHZ"],
      ["/ads/review", "", "/ads/automation?tab=review"],
      ["/ads/review", "?month=2026-11", "/ads/automation?tab=review&month=2026-11"],
      // Search terms + Keywords → Keywords; a product's keyword bank → its page's Keywords tab.
      ["/ads/search-terms", "", "/ads/keywords"],
      ["/ads/search-terms", "?tab=all", "/ads/keywords"],
      ["/ads/search-terms", "?tab=ngrams", "/ads/keywords?tab=ngrams"],
      ["/ads/search-terms", "?tab=ngrams&asin=B0H9ZKYYHZ", "/ads/keywords?tab=ngrams&asin=B0H9ZKYYHZ"],
      ["/ads/search-terms", "?asin=B0H9ZKYYHZ&tab=keywords", "/products/B0H9ZKYYHZ?tab=keywords"],
      ["/ads/ngrams", "", "/ads/keywords?tab=ngrams"],
      ["/ads/keywords", "?asin=B0H9ZKYYHZ", null],
      ["/ads/proposals/exports", "", "/ads/proposals?tab=exports"],
      ["/ads/proposals", "?run=abc", null],
      // Private label's Suppliers & quotes → Suppliers (?type=), the candidate filter kept.
      ["/pl/suppliers", "", "/suppliers?type=pl"],
      ["/pl/suppliers", "?candidate=c1", "/suppliers?type=pl&candidate=c1"],
      ["/pl/suppliers", "?tab=quotes", "/suppliers?type=quotes"],
      ["/pl/quotes", "", "/suppliers?type=quotes"],
      // The wholesale Products list → Sourced products; /products alone is All products now.
      ["/products", "?verdict=buy", "/sourced-products?verdict=buy"],
      ["/products", "?run=abc&page=2", "/sourced-products?run=abc&page=2"],
      ["/products", "", null],
      ["/products/B0H9ZKYYHZ", "?record=1", "/sourced-products/B0H9ZKYYHZ?record=1"],
      ["/products/B0H9ZKYYHZ", "?tab=ads", null],
      ["/stock/orders", "", "/stock/purchases"],
    ];
    for (const [path, q, to] of cases) expect(movedTo(path, q), `${path}${q}`).toBe(to);
  });

  it("aren't in the menu any more", () => {
    const hrefs = NAV_ITEMS.flatMap((n) => [n.href, ...(n.tabs ?? []).map((t) => t.href)]);
    for (const m of MOVED) if (!m.tab) expect(hrefs, m.from).not.toContain(m.from);
  });
});
