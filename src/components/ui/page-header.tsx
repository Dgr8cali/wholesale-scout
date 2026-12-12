"use client"

import { usePathname } from "next/navigation"
import { useEffect, type ReactNode } from "react"

import { usePageCrumbs, usePageHeaderMounted, type Crumb } from "@/components/Crumbs"
import { InfoTip } from "@/components/ui/info-tip"
import { LinkTabs } from "@/components/ui/link-tabs"
import { navItemFor } from "@/lib/workspaces"
import { cn } from "@/lib/utils"

/**
 * The top of every page: the breadcrumb (shown above the title by the shell, from `crumbs`), the
 * title (the same words as the menu item), at most one subtitle line, an optional InfoTip for the
 * long explanation, and the page's primary action on the right. The primary action lives here only.
 * On a page of a menu item's family (Wholesale's Runs, New run, Sourced products…), the family's tabs
 * follow, as links.
 */
export function PageHeader({ title, subtitle, info, actions, crumbs, className }: {
  title: ReactNode
  subtitle?: ReactNode
  info?: ReactNode
  actions?: ReactNode
  crumbs?: Crumb[]
  className?: string
}) {
  usePageCrumbs(crumbs ?? null)
  usePageHeaderMounted()
  // The browser tab says the same as the breadcrumb, nearest first ("Beter · Brands · Wholesale ·
  // Wholesale Scout"), so a detail page is named after its record, not just its list.
  // ("Home" is the menu's group, not part of a page's name.)
  const tab = (crumbs ?? []).map((c) => c.label).filter((l) => l !== "Home").reverse()
  const docTitle = [...tab, "Wholesale Scout"].filter((p, i, a) => p !== a[i - 1]).join(" · ")
  useEffect(() => { if (tab.length) document.title = docTitle }, [docTitle, tab.length])
  return (
    <header data-slot="page-header" className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3", className)}>
      {/* At least 16rem before it shares the row: on a phone the actions wrap below instead of squeezing the title. */}
      <div className="min-w-0 flex-[1_1_16rem]">
        <div className="flex items-center gap-1.5">
          <h1 className="page-title">{title}</h1>
          {info && <InfoTip label={`About ${typeof title === "string" ? title : "this page"}`}>{info}</InfoTip>}
        </div>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground sm:truncate">{subtitle}</p>}
      </div>
      {actions && <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>}
      <FamilyTabs />
    </header>
  )
}

/** The tabs of the menu item this page belongs to, on the family's own pages (not their detail pages). */
function FamilyTabs() {
  const path = usePathname()
  const item = navItemFor(path)
  const here = item?.tabs?.find((t) => t.href === path)
  if (!item?.tabs || !here) return null
  return <LinkTabs items={item.tabs} active={here.href} label={item.label} className="basis-full" />
}
