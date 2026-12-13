"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, Fragment, useContext, useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { CommandPaletteButton, CommandPaletteProvider } from "@/components/CommandPalette";
import { Logo } from "@/components/Logo";
import { AskScoutProvider } from "@/components/today/AskScout";
import { NAV_ICON } from "@/components/navIcons";
import { FOOTER_NAV, NAV, navGroupFor, navItemFor, navTabFor, type NavGroup, type NavItem } from "@/lib/workspaces";
import { cn } from "@/lib/utils";
import { CrumbsProvider, useCrumbs, useHasPageHeader } from "@/components/Crumbs";
import { QogitaCartButton, QogitaCartProvider } from "@/components/QogitaCart";
import { ThemeToggle } from "@/components/ThemeToggle";
import { HelpButton } from "@/components/help/HelpButton";
import { HelpProvider } from "@/components/help/HelpPanel";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarGroupToggle, SidebarHeader, SidebarInset,
  SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";
import { StatusChip } from "@/components/ui/status-chip";
import type { ShellCheck, ShellData } from "@/app/api/shell/route";
import { api } from "@/lib/ui/client";
import { Button } from "@/components/ui/button";

/** The menu item a page belongs to is highlighted: its own page, its tabs' pages, and their detail pages. */
const isActive = (n: NavItem, path: string) => navItemFor(path) === n;

/** The top bar's checks and the sidebar's counts, refreshed every minute and on focus. */
const ShellCtx = createContext<{ data: ShellData | null; down: boolean }>({ data: null, down: false });

function ShellDataProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<ShellData | null>(null);
  const [down, setDown] = useState(false);
  useEffect(() => {
    const load = () => api<ShellData>("/api/shell").then((d) => { setData(d); setDown(false); }).catch(() => setDown(true));
    load();
    const t = setInterval(load, 60_000);
    window.addEventListener("focus", load);
    return () => { clearInterval(t); window.removeEventListener("focus", load); };
  }, []);
  return <ShellCtx.Provider value={{ data, down }}>{children}</ShellCtx.Provider>;
}

/** Each section's colour: its heading and its items' icons (labels stay the text colour; Today, Settings and Help are plain). */
const SECTION_TONE: Record<NavGroup["id"], string | undefined> = {
  home: undefined, mine: "text-nav-mine", ads: "text-nav-ads", money: "text-nav-money", stock: "text-nav-stock", find: "text-nav-find",
};

/* Find products, open or closed, remembered per browser. */
const FIND_KEY = "ws.nav.find";
const findListeners = new Set<() => void>();
const readFind = () => { try { return localStorage.getItem(FIND_KEY) === "open"; } catch { return false; } };
function writeFind(open: boolean) {
  try { localStorage.setItem(FIND_KEY, open ? "open" : "closed"); } catch { /* private mode: just this page */ }
  findListeners.forEach((l) => l());
}
const subscribeFind = (l: () => void) => {
  findListeners.add(l);
  window.addEventListener("storage", l);
  return () => { findListeners.delete(l); window.removeEventListener("storage", l); };
};

function NavLink({ n, path, tone }: { n: NavItem; path: string; tone?: string }) {
  const Icon = NAV_ICON[n.href];
  const count = useContext(ShellCtx).data?.counts[n.href] ?? 0;
  const { isMobile, setOpenMobile } = useSidebar();
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={isActive(n, path)} tooltip={count ? `${n.label} (${count})` : n.label}>
        <Link href={n.href} onClick={() => isMobile && setOpenMobile(false)}>
          {Icon && <Icon className={tone} />}
          <span>{n.label}</span>
        </Link>
      </SidebarMenuButton>
      {count > 0 && <SidebarMenuBadge className="num rounded-full bg-primary-soft text-primary-ink">{count}</SidebarMenuBadge>}
    </SidebarMenuItem>
  );
}

