import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { articles } from "./help/load";
import { workspaceOfArticle } from "./help/catalog";
import { FOOTER_NAV, NAV, NAV_ITEMS, navItemFor, navTabFor, PAGE_TABS, pageTitle, SETTINGS_GROUPS, settingsGroupOf, workspaceForPath } from "./workspaces";

/** Where next.config's redirects send a request: the first rule whose source (and query condition) matches. */
async function redirected(url: string): Promise<string | null> {
  const u = new URL(url, "https://app.test");
  for (const r of (await nextConfig.redirects!()) as { source: string; destination: string; has?: { type: string; key: string; value?: string }[] }[]) {
    if (r.source !== u.pathname) continue;
    if (r.has?.some((h) => h.type === "query" && u.searchParams.get(h.key) !== (h.value ?? u.searchParams.get(h.key)))) continue;
    if (r.has?.some((h) => h.type === "query" && !u.searchParams.has(h.key))) continue;
    // Next carries the query string across to the destination.
    return `${r.destination}${u.search}`;
  }
  return null;
}

describe("navigation", () => {
  it("is daily use first: Today, my products, advertising, money, stock, then finding products", () => {
    expect(NAV.map((g) => [g.label, g.items.map((n) => n.label)])).toEqual([
      [null, ["Today"]],
      ["Your products", ["All products"]],
      ["Advertising", ["Proposals", "Campaigns and launch", "Keywords", "Automation"]],
      ["Money", ["Profit"]],
      ["Stock", ["Stock levels", "Restock and purchases", "Records"]],
      ["Find products", ["Wholesale", "Private label", "Suppliers"]],
    ]);
    expect(FOOTER_NAV.map((n) => n.label)).toEqual(["Settings", "Help"]);
    // About fifteen links, no More toggles.
    expect(NAV_ITEMS.length).toBe(15);
    const tabs = (label: string) => NAV_ITEMS.find((n) => n.label === label)!.tabs!.map((t) => t.label);
    expect(tabs("Wholesale")).toEqual(["Runs", "New run", "Sourced products", "Shortlist", "Sellers", "Brands", "Order planner"]);
    expect(tabs("Private label")).toEqual(["Pipeline", "Candidates", "Niches"]);
    expect(tabs("Suppliers")).toEqual(["Suppliers", "Find suppliers"]);
    expect(tabs("Restock and purchases")).toEqual(["Plan", "Reorder", "Purchases"]);
    expect(tabs("Records")).toEqual(["Movements", "Sales", "Import"]);
  });

  it("links only to pages that exist, each menu item once", () => {
    const items = NAV_ITEMS.map((n) => n.href);
    expect(new Set(items).size).toBe(items.length);
    const all = [...items, ...NAV_ITEMS.flatMap((n) => (n.tabs ?? []).map((t) => t.href)), ...PAGE_TABS.map((t) => t.href)].map((h) => h.split("?")[0]);
    for (const h of all) expect(existsSync(`src/app${h === "/" ? "" : h}/page.tsx`), h).toBe(true);
  });

  it("highlights the menu item a page belongs to, its tabs and detail pages included", () => {
    expect(navItemFor("/")?.label).toBe("Today");
    expect(navItemFor("/products/B0ABC12345")?.label).toBe("All products");
    expect(navItemFor("/sourced-products/B0ABC12345")?.label).toBe("Wholesale");
    expect(navItemFor("/plan")?.label).toBe("Wholesale");
    expect(navItemFor("/pl/candidates/abc")?.label).toBe("Private label");
    expect(navItemFor("/find-suppliers")?.label).toBe("Suppliers");
    expect(navItemFor("/suppliers/123")?.label).toBe("Suppliers");
    expect(navItemFor("/stock/purchases")?.label).toBe("Restock and purchases");
    expect(navItemFor("/stock/sales")?.label).toBe("Records");
    expect(navItemFor("/ads/automation")?.label).toBe("Automation");
    expect(navItemFor("/settings")?.label).toBe("Settings");
    const pl = navItemFor("/pl/candidates/abc")!;
    expect(navTabFor(pl, "/pl/candidates/abc")?.label).toBe("Candidates");
    expect(navTabFor(pl, "/pl")?.label).toBe("Pipeline");
  });

  it("lists every page's own tabs for ⌘K, and Settings' four tabs with their sections", () => {
    const hrefs = PAGE_TABS.map((t) => t.href);
    for (const h of ["/ads/keywords?tab=finder", "/ads/keywords?tab=ngrams", "/ads/keywords?tab=negatives", "/ads/automation?tab=settings", "/ads/automation?tab=goals", "/ads/automation?tab=dayparting", "/ads/automation?tab=review", "/ads/launch?tab=imports", "/ads/proposals?tab=log", "/suppliers?type=quotes", "/settings?tab=amazon-ads", "/settings?tab=reimbursements", "/ads/profit?tab=reimbursements"]) expect(hrefs, h).toContain(h);
    expect(PAGE_TABS.find((t) => t.href === "/ads/automation?tab=review")?.label).toBe("Monthly AI review");
    expect(SETTINGS_GROUPS.map((g) => [g.label, g.sections.map((s) => s.id)])).toEqual([
      ["General", ["business", "appearance", "security", "notifications"]],
      ["Sourcing", ["gates", "score", "fees", "profiles", "waived", "ip", "filters", "pl"]],
      ["Amazon", ["amazon-ads", "reviews", "reimbursements", "amazon-rules"]],
      ["Stock", ["stock"]],
    ]);
    expect(settingsGroupOf("ip")?.id).toBe("sourcing");
    expect(settingsGroupOf("security")?.id).toBe("general");
  });

  it("knows which Help section a page belongs to; Today, Your products, Settings and Help belong to all", () => {
    expect(workspaceForPath("/runs/abc")).toBe("wholesale");
    expect(workspaceForPath("/sourced-products/B0ABC12345")).toBe("wholesale");
    expect(workspaceForPath("/find-suppliers")).toBe("wholesale");
    expect(workspaceForPath("/pl/candidates")).toBe("pl");
    expect(workspaceForPath("/ads/automation")).toBe("ads");
    expect(workspaceForPath("/stock/levels")).toBe("stock");
    for (const p of ["/", "/products", "/products/B0ABC12345", "/settings", "/help", "/help/pages/runs"]) expect(workspaceForPath(p)).toBeNull();
  });

  it("titles browser tabs page · group · app", () => {
    expect(pageTitle("/pl/candidates", "Candidates")).toBe("Candidates · Find products · Wholesale Scout");
    expect(pageTitle("/ads/automation", null)).toBe("Automation · Advertising · Wholesale Scout");
    expect(pageTitle("/ads/profit", null)).toBe("Profit · Money · Wholesale Scout");
    expect(pageTitle("/plan", null)).toBe("Order planner · Find products · Wholesale Scout");
    expect(pageTitle("/settings", "Settings")).toBe("Settings · Wholesale Scout");
    expect(pageTitle("/", null)).toBe("Today · Wholesale Scout");
  });

  it("redirects the old Private label addresses, keeping ?c=", async () => {
    expect(await redirected("/private-label")).toBe("/pl/candidates");
    expect(await redirected("/private-label?c=abc-123")).toBe("/pl/candidates?c=abc-123");
    expect(await redirected("/private-label?tab=hunt")).toBe("/pl/niche-hunt?tab=hunt");
    // /pl is the pipeline board now.
    expect(await redirected("/pl")).toBeNull();
    expect(await redirected("/ads")).toBe("/products");
    expect(await redirected("/stock")).toBe("/stock/levels");
    expect(await redirected("/pl/candidates")).toBeNull();
  });

  it("groups Help articles under Wholesale, Private label, Ads and General", () => {
    expect(workspaceOfArticle("gates/demand", null)).toBe("wholesale");
    expect(workspaceOfArticle("pages/runs", "/runs")).toBe("wholesale");
    expect(workspaceOfArticle("pages/products", "/sourced-products")).toBe("wholesale");
    expect(workspaceOfArticle("pages/private-label", "/pl")).toBe("pl");
    expect(workspaceOfArticle("pages/settings", "/settings")).toBe("general");
    expect(workspaceOfArticle("concepts/niche-hunt", null, "pl")).toBe("pl");
    const by = (w: string) => articles().filter((a) => a.workspace === w).map((a) => a.slug);
    expect(by("pl")).toEqual(expect.arrayContaining(["pages/private-label", "concepts/niche-hunt"]));
    expect(by("ads")).toEqual(expect.arrayContaining(["pages/ads", "howto/ads-importing-reports"]));
    expect(by("stock")).toEqual(expect.arrayContaining(["pages/stock"]));
    expect(by("general")).toEqual(expect.arrayContaining(["getting-started", "pages/home", "pages/settings", "pages/help", "pages/extension", "reference/glossary"]));
    expect(by("wholesale")).toEqual(expect.arrayContaining(["pages/runs", "gates/demand", "concepts/fees", "howto/waive-a-gate"]));
  });
});
