"use client";

import { AdTypeFilter, type AdTypeFilterValue } from "@/components/ads/AdTypeBits";
import type { AdType } from "@/lib/ads/adType";
import { ChevronRightIcon, KeyRoundIcon, ListPlusIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ProductPicker, useAdsProduct } from "@/components/ads/ProductPicker";
import { EmptyState, ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { ChipToggle } from "@/components/ui/chip-toggle";
import { KeywordTextEditButton } from "@/components/ads/DirectEdit";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { PageHeader } from "@/components/ui/page-header";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { FINDER_SOURCE_LABEL, MARK_LABEL, WINDOWS, type FinderRow, type FinderSource, type Mark, type TooBroad, type WindowDays } from "@/lib/keywords/finder";
import { api } from "@/lib/ui/client";
import { cn } from "@/lib/utils";
import { TextButton } from "@/components/ui/text-button";

interface Status {
  products: { asin: string; title: string | null }[];
  ba: { weeks: { week: string; done: number; open: number; empty: number; failed: number }[]; topTerms: { week: string; status: string; rows: number | null; error: string | null } | null; error: string | null };
  recs: { fetched: Record<string, string>; error: string | null };
}
interface Finder {
  asin: string; title: string | null; rows: FinderRow[];
  sqpWeek: string | null; sqpWeeks: string[]; topTermsWeek: string | null; recsFetchedAt: string | null;
  coverage: Record<WindowDays, { from: string; to: string; covered: string | null }>;
  typeCounts?: Partial<Record<AdType, number>>;
  latestCompleteWeek: string;
  adsDays: { from: string | null; to: string | null };
  tooBroad: TooBroad[];
  listing: string[];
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
            {asin && <FinderTable key={asin} asin={asin} status={status} />}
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

function FinderTable({ asin, status }: { asin: string; status: Status }) {
  const [d, setD] = useState<Finder | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [win, setWin] = useState<WindowDays>(30);
  const [mark, setMark] = useState<Mark | "">("");
  const [sources, setSources] = useState<Set<FinderSource>>(new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  // Ad search terms and keywords of every ad type by default (SD has no search terms).
  const [adType, setAdType] = useState<AdTypeFilterValue>("all");
  const load = useCallback(() => { api<Finder>(`/api/ads/keyword-finder?asin=${asin}${adType === "all" ? "" : `&adType=${adType}`}`).then((x) => { setD(x); setError(null); }).catch((e: Error) => setError(e.message)); }, [asin, adType]);
  useEffect(() => { load(); }, [load]);
  const rows = useMemo(() => (d?.rows ?? []).filter((r) =>
    (!mark || r.mark === mark) && (!sources.size || r.sources.some((s) => sources.has(s))) && (!q.trim() || r.norm.includes(q.trim().toLowerCase()))), [d, mark, sources, q]);
  if (error) return <ErrorState title="Couldn't load the keywords" message={error} onRetry={load} />;
  if (!d) return <TableSkeleton rows={10} columns={8} />;
  const refresh = async () => {
    setBusy("recs");
    try {
      const r = await api<{ recommendations: number }>("/api/ads/keyword-finder", { method: "POST", json: { action: "recs", asin } });
      toast.success(`${r.recommendations} keyword recommendations from Amazon`);
      load();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  /** Add as exact: approved harvest proposals on Ads → Proposals (nothing is sent to Amazon). Add to listing: the product's listing keywords. */
  const act = async (action: "exact" | "listing", keywords: string[]) => {
    setBusy(action);
    try {
      if (action === "exact") {
        const r = await api<{ done: number; skipped: string[] }>("/api/ads/keyword-finder", { method: "POST", json: { action, asin, keywords } });
        if (r.done) toast.success(<span>{r.done} exact keyword{r.done === 1 ? "" : "s"} queued on <Link className="link" href="/ads/proposals">Ads → Proposals</Link> (approved: Apply now or export there){r.skipped.length ? `; skipped: ${r.skipped.join("; ")}` : ""}</span>);
        else toast.info(`Nothing queued${r.skipped.length ? `: ${r.skipped.join("; ")}` : ""}`);
      } else {
        const r = await api<{ added: number; skipped: number }>("/api/ads/keyword-finder", { method: "POST", json: { action, asin, keywords } });
        toast.success(`${r.added} added to the listing keywords${r.skipped ? ` (${r.skipped} already there)` : ""}`);
      }
      setSel(new Set());
      load();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const onListing = new Set(d.listing);
  const shown = rows.map((r) => r.norm);
  const allSel = shown.length > 0 && shown.every((n) => sel.has(n));
  const toggle = (n: string) => setSel((x) => { const y = new Set(x); if (y.has(n)) y.delete(n); else y.add(n); return y; });
  const chosen = [...sel];
  const cov = d.coverage[win];
  const counts = Object.fromEntries((Object.keys(MARK_LABEL) as Mark[]).map((m) => [m, d.rows.filter((r) => r.mark === m).length])) as Record<Mark, number>;
  const columns: DataColumn<FinderRow>[] = [
    {
      id: "select", header: <input type="checkbox" aria-label="Select all shown" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(shown))} />, className: "w-8", mobileHidden: true,
      cell: (r) => <input type="checkbox" aria-label={`Select ${r.keyword}`} checked={sel.has(r.norm)} onChange={() => toggle(r.norm)} />,
    },
    {
      id: "keyword", header: "Keyword", mobile: "title", sortValue: (r) => r.norm,
      cell: (r) => (
        <span className="inline-flex items-center gap-2">
          <input type="checkbox" className="sm:hidden" aria-label={`Select ${r.keyword}`} checked={sel.has(r.norm)} onChange={() => toggle(r.norm)} />
          <span>{r.keyword}
            {r.negatived && r.mark === "targeted" && <span className="ml-1 text-xs text-destructive" title="Also negatived somewhere">negatived too</span>}
            {onListing.has(r.norm) && <span className="ml-1 text-xs text-muted-foreground" title="On the listing keywords">listing</span>}
          </span>
        </span>
      ),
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
    {
      id: "actions", header: <span className="sr-only">Actions</span>, className: "text-right whitespace-nowrap", pinEnd: true,
      cell: (r) => (
        <span className="inline-flex gap-1">
          <Button size="sm" variant="ghost" disabled={!!busy || (r.mark === "targeted" && r.matchTypes.includes("exact"))} aria-label={`Add ${r.keyword} as exact`} title="Add as exact: an approved harvest proposal on Ads → Proposals" onClick={() => act("exact", [r.keyword])}><PlusIcon /> Exact</Button>
          <Button size="sm" variant="ghost" disabled={!!busy || onListing.has(r.norm)} aria-label={`Add ${r.keyword} to the listing keywords`} title="Add to listing keywords" onClick={() => act("listing", [r.keyword])}><ListPlusIcon /> Listing</Button>
          {r.mark === "targeted" && <KeywordTextEditButton asin={asin} text={r.keyword} onDone={load} />}
        </span>
      ),
    },
  ];
  const chosenText = chosen.map((n) => d.rows.find((r) => r.norm === n)?.keyword ?? n);
  return (
    <div className="space-y-3">
      <SourcesNotice d={d} status={status} />
      <div className="flex flex-wrap items-center gap-2">
        <AdTypeFilter value={adType} onChange={setAdType} counts={d.typeCounts} />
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
        <Button size="sm" variant="ghost" className="ml-auto" loading={busy === "recs"} disabled={!!busy} onClick={refresh}><RefreshCwIcon /> Refresh recommendations</Button>
      </div>
      {chosen.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm"><span className="num">{chosen.length}</span> ticked</span>
          <Button size="sm" variant="secondary" disabled={!!busy} loading={busy === "exact"} onClick={() => act("exact", chosenText)}><PlusIcon /> Add as exact</Button>
          <Button size="sm" variant="secondary" disabled={!!busy} loading={busy === "listing"} onClick={() => act("listing", chosenText)}><ListPlusIcon /> Add to listing keywords</Button>
          <Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>Clear</Button>
          <InfoTip label="About these actions">
            <p><b>Add as exact</b> queues an approved harvest proposal on Ads → Proposals: an exact keyword in the product&apos;s harvest destination campaign at Amazon&apos;s suggested bid, kept within the product&apos;s bid floor and ceiling (Rules → Ad settings → Apply). Nothing goes to Amazon until you Apply now or export it there.</p>
            <p><b>Add to listing keywords</b> copies the keyword to the product&apos;s list on Ads → Dashboard, for the title, bullets and backend search terms. The Amazon listing isn&apos;t changed.</p>
          </InfoTip>
        </div>
      )}
      <p className="text-meta text-muted-foreground">
        Ad columns: {dayTxt(cov.from)}–{dayTxt(cov.to)}{cov.covered && cov.covered > cov.from ? ` (data from ${dayTxt(cov.covered)})` : !cov.covered ? " (no search-term data in this window)" : ""}
        <InfoTip label="About the shares">
          <p>BA columns: your ASIN&apos;s count of all the query&apos;s impressions, clicks, cart adds and purchases that week, with your share under it. Brand Analytics covers all traffic, organic and paid; the ad columns cover only your ads.</p>
          <p>Top clicked shares are Amazon&apos;s: the ASIN&apos;s share of the search&apos;s clicks, and of its purchases (conversion share).</p>
        </InfoTip>
      </p>
      <DataTable rows={rows} columns={columns} getRowId={(r) => r.norm} storageKey="ads.keywordFinder" caption="Keywords" dense
        rowClassName={(r) => (sel.has(r.norm) ? "bg-primary-soft/40" : undefined)}
        empty={{ icon: <KeyRoundIcon />, title: d.rows.length ? "No keyword matches the filters" : "No keywords yet", description: d.rows.length ? "Clear a filter to see more." : "Search terms arrive with the daily Ads pull; recommendations and Brand Analytics weekly." }} />
      <TooBroadPanel items={d.tooBroad} />
    </div>
  );
}

/** Which sources feed the table, and how fresh each is. */
function SourcesNotice({ d, status }: { d: Finder; status: Status }) {
  const weeks = [...d.sqpWeeks].sort();
  const items: { name: string; on: boolean; text: string; error?: string | null }[] = [
    { name: "Brand Analytics (SQP)", on: weeks.length > 0, text: weeks.length ? `${weeks.length} week${weeks.length === 1 ? "" : "s"}, ${dayTxt(weeks[0])} to ${dayTxt(addDaysTxt(weeks.at(-1)!, 6))}` : "no weeks in yet", error: status.ba.error },
    { name: "Top Search Terms", on: !!d.topTermsWeek, text: d.topTermsWeek ? `week of ${dayTxt(d.topTermsWeek)}` : status.ba.topTerms ? `week of ${dayTxt(status.ba.topTerms.week)}: ${status.ba.topTerms.status.toLowerCase().replace("_", " ")}` : "not yet" },
    { name: "Ad search terms", on: !!d.adsDays.from, text: d.adsDays.from ? `from ${dayTxt(d.adsDays.from)} to ${dayTxt(d.adsDays.to)}` : "none yet" },
    { name: "Amazon recommendations", on: !!d.recsFetchedAt, text: d.recsFetchedAt ? `fetched ${new Date(d.recsFetchedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : "not fetched yet", error: status.recs.error },
  ];
  return (
    <section aria-label="Sources" className="rounded-lg border border-border bg-subtle/50 px-3 py-2">
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-meta">
        {items.map((i) => (
          <li key={i.name} className="inline-flex items-center gap-1.5">
            <StatusChip tone={i.on ? "good" : "neutral"}>{i.on ? "On" : "Off"}</StatusChip>
            <span><b className="font-medium">{i.name}</b>: <span className="text-muted-foreground">{i.text}</span>{i.error && <span className="text-destructive"> ({i.error})</span>}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const addDaysTxt = (iso: string, n: number) => { const x = new Date(`${iso}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

/** "Too broad?": each negative phrase or exact that blocks searches with purchases (SQP) or orders (ad search terms). */
function TooBroadPanel({ items }: { items: TooBroad[] }) {
  const [open, setOpen] = useState(false);
  const [routing, setRouting] = useState(false);
  const losing = items.filter((t) => t.lost > 0), routed = items.filter((t) => t.lost === 0);
  return (
    <div>
      <TextButton aria-expanded={open} className="text-meta font-medium" onClick={() => setOpen((v) => !v)}>
        <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} /> Too broad? Negatives that block buyers
        <span className="num ml-1 font-normal text-muted-foreground">{losing.length}</span>
      </TextButton>
      {open && (
        <div className="mt-2 space-y-2">
          <p className="text-meta text-muted-foreground">Each negative (phrase or exact) in this product&apos;s campaigns, with the searches it blocks that had purchases in Brand Analytics (any stored week: everyone&apos;s, and yours) or orders from your ads (any stored day: from before the negative, or another campaign). A negative phrase blocks any search with its words in that order. A blocked search is <b>still reached</b> when a live keyword in a campaign without the negative can match it (the usual routing: negative exact in broad and auto, the keyword in the exact campaign); otherwise it&apos;s <b>lost</b>.</p>
          {!losing.length ? <p className="text-sm text-muted-foreground">No negative keeps buyers&apos; searches from all of your ads.</p> : <TooBroadList items={losing} />}
          {routed.length > 0 && (
            <>
              <TextButton aria-expanded={routing} className="text-meta" onClick={() => setRouting((v) => !v)}>
                <ChevronRightIcon className={cn("size-3.5 transition-transform", routing && "rotate-90")} /> Routing negatives: every blocked search still reached elsewhere ({routed.length})
              </TextButton>
              {routing && <TooBroadList items={routed} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function TooBroadList({ items }: { items: TooBroad[] }) {
  return (
    <ul className="space-y-2">
      {items.map((t) => (
        <li key={`${t.matchType}|${t.negative}`} className="rounded-lg border border-border px-3 py-2 text-sm">
          <p><b>{t.negative}</b> <span className="text-muted-foreground">negative {t.matchType} · {t.campaigns.join(", ")}{t.lost ? ` · ${t.lost} search${t.lost === 1 ? "" : "es"} lost` : ""}</span></p>
          <ul className="mt-1 space-y-0.5 text-meta">
            {t.blocked.map((b) => (
              <li key={b.search} className="flex flex-wrap items-center gap-x-1.5">
                <StatusChip tone={b.reachedBy ? "neutral" : "bad"}>{b.reachedBy ? "Still reached" : "Lost"}</StatusChip>
                <span>{b.search}:</span>
                <span className="text-muted-foreground">
                  {[b.sqpPurchases ? `${fmt(b.sqpPurchases)} purchase${b.sqpPurchases === 1 ? "" : "s"} in SQP${b.sqpMine ? ` (${fmt(b.sqpMine)} yours)` : ""} over ${b.sqpWeeks} week${b.sqpWeeks === 1 ? "" : "s"}` : null,
                    b.adOrders ? `${fmt(b.adOrders)} ad order${b.adOrders === 1 ? "" : "s"}` : null,
                    b.reachedBy ? `by ${b.reachedBy}` : null].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