function AppSidebar() {
  const path = usePathname();
  // On a phone the menu is a drawer: any move to another page (a menu item, the logo, ⌘K) closes it.
  const { isMobile, setOpenMobile } = useSidebar();
  useEffect(() => { if (isMobile) setOpenMobile(false); }, [path, isMobile, setOpenMobile]);
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="gap-3 md:gap-2">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild size="lg" tooltip="Wholesale Scout">
              <Link href="/">
                <Logo size={32} />
                <span className="truncate font-semibold tracking-tight">Wholesale Scout</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <CommandPaletteButton />
      </SidebarHeader>
      <SidebarContent>
        {NAV.map((g) => g.id === "find" ? <FindGroup key={g.id} g={g} path={path} /> : (
          // 16px above each heading, 4px under it; 8px under Today.
          <SidebarGroup key={g.id} className={g.label ? "pt-4 pb-0 md:pt-4 md:pb-0" : "pb-2 md:pb-2"}>
            {g.label && <SidebarGroupLabel className={cn("mb-1", SECTION_TONE[g.id])}>{g.label}</SidebarGroupLabel>}
            <SidebarGroupContent><SidebarMenu>{g.items.map((n) => <NavLink key={n.href} n={n} path={path} tone={SECTION_TONE[g.id]} />)}</SidebarMenu></SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      {/* Settings and Help side by side from md up (stacked when the menu is icons only), so the menu fits 700px of height. */}
      <SidebarFooter className="border-t border-sidebar-border md:py-1">
        <SidebarMenu className="md:flex-row md:gap-1 md:group-data-[collapsible=icon]:flex-col md:[&>li]:min-w-0 md:[&>li]:flex-1">{FOOTER_NAV.map((n) => <NavLink key={n.href} n={n} path={path} />)}</SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

/**
 * Find products: closed unless opened (remembered in this browser), and open while the page is one of its own.
 * Collapsing it there holds until you leave the page. With the menu as icons, its items always show.
 */
function FindGroup({ g, path }: { g: NavGroup; path: string }) {
  const stored = useSyncExternalStore(subscribeFind, readFind, () => false);
  const inside = navGroupFor(path)?.id === g.id;
  const [closedOn, setClosedOn] = useState<string | null>(null);
  const open = inside ? closedOn !== path : stored;
  const toggle = () => {
    if (inside) setClosedOn(open ? path : null);
    writeFind(!open);
  };
  const id = "nav-find-products";
  // Open on one of its pages: keep the highlighted item in view (the menu scrolls a little with it open).
  useEffect(() => { if (inside && open) document.querySelector(`#${id} [data-active=true]`)?.scrollIntoView({ block: "nearest" }); }, [inside, open, path]);
  return (
    <SidebarGroup className="pt-4 pb-0 md:pt-4 md:pb-0">
      <SidebarGroupToggle aria-expanded={open} aria-controls={id} onClick={toggle} className={cn("mb-1 h-11 md:-mt-1 md:mb-0 md:h-6 group-data-[collapsible=icon]:invisible", SECTION_TONE[g.id])}>
        {g.label}
        <ChevronRightIcon aria-hidden className={cn("transition-transform", open && "rotate-90")} />
      </SidebarGroupToggle>
      <SidebarGroupContent id={id} className={cn(!open && "hidden group-data-[collapsible=icon]:block")}>
        <SidebarMenu>{g.items.map((n) => <NavLink key={n.href} n={n} path={path} tone={SECTION_TONE[g.id]} />)}</SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** One chip for every integration: "All systems OK", or how many need you, with the list in a popover. */
function StatusPopover() {
  const { data, down } = useContext(ShellCtx);
  if (!data && !down) return null;
  const issues = down ? 1 : data!.issues;
  const checks: ShellCheck[] = down ? [{ key: "api", label: "The app's server", ok: false, detail: "Didn't answer: check your connection or the deployment" }] : data!.checks;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-auto rounded-full p-0 hover:bg-transparent max-sm:min-h-11" aria-label={issues ? `${issues} issue${issues === 1 ? "" : "s"}: show` : "All systems OK: show"}>
          <StatusChip tone={issues ? "warn" : "good"}>
            {issues ? <>{issues}<span className="hidden sm:inline"> issue{issues === 1 ? "" : "s"}</span></> : <span className="hidden sm:inline">All systems OK</span>}
          </StatusChip>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] p-0">
        <p className="border-b border-divider px-4 py-3 text-xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">Systems</p>
        <ul className="divide-y divide-divider">
          {checks.map((c) => (
            <li key={c.key} className="flex items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{c.href ? <Link href={c.href} className="hover:underline">{c.label}</Link> : c.label}</p>
                <p className="text-meta text-muted-foreground">{c.detail}</p>
              </div>
              <StatusChip tone={c.ok === null ? "neutral" : c.ok ? "good" : "warn"} className="mt-0.5">{c.ok === null ? "Info" : c.ok ? "OK" : "Check"}</StatusChip>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The page's name: its last breadcrumb, else its menu label. Left out when the page shows its own PageHeader. */
function TopTitle() {
  const crumbs = useCrumbs();
  const path = usePathname();
  const hasHeader = useHasPageHeader();
  if (hasHeader) return null;
  const nav = navItemFor(path);
  const title = crumbs.length ? crumbs[crumbs.length - 1].label : nav ? navTabFor(nav, path)?.label ?? nav.label : undefined;
  return title ? <p className="min-w-0 truncate text-sm font-medium">{title}</p> : null;
}

/** The breadcrumb, above the page's title. */
function PageCrumbs() {
  const crumbs = useCrumbs();
  if (crumbs.length < 2) return null;
  return (
    <Breadcrumb className="mb-2 min-w-0 overflow-hidden">
      <BreadcrumbList className="flex-nowrap text-meta">
        {crumbs.map((c, i) => (
          <Fragment key={i}>
            {i > 0 && <BreadcrumbSeparator />}
            <BreadcrumbItem className={i === crumbs.length - 1 ? "min-w-0" : "flex-none"}>
              {c.href && i < crumbs.length - 1
                ? <BreadcrumbLink asChild><Link href={c.href}>{c.label}</Link></BreadcrumbLink>
                : <BreadcrumbPage className="truncate">{c.label}</BreadcrumbPage>}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/** The grouped sidebar (collapsible to icons; a drawer on phones), the top bar, the breadcrumb and the page. */
export function AppShell({ defaultOpen, qogita, children }: { defaultOpen: boolean; qogita: boolean; children: ReactNode }) {
  // The sign-in page and the connect-an-app consent page stand alone: no sidebar, and none of the shell's data.
  const path = usePathname();
  if (path === "/login" || path === "/oauth/authorize") return <main className="flex min-h-dvh items-center justify-center px-4 py-10">{children}</main>;
  return (
    <ShellDataProvider>
    <QogitaCartProvider enabled={qogita}>
    <CrumbsProvider>
    <HelpProvider>
    <AskScoutProvider>
    <CommandPaletteProvider>
      <SidebarProvider defaultOpen={defaultOpen} style={{ "--sidebar-width": "15rem", "--sidebar-width-icon": "4rem" } as CSSProperties}>
        <AppSidebar />
        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-30 flex h-14 flex-none items-center gap-2 border-b border-border bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:px-6">
            <SidebarTrigger className="-ml-1 size-9" aria-label="Menu" />
            <TopTitle />
            <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
              <StatusPopover />
              <QogitaCartButton />
              <HelpButton />
              <ThemeToggle />
            </div>
          </header>
          <div className="mx-auto w-full max-w-[1400px] min-w-0 flex-1 px-4 pt-6 pb-[calc(2rem+env(safe-area-inset-bottom))] lg:px-8 lg:py-8">
            <PageCrumbs />
            {children}
          </div>
        </SidebarInset>
      </SidebarProvider>
    </CommandPaletteProvider>
    </AskScoutProvider>
    </HelpProvider>
    </CrumbsProvider>
    </QogitaCartProvider>
    </ShellDataProvider>
  );
}
