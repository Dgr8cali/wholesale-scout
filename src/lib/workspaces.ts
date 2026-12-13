/**
 * The app's navigation, daily use first: Today, my products, advertising, money and stock, then
 * finding new products. One home per concept, no "More" toggles; Settings and Help sit at the bottom.
 * A menu item with `tabs` is a small family of pages (Wholesale, Private label, Suppliers, the two
 * Stock records pages): its tabs show under each of those pages' titles, as links. Pages with tabs
 * of their own (?tab=) list them in PAGE_TABS, for ⌘K. Pure: the shell, the command palette, the
 * page titles and the tests share it.
 *
 * The four workspaces (Wholesale, Private label, Ads, Stock) remain as the Help centre's sections.
 */

export type WorkspaceId = "wholesale" | "pl" | "ads" | "stock";

/** One of a menu item's pages, shown as a tab under the page title. */
export interface NavTab { href: string; label: string }

export interface NavItem {
  href: string;
  label: string;
  /** The pages it groups (the first is `href`): they keep it highlighted and show as tabs. */
  tabs?: NavTab[];
}

export interface NavGroup {
  id: "home" | "mine" | "ads" | "money" | "stock" | "find";
  /** The group's heading in the menu (none for Today). */
  label: string | null;
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  { id: "home", label: null, items: [{ href: "/", label: "Today" }] },
  { id: "mine", label: "Your products", items: [{ href: "/products", label: "All products" }] },
  {
    id: "ads", label: "Advertising", items: [
      { href: "/ads/proposals", label: "Proposals" },
      { href: "/ads/launch", label: "Campaigns and launch" },
      { href: "/ads/keywords", label: "Keywords" },
      { href: "/ads/automation", label: "Automation" },
    ],
  },
  { id: "money", label: "Money", items: [{ href: "/ads/profit", label: "Profit" }] },
  {
    id: "stock", label: "Stock", items: [
      { href: "/stock/levels", label: "Stock levels" },
      { href: "/stock/plan", label: "Restock and purchases", tabs: [{ href: "/stock/plan", label: "Plan" }, { href: "/stock/reorder", label: "Reorder" }, { href: "/stock/purchases", label: "Purchases" }] },
      { href: "/stock/movements", label: "Records", tabs: [{ href: "/stock/movements", label: "Movements" }, { href: "/stock/sales", label: "Sales" }, { href: "/stock/import", label: "Import" }] },
    ],
  },
  {
    id: "find", label: "Find products", items: [
      {
        href: "/runs", label: "Wholesale", tabs: [
          { href: "/runs", label: "Runs" },
          { href: "/new-run", label: "New run" },
          { href: "/sourced-products", label: "Sourced products" },
          { href: "/shortlist", label: "Shortlist" },
          { href: "/sellers", label: "Sellers" },
          { href: "/brands", label: "Brands" },
          { href: "/plan", label: "Order planner" },
        ],
      },
      { href: "/pl", label: "Private label", tabs: [{ href: "/pl", label: "Pipeline" }, { href: "/pl/candidates", label: "Candidates" }, { href: "/pl/niches", label: "Niches" }] },
      { href: "/suppliers", label: "Suppliers", tabs: [{ href: "/suppliers", label: "Suppliers" }, { href: "/find-suppliers", label: "Find suppliers" }] },
    ],
  },
];

/** Pinned at the bottom of the menu. */
export const FOOTER_NAV: NavItem[] = [
  { href: "/settings", label: "Settings" },
  { href: "/help", label: "Help" },
];

/** Every menu item, in menu order (Settings and Help last). */
export const NAV_ITEMS: NavItem[] = [...NAV.flatMap((g) => g.items), ...FOOTER_NAV];

/** Settings: four tabs, each with its sections (?tab= names the section; the tab follows from it). */
export const SETTINGS_GROUPS: { id: "general" | "sourcing" | "amazon" | "stock"; label: string; sections: { id: string; label: string }[] }[] = [
  { id: "general", label: "General", sections: [{ id: "business", label: "Business" }, { id: "appearance", label: "Appearance" }, { id: "security", label: "Security" }, { id: "notifications", label: "Notifications" }] },
  {
    id: "sourcing", label: "Sourcing", sections: [
      { id: "gates", label: "Gates" }, { id: "score", label: "Score" }, { id: "fees", label: "Fees" }, { id: "profiles", label: "Profiles" },
      { id: "waived", label: "Waived" }, { id: "ip", label: "IP risk" }, { id: "filters", label: "Filter sets" }, { id: "pl", label: "Private label" },
    ],
  },
  { id: "amazon", label: "Amazon", sections: [{ id: "amazon-ads", label: "Connections" }, { id: "reviews", label: "Review requests" }, { id: "reimbursements", label: "Reimbursements" }, { id: "amazon-rules", label: "Rules we depend on" }] },
  { id: "stock", label: "Stock", sections: [{ id: "stock", label: "Stock" }] },
];

