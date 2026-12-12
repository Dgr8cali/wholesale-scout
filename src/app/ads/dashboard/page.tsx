"use client";

import { ChevronRightIcon, FileUpIcon, HistoryIcon, KeyRoundIcon, LayoutDashboardIcon, MegaphoneIcon } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { InfoTip, SectionTitle } from "@/components/ui/info-tip";
import { Kpi } from "@/components/ui/kpi";
import { PageHeader } from "@/components/ui/page-header";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTab } from "@/lib/ui/useTab";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Sparkline } from "@/components/results/Sparkline";
import { ProductPicker, useAdsProduct } from "@/components/ads/ProductPicker";
import { ProductThumb } from "@/components/ProductThumb";
import { canTakeKeywords } from "@/lib/ads/destination";
import type { Ratios, TermStatus, Totals } from "@/lib/ads/metrics";
import { api } from "@/lib/ui/client";
import { cn } from "@/lib/utils";
import { KeywordBankPanel } from "@/components/ads/KeywordBank";
import { ListingKeywordsPanel } from "@/components/ads/ListingKeywordsPanel";
import { ReviewsPanel } from "@/components/ads/ReviewsPanel";
import { ListingWatchPanel, WatchSettingsForm } from "@/components/ads/ListingWatchPanel";
import { ListingGuardPanel } from "@/components/ads/ListingGuardPanel";
import { TextButton } from "@/components/ui/text-button";
import { ChipToggle } from "@/components/ui/chip-toggle";
import { ListButton } from "@/components/ui/list-button";
import { KpiSkeleton, PanelSkeleton, TableSkeleton } from "@/components/ui/skeletons";
import dynamic from "next/dynamic";
import { ExplainPanel, TargetsPanel } from "@/components/ads/AiPanels";
import { BidStateForm, BulkBidBar, CampaignDetailButton, EditButton, RecentEdits } from "@/components/ads/DirectEdit";
import { AdTypeFilter, AdTypeSplit, AdTypeTag, isAdTypeFilter, type AdTypeFilterValue } from "@/components/ads/AdTypeBits";
import type { AdType, Share, ShareBasis, TypeSplit } from "@/lib/ads/adType";
import { GoalBadge, GoalPanel, type GoalState, type GoalSuggestion } from "@/components/ads/GoalBits";

// The Import sheet and the imports history load when they're opened (the AI panels are on the
// first screen, so they load with the page: lazily, their request would wait for their code).
const ImportFlow = dynamic(() => import("@/components/ads/ImportFlow").then((m) => m.ImportFlow));
const ImportsHistory = dynamic(() => import("@/components/ads/ImportFlow").then((m) => m.ImportsHistory), { loading: () => <TableSkeleton rows={6} columns={5} /> });

interface Economics {
  price: number; fees: number | null; landed: number | null; priceSource: "manual" | "keepa" | "ads" | null; referralCategory: string;
  referral: number | null; fba: number | null; storage: number | null; returns: number | null; sizeKnown: boolean; margin: number | null; breakEvenAcos: number | null; needs: string[];
}
interface Insights {
  period: string; tacos: number | null; organicShare: number | null; share30: { value: number; period: string } | null; reviews: number | null; suggestTacos: boolean;
  split: { adUnits: number; totalUnits: number | null; adSales: number; totalSales: number | null };
  breakEvenTacos: number | null; optimise: "acos" | "tacos"; targetTacos: number | null; acosForTacos: { acos: number; adShare: number | null; capped: boolean } | null;
  health: { status: "ok" | "problem" | "not enough data"; message: string; problems: string[] };
}
interface AsinRow { asin: string; title: string | null; campaigns: number; totals: Totals; ratios: Ratios; economics: Economics; phase: "launch" | "steady"; targetAcos: number; profitAfterAds: number | null; from: string | null; to: string | null; insights?: Insights; harvestCampaignId: string | null; autoApply?: boolean; autoApplyDays?: number[];
  byType?: Record<AdType, TypeSplit>; shared?: { campaign: string; name: string; share: number; basis: ShareBasis }[]; goal?: GoalState }
interface CampaignRow {
  id: string; campaign_id: string | null; name: string; state: string | null; targeting: string | null; asin: string | null; asin_source: string | null;
  totals: Totals | null; ratios: Ratios | null; source: string | null; from: string | null; to: string | null; breakEvenAcos: number | null; targetAcos: number; profitAfterAds: number | null;
  bidding_strategy: string | null; budget: number | null; keywords: number; negatives: number; advertised: string[];
  adType?: AdType; mainAsin?: string | null; shares?: Share[]; asins?: string[] | null;
  placements: { placement: string; percentage: number | null; totals: Totals; ratios: Ratios; from: string | null; to: string | null }[];
}
interface Matched { text: string; matchType: string | null; clicks: number; cost: number; orders: number }
interface TermRow { campaign: string; campaignName: string; term: string; asin: string | null; totals: Totals; ratios: Ratios; status: TermStatus; why: string; from: string; to: string; breakEvenAcos: number | null; targetAcos: number; matched: Matched[] }
interface Stock { fulfillable: number; inbound: number; home?: number; tiktok_fbt?: number; total?: number; unitsPerDay: number | null; daysOfCover: number | null; source: string; updatedAt: string | null }
interface Plan { asin: string; start_date: string; input: { price: number; headTerms: string[] }; plan: { from: string; to: string | null; title: string; detail: string }[]; batch_id: string | null }
interface KeywordRow { keywordId: string; campaign: string; campaignName: string; adType?: AdType; asin: string | null; text: string; matchType: string; bid: number | null; state: string | null; clicks: number; cost: number; orders: number; sales: number; ranks: { position: number | null; page: number | null; checkedAt: string }[] }
interface Dash { settings: { targetAcos: number; cpc: number; cpcAuto: boolean }; adType?: AdTypeFilterValue; typeCounts?: Partial<Record<AdType, number>>; asins: AsinRow[]; campaigns: CampaignRow[]; terms: TermRow[]; imports: number; stock: Record<string, Stock>; plans: Plan[]; keywords: KeywordRow[];
  looks: Record<string, { title: string | null; image: string | null; candidate?: string | null }>; archived: { id: string; name: string; campaign_id: string | null; state: string | null }[] }

const gbp = (v: number | null | undefined) => (v == null ? "—" : `${v < 0 ? "−" : ""}£${Math.abs(v).toFixed(2)}`);
const pct = (v: number | null | undefined, dp = 1) => (v == null ? "—" : `${(v * 100).toFixed(dp)}%`);
const n0 = (v: number | null | undefined) => (v == null ? "—" : Math.round(v).toLocaleString("en-GB"));
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");

/** ACoS against the target and break-even: green at or under the target, amber up to break-even, red over it. */
function acosTone(acos: number | null, target: number, breakEven: number | null) {
  if (acos == null) return "";
  if (acos <= target) return "text-success";
  if (breakEven != null && acos > breakEven) return "text-danger";
  return "text-warn-ink";
}
const profitTone = (v: number | null) => (v == null ? "" : v >= 0 ? "text-success" : "text-danger");

