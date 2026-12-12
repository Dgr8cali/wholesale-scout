"use client";

import { CalendarCheckIcon, Clock3Icon, CrosshairIcon, ListFilterIcon, SlidersHorizontalIcon } from "lucide-react";
import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { AdsSettingsTab } from "@/components/ads/AdSettingsTab";
import { DaypartingTab } from "@/components/ads/DaypartingTab";
import { GoalBadge, GoalPresetsEditor } from "@/components/ads/GoalBits";
import { MonthlyReview } from "@/components/ads/MonthlyReview";
import { RulesTab } from "@/components/ads/RulesTab";
import { SectionTitle } from "@/components/ui/info-tip";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Goal } from "@/lib/ads/goals";
import { api } from "@/lib/ui/client";
import { useTab } from "@/lib/ui/useTab";

const TABS = ["rules", "settings", "goals", "dayparting", "review"] as const;
type Tab = (typeof TABS)[number];

const SUBTITLE: Record<Tab, string> = {
  rules: "The rules behind Proposals, with what each would propose now.",
  settings: "Target ACoS, bid smoothing, the AI review's schedule, and Apply: the kill switch, Auto-apply, limits and per-product caps.",
  goals: "Each product's goal and the presets behind them: the target ACoS from break-even, the bid ceiling, which rules act, budget and dayparting.",
  dayparting: "Bids by the hour, from each campaign's hourly data.",
  review: "Claude's review of a month, with three recommendations.",
};

export default function AutomationPage() {
  return <Suspense><Automation /></Suspense>;
}

/**
 * Advertising → Automation: everything that decides what WS proposes or changes on its own: the Rules
 * (thresholds, on/off, mode), Ad settings (with Apply: the kill switch, Auto-apply, limits and caps),
 * Goals, Dayparting and the Monthly AI review (which checks whether the rules' changes worked).
 */
function Automation() {
  const [tab, setTab] = useTab(TABS, ["month"]);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Automation"
        crumbs={[{ label: "Advertising", href: "/ads/proposals" }, { label: "Automation" }]}
        subtitle={SUBTITLE[tab]}
        info={<>
          <p>The rules run on the imported and pulled data whenever you import or open <Link className="link" href="/ads/proposals">Proposals</Link>; what they suggest waits for your approval unless a rule is on Auto, Auto-apply is on, and the Apply kill switch is on.</p>
          <p>A product&apos;s own target ACoS and goal are on its page; the default is on <b>Ad settings</b>. Connections to Amazon (Ads API, SP-API, profile, pulls) are in Settings → Amazon.</p>
        </>}
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="gap-6">
        <TabsList aria-label="Automation" className="max-w-full overflow-x-auto">
          <TabsTrigger value="rules" className="px-3"><ListFilterIcon /> Rules</TabsTrigger>
          <TabsTrigger value="settings" className="px-3"><SlidersHorizontalIcon /> Ad settings</TabsTrigger>
          <TabsTrigger value="goals" className="px-3"><CrosshairIcon /> Goals</TabsTrigger>
          <TabsTrigger value="dayparting" className="px-3"><Clock3Icon /> Dayparting</TabsTrigger>
          <TabsTrigger value="review" className="px-3"><CalendarCheckIcon /> Monthly AI review</TabsTrigger>
        </TabsList>
        <TabsContent value="rules"><RulesTab /></TabsContent>
        <TabsContent value="settings"><AdsSettingsTab /></TabsContent>
        <TabsContent value="goals" className="space-y-5"><ProductGoals /><GoalPresetsEditor /></TabsContent>
        <TabsContent value="dayparting"><DaypartingTab /></TabsContent>
        <TabsContent value="review"><MonthlyReview /></TabsContent>
      </Tabs>
    </div>
  );
}

/** Each product's goal, linking to its page (where it's changed, with a preview). */
function ProductGoals() {
  const [rows, setRows] = useState<{ asin: string; title: string | null; goal: Goal }[] | null>(null);
  useEffect(() => { api<{ rows: { asin: string; title: string | null; goal: Goal; ads: unknown }[] }>("/api/my-products").then((r) => setRows(r.rows.filter((x) => x.ads))).catch(() => setRows([])); }, []);
  return (
    <section className="panel space-y-3 p-4 sm:p-5">
      <SectionTitle title="Products and their goals">Change a product&apos;s goal on its page (Overview tab): it shows what would change first, and nothing is sent to Amazon.</SectionTitle>
      {!rows ? <Skeleton className="h-20 rounded-lg" /> : !rows.length ? <p className="text-sm text-muted-foreground">No product has ad campaigns yet.</p> : (
        <ul className="divide-y divide-divider">
          {rows.map((r) => (
            <li key={r.asin} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <Link className="link min-w-0 flex-1 truncate" href={`/products/${r.asin}`}>{r.title ?? r.asin}</Link>
              <span className="num text-xs text-muted-foreground">{r.asin}</span>
              <GoalBadge goal={r.goal} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
