"use client";

import {
  BanknoteIcon, HistoryIcon, KeyRoundIcon, LayoutDashboardIcon, MegaphoneIcon, PackageIcon, ShieldCheckIcon, StarIcon, UsersIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AdTypeSplit } from "@/components/ads/AdTypeBits";
import { ExplainPanel } from "@/components/ads/AiPanels";
import { ChangeLogTab } from "@/components/ads/ChangeLogTab";
import { RecentEdits } from "@/components/ads/DirectEdit";
import { GoalPanel, type GoalSuggestion } from "@/components/ads/GoalBits";
import { KeywordBank } from "@/components/ads/KeywordBank";
import { ListingGuardPanel } from "@/components/ads/ListingGuardPanel";
import { ListingOptimiser } from "@/components/products/ListingOptimiser";
import { ListingKeywordsPanel } from "@/components/ads/ListingKeywordsPanel";
import { ListingWatchPanel } from "@/components/ads/ListingWatchPanel";
import { ReviewsPanel } from "@/components/ads/ReviewsPanel";
import { SearchTermsTable } from "@/components/ads/SearchTermsTable";
import { usePageCrumbs, usePageHeaderMounted } from "@/components/Crumbs";
import {
  AsinTile, CampaignTable, countsFor, day, FetchStock, gbp, KeywordTable, ListingHealth, Metric, n0, PlanLine, ProductHead, profitTone, type AsinRow, type Dash, type Plan,
} from "@/components/products/ProductAds";
import { EmptyState, ErrorState } from "@/components/States";
import { DateRangePicker, defaultRange } from "@/components/ui/date-range-picker";
import { NextSteps } from "@/components/today/NextSteps";
import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/ui/info-tip";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { KpiSkeleton, PanelSkeleton, TableSkeleton } from "@/components/ui/skeletons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { rangeDates, rangeLabel, rangeQuery, ukToday, type DateRange } from "@/lib/dateRange";
import type { MyProductRow, ProductProfit } from "@/lib/server/myProducts";
import { COVER_DAYS, FBA_FAST_DAYS, fbaCoverTone, type GuardThresholds } from "@/lib/stock/cover";
import type { TodayView } from "@/lib/server/nextSteps";
import { api } from "@/lib/ui/client";
import { useTab } from "@/lib/ui/useTab";
import { CompetitorsPanel } from "./CompetitorsPanel";
import { MarketSharePanel } from "./MarketSharePanel";
import { VisibilityPanel } from "./VisibilityPanel";

export const PRODUCT_TABS = ["overview", "ads", "keywords", "listing", "competitors", "reviews", "stock", "profit", "history"] as const;
type Tab = (typeof PRODUCT_TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  overview: "Overview", ads: "Ads", keywords: "Keywords", listing: "Listing & Buy Box", competitors: "Competitors", reviews: "Reviews", stock: "Stock", profit: "Profit", history: "History",
};
const TAB_ICON: Record<Tab, React.ReactNode> = {
  overview: <LayoutDashboardIcon />, ads: <MegaphoneIcon />, keywords: <KeyRoundIcon />, listing: <ShieldCheckIcon />, competitors: <UsersIcon />, reviews: <StarIcon />,
  stock: <PackageIcon />, profit: <BanknoteIcon />, history: <HistoryIcon />,
};

interface Mine { rows: MyProductRow[]; profitFrom: string; profitTo: string; profitKnown: boolean }

/**
 * A product of mine (/products/[asin]): everything about it in tabs, with a switcher to the others.
 * Overview (key figures, goal, launch plan, Explain this product, its next steps), Ads (campaigns,
 * keywords with their edit pencils, placements, recent edits), Keywords (its search terms, keyword
 * bank and listing keywords), Listing & Buy Box, Reviews, Stock, Profit and History (its change log).
 */
