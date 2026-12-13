"use client";

import { ArrowDownIcon, ArrowUpIcon, MinusIcon, PinIcon, PinOffIcon, SearchIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Sparkline } from "@/components/results/Sparkline";
import { EmptyState, ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { InfoTip, SectionTitle } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/ui/status-chip";
import type { Arrow } from "@/lib/keywords/visibility";
import type { VisibilityView, VisTerm } from "@/lib/server/visibility";
import { api } from "@/lib/ui/client";

const pct = (v: number | null) => (v == null ? "—" : `${v < 10 ? v.toFixed(1) : Math.round(v)}%`);
const dayOf = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function ArrowMark({ a }: { a: Arrow }) {
  if (a === "up") return <ArrowUpIcon className="inline size-3.5 text-good-ink" aria-label="up on the week before" />;
  if (a === "down") return <ArrowDownIcon className="inline size-3.5 text-danger" aria-label="down on the week before" />;
  if (a === "same") return <MinusIcon className="inline size-3.5 text-muted-foreground" aria-label="same as the week before" />;
  if (a === "new") return <span className="text-xs text-muted-foreground">new</span>;
  return null;
}

function Share({ v, a }: { v: number | null; a: Arrow }) {
  return <span className="num inline-flex items-center gap-1 whitespace-nowrap">{pct(v)} <ArrowMark a={a} /></span>;
}

function Where({ t }: { t: VisTerm }) {
  if (!t.listing) return <span className="text-muted-foreground" title="The listing isn't stored yet (Listing tab → Refresh)">—</span>;
  const parts = [t.listing.title && "title", t.listing.highlights && "highlights", t.listing.bullets && "bullets", t.listing.backend && "backend"].filter(Boolean);
  return parts.length ? <span>{parts.join(", ")}</span> : <span className="text-muted-foreground">no</span>;
}

function Ads({ t }: { t: VisTerm }) {
  if (!t.ads.length) return <span className="text-muted-foreground">no</span>;
  return <span>{t.ads.map((x) => `${x.matchType}${x.bid != null ? ` £${x.bid.toFixed(2)}` : ""}`).join(", ")}</span>;
}

/**
 * Product page → Keywords → Visibility (Step 7.8): your share of each search's impressions, clicks and
 * purchases from Brand Analytics, weekly for 13 weeks, with listing and big ad changes marked.
 */
export function VisibilityPanel({ asin }: { asin: string }) {
  const [v, setV] = useState<VisibilityView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    api<VisibilityView>(`/api/products/visibility?asin=${asin}`).then((x) => { setV(x); setError(null); }).catch((e: Error) => setError(e.message));
  }, [asin]);
  useEffect(() => { load(); }, [load]);

  const post = async (key: string, json: Record<string, unknown>, done: string) => {
    setBusy(key);
    try {
      await api("/api/products/visibility", { method: "POST", json: { asin, ...json } });
      toast.success(done);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const title = (
    <SectionTitle title="Visibility">
      Your share of each search&apos;s impressions, clicks and purchases, week by week, from Brand Analytics&apos; Search Query Performance report (13 weeks).
    </SectionTitle>
  );
  if (error) return <section className="space-y-3">{title}<ErrorState title="Couldn't load visibility" message={error} onRetry={load} /></section>;
  if (!v) return <section className="space-y-3">{title}<Skeleton className="h-40 rounded-xl" /></section>;

  const idx = (w: string) => v.weeks.indexOf(w);
  const markers = v.markers.map((m) => ({ index: idx(m.week), kind: m.kind, label: `${dayOf(m.date)}: ${m.label}` }));
  const unseen = v.alerts.filter((a) => !a.seen);
  return (
    <section className="space-y-3">
      {title}
      <p className="text-sm text-muted-foreground">{v.label}</p>
      {!v.week ? (
        <EmptyState icon={<SearchIcon />} title="No Search Query Performance weeks yet">
          WS asks Amazon for your own-brand products each week (from the Monday after it closes) and fills 13 weeks over the first hours. Needs Brand Registry.
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <div>
              <div className="text-meta text-muted-foreground">Visibility score, week of {dayOf(v.week)}</div>
              <div className="num text-2xl font-semibold">{pct(v.score)} <ArrowMark a={v.scoreArrow} /></div>
            </div>
            <Sparkline width={160} height={32} values={v.scores.map((s) => s.score)} markers={markers}
              label={`Visibility score over 13 weeks, ${pct(v.scores.find((s) => s.score != null)?.score ?? null)} to ${pct(v.score)}`} />
            <InfoTip label="How the score is worked out">
              <p>{v.formula}</p>
              <p>Each term counts as much as people search for it: a 10% share of a term searched 1,000 times weighs ten times a 10% share of one searched 100 times. A term you had no impressions on that week counts as 0%.</p>
              <p>Markers on the lines: amber, a listing change sent from the listing optimiser; grey, a big ad change (a bid or budget moved 30% or more, a state change, a new keyword or target).</p>
            </InfoTip>
          </div>

          {unseen.length > 0 && (
            <div className="space-y-1 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm">
              {unseen.map((a) => (
                <div key={`${a.week}|${a.term}|${a.kind}`}>
                  <StatusChip tone="warn">{a.kind === "pinned_drop" ? "pinned term down" : "purchases lost"}</StatusChip>{" "}
                  &ldquo;{a.term}&rdquo;, week of {dayOf(a.week)}: {a.kind === "pinned_drop" ? `impression share ${pct(a.before)} → ${pct(a.after)}` : `purchase share ${pct(a.before)} → 0`}
                </div>
              ))}
              <Button size="sm" variant="ghost" loading={busy === "seen"} onClick={() => post("seen", { action: "seen" }, "Marked as seen")}>Mark seen</Button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Search visibility by term</caption>
              <thead className="text-left text-meta text-muted-foreground">
                <tr>
                  <th className="py-1.5 pr-3 font-medium">Search term</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Searches</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Impression share</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Click share</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Purchase share</th>
                  <th className="py-1.5 pr-3 font-medium">13 weeks (impression share)</th>
                  <th className="py-1.5 pr-3 font-medium">In your listing</th>
                  <th className="py-1.5 pr-3 font-medium">Your ads</th>
                  <th className="py-1.5 font-medium"><span className="sr-only">Pin</span></th>
                </tr>
              </thead>
              <tbody>
                {v.terms.map((t) => (
                  <tr key={t.term} className="border-t border-divider">
                    <td className="py-1.5 pr-3">{t.term}{t.pinned && <span className="ml-1 text-xs text-muted-foreground">pinned</span>}</td>
                    <td className="num py-1.5 pr-3 text-right">{t.volume?.toLocaleString("en-GB") ?? "—"}</td>
                    <td className="py-1.5 pr-3 text-right"><Share v={t.impressionsShare} a={t.arrows.impressions} /></td>
                    <td className="py-1.5 pr-3 text-right"><Share v={t.clicksShare} a={t.arrows.clicks} /></td>
                    <td className="py-1.5 pr-3 text-right"><Share v={t.purchasesShare} a={t.arrows.purchases} /></td>
                    <td className="py-1.5 pr-3"><Sparkline width={110} values={t.series.map((p) => p.impressionsShare)} markers={markers} label={`Impression share on ${t.term} over 13 weeks`} /></td>
                    <td className="py-1.5 pr-3"><Where t={t} /></td>
                    <td className="py-1.5 pr-3"><Ads t={t} /></td>
                    <td className="py-1.5 text-right">
                      <Button size="sm" variant="ghost" disabled={!!busy} loading={busy === t.term} aria-label={t.pinned ? `Unpin ${t.term}` : `Pin ${t.term}`}
                        onClick={() => post(t.term, { term: t.term, on: !t.pinned }, t.pinned ? "Unpinned" : "Pinned: alerts when its impression share drops 30% or more")}>
                        {t.pinned ? <PinOffIcon /> : <PinIcon />}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-meta text-muted-foreground">
            Default terms: your top 20 by searches where you had impressions in the week of {dayOf(v.week)}, plus any you pin. Arrows compare with the week before{v.prevWeek ? "" : " (not stored yet)"}. {v.topOfSearch}
          </p>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input className="h-8 w-full sm:w-72" placeholder="Pin a search term" value={pin} onChange={(e) => setPin(e.target.value)} aria-label="Pin a search term"
          onKeyDown={(e) => { if (e.key === "Enter" && pin.trim()) post("pin", { term: pin, on: true }, "Pinned").then(() => setPin("")); }} />
        <Button size="sm" variant="secondary" disabled={!pin.trim() || !!busy} loading={busy === "pin"} onClick={() => post("pin", { term: pin, on: true }, "Pinned").then(() => setPin(""))}><PinIcon /> Pin</Button>
      </div>
    </section>
  );
}
