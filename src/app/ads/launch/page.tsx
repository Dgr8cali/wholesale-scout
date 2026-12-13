"use client";

import { FileUpIcon, HistoryIcon, LayersIcon, ListIcon, RocketIcon } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { asinOf } from "@/components/ads/ProductPicker";
import { LaunchExport, LaunchForm, LaunchPlan, useLaunchBuilder } from "@/components/ads/LaunchBuilder";
import { Launches } from "@/components/ads/LaunchInAmazon";
import { SbSdCreator, SbSdLaunches } from "@/components/ads/SbSdLaunch";
import { SectionTitle } from "@/components/ui/info-tip";
import { ErrorState } from "@/components/States";
import { PageHeader } from "@/components/ui/page-header";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { FormSkeleton, TableSkeleton } from "@/components/ui/skeletons";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTab } from "@/lib/ui/useTab";

// The import sheet and its history load when they're opened.
const ImportFlow = dynamic(() => import("@/components/ads/ImportFlow").then((m) => m.ImportFlow));
const ImportsHistory = dynamic(() => import("@/components/ads/ImportFlow").then((m) => m.ImportsHistory), { loading: () => <TableSkeleton rows={6} columns={5} /> });

const TABS = ["launch", "launches", "sbsd", "imports"] as const;
type Tab = (typeof TABS)[number];

/**
 * Advertising → Campaigns and launch: Launch (a product's four launch campaigns, through the Ads API or
 * as a bulk Create sheet, with the 60-day plan), Launches (each made through the API), Sponsored
 * Brands and Display, and Imports (the bulk export and CSV reports, with their history).
 */
export default function AdsLaunchPage() {
  return <Suspense><AdsLaunch /></Suspense>;
}

