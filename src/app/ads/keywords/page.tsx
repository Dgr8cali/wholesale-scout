"use client";

import { KeyRoundIcon, RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ProductPicker, useAdsProduct } from "@/components/ads/ProductPicker";
import { EmptyState, ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { ChipToggle } from "@/components/ui/chip-toggle";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { PageHeader } from "@/components/ui/page-header";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { FINDER_SOURCE_LABEL, MARK_LABEL, WINDOWS, type FinderRow, type FinderSource, type Mark, type WindowDays } from "@/lib/keywords/finder";
import { api } from "@/lib/ui/client";

interface Status {
  products: { asin: string; title: string | null }[];
  ba: { weeks: { week: string; done: number; open: number; empty: number; failed: number }[]; topTerms: { week: string; status: string; rows: number | null; error: string | null } | null; error: string | null };
  recs: { fetched: Record<string, string>; error: string | null };
}
interface Finder {
  asin: string; title: string | null; rows: FinderRow[];
  sqpWeek: string | null; sqpWeeks: string[]; topTermsWeek: string | null; recsFetchedAt: string | null;
  coverage: Record<WindowDays, { from: string; to: string; covered: string | null }>;
  latestCompleteWeek: string;
}

const MARK_TONE: Record<Mark, Tone> = { targeted: "good", harvested: "info", negative: "bad", new: "warn" };
const SOURCES: FinderSource[] = ["search_terms", "recommendation", "sqp"];
const fmt = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-GB"));
const pct = (n: number | null | undefined) => (n == null ? "—" : `${n.toFixed(n < 10 ? 1 : 0)}%`);
const gbp = (n: number | null | undefined) => (n == null ? "—" : `£${n.toFixed(2)}`);
const acosTxt = (a: number | null | undefined) => (a == null ? "—" : Number.isFinite(a) ? `${(a * 100).toFixed(1)}%` : "no sales");
const dayTxt = (d: string | null | undefined) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—");

/** "mine of total" with my share under it. */
function Share({ mine, total, share }: { mine: number | null; total: number | null; share: number | null }) {
  if (total == null && mine == null) return <>—</>;
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      <span>{fmt(mine)} <span className="text-muted-foreground">of {fmt(total)}</span></span>
      <span className="text-xs text-muted-foreground">{pct(share)}</span>
    </span>
  );
}

export default function KeywordsPage() {
  return <Suspense><Keywords /></Suspense>;
}

/** Ads → Keywords: one product's keywords from its ad search terms, Amazon's recommendations and Brand Analytics, each marked. */
function Keywords() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<Status>("/api/ads/keyword-finder").then(setStatus).catch((e: Error) => setError(e.message)); }, []);
  const products = status?.products ?? [];
  const [asin, setAsin] = useAdsProduct(products.map((p) => p.asin), { all: false, ready: !!status });
  return (
    <div className="space-y-6">
      <PageHeader
        title="Keywords"
        crumbs={[{ label: "Ads", href: "/ads/dashboard" }, { label: "Keywords" }]}
        subtitle="Every keyword worth knowing for a product: what customers searched to find your ads, what Amazon recommends, and what Brand Analytics shows for the searches that found the product."
        info={<>
          <p><b>My search terms</b>: every customer search that triggered the product&apos;s ads (Amazon Ads search term report), summed over the last 7, 30 or 60 days. <b>Amazon recommends</b>: Sponsored Products keyword recommendations for the ASIN, with Amazon&apos;s rank and suggested bid (refreshed weekly). <b>Brand Analytics</b>: Search Query Performance for the ASIN&apos;s latest complete week (Sunday to Saturday): the query&apos;s searches, and impressions, clicks, cart adds and purchases in all and yours.</p>
          <p><b>Top clicked</b> is Brand Analytics&apos; Top Search Terms: the three ASINs most clicked for the search that week, with their click and conversion share. Marks: <b>Already targeted</b> (a live keyword, with its match types), <b>Harvested</b> (queued or exported as a harvest, not live yet), <b>Negative</b>, or <b>New opportunity</b>. This page only reads: add keywords from <Link className="link" href="/ads/search-terms?tab=keywords">Search terms → Keywords</Link>. See <Link className="link" href="/help/howto/ads-keyword-finder">Ads: keyword finder</Link>.</p>
        </>}
      />
      {error ? <ErrorState title="Couldn't load the products" message={error} />
        : !status ? <TableSkeleton rows={10} columns={8} />
        : !products.length ? <EmptyState icon={<KeyRoundIcon />} title="No Ads products yet" action={<Button variant="secondary" asChild><Link href="/ads/dashboard?import=1">Import a bulk export</Link></Button>}>Add a product on Ads → Dashboard to find its keywords.</EmptyState>
        : (
          <>
            <div className="flex flex-wrap items-end gap-4">
              <ProductPicker products={products} value={asin} onChange={setAsin} all={false} />
              <PullStatus status={status} />
            </div>
            {asin && <FinderTable key={asin} asin={asin} />}
          </>
        )}
    </div>
  );
}