/** The Settings tab a section (?tab=) belongs to. */
export const settingsGroupOf = (section: string) => SETTINGS_GROUPS.find((g) => g.sections.some((s) => s.id === section)) ?? null;

/** In-page tabs (?tab=, ?type=), for ⌘K: the address, its name and the page it's on. */
export const PAGE_TABS: { href: string; label: string; where: string }[] = [
  ...[["review", "To review"], ["exports", "Exports"], ["log", "Change log"], ["auto", "Auto runs"]].map(([t, l]) => ({ href: `/ads/proposals${t === "review" ? "" : `?tab=${t}`}`, label: l, where: "Proposals" })),
  ...[["launch", "Launch a product"], ["launches", "Launches"], ["sbsd", "Sponsored Brands and Display"], ["imports", "Imports"]].map(([t, l]) => ({ href: `/ads/launch${t === "launch" ? "" : `?tab=${t}`}`, label: l, where: "Campaigns and launch" })),
  ...[["search-terms", "Search terms"], ["finder", "Keyword finder"], ["ngrams", "N-grams"], ["negatives", "Negatives check"]].map(([t, l]) => ({ href: `/ads/keywords${t === "search-terms" ? "" : `?tab=${t}`}`, label: l, where: "Keywords" })),
  ...[["rules", "Rules"], ["settings", "Ad settings"], ["goals", "Goals"], ["dayparting", "Dayparting"], ["review", "Monthly AI review"]].map(([t, l]) => ({ href: `/ads/automation${t === "rules" ? "" : `?tab=${t}`}`, label: l, where: "Automation" })),
  { href: "/ads/profit?tab=reimbursements", label: "Reimbursements", where: "Profit" },
  ...[["wholesale", "Wholesale suppliers"], ["pl", "Private-label suppliers"], ["quotes", "Quotes"]].map(([t, l]) => ({ href: `/suppliers${t === "wholesale" ? "" : `?type=${t}`}`, label: l, where: "Suppliers" })),
  ...SETTINGS_GROUPS.flatMap((g) => g.sections.map((s) => ({ href: `/settings?tab=${s.id}`, label: s.label === g.label ? `${g.label} settings` : s.label, where: `Settings · ${g.label}` }))),
];

const under = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));

/** The menu item a page belongs to (its own, or the one whose tabs include it). */
export function navItemFor(path: string): NavItem | null {
  let best: NavItem | null = null, len = -1;
  for (const n of NAV_ITEMS) {
    for (const h of [n.href, ...(n.tabs ?? []).map((t) => t.href)]) {
      if (under(path, h) && h.length > len) { best = n; len = h.length; }
    }
  }
  return best;
}

/** The menu group a page belongs to (null for Settings and Help, and pages outside the menu). */
export function navGroupFor(path: string): NavGroup | null {
  const item = navItemFor(path);
  return item ? NAV.find((g) => g.items.includes(item)) ?? null : null;
}

/** The tab of `item` the page is on: the longest matching one (/pl/candidates/x is Candidates, not Pipeline). */
export function navTabFor(item: NavItem, path: string): NavTab | null {
  return (item.tabs ?? []).filter((t) => under(path, t.href)).sort((a, b) => b.href.length - a.href.length)[0] ?? null;
}

/** The Help centre's section a page belongs to; null for Home, Settings, Help and Your products. */
export function workspaceForPath(path: string): WorkspaceId | null {
  if (path === "/" || under(path, "/settings") || under(path, "/help") || under(path, "/products")) return null;
  if (under(path, "/pl")) return "pl";
  if (under(path, "/ads")) return "ads";
  if (under(path, "/stock")) return "stock";
  const find = NAV.find((g) => g.id === "find")!;
  return find.items.filter((i) => i.href !== "/pl").some((i) => (i.tabs ?? []).some((t) => under(path, t.href))) ? "wholesale" : null;
}

/** "Candidates · Find products · Wholesale Scout"; a page outside the groups is "Settings · Wholesale Scout". */
export function pageTitle(path: string, page: string | null | undefined): string {
  const item = navItemFor(path);
  const group = navGroupFor(path);
  // A page without breadcrumbs: its tab's name, else its menu item's.
  if (!page && item) page = navTabFor(item, path)?.label ?? item.label;
  const parts = [page, group?.label ?? null, "Wholesale Scout"].filter((x): x is string => !!x);
  // Never the same word twice in a row ("Stock · Stock").
  return parts.filter((p, i) => p !== parts[i - 1]).join(" · ");
}

/** Old addresses kept working (next.config redirects): /private-label to the Private label workspace. */
export const LEGACY_REDIRECTS = [
  { source: "/private-label", has: [{ type: "query" as const, key: "tab", value: "hunt" }], destination: "/pl/niche-hunt", permanent: false },
  { source: "/private-label", destination: "/pl/candidates", permanent: false },
  { source: "/ads", destination: "/products", permanent: false },
  { source: "/stock", destination: "/stock/levels", permanent: false },
];
