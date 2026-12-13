"use client";

import { CheckIcon, PlusIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import type { KeywordRec } from "@/lib/keywords/finder";
import { pctTxt, type Opportunity, type ReverseItem } from "@/lib/keywords/reverseAsin";
import type { DefenceView, ReverseAsinView } from "@/lib/server/reverseAsin";
import { api } from "@/lib/ui/client";

/** Shown wherever Top Search Terms data is: what the report holds and what it doesn't. */
export const TOP3_NOTE = "Amazon's top-3 clicked products only. Positions below 3 and ad-only wins aren't shown.";

const n0 = (n: number) => n.toLocaleString("en-GB");
const dayOf = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const weekTxt = (w: string | null) => (w ? `week of ${dayOf(w)}` : "no week stored yet");

function Change({ it }: { it: ReverseItem }) {
  if (it.change === "unknown") return <span className="text-muted-foreground">—</span>;
  if (it.change === "new") return <StatusChip tone="info">new</StatusChip>;
  const d = it.clickShareChange == null ? "" : ` ${it.clickShareChange >= 0 ? "+" : "−"}${Math.abs(it.clickShareChange * 100).toFixed(1)} pts`;
  return <span className={it.change === "up" ? "text-good-ink" : it.change === "down" ? "text-danger" : ""}>{it.change === "same" ? `same #${it.clickRank}` : `#${it.lastWeek!.clickRank} → #${it.clickRank}`}{d}</span>;
}

function Listing({ it }: { it: ReverseItem }) {
  if (!it.listing) return <span className="text-muted-foreground">—</span>;
  const parts = [it.listing.title && "title", it.listing.highlights && "highlights", it.listing.bullets && "bullets", it.listing.backend && "backend"].filter(Boolean);
  return parts.length ? <span>{parts.join(", ")}</span> : <span className="text-muted-foreground">no</span>;
}

/**
 * The terms an ASIN is in Amazon's top 3 clicked products for (the newest stored week), with the
 * week before and how you stand: your rank, your ads' keywords for it and where it is in your listing.
 */
export function ReverseAsinTable({ asin, forProduct }: { asin: string; forProduct: string | null }) {
  const [v, setV] = useState<ReverseAsinView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<ReverseAsinView>(`/api/ads/reverse-asin?asin=${encodeURIComponent(asin)}${forProduct ? `&for=${forProduct}` : ""}`).then(setV).catch((e: Error) => setError(e.message));
  }, [asin, forProduct]);
  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!v) return <p className="text-sm text-muted-foreground">Loading {asin}…</p>;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{TOP3_NOTE} Brand Analytics, {weekTxt(v.week)}{v.prevWeek ? `, compared with the week of ${dayOf(v.prevWeek)}` : ""}.</p>
      {v.items.length === 0 ? <p className="text-sm text-muted-foreground">{v.week ? `${v.asin} isn't in the top 3 for any term WS keeps that week.` : "No Top Search Terms week stored yet: the first arrives with the next keyword finder run."}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Search terms where {v.asin} is in Amazon&apos;s top 3 clicked products</caption>
            <thead>
              <tr className="text-left text-muted-foreground">
                <th scope="col" className="py-1 font-normal">Search term</th>
                <th scope="col" className="num font-normal">Search frequency rank</th>
                <th scope="col" className="num font-normal">Its click rank</th>
                <th scope="col" className="num font-normal">Click share</th>
                <th scope="col" className="num font-normal">Conversion share</th>
                <th scope="col" className="font-normal">Week on week</th>
                <th scope="col" className="font-normal">You in top 3</th>
                <th scope="col" className="font-normal">You target it</th>
                <th scope="col" className="font-normal">In your listing</th>
              </tr>
            </thead>
            <tbody>
              {v.items.map((it) => (
                <tr key={it.term} className="border-t align-top">
                  <td className="py-1">{it.term}</td>
                  <td className="num">{it.frequencyRank == null ? "—" : n0(it.frequencyRank)}</td>
                  <td className="num">#{it.clickRank}</td>
                  <td className="num">{pctTxt(it.clickShare)}</td>
                  <td className="num">{pctTxt(it.conversionShare)}</td>
                  <td><Change it={it} /></td>
                  <td>{it.mine.length ? it.mine.map((m) => `#${m.clickRank}${m.asin !== v.forProduct ? ` (${m.asin})` : ""}`).join(", ") : <span className="text-muted-foreground">no</span>}</td>
                  <td>{it.targeted == null ? "—" : it.targeted.length ? it.targeted.join(", ") : <span className="text-muted-foreground">no</span>}</td>
                  <td><Listing it={it} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Amazon Ads' keyword suggestions for a competitor: shown only if Amazon accepts an ASIN that isn't yours. */
export function AdsSuggestions({ asin }: { asin: string }) {
  const [v, setV] = useState<{ supported: boolean; why: string | null; fetchedAt: string | null; recs: KeywordRec[] } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<typeof v>(`/api/ads/reverse-asin?recs=${asin}`).then(setV).catch(() => setV(null)); }, [asin]);
  if (!v) return null;
  if (!v.supported) return <p className="text-xs text-muted-foreground">Amazon Ads suggestions: {v.why}</p>;
  const fetchNow = async () => {
    setBusy(true);
    try { setV(await api(`/api/ads/reverse-asin`, { method: "POST", body: JSON.stringify({ action: "recs", asin }) })); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-1 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">Amazon Ads suggestions for {asin}</p>
        <span className="text-xs text-muted-foreground">Amazon Ads&apos; keyword recommendations for this ASIN, not Brand Analytics: what Amazon would suggest advertising against it.{v.fetchedAt ? ` Fetched ${dayOf(v.fetchedAt.slice(0, 10))}.` : ""}</span>
        <Button size="sm" variant="secondary" className="ml-auto" disabled={busy} onClick={fetchNow}><RefreshCwIcon /> {v.fetchedAt ? "Refresh" : "Get suggestions"}</Button>
      </div>
      {v.recs.length > 0 && <p className="text-sm">{v.recs.slice(0, 40).map((r) => `${r.keyword}${r.matchType ? ` (${r.matchType})` : ""}`).join(" · ")}</p>}
    </div>
  );
}

interface OppView { asin: string; week: string | null; competitors: string[]; items: Opportunity[]; defence: DefenceView[] }

/**
 * A product's opportunities: terms a tracked competitor converts on (≥ 10%) that you neither target
 * nor have in your listing, most searched first. Add as keyword proposal (Propose mode, never applied
 * automatically) or Mark not relevant (the listing optimiser's list). Then the defence alerts.
 */
export function OpportunitiesPanel({ product }: { product: string }) {
  const [v, setV] = useState<OppView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [why, setWhy] = useState<{ term: string; reason: string } | null>(null);
  const load = useCallback(() => api<OppView>(`/api/ads/reverse-asin?opportunities=${product}`).then(setV).catch((e: Error) => setError(e.message)), [product]);
  useEffect(() => { void load(); }, [load]);
  const post = async (body: Record<string, unknown>, ok: (r: { done?: number; skipped?: string[] }) => string) => {
    setBusy(true);
    try {
      const r = await api<{ done?: number; skipped?: string[] }>("/api/ads/reverse-asin", { method: "POST", body: JSON.stringify({ product, ...body }) });
      toast.success(ok(r));
      setPicked(new Set()); setWhy(null); await load();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!v) return <p className="text-sm text-muted-foreground">Loading opportunities…</p>;
  const toggle = (t: string) => setPicked((p) => { const n = new Set(p); if (n.has(t)) n.delete(t); else n.add(t); return n; });
  const unseen = v.defence.filter((d) => !d.seen).length;
  return (
    <div className="space-y-4">
      <div className="panel space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">Opportunities</p>
          <span className="text-xs text-muted-foreground">{weekTxt(v.week)}</span>
          {picked.size > 0 && <Button size="sm" className="ml-auto" disabled={busy} onClick={() => post({ action: "propose", terms: [...picked] }, (r) => `${r.done ?? 0} keyword proposal${r.done === 1 ? "" : "s"} added (Propose mode)${r.skipped?.length ? `; ${r.skipped.join("; ")}` : ""}`)}><PlusIcon /> Add {picked.size} as keyword proposal{picked.size === 1 ? "" : "s"}</Button>}
        </div>
        <p className="text-xs text-muted-foreground">Terms where a competitor you track has a conversion share of 10% or more, that this product doesn&apos;t target in its ads and doesn&apos;t have in its title, Item Highlights, bullets or backend. Most searched first. {TOP3_NOTE} A keyword proposal waits on <Link className="link" href="/ads/proposals">Proposals</Link> in Propose mode and is never applied automatically.</p>
        {!v.competitors.length ? <p className="text-sm text-muted-foreground">No competitors tracked for this product: approve some on its <Link className="link" href={`/products/${product}?tab=competitors`}>Competitors</Link> tab.</p>
          : !v.items.length ? <p className="text-sm text-muted-foreground">No opportunities{v.week ? " this week" : " yet"}.</p> : (
          <ul className="divide-y rounded-md border">
            {v.items.map((o) => (
              <li key={o.term} className="flex flex-wrap items-start gap-2 p-2 text-sm">
                <input type="checkbox" className="mt-1" aria-label={`Pick "${o.term}"`} checked={picked.has(o.term)} onChange={() => toggle(o.term)} />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{o.term}</span>
                  <span className="ml-2 text-xs text-muted-foreground">search frequency rank {o.frequencyRank == null ? "—" : n0(o.frequencyRank)}{o.myRank ? ` · you #${o.myRank}` : ""}</span>
                  <span className="block text-xs text-muted-foreground">{o.competitors.map((c) => `${c.asin} #${c.clickRank}: ${pctTxt(c.conversionShare)} of conversions, ${pctTxt(c.clickShare)} of clicks`).join("; ")}</span>
                  {why?.term === o.term && (
                    <form className="mt-1 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void post({ action: "dismiss", term: o.term, reason: why.reason }, () => `"${o.term}" marked not relevant`); }}>
                      <label className="text-xs" htmlFor={`why-${o.term}`}>Why isn&apos;t it relevant?</label>
                      <Input id={`why-${o.term}`} className="h-8 w-64" value={why.reason} onChange={(e) => setWhy({ term: o.term, reason: e.target.value })} placeholder="e.g. 14-day; this is a 7-day box" />
                      <Button size="sm" type="submit" variant="secondary" disabled={busy || !why.reason.trim()}><CheckIcon /> Leave it out</Button>
                      <Button size="sm" type="button" variant="ghost" onClick={() => setWhy(null)}>Cancel</Button>
                    </form>
                  )}
                </span>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => post({ action: "propose", terms: [o.term] }, (r) => (r.done ? `"${o.term}" added as a keyword proposal (Propose mode)` : r.skipped?.join("; ") ?? "Nothing added"))}><PlusIcon /> Add as keyword proposal</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setWhy({ term: o.term, reason: "" })}><XIcon /> Mark not relevant</Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">Defence: your top converting terms</p>
          {unseen > 0 && <Button size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={() => post({ action: "seen" }, () => "Marked read")}>Mark {unseen} read</Button>}
        </div>
        <p className="text-xs text-muted-foreground">Week on week on this product&apos;s top 10 converting terms: a competitor newly in Amazon&apos;s top 3, or this product dropping out of it. Also on Today and in the Competitors email.</p>
        {!v.defence.length ? <p className="text-sm text-muted-foreground">No changes in the last 4 weeks.</p> : (
          <ul className="space-y-1 text-sm">
            {v.defence.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">{weekTxt(d.week)}</span>
                <span className="font-medium">&ldquo;{d.term}&rdquo;</span>
                <span>{d.kind === "entered" ? `${d.competitor} entered the top 3:` : "You dropped out of the top 3:"}</span>
                <span className="text-muted-foreground">{d.before ?? "—"} → <span className="text-foreground">{d.after ?? "—"}</span></span>
                {!d.seen && <StatusChip tone="info">new</StatusChip>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

interface TopWeek { week: string; status: string; rows: number | null; scanned: number | null; bytes: number | null; error: string | null }
const mb = (b: number) => `${(b / 1_048_576).toFixed(b >= 10 * 1_048_576 ? 0 : 1)} MB`;

/** The stored weeks: status, the file's size and rows kept of rows read. */
export function TopWeeksLine({ weeks }: { weeks: TopWeek[] | undefined }) {
  if (!weeks?.length) return <p className="text-xs text-muted-foreground">Top Search Terms: no week asked for yet (12 weeks are fetched one at a time, newest first).</p>;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">Top Search Terms: {weeks.filter((w) => w.status === "DONE").length} of 12 weeks stored</summary>
      <ul className="mt-1 space-y-0.5">
        {weeks.map((w) => (
          <li key={w.week}>{weekTxt(w.week)}: {w.status === "DONE" ? `${n0(w.rows ?? 0)} rows kept${w.scanned != null ? ` of ${n0(w.scanned)} read` : ""}${w.bytes != null ? ` · file ${mb(w.bytes)}` : ""}` : w.status.toLowerCase().replace("_", " ")}{w.error ? ` (${w.error})` : ""}</li>
        ))}
      </ul>
    </details>
  );
}

/** Advertising → Keywords → Reverse ASIN: any ASIN's top-3 terms, compared with the picked product, then its opportunities. */
export function ReverseAsinTab({ product, weeks }: { product: string; weeks?: TopWeek[] }) {
  const [input, setInput] = useState(product);
  const [asin, setAsin] = useState(product);
  return (
    <div className="space-y-4">
      <TopWeeksLine weeks={weeks} />
      <div className="panel space-y-3 p-4">
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); setAsin(input.trim().toUpperCase()); }}>
          <label htmlFor="reverse-asin" className="text-sm font-medium">Keywords an ASIN wins</label>
          <Input id="reverse-asin" className="h-8 w-40" value={input} onChange={(e) => setInput(e.target.value)} placeholder="B0…" />
          <Button size="sm" type="submit" variant="secondary" disabled={!/^[A-Za-z0-9]{10}$/.test(input.trim())}><SearchIcon /> Show</Button>
          <span className="text-xs text-muted-foreground">Compared with {product} (your rank, its keywords and listing).</span>
        </form>
        {asin && <ReverseAsinTable key={asin} asin={asin} forProduct={product} />}
        {asin && asin !== product && <AdsSuggestions key={asin} asin={asin} />}
      </div>
      <OpportunitiesPanel key={product} product={product} />
    </div>
  );
}

/** Product page → Competitors → Keywords it wins: one tracked competitor at a time. */
export function CompetitorKeywords({ product, competitors }: { product: string; competitors: string[] }) {
  const [chosen, setPick] = useState<string | null>(null);
  const pick = chosen && competitors.includes(chosen) ? chosen : competitors[0] ?? null;
  if (!competitors.length) return null;
  return (
    <div className="panel space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">Keywords it wins</p>
        <div role="group" aria-label="Competitor" className="flex flex-wrap gap-1">
          {competitors.map((c) => <Button key={c} size="sm" variant={c === pick ? "default" : "secondary"} aria-pressed={c === pick} onClick={() => setPick(c)}>{c}</Button>)}
        </div>
        <Link className="link ml-auto text-xs" href={`/ads/keywords?tab=reverse-asin&asin=${product}`}>Opportunities and defence →</Link>
      </div>
      {pick && <ReverseAsinTable key={pick} asin={pick} forProduct={product} />}
      {pick && <AdsSuggestions key={pick} asin={pick} />}
    </div>
  );
}
