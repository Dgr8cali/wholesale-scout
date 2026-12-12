"use client"

import Link from "next/link"
import { cn } from "@/lib/utils"

/**
 * Tabs that are pages: a row of links looking like the Tabs list, the current one marked
 * (aria-current="page"). For a family of pages (Wholesale's Runs, New run, Sourced products…) and
 * Settings' four tabs. Scrolls sideways on a phone rather than widening the page.
 */
export function LinkTabs({ items, active, label, className }: {
  items: { href: string; label: string }[]
  /** The href of the current one. */
  active: string | null
  label: string
  className?: string
}) {
  return (
    <nav aria-label={label} className={cn("max-w-full overflow-x-auto", className)}>
      <ul className="inline-flex w-fit items-center gap-0.5 rounded-lg bg-subtle p-[3px] text-muted-foreground">
        {items.map((t) => {
          const on = t.href === active
          return (
            <li key={t.href}>
              <Link href={t.href} aria-current={on ? "page" : undefined}
                className={cn(
                  "inline-flex h-[30px] items-center rounded-md border border-transparent px-3 text-sm font-medium whitespace-nowrap transition-all max-sm:min-h-11 hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring",
                  on && "bg-card text-primary-ink shadow-sm dark:border-border",
                )}>
                {t.label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