const SOURCE_LABEL: Record<string, string> = {
  campaign: "bulk export or campaign report", campaign_daily: "daily report", grid: "Campaign Manager export (range unknown)", search_term: "search terms summed",
};

/** Ads → Dashboard: per ASIN, per campaign and per search term, with break-even ACoS beside the actual. */
export default function AdsDashboardPage() {
  return <Suspense><AdsDashboard /></Suspense>;
}

const TABS = ["overview", "imports"] as const;
type Tab = (typeof TABS)[number];

function AdsDashboard() {
  const [d, setD] = useState<Dash | null>(null);
  const [error, setError] = useState<string | null>(null);
  const params = useSearchParams();
  const router = useRouter();
  // ?type=SB (the ad-type filter) narrows every figure on the page; all by default.
  const typeParam = params.get("type");
  const adType: AdTypeFilterValue = isAdTypeFilter(typeParam) ? typeParam : "all";
  const setAdType = (t: AdTypeFilterValue) => {
    const q = new URLSearchParams(params.toString());
    if (t === "all") q.delete("type"); else q.set("type", t);
    router.replace(q.size ? `/ads/dashboard?${q}` : "/ads/dashboard", { scroll: false });
  };
  const load = useCallback(() => api<Dash>(`/api/ads/dashboard${adType === "all" ? "" : `?adType=${adType}`}`).then(setD).catch((e: Error) => setError(e.message)), [adType]);
  useEffect(() => { load(); }, [load]);
  // ?asin= (the product picker) and ?type= belong to the Overview tab but survive a trip to the history.
  const [tab, setTab] = useTab(TABS, ["asin", "type"]);
  // ?import=1 (⌘K's Import ads bulk file, the empty states) opens the import sheet; closing it drops the flag.
  const [importing, setImportingState] = useState(() => params.get("import") === "1");
  const setImporting = (open: boolean) => {
    setImportingState(open);
    if (!open && params.has("import")) {
      const q = new URLSearchParams(params.toString());
      q.delete("import");
      router.replace(q.size ? `/ads/dashboard?${q}` : "/ads/dashboard", { scroll: false });
    }
  };
  const [imported, setImported] = useState(0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        crumbs={[{ label: "Ads", href: "/ads/dashboard" }, { label: "Dashboard" }]}
        subtitle={d ? `${adType === "all" ? "Sponsored Products, Brands and Display" : AD_LABEL[adType]} from ${d.imports} import${d.imports === 1 ? "" : "s"} and the Ads API, product by product.` : "Product by product."}
        info={<>
          <p>ACoS is green at or under the target, amber up to break-even, red past it.{d ? ` Default target ACoS ${d.settings.targetAcos}% (Ads → Rules → Ad settings, or per product).` : ""}</p>
          <p><b>Import</b> takes the bulk export from Amazon Ads (Campaign manager → Bulk operations, with the search term data): campaigns, placements, ad groups, keywords with their IDs and bids, negatives, product ads (which map campaigns to ASINs) and search terms. CSV reports still work: Search term, Campaign, the Campaign Manager grid, and the daily Campaign and Placement reports, which the Bid up, Budget and Revive rules need. Importing the same data again doesn&apos;t double it.</p>
        </>}
        actions={<Button onClick={() => setImporting(true)}><FileUpIcon /> Import</Button>}
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="gap-6">
        <TabsList aria-label="Dashboard">
          <TabsTrigger value="overview" className="px-3"><LayoutDashboardIcon /> Overview</TabsTrigger>
          <TabsTrigger value="imports" className="px-3"><HistoryIcon /> Imports history</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          {error ? <ErrorState title="Couldn't load Ads" message={error} onRetry={load} />
            : !d ? <div className="space-y-4"><KpiSkeleton /><PanelSkeleton lines={6} /><TableSkeleton rows={6} /></div>
            : !d.campaigns.length && adType !== "all" ? (
              <EmptyState icon={<MegaphoneIcon />} title={`No ${AD_LABEL[adType]} campaigns`} action={<Button variant="secondary" onClick={() => setAdType("all")}>Show all ad types</Button>}>
                WS reads Sponsored Brands and Display campaigns from the Ads API once a day.
              </EmptyState>
            ) : !d.campaigns.length ? (
              <EmptyState icon={<FileUpIcon />} title="No ad data yet" action={<Button variant="secondary" onClick={() => setImporting(true)}><FileUpIcon /> Import</Button>}>
                Import the bulk export from Amazon Ads; <Link className="link" href="/help/ads-playbook">the playbook</Link> covers the rest.
              </EmptyState>
            ) : <Dashboard d={d} load={load} adType={adType} setAdType={setAdType} />}
        </TabsContent>
        <TabsContent value="imports"><ImportsHistory refresh={imported} /></TabsContent>
      </Tabs>
      <Sheet open={importing} onOpenChange={setImporting}>
        <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-3xl">
          <SheetHeader>
            <SheetTitle>Import Amazon Ads data</SheetTitle>
            <SheetDescription>The bulk export (.xlsx) or CSV reports. Nothing is imported until you confirm.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6"><ImportFlow onImported={() => { load(); setImported((n) => n + 1); }} /></div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

const AD_LABEL: Record<AdType, string> = { SP: "Sponsored Products", SB: "Sponsored Brands", SD: "Sponsored Display" };
/** A campaign counts towards a product when it's mapped to it or (SB showing several) shares its spend with it. */
const countsFor = (c: CampaignRow, asin: string) => c.asin === asin || (!c.asin && !!c.shares?.some((s) => s.asin === asin));

/** One section per product (picked, or all), then the campaigns no product owns, then the archived ones. */
function Dashboard({ d, load, adType, setAdType }: { d: Dash; load: () => void; adType: AdTypeFilterValue; setAdType: (t: AdTypeFilterValue) => void }) {
  const unmapped = d.campaigns.filter((c) => !c.asin && !c.shares?.length);
  const launchOnly = d.plans.filter((p) => !d.asins.some((a) => a.asin === p.asin));
  const products = [...d.asins.map((a) => ({ asin: a.asin, title: d.looks?.[a.asin]?.title ?? a.title })), ...launchOnly.map((p) => ({ asin: p.asin, title: d.looks?.[p.asin]?.title ?? null }))];
  const [pick, setPick] = useAdsProduct(products.map((p) => p.asin));
  const shown = (asin: string) => !pick || pick === asin;
  const unlisted = !!pick && !products.some((p) => p.asin === pick);
  // Goal changes the launch plans suggest (a new phase), shown on their product.
  const [suggestions, setSuggestions] = useState<GoalSuggestion[]>([]);
  useEffect(() => { api<{ suggestions: GoalSuggestion[] }>("/api/ads/goals/suggestions").then((r) => setSuggestions(r.suggestions)).catch(() => setSuggestions([])); }, [d]);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-2">
        {(products.length > 1 || unlisted) && <ProductPicker products={products} value={pick} onChange={setPick} />}
        <AdTypeFilter value={adType} onChange={setAdType} counts={d.typeCounts} className="pb-1" />
        <FetchStock onDone={load} />
      </div>

      {unlisted && (
        <div className="panel space-y-3 p-4">
          <p className="text-sm text-muted-foreground"><span className="num">{pick}</span> has no ads data yet: no imported campaign and no launch plan. <TextButton onClick={() => setPick("")}>Show all products</TextButton></p>
          {/^[A-Z0-9]{10}$/.test(pick) && <><ListingWatchPanel asin={pick} withSettings /><ListingGuardPanel asin={pick} /></>}
        </div>
      )}
      {!products.length && <p className="panel p-4 text-sm text-muted-foreground">No campaign is linked to a product yet: assign one below. Then see <Link className="link" href="/help/ads-playbook">Ads: the playbook</Link> for the weekly loop.</p>}
      {d.asins.filter((a) => shown(a.asin)).map((a) => (
        <ProductSection key={a.asin} asin={a.asin} look={d.looks?.[a.asin]} stock={d.stock[a.asin]} plan={d.plans.find((p) => p.asin === a.asin)} onSaved={load} goal={a.goal}
          sub={`${a.campaigns} campaign${a.campaigns === 1 ? "" : "s"} · ${day(a.from)} – ${day(a.to)} · ${a.phase} · target ACoS ${pct(a.targetAcos, 0)}`}>
          <GoalPanel asin={a.asin} state={a.goal} suggestion={suggestions.find((s) => s.asin === a.asin) ?? null} onChanged={load} />
          <AsinTile a={a} campaigns={d.campaigns.filter((c) => countsFor(c, a.asin))} onSaved={load} />
          <AdTypeSplit split={a.byType} shared={a.shared} />
          {a.insights && <ListingHealth h={a.insights.health} />}
          <ExplainPanel asin={a.asin} />
          <ListingWatchPanel asin={a.asin} />
          <ListingGuardPanel asin={a.asin} />
          <ReviewsPanel asin={a.asin} />
          <ListingKeywordsPanel asin={a.asin} />
          <KeywordBankPanel asin={a.asin} />
          <CampaignTable rows={d.campaigns.filter((c) => countsFor(c, a.asin))} onSaved={load} />
          <KeywordTable rows={d.keywords.filter((k) => k.asin === a.asin)} onSaved={load} />
          <RecentEdits asin={a.asin} refresh={d} onChanged={load} />
          <p className="text-sm"><Link className="link font-medium" href={`/ads/search-terms?tab=all&asin=${a.asin}`}>Search terms (<span className="num">{d.terms.filter((t) => t.asin === a.asin).length}</span>) →</Link> <span className="text-muted-foreground">with their status, the n-grams and the keyword bank</span></p>
        </ProductSection>
      ))}
      {launchOnly.filter((p) => shown(p.asin)).map((p) => (
        <ProductSection key={p.asin} asin={p.asin} look={d.looks?.[p.asin]} stock={d.stock[p.asin]} plan={p} onSaved={load} sub={`launching at ${gbp(p.input.price)} · no campaign data imported yet`} />
      ))}

      <UnassignedSection campaigns={unmapped} onSaved={load} />
      {d.archived.length > 0 && (
        <details className="panel px-4 py-3 text-sm">
          <summary className="cursor-pointer font-medium">Archived campaigns ({d.archived.length})</summary>
          <p className="mt-1 text-xs text-muted-foreground">Left out of the dashboard and the rules. Their data stays.</p>
          <ul className="mt-2 space-y-1">{d.archived.map((c) => (
            <li key={c.id} className="flex items-center gap-2">{c.name} <span className="text-xs text-muted-foreground">{c.state}</span>
              <Button size="sm" variant="ghost" onClick={async () => { await api(`/api/ads/campaigns/${c.id}`, { method: "PATCH", json: { archived: false } }); load(); }}>Unarchive</Button></li>
          ))}</ul>
        </details>
      )}
    </div>
  );
}

/** A product: title, ASIN and image, stock, launch plan; open, its figures, campaigns, keywords and search terms. */
function ProductSection({ asin, look, sub, stock, plan, onSaved, goal, children }: { asin: string; look?: { title: string | null; image: string | null; candidate?: string | null }; sub: string; stock: Stock | undefined; plan: Plan | undefined; onSaved: () => void; goal?: GoalState; children?: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const fetchLook = async () => {
    setBusy(true);
    try {
      const r = await api<{ tokensUsed: number; found: boolean }>(`/api/ads/products/${asin}/keepa`, { method: "POST" });
      toast[r.found ? "success" : "error"](r.found ? `Title and image from Keepa (${r.tokensUsed} token${r.tokensUsed === 1 ? "" : "s"})` : "Keepa doesn't have this ASIN");
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="icon-sm" variant="ghost" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={open ? "Collapse" : "Expand"}>
          <ChevronRightIcon className={cn("text-muted-foreground transition-transform", open && "rotate-90")} />
        </Button>
        <ProductThumb url={look?.image} asin={asin} title={look?.title ?? null} brand={null} size={44} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="section-title">{look?.title ?? asin}</h2>
            <a className="link num text-xs" href={`https://www.amazon.co.uk/dp/${asin}`} target="_blank" rel="noreferrer">{asin}</a>
            <StockChip s={stock} />
            {goal && <GoalBadge goal={goal.goal} />}
          </div>
          <div className="text-meta text-muted-foreground">{sub}{look?.candidate && <> · <Link href={`/pl/candidates/${look.candidate}`} className="link">Private label candidate →</Link></>}</div>
        </div>
        {(!look?.image || !look?.title) && <Button size="sm" variant="secondary" loading={busy} onClick={fetchLook} title="Keepa: title, image, size and weight">Title and image (1 token)</Button>}
      </div>
      {open && (
        <>
          {plan && <PlanLine plan={plan} />}
          {children}
        </>
      )}
    </section>
  );
}

interface Match { asin: string; title: string | null; image: string | null; source: string }

/** Campaigns no product owns: find the product by ASIN or name (free), check it, assign; or archive. */
function UnassignedSection({ campaigns, onSaved }: { campaigns: CampaignRow[]; onSaved: () => void }) {
  if (!campaigns.length) return null;
  return (
    <section className="panel space-y-3 p-4">
      <div>
        <SectionTitle title={<>Campaigns without a product <span className="num">({campaigns.length})</span></>}>
          <p>They don&apos;t count towards any product until you assign one. Search by ASIN or by words of the title (Ads products, your wholesale products, Niche Hunt and Keepa&apos;s cache: free).</p>
          <p>Archive the ones you don&apos;t care about: they leave the dashboard and the rules.</p>
        </SectionTitle>
        <p className="text-meta text-muted-foreground">Assign each to the product it advertises, or archive it.</p>
      </div>
      <div className="divide-y divide-divider rounded-lg border border-border">
        {campaigns.map((c) => <UnassignedRow key={c.id} c={c} onSaved={onSaved} />)}
      </div>
    </section>
  );
}

function UnassignedRow({ c, onSaved }: { c: CampaignRow; onSaved: () => void }) {
  const [q, setQ] = useState("");
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [chosen, setChosen] = useState<Match | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) return;
    const t = setTimeout(() => api<{ matches: Match[] }>(`/api/ads/products/search?q=${encodeURIComponent(q.trim())}`).then((r) => setMatches(r.matches)).catch(() => setMatches([])), 250);
    return () => clearTimeout(t);
  }, [q]);
  const searching = q.trim().length >= 2;
  const isAsin = /^[A-Z0-9]{10}$/i.test(q.trim());
  const keepa = async () => {
    setBusy(true);
    try {
      const asin = q.trim().toUpperCase();
      const r = await api<{ found: boolean; tokensUsed: number }>(`/api/ads/products/${asin}/keepa`, { method: "POST" });
      if (!r.found) { toast.error("Keepa doesn't have that ASIN"); return; }
      const s = await api<{ matches: Match[] }>(`/api/ads/products/search?q=${asin}`);
      setMatches(s.matches);
      setChosen(s.matches.find((m) => m.asin === asin) ?? null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const assign = async () => {
    if (!chosen) return;
    try {
      await api(`/api/ads/campaigns/${c.id}`, { method: "PATCH", json: { asin: chosen.asin } });
      toast.success(`"${c.name}" now counts towards ${chosen.title ?? chosen.asin}`);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const archive = async () => {
    await api(`/api/ads/campaigns/${c.id}`, { method: "PATCH", json: { archived: true } });
    toast.success(`"${c.name}" archived`);
    onSaved();
  };
  return (
    <div className="space-y-2 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium">{c.name}</div>
          <div className="text-xs text-muted-foreground">{[c.state, c.targeting, c.totals ? `${n0(c.totals.clicks)} clicks, ${gbp(c.totals.cost)} spent, ${n0(c.totals.orders)} orders` : "no figures", c.advertised.length ? `product ads: ${c.advertised.join(", ")}` : null].filter(Boolean).join(" · ")}</div>
        </div>
        <Input className="h-8 w-full sm:w-64" placeholder="ASIN or product name" value={q} onChange={(e) => { setQ(e.target.value); setChosen(null); }} aria-label={`Find the product for ${c.name}`} />
        <Button size="sm" variant="ghost" onClick={archive}>Archive</Button>
      </div>
      {c.advertised.length > 1 && !q && (
        <div className="flex flex-wrap gap-1 text-xs"><span className="text-muted-foreground">Its product ads:</span>{c.advertised.map((a) => <ChipToggle pressed={false} onPressedChange={() => setQ(a)} key={a} className="num" onClick={() => setQ(a)}>{a}</ChipToggle>)}</div>
      )}
      {searching && matches && !chosen && (
        <div className="space-y-1">
          {matches.map((m) => (
            <ListButton key={m.asin} onClick={() => setChosen(m)} className="py-1">
              <ProductThumb url={m.image} asin={m.asin} title={m.title} brand={null} size={28} />
              <span className="min-w-0 flex-1 truncate">{m.title ?? <span className="text-muted-foreground">no title yet</span>}</span>
              <span className="num text-xs">{m.asin}</span><span className="text-xs text-muted-foreground">{m.source}</span>
            </ListButton>
          ))}
          {!matches.length && <p className="px-2 text-xs text-muted-foreground">Nothing in the app matches.{isAsin ? "" : " Try the ASIN."}</p>}
          {isAsin && !matches.some((m) => m.asin === q.trim().toUpperCase() && m.title) && (
            <Button size="sm" variant="secondary" loading={busy} onClick={keepa}>Look up {q.trim().toUpperCase()} on Keepa (1 token)</Button>
          )}
        </div>
      )}
      {chosen && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-subtle p-2 text-sm">
          <ProductThumb url={chosen.image} asin={chosen.asin} title={chosen.title} brand={null} size={44} />
          <div className="min-w-0 flex-1"><div className="font-medium">{chosen.title ?? "No title yet"}</div><div className="num text-xs text-muted-foreground">{chosen.asin} · {chosen.source}</div></div>
          <Button size="sm" variant="secondary" onClick={assign}>Assign to this product</Button>
          <Button size="sm" variant="ghost" onClick={() => setChosen(null)}>Back</Button>
        </div>
      )}
    </div>
  );
}

/** A product figure as a Kpi tile: the value in mono, coloured when it's judged (ACoS, profit). */
function Metric({ label, value, sub, cls }: { label: string; value: string; sub?: string; cls?: string }) {
  return <Kpi label={label} value={<span className={cn("num", cls)}>{value}</span>} hint={sub} />;
}

/** Days of cover: red under 3, amber under 10, plain to 21, green above. */
function StockChip({ s }: { s: Stock | undefined }) {
  if (!s) return <StatusChip tone="neutral" title="No FBA inventory for this ASIN in the last sync">Stock unknown</StatusChip>;
  const d = s.daysOfCover;
  const tone: Tone = d == null ? "neutral" : d < 3 ? "bad" : d < 10 ? "warn" : d <= 21 ? "neutral" : "good";
  const days = d == null ? "—" : d >= 9999 ? "no sales" : `${d < 10 ? d.toFixed(1) : Math.round(d)} days`;
  return (
    <StatusChip tone={tone} className="cursor-help"
      title={`${s.fulfillable} fulfillable at FBA${s.inbound ? `, ${s.inbound} inbound` : ""}${s.home || s.tiktok_fbt ? `; ${s.home ?? 0} self-ship, ${s.tiktok_fbt ?? 0} TikTok FBT (Stock)` : ""}; ${s.unitsPerDay != null ? `${s.unitsPerDay.toFixed(2)} units a day` : "no sales rate"} (${s.source})${s.updatedAt ? `; stock as of ${new Date(s.updatedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}`}>
      {s.total ?? s.fulfillable} in stock · {days} of cover
    </StatusChip>
  );
}

function FetchStock({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button variant="secondary" loading={busy} onClick={async () => {
      setBusy(true);
      try {
        const r = await api<{ ok: boolean; skus: number; error: string | null }>("/api/ads/inventory", { method: "POST" });
        toast.success(`FBA stock fetched: ${r.skus} SKUs`);
        onDone();
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setBusy(false);
      }
    }}>Fetch stock</Button>
  );
}

/** Where a launch is in its 60-day plan. */
function PlanLine({ plan }: { plan: Plan }) {
  const today = new Date().toISOString().slice(0, 10);
  const cur = [...plan.plan].reverse().find((p) => p.from <= today);
  const next = plan.plan.find((p) => p.from > today);
  return (
    <div className="rounded-lg bg-subtle px-3 py-2 text-sm">
      <b>Launch plan</b> from {day(plan.start_date)}: {cur ? <><b>{cur.title}</b> <span className="text-muted-foreground">({cur.detail})</span></> : <>starts {day(plan.start_date)}</>}
      {next && <span className="text-muted-foreground"> Next: {next.title} on {day(next.from)}.</span>}
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-muted-foreground">{plan.plan.map((p) => <span key={p.from}>{day(p.from)}: {p.title}</span>)}</div>
    </div>
  );
}

/** The product's figures and its "Price, costs and target" panel. */
function AsinTile({ a, campaigns, onSaved }: { a: AsinRow; campaigns: CampaignRow[]; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const e = a.economics;
  const t = a.totals, r = a.ratios;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4 xl:grid-cols-6">
        <Metric label="Spend" value={gbp(t.cost)} />
        <Metric label="Sales" value={gbp(t.sales)} sub={`${n0(t.orders)} orders${t.units != null ? `, ${n0(t.units)} units` : ""}`} />
        <Metric label="ACoS" value={pct(r.acos)} cls={acosTone(r.acos, a.targetAcos, e.breakEvenAcos)} sub={`break-even ${pct(e.breakEvenAcos)}`} />
        <Metric label="Break-even ACoS" value={pct(e.breakEvenAcos)} sub={e.breakEvenAcos == null ? `needs ${e.needs.join(", ")}` : `margin ${gbp(e.margin)} of ${gbp(e.price)}`} />
        <Metric label="Profit after ads" value={gbp(a.profitAfterAds)} cls={profitTone(a.profitAfterAds)} sub="sales − fees − landed − spend" />
        <Metric label="Cost per order" value={gbp(r.costPerOrder)} />
        <Metric label="CPC" value={gbp(r.cpc)} />
        <Metric label="Conversion" value={pct(r.conversion)} sub="orders ÷ clicks" />
        <Metric label="CTR" value={pct(r.ctr, 2)} sub={`${n0(t.clicks)} clicks of ${n0(t.impressions)}`} />
        <Metric label="Fees a unit" value={gbp(e.fees)} sub={e.fees == null ? "needs the size" : `referral ${gbp(e.referral)}, FBA ${gbp(e.fba)}, storage ${gbp(e.storage)}, returns ${gbp(e.returns)}`} />
        {a.insights && <Metric label="Organic share" value={pct(a.insights.organicShare, 0)} sub={a.insights.organicShare == null ? "needs Amazon's orders for the period" : `of ${n0(a.insights.split.totalUnits)} units sold · TACoS ${pct(a.insights.tacos)}`} />}
      </div>
      {a.insights?.optimise === "tacos" && a.insights.acosForTacos && (
        <p className="text-xs text-muted-foreground">TACoS mode: target TACoS {pct(a.insights.targetTacos, 0)}{a.insights.acosForTacos.adShare ? ` ÷ ${pct(a.insights.acosForTacos.adShare, 0)} ad share of sales = ${pct(a.insights.acosForTacos.acos, 0)} ACoS allowed${a.insights.acosForTacos.capped ? " (capped at 100%)" : ""}` : " (no sales split yet: used as the ACoS target)"}. The bid rules use it.</p>
      )}
      {a.insights?.suggestTacos && (
        <p className="rounded-lg bg-primary-soft px-3 py-1.5 text-xs text-primary-ink">Organic sales are {pct(a.insights.share30?.value ?? null, 0)} of units ({a.insights.share30?.period}) with {a.insights.reviews} reviews: consider <b>TACoS mode</b> (Price, costs and target), so the ads are judged on all sales, not only their own.</p>
      )}
      <TextButton aria-expanded={open} className="text-meta font-medium" onClick={() => setOpen((v) => !v)}>
        <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} /> Price, costs and target
      </TextButton>
      {open && <EconEditor a={a} campaigns={campaigns} onSaved={onSaved} />}
    </div>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function EconEditor({ a, campaigns, onSaved }: { a: AsinRow; campaigns: CampaignRow[]; onSaved: () => void }) {
  const e = a.economics;
  const ins = a.insights;
  const [f, setF] = useState({
    price: e.priceSource === "manual" ? String(e.price) : "", landed: e.landed != null ? String(e.landed) : "", fba: "",
    weight: "", l: "", w: "", h: "", phase: a.phase, launch: "", steady: "", harvest: a.harvestCampaignId ?? "",
    autoApply: a.autoApply === true, autoDays: (a.autoApplyDays ?? [6]).join(","),
    optimise: ins?.optimise ?? "acos", tacos: ins?.optimise === "tacos" && ins.targetTacos != null && ins.targetTacos !== ins.breakEvenTacos ? String(Math.round(ins.targetTacos * 1000) / 10) : "",
  });
  // As opened (the panel reopens with the saved values): Save waits for a change.
  const [opened] = useState(() => JSON.stringify(f));
  const [busy, setBusy] = useState<string | null>(null);
  const num = (s: string) => (s.trim() === "" ? null : Number(s));
  const days = f.autoDays ? f.autoDays.split(",").map(Number) : [];
  const toggleDay = (d: number) => setF({ ...f, autoDays: (days.includes(d) ? days.filter((x) => x !== d) : [...days, d]).sort().join(",") });
  const save = async () => {
    setBusy("save");
    try {
      const product: Record<string, unknown> = { price: num(f.price), landed_cost: num(f.landed), phase: f.phase, optimise: f.optimise, target_tacos: num(f.tacos) };
      if (f.fba.trim()) product.fba_fee = num(f.fba);
      if (f.weight.trim()) product.weight_g = num(f.weight);
      if (f.l && f.w && f.h) product.dims = { l: Number(f.l), w: Number(f.w), h: Number(f.h) };
      if (f.harvest !== (a.harvestCampaignId ?? "")) product.harvest_campaign_id = f.harvest || null;
      if (f.autoApply !== (a.autoApply === true)) product.auto_apply = f.autoApply;
      if (f.autoDays !== (a.autoApplyDays ?? [6]).join(",")) product.auto_apply_days = days;
      const body: Record<string, unknown> = { product };
      if (f.launch || f.steady) body.target = { launch: num(f.launch), steady: num(f.steady) };
      await api(`/api/ads/products/${a.asin}`, { method: "PUT", json: body });
      toast.success("Saved");
      onSaved();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const keepa = async () => {
    setBusy("keepa");
    try {
      const r = await api<{ tokensUsed: number; found: boolean }>(`/api/ads/products/${a.asin}/keepa`, { method: "POST" });
      toast[r.found ? "success" : "error"](r.found ? `Size and weight from Keepa (${r.tokensUsed} token${r.tokensUsed === 1 ? "" : "s"})` : "Keepa doesn't know this ASIN");
      onSaved();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const targets = campaigns.filter((c) => canTakeKeywords({ campaignId: c.campaign_id, targeting: c.targeting, state: c.state }, c.keywords));
  // The saved one stays listed when it's since been paused, so it can be seen and changed.
  const saved = a.harvestCampaignId && !targets.some((c) => c.campaign_id === a.harvestCampaignId) ? a.harvestCampaignId : null;
  const savedRow = campaigns.find((c) => c.campaign_id === saved);
  const field = (k: Exclude<keyof typeof f, "autoApply">, label: string, placeholder?: string, hint?: string) => (
    <label className="space-y-1">
      <span className="field-label">{label}</span>
      <Input className="num" type="number" step="any" value={f[k]} placeholder={placeholder} onChange={(ev) => setF({ ...f, [k]: ev.target.value })} />
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {field("price", "Sale price (£)", e.priceSource !== "manual" ? String(e.price) : undefined, e.priceSource === "ads" ? "Blank: the ads' average (sales ÷ units)" : e.priceSource === "keepa" ? "Blank: Keepa's Buy Box" : undefined)}
        {field("landed", "Landed cost a unit (£)", undefined, "Needed for break-even")}
        {field("fba", "FBA fee override (£, ex-VAT)", e.fba != null ? (e.fba / 1.224).toFixed(2) : undefined, "Blank: the rate card")}
        {field("weight", "Package weight (g)")}
        <div className="space-y-1">
          <span className="field-label">Package L × W × H (cm)</span>
          <div className="flex gap-1">{(["l", "w", "h"] as const).map((k) => <Input key={k} className="num" type="number" step="any" value={f[k]} onChange={(ev) => setF({ ...f, [k]: ev.target.value })} />)}</div>
          <span className="block text-xs text-muted-foreground">{e.sizeKnown ? "Blank: as stored" : "Unknown: enter it or fetch it"}</span>
        </div>
        <label className="space-y-1">
          <span className="field-label">Phase</span>
          <NativeSelect className="w-full" value={f.phase} onChange={(ev) => setF({ ...f, phase: ev.target.value as "launch" | "steady" })}>
            <NativeSelectOption value="launch">Launch</NativeSelectOption><NativeSelectOption value="steady">Steady</NativeSelectOption>
          </NativeSelect>
        </label>
        {field("launch", "Target ACoS, launch (%)", undefined, "Blank: Ads → Rules → Ad settings")}
        {field("steady", "Target ACoS, steady (%)", undefined, "Blank: Ads → Rules → Ad settings")}
        <label className="space-y-1 sm:col-span-3 lg:col-span-4">
          <span className="field-label">Harvest into campaign</span>
          <NativeSelect className="w-full" value={f.harvest} onChange={(ev) => setF({ ...f, harvest: ev.target.value })}>
            <NativeSelectOption value="">Automatic: the newest enabled Exact campaign</NativeSelectOption>
            {saved && <NativeSelectOption value={saved}>{savedRow ? `${savedRow.name} (${savedRow.state?.toLowerCase() ?? "can't take keywords"})` : `Campaign ${saved} (no longer this product's)`}</NativeSelectOption>}
            {targets.map((c) => <NativeSelectOption key={c.id} value={c.campaign_id!}>{c.name}</NativeSelectOption>)}
          </NativeSelect>
          <span className="block text-xs text-muted-foreground">Where Harvest, N-gram winner and Add as exact put new exact keywords. Enabled keyword campaigns only: auto and product-targeting ones can&apos;t hold them.</span>
        </label>
      </div>
      <div className="grid items-start gap-3 rounded-lg bg-subtle p-3 sm:grid-cols-[12rem_12rem_1fr]">
        <label className="space-y-1">
          <span className="flex items-center gap-1"><span className="field-label">Optimise for</span>
            <InfoTip label="About TACoS">
              <p><b>TACoS</b> = ad spend ÷ all sales (ads and organic){ins?.tacos != null ? `: ${pct(ins.tacos)} ${ins.period}` : ""}. Break-even TACoS = margin ÷ price{ins?.breakEvenTacos != null ? ` = ${pct(ins.breakEvenTacos)}` : ""}: the ads may take the whole margin of every unit sold, organic + ad{ins?.split.totalUnits != null ? ` (${n0(ins.split.totalUnits)} units, ${n0(ins.split.adUnits)} from ads)` : ""}, not only the ad-attributed ones.</p>
              <p>In TACoS mode the bid rules compare with the ACoS the target TACoS allows (target TACoS ÷ the ad share of sales), Ranked eases off 25% instead of 20%, and their reasons say &ldquo;TACoS mode&rdquo;. Worth it once organic sales carry the product (over half for 30 days, 30+ reviews).</p>
            </InfoTip>
          </span>
          <NativeSelect className="w-full" value={f.optimise} onChange={(ev) => setF({ ...f, optimise: ev.target.value as "acos" | "tacos" })}>
            <NativeSelectOption value="acos">ACoS (default)</NativeSelectOption><NativeSelectOption value="tacos">TACoS</NativeSelectOption>
          </NativeSelect>
        </label>
        {f.optimise === "tacos" ? field("tacos", "Target TACoS (%)", ins?.breakEvenTacos != null ? (ins.breakEvenTacos * 100).toFixed(1) : undefined, `Blank: break-even TACoS ${pct(ins?.breakEvenTacos ?? null)}`) : <span />}
        <p className="text-xs text-muted-foreground sm:self-end sm:pb-2">TACoS = ad spend ÷ all sales (ads and organic){ins?.tacos != null ? `: ${pct(ins.tacos)} ${ins.period}` : ""}.</p>
      </div>
      <WatchSettingsForm asin={a.asin} />
      <div className="space-y-2 rounded-lg bg-subtle p-3">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <Switch checked={f.autoApply} onCheckedChange={(v) => setF({ ...f, autoApply: v })} aria-describedby={`auto-help-${a.asin}`} />
          <span className="font-medium">Auto-apply for this product</span>
          {a.autoApply ? <StatusChip tone="warn">On</StatusChip> : <StatusChip tone="neutral">Off</StatusChip>}
        </label>
        <fieldset className="flex flex-wrap items-center gap-1.5">
          <legend className="sr-only">Auto-apply days for {a.asin}</legend>
          <span className="field-label mr-1" aria-hidden>Days</span>
          {WEEKDAYS.map((d, i) => (
            <Button key={d} type="button" size="sm" variant={days.includes(i + 1) ? "secondary" : "ghost"} aria-pressed={days.includes(i + 1)} onClick={() => toggleDay(i + 1)}>{d}</Button>
          ))}
        </fieldset>
        <p id={`auto-help-${a.asin}`} className="text-xs text-muted-foreground">On the days picked, the 07:00 UK run applies this product&apos;s proposals from rules set to Auto, within the Apply limits. Needs Auto-apply and the kill switch on too (Rules → Ad settings → Apply). Budget changes only with a daily budget cap set there.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={save} disabled={!!busy || JSON.stringify(f) === opened || !days.length} loading={busy === "save"}>Save</Button>
        {!e.sizeKnown && <Button size="sm" variant="ghost" onClick={keepa} disabled={!!busy} loading={busy === "keepa"}>Size and weight from Keepa (1 token)</Button>}
        <span className="text-xs text-muted-foreground">Referral category: {e.referralCategory}. Fees from the active rate card, VAT and the digital services fee included.</span>
      </div>
      <TargetsPanel asin={a.asin} onApplied={onSaved} />
    </div>
  );
}

function AsinCell({ c, onSaved }: { c: CampaignRow; onSaved: () => void }) {
  const [v, setV] = useState(c.asin ?? "");
  const [editing, setEditing] = useState(false);
  const save = async () => {
    try {
      await api(`/api/ads/campaigns/${c.id}`, { method: "PATCH", json: { asin: v.trim() || null } });
      setEditing(false);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  if (!editing) {
    return (
      <TextButton tone="plain" className={cn("num cursor-pointer text-xs hover:underline", c.asin ? "" : "font-medium text-link")} onClick={() => setEditing(true)} title={c.asin_source === "product_ad" ? "From the campaign's product ads" : c.asin_source === "name" ? "From the campaign's name" : c.asin ? "Set by you" : c.advertised.length > 1 ? `Its product ads advertise ${c.advertised.join(", ")}: set which one it counts towards` : "Set the ASIN this campaign advertises"}>
        {c.asin ?? "Set ASIN"}
      </TextButton>
    );
  }
  return (
    <span className="flex items-center gap-1">
      <Input autoFocus className="num h-8 w-28 text-xs uppercase" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }} aria-label={`ASIN for ${c.name}`} />
      <Button size="sm" variant="secondary" onClick={save}>Save</Button>
    </span>
  );
}

const campaignMeta = (c: CampaignRow) => [c.state?.toLowerCase(), c.targeting?.toLowerCase(), c.budget != null ? `${gbp(c.budget)}/day` : null, c.keywords ? `${c.keywords} keywords` : null, c.negatives ? `${c.negatives} negatives` : null, c.source ? SOURCE_LABEL[c.source] : "no figures", c.from ? `${day(c.from)} – ${day(c.to)}` : c.source === "grid" ? `as exported ${day(c.to)}` : null].filter(Boolean).join(" · ");

type PlacementRow = CampaignRow["placements"][number] & { c: CampaignRow };

function CampaignTable({ rows, onSaved }: { rows: CampaignRow[]; onSaved: () => void }) {
  const columns: DataColumn<CampaignRow>[] = [
    {
      id: "name", header: "Campaign", mobile: "title", sortValue: (c) => c.name, className: "min-w-[14rem]",
      cell: (c) => <div className="min-w-0"><div className="font-medium">{c.name}<AdTypeTag type={c.adType} /></div><div className="text-meta text-muted-foreground">{campaignMeta(c)}</div></div>,
    },
    { id: "asin", header: "ASIN", sortValue: (c) => c.asin, cell: (c) => <AsinCell c={c} onSaved={onSaved} /> },
    { id: "impressions", header: "Impr.", numeric: true, sortValue: (c) => c.totals?.impressions, cell: (c) => n0(c.totals?.impressions) },
    { id: "clicks", header: "Clicks", numeric: true, sortValue: (c) => c.totals?.clicks, cell: (c) => n0(c.totals?.clicks) },
    { id: "ctr", header: "CTR", numeric: true, sortValue: (c) => c.ratios?.ctr, cell: (c) => pct(c.ratios?.ctr, 2) },
    { id: "cost", header: "Spend", numeric: true, mobile: 1, sortValue: (c) => c.totals?.cost, cell: (c) => gbp(c.totals?.cost) },
    { id: "cpc", header: "CPC", numeric: true, sortValue: (c) => c.ratios?.cpc, cell: (c) => gbp(c.ratios?.cpc) },
    { id: "orders", header: "Orders", numeric: true, sortValue: (c) => c.totals?.orders, cell: (c) => n0(c.totals?.orders) },
    { id: "conversion", header: "Conv.", numeric: true, sortValue: (c) => c.ratios?.conversion, cell: (c) => pct(c.ratios?.conversion) },
    { id: "sales", header: "Sales", numeric: true, sortValue: (c) => c.totals?.sales, cell: (c) => gbp(c.totals?.sales) },
    { id: "acos", header: "ACoS", numeric: true, mobile: 2, sortValue: (c) => c.ratios?.acos, cell: (c) => <span className={cn("font-medium", acosTone(c.ratios?.acos ?? null, c.targetAcos, c.breakEvenAcos))}>{pct(c.ratios?.acos)}</span> },
    { id: "breakEven", header: "Break-even", numeric: true, sortValue: (c) => c.breakEvenAcos, cell: (c) => <span className="text-muted-foreground">{pct(c.breakEvenAcos)}</span> },
    { id: "perOrder", header: "Per order", numeric: true, sortValue: (c) => c.ratios?.costPerOrder, cell: (c) => gbp(c.ratios?.costPerOrder) },
    { id: "profit", header: "Profit after ads", numeric: true, mobile: 3, sortValue: (c) => c.profitAfterAds, cell: (c) => <span className={profitTone(c.profitAfterAds)}>{gbp(c.profitAfterAds)}</span> },
    { id: "edit", header: <span className="sr-only">Edit</span>, pinEnd: true, cell: (c) => (c.campaign_id ? <CampaignDetailButton campaign={c.campaign_id} name={c.name} onDone={onSaved} /> : null) },
  ];
  const placements: PlacementRow[] = rows.flatMap((c) => c.placements.map((p) => ({ ...p, c })));
  const placementColumns: DataColumn<PlacementRow>[] = [
    {
      id: "placement", header: "Placement", mobile: "title", sortValue: (p) => p.placement,
      cell: (p) => <div className="min-w-0"><div>{p.placement[0].toUpperCase() + p.placement.slice(1)}</div><div className="text-meta text-muted-foreground">{p.c.name} · bid +{p.percentage ?? 0}%{p.c.bidding_strategy ? ` · ${p.c.bidding_strategy}` : ""}</div></div>,
    },
    { id: "impressions", header: "Impr.", numeric: true, sortValue: (p) => p.totals.impressions, cell: (p) => n0(p.totals.impressions) },
    { id: "clicks", header: "Clicks", numeric: true, sortValue: (p) => p.totals.clicks, cell: (p) => n0(p.totals.clicks) },
    { id: "ctr", header: "CTR", numeric: true, sortValue: (p) => p.ratios.ctr, cell: (p) => pct(p.ratios.ctr, 2) },
    { id: "cost", header: "Spend", numeric: true, mobile: 1, sortValue: (p) => p.totals.cost, cell: (p) => gbp(p.totals.cost) },
    { id: "cpc", header: "CPC", numeric: true, sortValue: (p) => p.ratios.cpc, cell: (p) => gbp(p.ratios.cpc) },
    { id: "orders", header: "Orders", numeric: true, mobile: 3, sortValue: (p) => p.totals.orders, cell: (p) => n0(p.totals.orders) },
    { id: "conversion", header: "Conv.", numeric: true, sortValue: (p) => p.ratios.conversion, cell: (p) => pct(p.ratios.conversion) },
    { id: "sales", header: "Sales", numeric: true, sortValue: (p) => p.totals.sales, cell: (p) => gbp(p.totals.sales) },
    { id: "acos", header: "ACoS", numeric: true, mobile: 2, sortValue: (p) => p.ratios.acos, cell: (p) => <span className={acosTone(p.ratios.acos, p.c.targetAcos, p.c.breakEvenAcos)}>{pct(p.ratios.acos)}</span> },
    { id: "perOrder", header: "Per order", numeric: true, sortValue: (p) => p.ratios.costPerOrder, cell: (p) => gbp(p.ratios.costPerOrder) },
  ];
  return (
    <section className="space-y-2">
      <SectionTitle title={<>Campaigns <span className="num">({rows.length})</span></>}>
        ACoS is green at or under the target, amber up to break-even, red past it. Click a campaign&apos;s ASIN to change the product it counts towards. The pencil opens the campaign: its budget, state, strategy and placements, ad groups, keywords, targets and negatives, edited at Amazon directly (previewed first).
      </SectionTitle>
      <DataTable rows={rows} columns={columns} getRowId={(c) => c.id} pageSize={25} storageKey="ads.campaigns" caption="Campaigns"
        empty={{ icon: <MegaphoneIcon />, title: "No campaigns for this product", description: "Import a bulk export that includes its campaigns." }} />
      {placements.length > 0 && (
        <details className="group">
          <summary className="link flex cursor-pointer list-none items-center gap-1 text-meta font-medium [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" /> Placements <span className="num">({placements.length})</span>
          </summary>
          <DataTable className="mt-2" rows={placements} columns={placementColumns} getRowId={(p) => `${p.c.id}|${p.placement}`} pageSize={25} storageKey="ads.placements" empty={{ title: "No placement figures yet", description: "They come from a bulk export or the daily Placement report." }} caption="Placements by campaign" />
        </details>
      )}
    </section>
  );
}

/** Organic rank as a sparkline: not in the top 48 is drawn at 49; lower is better, so it's drawn higher. */
function RankCell({ ranks }: { ranks: KeywordRow["ranks"] }) {
  if (!ranks.length) return <span className="text-muted-foreground">—</span>;
  const last = ranks[ranks.length - 1];
  const label = ranks.map((r) => `${new Date(r.checkedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}: ${r.position == null ? "not in top 48" : `#${r.position} (page ${r.page ?? "?"})`}`).join("\n");
  return (
    <span className="inline-flex items-center gap-2" title={label}>
      <span className="num font-medium">{last.position == null ? ">48" : `#${last.position}`}</span>
      {ranks.length > 1 && <Sparkline values={ranks.map((r) => r.position ?? 49)} invert width={64} height={18} label={`Organic rank, last ${ranks.length} checks`} />}
    </span>
  );
}

function KeywordTable({ rows, onSaved }: { rows: KeywordRow[]; onSaved: () => void }) {
  const [all, setAll] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  if (!rows.length) return null;
  const shown = rows.filter((r) => all || r.clicks > 0 || r.ranks.length > 0);
  const editable = shown.filter((k) => !/archived/i.test(k.state ?? ""));
  const allTicked = editable.length > 0 && editable.every((k) => sel.has(k.keywordId));
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const columns: DataColumn<KeywordRow>[] = [
    {
      id: "select", header: <input type="checkbox" aria-label="Tick all keywords" checked={allTicked} onChange={() => setSel(allTicked ? new Set() : new Set(editable.map((k) => k.keywordId)))} />, className: "w-8", mobileHidden: true,
      cell: (k) => (/archived/i.test(k.state ?? "") ? null : <input type="checkbox" aria-label={`Tick ${k.text}`} checked={sel.has(k.keywordId)} onChange={() => toggle(k.keywordId)} />),
    },
    {
      id: "keyword", header: "Keyword", mobile: "title", sortValue: (k) => k.text,
      cell: (k) => <span className={cn(/paused|archived/i.test(k.state ?? "") && "text-muted-foreground")}>{k.text} <span className="text-xs text-muted-foreground">{k.matchType.toLowerCase()}{k.state && k.state !== "enabled" ? ` · ${k.state}` : ""}</span></span>,
    },
    { id: "campaign", header: "Campaign", sortValue: (k) => k.campaignName, cell: (k) => <span className="text-meta text-muted-foreground">{k.campaignName}</span> },
    { id: "bid", header: "Bid", numeric: true, sortValue: (k) => k.bid, cell: (k) => gbp(k.bid) },
    { id: "clicks", header: "Clicks", numeric: true, sortValue: (k) => k.clicks, cell: (k) => n0(k.clicks) },
    { id: "cost", header: "Spend", numeric: true, mobile: 1, sortValue: (k) => k.cost, cell: (k) => gbp(k.cost) },
    { id: "orders", header: "Orders", numeric: true, sortValue: (k) => k.orders, cell: (k) => n0(k.orders) },
    // Spend with no sales counts as the highest ACoS.
    { id: "acos", header: "ACoS", numeric: true, mobile: 2, sortValue: (k) => (k.sales ? k.cost / k.sales : k.cost ? 1e9 : null), cell: (k) => (k.sales ? pct(k.cost / k.sales) : k.cost ? "no sales" : "—") },
    // The latest check's position; not in the top 48, or never checked, last.
    { id: "rank", header: "Organic rank", mobile: 3, sortValue: (k) => k.ranks.at(-1)?.position ?? null, cell: (k) => <RankCell ranks={k.ranks} /> },
    {
      id: "edit", header: <span className="sr-only">Edit</span>, pinEnd: true,
      cell: (k) => (/archived/i.test(k.state ?? "") ? null : <EditButton label={`Edit ${k.text}`} title={`Keyword: ${k.text} (${k.matchType.toLowerCase()})`} description={k.campaignName} onDone={onSaved}
        form={(submit) => <BidStateForm entity="keywords" id={k.keywordId} bid={k.bid} state={k.state} submit={submit} />} />),
    },
  ];
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <SectionTitle title={<>Keywords <span className="num">({shown.length})</span></>} className="mr-auto">
          Organic rank comes from the extension&apos;s manual rank checks (Help: Ads: rank checks): the latest position, with the last checks as a sparkline. Not in the top 48 shows as &gt;48.
        </SectionTitle>
        <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Include keywords with no clicks</label>
      </div>
      <BulkBidBar rows={rows.filter((k) => sel.has(k.keywordId)).map((k) => ({ entity: "keywords" as const, id: k.keywordId, bid: k.bid, state: k.state }))} onClear={() => setSel(new Set())} onDone={onSaved} />
      <DataTable rows={shown} columns={columns} getRowId={(k) => k.keywordId} pageSize={25} storageKey="ads.keywords" caption="Keywords"
        empty={{ icon: <KeyRoundIcon />, title: "No keyword has clicks yet", description: "Include the ones with no clicks to see them all.", action: <Button variant="secondary" onClick={() => setAll(true)}>Include keywords with no clicks</Button> }} />
    </section>
  );
}

/** Listing health: the ad CTR and CVR against the niche; poor, and the listing (not the bids) needs work. */
function ListingHealth({ h }: { h: Insights["health"] }) {
  return (
    <p className={cn("rounded-lg px-3 py-1.5 text-xs", h.status === "problem" ? "bg-warn-soft text-warn-ink" : "bg-subtle text-muted-foreground")}>
      <b className={h.status === "problem" ? "" : "text-foreground"}>Listing health:</b> {h.message}{h.status === "problem" ? " Bid up proposals are held back for this product meanwhile." : ""}
    </p>
  );
}
