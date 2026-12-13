"use client";

import { ArrowLeftRightIcon, BanIcon, KeyRoundIcon, ListIcon, TextSearchIcon, WholeWordIcon } from "lucide-react";
import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { FinderTable, NegativesCheck, PullStatus, type FinderStatus } from "@/components/ads/KeywordFinder";
import { NgramsTab } from "@/components/ads/NgramsTab";
import { ReverseAsinTab } from "@/components/ads/ReverseAsin";
import { ProductPicker, useAdsProduct } from "@/components/ads/ProductPicker";
import { SearchTermsTable, type TermRow } from "@/components/ads/SearchTermsTable";
import { EmptyState, ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { TableSkeleton } from "@/components/ui/skeletons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/ui/client";
import { useTab } from "@/lib/ui/useTab";

const TABS = ["search-terms", "finder", "reverse-asin", "ngrams", "negatives"] as const;
type Tab = (typeof TABS)[number];

const SUBTITLE: Record<Tab, string> = {
  "search-terms": "Every search term the product's ads matched, with its status against the target.",
  finder: "Every keyword worth knowing: what customers searched to find your ads, what Amazon recommends, and what Brand Analytics shows.",
  "reverse-asin": "The search terms any ASIN is in Amazon's top 3 clicked products for, and the terms your tracked competitors convert on that you miss.",
  ngrams: "The search terms' words and word pairs, summed, with what Rules 9 and 10 make of them.",
  negatives: "The product's negatives that block searches with purchases or orders, and those still reached elsewhere.",
};

interface Dash { campaigns: { id: string; name: string }[]; terms: TermRow[] }

export default function KeywordsPage() {
  return <Suspense><Keywords /></Suspense>;
}

/**
 * Advertising → Keywords: one product (picked once at the top, ?asin=) in four tabs: its Search terms,
 * the Keyword finder, N-grams and the Negatives check. Its keyword bank and listing keywords are on
 * the product's own page (Keywords tab).
 */
function Keywords() {
  const [status, setStatus] = useState<FinderStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<FinderStatus>("/api/ads/keyword-finder").then(setStatus).catch((e: Error) => setError(e.message)); }, []);
  const products = status?.products ?? [];
  const [asin, setAsin] = useAdsProduct(products.map((p) => p.asin), { all: false, ready: !!status });
  const [tab, setTab] = useTab(TABS, ["asin"]);
  // The search terms come with the account's ads data: loaded when their tab is first opened.
  const [dash, setDash] = useState<Dash | null>(null);
  const [dashError, setDashError] = useState<string | null>(null);
  const wantDash = tab === "search-terms";
  useEffect(() => { if (wantDash && !dash) api<Dash>("/api/ads/dashboard").then(setDash).catch((e: Error) => setDashError(e.message)); }, [wantDash, dash]);
  const terms = useMemo(() => (dash?.terms ?? []).filter((t) => t.asin === asin), [dash, asin]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Keywords"
        crumbs={[{ label: "Advertising", href: "/ads/proposals" }, { label: "Keywords" }]}
        subtitle={SUBTITLE[tab]}
        info={<>
          <p><b>Search terms</b>: each customer search the product&apos;s ads matched, with its spend, orders and status. <b>Keyword finder</b>: my search terms (7, 30 or 60 days), Amazon&apos;s keyword recommendations (weekly) and Brand Analytics&apos; Search Query Performance for the latest complete week, each marked Already targeted, Harvested, Negative or New opportunity. <b>Reverse ASIN</b>: any ASIN&apos;s search terms where it is one of Amazon&apos;s top 3 clicked products (Brand Analytics Top Search Terms, 12 weeks kept), compared with the product, then the product&apos;s opportunities and defence alerts. <b>N-grams</b> splits the search terms into words and word pairs. <b>Negatives check</b> lists each negative phrase or exact that blocks searches with purchases (Brand Analytics) or orders (your ads).</p>
          <p>The product picker applies to every tab. A product&apos;s keyword bank (Add as exact, Add as negative, Track rank) and its listing keywords are on its page, Keywords tab. See <Link className="link" href="/help/howto/ads-keyword-finder">Ads: keyword finder</Link> and <Link className="link" href="/help/howto/ads-keyword-bank">Ads: keyword bank</Link>.</p>
        </>}
      />
      {error ? <ErrorState title="Couldn't load the products" message={error} />
        : !status ? <TableSkeleton rows={10} columns={8} />
        : !products.length && !asin ? <EmptyState icon={<KeyRoundIcon />} title="No Ads products yet" action={<Button variant="secondary" asChild><Link href="/ads/launch?tab=imports&import=1">Import a bulk export</Link></Button>}>Import a bulk export (Campaigns and launch → Imports) to see a product&apos;s keywords.</EmptyState>
        : (
          <>
            <div className="flex flex-wrap items-end gap-4">
              <ProductPicker products={products} value={asin} onChange={setAsin} all={false} />
              {asin && <Link className="link pb-2 text-sm" href={`/products/${asin}?tab=keywords`}>Its keyword bank and listing keywords →</Link>}
              {tab === "finder" && <PullStatus status={status} />}
            </div>
            <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="gap-6">
              <TabsList aria-label="Keywords" className="max-w-full overflow-x-auto">
                <TabsTrigger value="search-terms" className="px-3"><ListIcon /> Search terms</TabsTrigger>
                <TabsTrigger value="finder" className="px-3"><TextSearchIcon /> Keyword finder</TabsTrigger>
                <TabsTrigger value="reverse-asin" className="px-3"><ArrowLeftRightIcon /> Reverse ASIN</TabsTrigger>
                <TabsTrigger value="ngrams" className="px-3"><WholeWordIcon /> N-grams</TabsTrigger>
                <TabsTrigger value="negatives" className="px-3"><BanIcon /> Negatives check</TabsTrigger>
              </TabsList>
              <TabsContent value="search-terms">
                {dashError ? <ErrorState title="Couldn't load the search terms" message={dashError} /> : !dash ? <TableSkeleton rows={8} columns={6} /> : <SearchTermsTable key={asin} rows={terms} campaigns={dash.campaigns} />}
              </TabsContent>
              <TabsContent value="finder">{asin && <FinderTable key={asin} asin={asin} status={status} />}</TabsContent>
              <TabsContent value="reverse-asin">{asin && <ReverseAsinTab key={asin} product={asin} weeks={status.ba.topWeeks} />}</TabsContent>
              <TabsContent value="ngrams">{asin && <NgramsTab key={asin} asin={asin} />}</TabsContent>
              <TabsContent value="negatives">{asin && <NegativesCheck key={asin} asin={asin} />}</TabsContent>
            </Tabs>
          </>
        )}
    </div>
  );
}
