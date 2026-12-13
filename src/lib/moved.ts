/**
 * Pages merged into others: each old address answers with a permanent redirect (308) to its new
 * home and tab, keeping the rest of its query string (?asin=, ?seller=, ?run=…). Pure: the proxy,
 * the tests and the docs share it. A rule with `tab` matches only that ?tab=; one with `has` only
 * when that query key is there; `drop` names old query keys the new page has no use for.
 */
export interface Moved {
  from: string;
  /** Only when the old address had this ?tab= ("" = no ?tab= at all). */
  tab?: string;
  /** Only when the old address had this query key. */
  has?: string;
  /** The new path, with its ?tab= when it has tabs. `:asin` takes the old ?asin= (dropped from the query). */
  to: string;
  /** Old query keys left behind (the new tab always replaces an old ?tab=). */
  drop?: string[];
}

export const MOVED: Moved[] = [
  // 1. Wholesale → New run: one page, a tab per source.
  { from: "/upload", to: "/new-run?tab=upload" },
  { from: "/check", to: "/new-run?tab=check" },
  { from: "/qogita", to: "/new-run?tab=qogita" },
  { from: "/hunt", to: "/new-run?tab=hunt" },
  { from: "/sellers/scan", to: "/new-run?tab=seller" },
  // 2. Favourites + Watchlist → Shortlist (the same starred products; two tabs of tools).
  { from: "/favourites", to: "/shortlist?tab=products" },
  { from: "/watchlist", to: "/shortlist?tab=watching" },
  // 3. Niche Hunt → Niches → Find niches.
  { from: "/pl/niche-hunt", to: "/pl/niches?tab=find" },
  // 4. The Ads dashboard (navigation reorganised, Dec 2026): a product's section → its product page;
  // the import sheet and the imports history → Campaigns and launch → Imports; the rest → All products.
  { from: "/ads/dashboard", tab: "imports", to: "/ads/launch?tab=imports" },
  { from: "/ads/dashboard", has: "import", to: "/ads/launch?tab=imports" },
  { from: "/ads/dashboard", has: "asin", to: "/products/:asin", drop: ["tab", "type"] },
  { from: "/ads/dashboard", to: "/products", drop: ["tab", "type"] },
  { from: "/ads/imports", to: "/ads/launch?tab=imports" },
  // 5. Ads → Listings → All products (the same listings, with their ads, stock and profit).
  { from: "/ads/listings", to: "/products" },
  // 6. Rules, Ad settings, Dayparting and the monthly AI review → Automation.
  { from: "/ads/rules", tab: "settings", to: "/ads/automation?tab=settings" },
  { from: "/ads/rules", to: "/ads/automation", drop: ["tab"] },
  { from: "/settings", tab: "ads", to: "/ads/automation?tab=settings" },
  { from: "/ads/dayparting", to: "/ads/automation?tab=dayparting" },
  { from: "/ads/review", to: "/ads/automation?tab=review" },
  // 7. Search terms + Keywords → one Keywords page. A product's keyword bank → its product page.
  { from: "/ads/search-terms", tab: "ngrams", to: "/ads/keywords?tab=ngrams" },
  { from: "/ads/search-terms", tab: "all", to: "/ads/keywords", drop: ["tab"] },
  { from: "/ads/search-terms", has: "asin", to: "/products/:asin?tab=keywords" },
  { from: "/ads/search-terms", to: "/ads/keywords", drop: ["tab"] },
  { from: "/ads/ngrams", to: "/ads/keywords?tab=ngrams" },
  // 8. Bulk exports → the Exports tab of Proposals.
  { from: "/ads/proposals/exports", to: "/ads/proposals?tab=exports" },
  // 9. Tracker + Stock → Orders → Stock → Purchases (the same purchase records, shown once).
  { from: "/tracker", to: "/stock/purchases" },
  { from: "/stock/orders", to: "/stock/purchases" },
  // 10. Private label's Suppliers & quotes → Suppliers, one page for both kinds (?type=).
  { from: "/pl/suppliers", tab: "quotes", to: "/suppliers?type=quotes" },
  { from: "/pl/suppliers", to: "/suppliers?type=pl", drop: ["tab"] },
  { from: "/pl/quotes", to: "/suppliers?type=quotes" },
];

const ASIN = /^[A-Z0-9]{10}$/;

/** Where an old address now lives (path + query), or null when it hasn't moved. */
export function movedTo(path: string, search: string): string | null {
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const q = new URLSearchParams(search);
  // A candidate below the Candidates list (?c=) → its own page. The browser keeps a
  // #suppliers / #listing anchor across the redirect, and the page opens that tab.
  const c = clean === "/pl/candidates" ? q.get("c") : null;
  if (c && /^[\w-]{1,64}$/.test(c)) {
    q.delete("c");
    const rest = q.toString();
    return `/pl/candidates/${c}${rest ? `?${rest}` : ""}`;
  }
  // The wholesale Products list (filters in its query) → Sourced products; /products alone is All products now.
  // A wholesale product's "Record a purchase" link (?record=1) → its sourcing page.
  if (clean === "/products" && q.size) return `/sourced-products?${q}`;
  const p = /^\/products\/([A-Za-z0-9]{10})$/.exec(clean);
  if (p && q.has("record")) return `/sourced-products/${p[1]}?${q}`;

  const rule = MOVED.find((m) => m.from === clean
    && (m.tab === undefined || (m.tab === "" ? !q.has("tab") : q.get("tab") === m.tab))
    && (m.has === undefined || q.has(m.has)));
  if (!rule) return null;
  const [path0, toQuery = ""] = rule.to.split("?");
  let toPath = path0;
  if (toPath.includes(":asin")) {
    const asin = (q.get("asin") ?? "").trim().toUpperCase();
    if (!ASIN.test(asin)) return movedTo(clean, `?${[...q].filter(([k]) => k !== "asin").map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`);
    toPath = toPath.replace(":asin", asin);
    q.delete("asin");
  }
  const out = new URLSearchParams(toQuery);
  // The old address's own query comes along (less what it drops); the new tab wins over an old ?tab=,
  // and a rule for one old tab leaves that ?tab= behind.
  for (const [k, v] of q) if (!(k === "tab" && (out.has("tab") || rule.tab !== undefined)) && !rule.drop?.includes(k)) out.append(k, v);
  const s = out.toString();
  return s ? `${toPath}?${s}` : toPath;
}