export function ProductPage({ asin }: { asin: string }) {
  const router = useRouter();
  const [tab, setTab] = useTab(PRODUCT_TABS);
  const [d, setD] = useState<Dash | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<Dash>("/api/ads/dashboard").then((x) => { setD(x); setError(null); }).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<Mine>("/api/my-products").then(setMine).catch(() => setMine({ rows: [], profitFrom: "", profitTo: "", profitKnown: false })); }, []);
  const [suggestions, setSuggestions] = useState<GoalSuggestion[]>([]);
  useEffect(() => { api<{ suggestions: GoalSuggestion[] }>("/api/ads/goals/suggestions").then((r) => setSuggestions(r.suggestions)).catch(() => setSuggestions([])); }, [d]);

  const a = d?.asins.find((x) => x.asin === asin);
  const plan = d?.plans.find((p) => p.asin === asin);
  const row = mine?.rows.find((r) => r.asin === asin);
  const look = d?.looks?.[asin];
  const title = look?.title ?? a?.title ?? row?.title ?? asin;
  usePageCrumbs([{ label: "All products", href: "/products" }, { label: title }]);
  usePageHeaderMounted();
  useEffect(() => { document.title = `${title} · Your products · Wholesale Scout`; }, [title]);

  const campaigns = useMemo(() => (d?.campaigns ?? []).filter((c) => countsFor(c, asin)), [d, asin]);
  const list = (mine?.rows ?? []).map((r) => ({ asin: r.asin, title: r.title }));
  const others = list.some((p) => p.asin === asin) ? list : [{ asin, title }, ...list];
  const switcher = (
    <label className="space-y-1"><span className="field-label">Product</span>
      <NativeSelect value={asin} className="max-w-72" aria-label="Switch product"
        onChange={(e) => router.push(`/products/${e.target.value}${tab === "overview" ? "" : `?tab=${tab}`}`)}>
        {others.map((p) => <NativeSelectOption key={p.asin} value={p.asin}>{p.title ? `${p.title.slice(0, 44)} · ${p.asin}` : p.asin}</NativeSelectOption>)}
      </NativeSelect>
    </label>
  );

  if (error) return <ErrorState title="Couldn't load the product" message={error} onRetry={load} />;
  const sub = a ? `${a.campaigns} campaign${a.campaigns === 1 ? "" : "s"} · ${day(a.from)} – ${day(a.to)} · ${a.phase} · ${targetLine(a, plan)}`
    : plan ? `launching at ${gbp(plan.input.price)} · no campaign data imported yet` : "No ad campaigns yet";

  return (
    <div className="space-y-6">
      {d ? <ProductHead asin={asin} look={look} sub={sub} stock={d.stock[asin]} goal={a?.goal} onSaved={load} switcher={switcher} />
        : <div className="space-y-2"><h1 className="page-title">{title}</h1><KpiSkeleton /></div>}
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="gap-6">
        <TabsList aria-label="Product" className="max-w-full overflow-x-auto">
          {PRODUCT_TABS.map((t) => <TabsTrigger key={t} value={t} className="px-3">{TAB_ICON[t]} {TAB_LABEL[t]}</TabsTrigger>)}
        </TabsList>

        <TabsContent value="overview" className="space-y-5">
          {!d ? <><KpiSkeleton /><PanelSkeleton lines={4} /></> : (
            <>
              {a && <GoalPanel asin={asin} state={a.goal} suggestion={suggestions.find((s) => s.asin === asin) ?? null} onChanged={load} />}
              {plan && <PlanLine plan={plan} />}
              {a ? <AsinTile a={a} campaigns={campaigns} onSaved={load} /> : <NoAds asin={asin} launching={!!plan} />}
              {a?.insights && <ListingHealth h={a.insights.health} />}
              <ExplainPanel asin={asin} />
              <ProductSteps asin={asin} />
            </>
          )}
        </TabsContent>

        <TabsContent value="ads" className="space-y-5">
          {!d ? <TableSkeleton rows={6} /> : !a && !campaigns.length ? <NoAds asin={asin} launching={!!plan} /> : (
            <>
              {a && <AdTypeSplit split={a.byType} shared={a.shared} />}
              <CampaignTable rows={campaigns} onSaved={load} />
              <KeywordTable rows={d.keywords.filter((k) => k.asin === asin)} onSaved={load} />
              <RecentEdits asin={asin} refresh={d} onChanged={load} />
            </>
          )}
        </TabsContent>

        <TabsContent value="keywords" className="space-y-5">
          <VisibilityPanel asin={asin} />
          <MarketSharePanel asin={asin} />
          <ListingKeywordsPanel asin={asin} />
          <section className="space-y-3">
            <SectionTitle title="Keyword bank">Every term worth knowing for this product, with what to do about it: Add as exact and Add as negative queue approved proposals.</SectionTitle>
            <KeywordBank asin={asin} />
          </section>
          {d && (
            <section className="space-y-3">
              <SectionTitle title={<>Search terms <span className="num">({d.terms.filter((t) => t.asin === asin).length})</span></>}>Every customer search the product&apos;s ads matched, with its status against the target.</SectionTitle>
              <SearchTermsTable key={asin} rows={d.terms.filter((t) => t.asin === asin)} campaigns={d.campaigns} />
            </section>
          )}
          <p className="text-sm text-muted-foreground">More for this product on Keywords: <Link className="link" href={`/ads/keywords?tab=finder&asin=${asin}`}>Keyword finder</Link> · <Link className="link" href={`/ads/keywords?tab=ngrams&asin=${asin}`}>N-grams</Link> · <Link className="link" href={`/ads/keywords?tab=negatives&asin=${asin}`}>Negatives check</Link></p>
        </TabsContent>

        <TabsContent value="listing" className="space-y-5">
          <ListingOptimiser asin={asin} />
          <ListingWatchPanel asin={asin} withSettings={!a} />
          <ListingGuardPanel asin={asin} />
        </TabsContent>

        <TabsContent value="competitors"><CompetitorsPanel asin={asin} /></TabsContent>

        <TabsContent value="reviews"><ReviewsPanel asin={asin} /></TabsContent>

        <TabsContent value="stock" className="space-y-4">
          <StockTab asin={asin} d={d} row={row} onFetched={load} />
        </TabsContent>

        <TabsContent value="profit" className="space-y-4">
          <ProfitTab asin={asin} profitAfterAds={a?.profitAfterAds ?? null} adsSpan={a?.from && a.to ? rangeDates({ from: a.from, to: a.to }) : null} />
        </TabsContent>

        <TabsContent value="history" className="space-y-3">
          <p className="text-sm text-muted-foreground">Every change to this product&apos;s ads and goal, newest first. Undo puts the old value back.</p>
          <ChangeLogTab asin={asin} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** A product with no ad data yet: where to start. */
function NoAds({ asin, launching }: { asin: string; launching: boolean }) {
  return (
    <EmptyState icon={<MegaphoneIcon />} title={launching ? "Launching: no campaign data yet" : "No ad campaigns for this product yet"}
      action={<Button variant="secondary" asChild><Link href={`/ads/launch?asin=${asin}`}>Open Campaigns and launch</Link></Button>}>
      Launch its campaigns, or import a bulk export that has them (Campaigns and launch → Imports).
    </EmptyState>
  );
}

/** Today's next steps that are about this product. */
function ProductSteps({ asin }: { asin: string }) {
  const [view, setView] = useState<TodayView | null>(null);
  const load = useCallback(() => api<TodayView>("/api/today").then(setView).catch(() => setView(null)), []);
  useEffect(() => { load(); }, [load]);
  const steps = (view?.steps ?? []).filter((s) => s.cta.href.includes(`/products/${asin}`) || s.id.includes(asin));
  if (!steps.length) return null;
  return (
    <section className="space-y-3">
      <SectionTitle title="Next steps for this product">From Today&apos;s list: only the ones about this product.</SectionTitle>
      <NextSteps steps={steps} next={null} onChange={load} />
    </section>
  );
}

const days = (c: number | null) => (c == null || c >= 9999 ? "—" : c < 10 ? c.toFixed(1) : String(Math.round(c)));
const fbaCoverClass = (c: number | null, guard?: GuardThresholds) => ({ bad: "text-danger", warn: "text-warn-ink", none: undefined })[fbaCoverTone(c, guard) ?? "none"];

function StockTab({ asin, d, row, onFetched }: { asin: string; d: Dash | null; row: MyProductRow | undefined; onFetched: () => void }) {
  const s = d?.stock[asin];
  if (!d) return <KpiSkeleton />;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <FetchStock onDone={onFetched} />
        <Link className="link text-sm" href="/stock/levels">Stock levels →</Link>
        <Link className="link text-sm" href="/stock/reorder">Reorder →</Link>
      </div>
      {!s && !row?.stock ? <p className="panel p-4 text-sm text-muted-foreground">No FBA inventory for this ASIN in the last sync, and no stock recorded for it in Stock.</p> : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3 lg:grid-cols-7">
          <Metric label="In stock" value={n0(s?.total ?? row?.stock?.total)} sub="FBA sellable, reserved and inbound + your own" />
          <Metric label="FBA sellable" value={n0(s?.fulfillable ?? row?.stock?.fbaSellable)} sub={s?.updatedAt ? `as of ${new Date(s.updatedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : undefined} />
          <Metric label="Inbound" value={n0(s?.inbound ?? row?.stock?.inbound)} />
          <Metric label="Self-ship and TikTok" value={n0((s?.home ?? 0) + (s?.tiktok_fbt ?? 0))} sub="from Stock's records" />
          <Metric label="Units a day" value={s?.unitsPerDay != null ? s.unitsPerDay.toFixed(2) : row?.stock ? row.stock.perDay.toFixed(2) : "—"} sub="last 30 days" />
          <Metric label="Days of cover" value={days(s?.daysOfCover ?? row?.stock?.daysOfCover ?? null)} sub={`total: in stock ÷ units a day, last ${COVER_DAYS} days`} />
          <Metric label="Days at FBA" value={days(s?.fbaDaysOfCover ?? row?.stock?.fbaDaysOfCover ?? null)} sub={`FBA sellable ÷ FBA units a day, the faster of ${FBA_FAST_DAYS} and ${COVER_DAYS} days: the stock guard reads this`} cls={fbaCoverClass(s?.fbaDaysOfCover ?? row?.stock?.fbaDaysOfCover ?? null, s?.guard)} />
        </div>
      )}
    </>
  );
}

/** The target ACoS the rules use today and where it comes from: the goal, TACoS mode, a manual target or the default, and the launch plan's week. */
function targetLine(a: AsinRow, plan: Plan | undefined): string {
  const src = a.targetSource?.text ?? "the product's target";
  const today = ukToday();
  let week = "";
  if (plan && plan.start_date <= today && a.phase === "launch") {
    const n = Math.floor((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${plan.start_date.slice(0, 10)}T12:00:00Z`)) / (7 * 86_400_000)) + 1;
    const cur = [...plan.plan].reverse().find((p) => p.from <= today);
    week = `, launch plan week ${n}${cur ? ` (${cur.title})` : ""}`;
  }
  return `target ACoS today ${(a.targetAcos * 100).toFixed(0)}% from ${src}${week}`;
}