function PullStatus({ status }: { status: Status }) {
  const latest = status.ba.weeks[0];
  return (
    <p className="text-meta text-muted-foreground">
      Brand Analytics: {latest ? <>week of {dayTxt(latest.week)}: {latest.done} product{latest.done === 1 ? "" : "s"} in{latest.open ? `, ${latest.open} coming` : ""}{latest.empty ? `, ${latest.empty} with no data` : ""}</> : "first reports on their way"}
      {status.ba.topTerms && <> · Top Search Terms {dayTxt(status.ba.topTerms.week)}: {status.ba.topTerms.status === "DONE" ? `${fmt(status.ba.topTerms.rows)} rows kept` : status.ba.topTerms.status.toLowerCase().replace("_", " ")}</>}
      {status.ba.error && <span className="text-destructive"> · {status.ba.error}</span>}
      {status.recs.error && <span className="text-destructive"> · Recommendations: {status.recs.error}</span>}
    </p>
  );
}

function FinderTable({ asin }: { asin: string }) {
  const [d, setD] = useState<Finder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [win, setWin] = useState<WindowDays>(30);
  const [mark, setMark] = useState<Mark | "">("");
  const [sources, setSources] = useState<Set<FinderSource>>(new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api<Finder>(`/api/ads/keyword-finder?asin=${asin}`).then((x) => { setD(x); setError(null); }).catch((e: Error) => setError(e.message)); }, [asin]);
  useEffect(() => { load(); }, [load]);
  const rows = useMemo(() => (d?.rows ?? []).filter((r) =>
    (!mark || r.mark === mark) && (!sources.size || r.sources.some((s) => sources.has(s))) && (!q.trim() || r.norm.includes(q.trim().toLowerCase()))), [d, mark, sources, q]);
  if (error) return <ErrorState title="Couldn't load the keywords" message={error} onRetry={load} />;
  if (!d) return <TableSkeleton rows={10} columns={8} />;
  const refresh = async () => {
    setBusy(true);
    try {
      const r = await api<{ recommendations: number }>("/api/ads/keyword-finder", { method: "POST", json: { action: "recs", asin } });
      toast.success(`${r.recommendations} keyword recommendations from Amazon`);
      load();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const cov = d.coverage[win];
  const counts = Object.fromEntries((Object.keys(MARK_LABEL) as Mark[]).map((m) => [m, d.rows.filter((r) => r.mark === m).length])) as Record<Mark, number>;
  const columns: DataColumn<FinderRow>[] = [
    {
      id: "keyword", header: "Keyword", mobile: "title", sortValue: (r) => r.norm,
      cell: (r) => <span>{r.keyword}{r.negatived && r.mark === "targeted" && <span className="ml-1 text-xs text-destructive" title="Also negatived somewhere">negatived too</span>}</span>,
    },
    { id: "source", header: "Source", sortValue: (r) => r.sources.join(","), cell: (r) => <span className="text-meta text-muted-foreground">{r.sources.map((s) => FINDER_SOURCE_LABEL[s]).join(", ")}</span> },
    {
      id: "mark", header: "Mark", mobile: 1, sortValue: (r) => r.mark,
      cell: (r) => <StatusChip tone={MARK_TONE[r.mark]}>{MARK_LABEL[r.mark]}{r.matchTypes.length ? `: ${r.matchTypes.join(", ")}` : ""}</StatusChip>,
    },
    { id: "volume", header: "Searches/wk", numeric: true, mobile: 2, sortValue: (r) => r.sqp?.volume ?? null, cell: (r) => fmt(r.sqp?.volume) },
    { id: "impr", header: "Impressions (BA)", numeric: true, sortValue: (r) => r.sqp?.impressionsShare ?? null, cell: (r) => r.sqp ? <Share mine={r.sqp.impressionsAsin} total={r.sqp.impressionsTotal} share={r.sqp.impressionsShare} /> : "—" },
    { id: "clicks", header: "Clicks (BA)", numeric: true, sortValue: (r) => r.sqp?.clicksShare ?? null, cell: (r) => r.sqp ? <Share mine={r.sqp.clicksAsin} total={r.sqp.clicksTotal} share={r.sqp.clicksShare} /> : "—" },
    { id: "carts", header: "Cart adds (BA)", numeric: true, sortValue: (r) => r.sqp?.cartAddsShare ?? null, cell: (r) => r.sqp ? <Share mine={r.sqp.cartAddsAsin} total={r.sqp.cartAddsTotal} share={r.sqp.cartAddsShare} /> : "—" },
    { id: "purchases", header: "Purchases (BA)", numeric: true, sortValue: (r) => r.sqp?.purchasesShare ?? null, cell: (r) => r.sqp ? <Share mine={r.sqp.purchasesAsin} total={r.sqp.purchasesTotal} share={r.sqp.purchasesShare} /> : "—" },
    { id: "adImpr", header: `Ad impr. ${win}d`, numeric: true, sortValue: (r) => r.ads?.[win].impressions ?? null, cell: (r) => (r.ads ? fmt(r.ads[win].impressions) : "—") },
    { id: "adClicks", header: `Ad clicks ${win}d`, numeric: true, sortValue: (r) => r.ads?.[win].clicks ?? null, cell: (r) => (r.ads ? fmt(r.ads[win].clicks) : "—") },
    { id: "adOrders", header: `Orders ${win}d`, numeric: true, mobile: 3, sortValue: (r) => r.ads?.[win].orders ?? null, cell: (r) => (r.ads ? fmt(r.ads[win].orders) : "—") },
    { id: "acos", header: `ACoS ${win}d`, numeric: true, sortValue: (r) => { const a = r.ads?.[win].acos; return a == null ? null : Number.isFinite(a) ? a : 99; }, cell: (r) => acosTxt(r.ads?.[win].acos) },
    { id: "recRank", header: "Amazon rank", numeric: true, sortValue: (r) => r.rec?.rank ?? null, cell: (r) => (r.rec?.rank != null ? `#${r.rec.rank}` : "—") },
    {
      id: "bid", header: "Suggested bid", numeric: true, sortValue: (r) => r.rec?.bid ?? null,
      cell: (r) => r.rec?.bid != null ? <span title={r.rec.bidLow != null && r.rec.bidHigh != null ? `${gbp(r.rec.bidLow)}–${gbp(r.rec.bidHigh)}${r.rec.matchType ? ` (${r.rec.matchType})` : ""}` : r.rec.matchType}>{gbp(r.rec.bid)}</span> : "—",
    },
    {
      id: "top", header: "Top clicked (click / conv. share)", sortValue: (r) => r.top[0]?.clickShare ?? null,
      cell: (r) => r.top.length ? (
        <ol className="space-y-0.5 text-xs">
          {r.top.map((t) => (
            <li key={t.rank} title={t.title ?? undefined}>
              <span className={t.own ? "font-semibold text-primary-ink" : undefined}>{t.asin}{t.own ? " (yours)" : ""}</span>{" "}
              <span className="text-muted-foreground">{pct(t.clickShare != null ? t.clickShare * (t.clickShare <= 1 ? 100 : 1) : null)} / {pct(t.conversionShare != null ? t.conversionShare * (t.conversionShare <= 1 ? 100 : 1) : null)}</span>
            </li>
          ))}
        </ol>
      ) : "—",
    },
  ];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={String(win)} onValueChange={(v) => v && setWin(Number(v) as WindowDays)} aria-label="Ad data window">
          {WINDOWS.map((w) => <ToggleGroupItem key={w} value={String(w)} className="px-3 text-xs">{w} days</ToggleGroupItem>)}
        </ToggleGroup>
        <NativeSelect value={mark} onChange={(e) => setMark(e.target.value as Mark | "")} aria-label="Mark" className="h-8 w-auto">
          <NativeSelectOption value="">Every mark ({d.rows.length})</NativeSelectOption>
          {(Object.keys(MARK_LABEL) as Mark[]).map((m) => <NativeSelectOption key={m} value={m}>{MARK_LABEL[m]} ({counts[m]})</NativeSelectOption>)}
        </NativeSelect>
        {SOURCES.map((s) => (
          <ChipToggle key={s} pressed={sources.has(s)} onPressedChange={(p) => setSources((x) => { const y = new Set(x); if (p) y.add(s); else y.delete(s); return y; })}>{FINDER_SOURCE_LABEL[s]}</ChipToggle>
        ))}
        <Input className="h-8 w-full sm:w-56" placeholder="Find a keyword" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a keyword" />
        <Button size="sm" variant="ghost" className="ml-auto" loading={busy} disabled={busy} onClick={refresh}><RefreshCwIcon /> Refresh recommendations</Button>
      </div>
      <p className="text-meta text-muted-foreground">
        Ads: {dayTxt(cov.from)}–{dayTxt(cov.to)}{cov.covered && cov.covered > cov.from ? ` (data from ${dayTxt(cov.covered)})` : !cov.covered ? " (no search-term data in this window)" : ""}
        {" · "}Brand Analytics: {d.sqpWeek ? `week of ${dayTxt(d.sqpWeek)}` : "no week yet"}
        {" · "}Top clicked: {d.topTermsWeek ? `week of ${dayTxt(d.topTermsWeek)}` : "not yet"}
        {" · "}Recommendations: {d.recsFetchedAt ? new Date(d.recsFetchedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "not yet"}
        <InfoTip label="About the shares">
          <p>BA columns: your ASIN&apos;s count of all the query&apos;s impressions, clicks, cart adds and purchases that week, with your share under it. Brand Analytics covers all traffic, organic and paid; the ad columns cover only your ads.</p>
          <p>Top clicked shares are Amazon&apos;s: the ASIN&apos;s share of the search&apos;s clicks, and of its purchases (conversion share).</p>
        </InfoTip>
      </p>
      <DataTable rows={rows} columns={columns} getRowId={(r) => r.norm} storageKey="ads.keywordFinder" caption="Keywords" dense
        empty={{ icon: <KeyRoundIcon />, title: d.rows.length ? "No keyword matches the filters" : "No keywords yet", description: d.rows.length ? "Clear a filter to see more." : "Search terms arrive with the daily Ads pull; recommendations and Brand Analytics weekly." }} />
    </div>
  );
}