function AdsLaunch() {
  // The URL is the source of truth: ?candidateId=… (with its ?asin=) or ?asin=…; "Start from" shows it and rewrites it.
  const params = useSearchParams();
  const router = useRouter();
  const candidateId = params.get("candidateId") ?? "";
  const urlAsin = asinOf(params.get("asin"));
  const source = candidateId ? `cand:${candidateId}` : urlAsin ? `asin:${urlAsin}` : "";
  const [tab, setTab] = useTab(TABS, ["asin", "candidateId"]);
  const pickSource = (v: string) => {
    const [k, id] = v.split(":");
    const q = new URLSearchParams(k === "asin" ? { asin: id } : k === "cand" ? { candidateId: id } : {});
    if (tab !== "launch") q.set("tab", tab);
    router.replace(q.size ? `/ads/launch?${q}` : "/ads/launch", { scroll: false });
  };
  // ?import=1 (⌘K's Import ads bulk file, the empty states) opens the import sheet; closing it drops the flag.
  const [importing, setImportingState] = useState(() => params.get("import") === "1");
  const [imported, setImported] = useState(0);
  const setImporting = (open: boolean) => {
    setImportingState(open);
    if (!open && params.has("import")) {
      const q = new URLSearchParams(params.toString());
      q.delete("import");
      router.replace(q.size ? `/ads/launch?${q}` : "/ads/launch", { scroll: false });
    }
  };
  const b = useLaunchBuilder(candidateId, urlAsin);
  const { pick, form, error } = b;
  const [sbsdLaunched, setSbsdLaunched] = useState(0);

  if (error) return <ErrorState title="Couldn't load the launcher" message={error} />;
  if (!pick || !form) return <div className="space-y-6"><FormSkeleton fields={6} /><TableSkeleton rows={4} columns={5} /></div>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Campaigns and launch"
        crumbs={[{ label: "Advertising", href: "/ads/proposals" }, { label: "Campaigns and launch" }]}
        subtitle={tab === "imports" ? "Bring in Amazon Ads data: the bulk export or CSV reports. Each import can be undone." : "Four launch campaigns for a new product: launched in Amazon through the Ads API, or as one bulk sheet to upload."}
        info={<>
          <p><b>Auto</b> (close match and substitutes on, loose match and complements off), <b>Broad</b> research on the head terms (bid × 0.8), <b>Exact</b> on the head terms (bid × 1.0) and <b>product targeting</b> on competitors (bid × 0.9). Budget split 30 / 20 / 40 / 10; top-of-search adjustment 0% to start.</p>
          <p><b>Launch in Amazon</b> creates the same campaigns through the Ads API after a preview (every bid against the product&apos;s floor and ceiling, the budget against its cap), paused by default: check them in Amazon, then Enable launch. The 60-day plan starts when it&apos;s enabled. A launch that stops partway can be retried without duplicates, or archived.</p>
          <p>Creating the sheet saves it under Proposals → Exports, puts the product in its launch phase (weeks 1–2: the rules propose harvests and negatives only) and shows the 60-day plan on the product&apos;s page. A private-label candidate&apos;s Launch tab has the same builder, after its checklist and stock check.</p>
          <p><b>Imports</b> takes the bulk export from Amazon Ads (Campaign manager → Bulk operations, with the search term data): campaigns, placements, ad groups, keywords with their IDs and bids, negatives, product ads (which map campaigns to ASINs) and search terms. CSV reports still work: Search term, Campaign, the Campaign Manager grid, and the daily Campaign and Placement reports. Importing the same data again doesn&apos;t double it.</p>
        </>}
        actions={<Button onClick={() => setImporting(true)}><FileUpIcon /> Import</Button>}
      />
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="gap-6">
        <TabsList aria-label="Campaigns and launch" className="max-w-full overflow-x-auto">
          <TabsTrigger value="launch" className="px-3"><RocketIcon /> Launch</TabsTrigger>
          <TabsTrigger value="launches" className="px-3"><ListIcon /> Launches</TabsTrigger>
          <TabsTrigger value="sbsd" className="px-3"><LayersIcon /> Brands &amp; Display</TabsTrigger>
          <TabsTrigger value="imports" className="px-3"><HistoryIcon /> Imports</TabsTrigger>
        </TabsList>
        {(tab === "launch" || tab === "sbsd") && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1"><span className="field-label">{tab === "sbsd" ? "Product" : "Start from"}</span>
              <NativeSelect value={source} onChange={(e) => pickSource(e.target.value)} aria-label={tab === "sbsd" ? "Product" : "Start from"}>
                <NativeSelectOption value="">— pick a product —</NativeSelectOption>
                {urlAsin && !candidateId && !pick.products.some((p) => p.asin === urlAsin) && <NativeSelectOption value={`asin:${urlAsin}`}>{urlAsin} · not an Ads product yet</NativeSelectOption>}
                {candidateId && !pick.candidates.some((c) => c.id === candidateId) && <NativeSelectOption value={`cand:${candidateId}`}>A candidate that isn&apos;t listed</NativeSelectOption>}
                <optgroup label="Ads products">{pick.products.map((p) => <NativeSelectOption key={p.asin} value={`asin:${p.asin}`}>{p.asin}{p.title ? ` · ${p.title.slice(0, 40)}` : ""}</NativeSelectOption>)}</optgroup>
                <optgroup label="Private-label candidates">{pick.candidates.map((c) => <NativeSelectOption key={c.id} value={`cand:${c.id}`}>{c.name}</NativeSelectOption>)}</optgroup>
              </NativeSelect></label>
            {tab === "launch" && pick.defaults.notes.map((n) => <p key={n} className="pb-2 text-xs text-warn-ink">{n}</p>)}
          </div>
        )}
        <TabsContent value="launch">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
            <LaunchForm b={b} />
            <section className="space-y-3">
              <LaunchPlan b={b} />
              <LaunchExport b={b} />
            </section>
          </div>
        </TabsContent>
        <TabsContent value="launches" className="space-y-3">
          <SectionTitle title="Launches">Each launch made through the Ads API, with its items. Enable launch switches a paused one on (and starts its 60-day plan); Archive is permanent at Amazon.</SectionTitle>
          <Launches refresh={b.launched} />
        </TabsContent>
        <TabsContent value="sbsd" className="space-y-3">
          <SectionTitle title="Sponsored Brands and Sponsored Display">Brand ads (product collection or video, with your logo and headline, through Amazon&apos;s moderation) and Display ads (competitor products, categories, viewers of your product) for the product picked above. Preview first, created paused, archive to undo. Rules only propose changes on these: never Auto.</SectionTitle>
          <SbSdCreator asin={form.asin || null} sku={form.sku} onLaunched={() => setSbsdLaunched((n) => n + 1)} />
          <SbSdLaunches refresh={sbsdLaunched} />
        </TabsContent>
        <TabsContent value="imports"><ImportsHistory refresh={imported} /></TabsContent>
      </Tabs>
      <Sheet open={importing} onOpenChange={setImporting}>
        <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-3xl">
          <SheetHeader>
            <SheetTitle>Import Amazon Ads data</SheetTitle>
            <SheetDescription>The bulk export (.xlsx) or CSV reports. Nothing is imported until you confirm.</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-6"><ImportFlow onImported={() => setImported((n) => n + 1)} /></div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