interface RangeProfit { range: DateRange; known: boolean; profit: ProductProfit | null }

/** Settlement profit over a range (the same figures All products shows for that range), and the ads' own profit. */
function ProfitTab({ asin, profitAfterAds, adsSpan }: { asin: string; profitAfterAds: number | null; adsSpan: string | null }) {
  const [range, setRange] = useState<DateRange>(defaultRange);
  const [r, setR] = useState<RangeProfit | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<RangeProfit>(`/api/products/${asin}/profit?${rangeQuery(range)}`).then((x) => { if (live) { setR(x); setError(null); } }).catch((e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [asin, range]);
  const p = r?.profit;
  const label = rangeLabel(r?.range ?? range);
  const dates = rangeDates(r?.range ?? range);
  return (
    <>
      <DateRangePicker value={range} onChange={setRange} label="Profit over" />
      {error ? <ErrorState title="Couldn't load profit" message={error} /> : !r ? <KpiSkeleton /> : !r.known ? <p className="panel p-4 text-sm text-muted-foreground">No settlements read from Amazon yet: profit needs SP-API finances (Profit → Refresh).</p> : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
          <Metric label={`Profit · ${label}`} value={gbp(p?.profit ?? 0)} cls={profitTone(p?.profit ?? 0)} sub={dates} />
          <Metric label={`Sales · ${label}`} value={gbp(p?.sales ?? 0)} sub={`${n0(p?.units ?? 0)} units · ${dates}`} />
          <Metric label={`Amazon fees · ${label}`} value={gbp(p?.fees ?? 0)} sub={dates} />
          <Metric label={`Ad spend · ${label}`} value={gbp(p?.adSpend ?? 0)} sub={dates} />
          <Metric label={`Landed cost · ${label}`} value={gbp(p?.landed ?? 0)} sub={dates} />
          <Metric label="Units with no landed cost" value={n0(p?.missingCostUnits ?? 0)} sub={p?.missingCostUnits ? "their cost is left out: profit is overstated" : "every unit costed"} />
          <Metric label="Profit after ads (ads' own sales)" value={gbp(profitAfterAds)} cls={profitTone(profitAfterAds)} sub={`every imported ad day${adsSpan ? `, ${adsSpan}` : ""}`} />
        </div>
      )}
      <p className="text-sm text-muted-foreground">Profit comes from Amazon&apos;s settlements after fees, landed cost and ad spend: the same figure All products shows for the same range. Profit after ads counts only the sales the ads claimed, over every imported ad day. Week by week, order by order and the account&apos;s costs are on <Link className="link" href="/ads/profit">Profit</Link>.</p>
    </>
  );
}
