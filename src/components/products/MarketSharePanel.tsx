"use client";

import { ChartPieIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Sparkline } from "@/components/results/Sparkline";
import { EmptyState, ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { InfoTip, SectionTitle } from "@/components/ui/info-tip";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/ui/status-chip";
import { jobLine } from "@/lib/jobStatus";
import type { MarketTerm } from "@/lib/keywords/marketShare";
import type { MarketShareView } from "@/lib/server/marketShare";
import { api } from "@/lib/ui/client";

const pct = (v: number | null | undefined) => (v == null ? "—" : `${v < 1 && v > 0 ? v.toFixed(2) : v < 10 ? v.toFixed(1) : Math.round(v)}%`);
const dayOf = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function Top3({ t }: { t: MarketTerm }) {
  if (!t.top3) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="whitespace-nowrap">
      {t.top3.map((r) => (
        <span key={r.rank} className={r.own ? "font-semibold text-good-ink" : undefined} title={`#${r.rank}: ${pct(r.clickShare)} of clicks, ${pct(r.conversionShare)} of purchases`}>
          {r.rank}. {r.asin}{r.own ? " (yours)" : ""}{r.rank < t.top3!.length ? " " : ""}
        </span>
      ))}
    </span>
  );
}

function Tos({ t }: { t: MarketTerm }) {
  if (!t.tos) return <span className="text-muted-foreground">—</span>;
  const names = t.tos.campaigns.map((c) => `${c.name}: ${pct(c.share)}`).join("; ");
  return <span className="num whitespace-nowrap" title={names || undefined}>{pct(t.tos.share)}{t.tos.prevShare != null && <span className="text-xs text-muted-foreground"> (was {pct(t.tos.prevShare)})</span>}</span>;
}

/**
 * Product page → Keywords → Market share (Step 7.9): per search term, your paid impression share and rank
 * (Ads API v1, the whole account's), your total impression, click and purchase share (Brand Analytics), the
 * top 3 clicked products and your campaigns' top-of-search share, with a 13-week summary and plain-English
 * insights. Nothing here changes Amazon; Propose a bid raises an open proposal for you to review.
 */
export function MarketSharePanel({ asin }: { asin: string }) {
  const [v, setV] = useState<MarketShareView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    api<MarketShareView>(`/api/products/market-share?asin=${asin}`).then((x) => { setV(x); setError(null); }).catch((e: Error) => setError(e.message));
  }, [asin]);
  useEffect(() => { load(); }, [load]);

  const post = async (key: string, json: Record<string, unknown>, done: (r: { done?: number; skipped?: string[]; state?: string; error?: string | null }) => string) => {
    setBusy(key);
    try {
      const r = await api<{ done?: number; skipped?: string[]; state?: string; error?: string | null }>("/api/products/market-share", { method: "POST", json: { asin, ...json } });
      toast.success(done(r));
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const title = (
    <SectionTitle title="Market share">
      Per search term: your paid impression share and rank (Amazon Ads), your total share of impressions, clicks and purchases (Brand Analytics), the top 3 clicked products and your campaigns&apos; top-of-search share.
    </SectionTitle>
  );
  if (error) return <section className="space-y-3">{title}<ErrorState title="Couldn't load market share" message={error} onRetry={load} /></section>;
  if (!v) return <section className="space-y-3">{title}<Skeleton className="h-40 rounded-xl" /></section>;

  const ba = v.brandAnalytics.available;
  const pull = v.pull;
  const s = v.summary;
  return (
    <section className="space-y-3">
      {title}
      {!ba && v.brandAnalytics.note && <p className="rounded-lg border border-divider bg-muted/40 p-2 text-sm">{v.brandAnalytics.note}. Paid share only.</p>}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div>
          <div className="text-meta text-muted-foreground">Weighted paid share{s.week ? `, week of ${dayOf(s.week)}` : ""}</div>
          <div className="num text-2xl font-semibold">{pct(s.weightedPaid)}</div>
        </div>
        {ba && (
          <div>
            <div className="text-meta text-muted-foreground">Weighted total share</div>
            <div className="num text-2xl font-semibold">{pct(s.weightedTotal)}</div>
          </div>
        )}
        <Sparkline width={160} height={32} values={s.trend.map((p) => p.paid)} label="Weighted paid share over 13 weeks" />
        {ba && <Sparkline width={160} height={32} values={s.trend.map((p) => p.total)} label="Weighted total share over 13 weeks" />}
        <InfoTip label="How market share is worked out">
          <p>{v.notes.paid}</p>
          <p>{v.notes.organic}</p>
          <p>{v.notes.tos}</p>
          <p>{s.weights} Insights skip a term whose average share over 4 weeks is under {v.minShare}% (the visibility rules&apos; minimum average impression share, Ads → Rules).</p>
        </InfoTip>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
        <span>
          Paid share: {pull.weeksHeld.length} of 13 weeks stored{pull.pending ? `; the week of ${dayOf(pull.pending.week)} is being made (${(pull.pending.amazonStatus ?? "pending").toLowerCase()})` : ""}.
          {pull.lastError && <> Last problem (week of {dayOf(pull.lastError.week)}): {pull.lastError.error}</>}
          {" "}<span className={pull.job?.outcome === "failed" ? "text-destructive" : pull.job?.outcome === "retrying" ? "text-warn-ink" : undefined}>{jobLine(pull.job)}</span>
        </span>
        <Button size="sm" variant="ghost" loading={busy === "pull"} disabled={!!busy}
          onClick={() => post("pull", { action: "pull" }, (r) => (r.error ? `Amazon: ${r.error}` : r.state === "up to date" ? "All 13 weeks are stored" : "Asked Amazon; the report fills in over the next minutes"))}>
          <RefreshCwIcon /> Pull now
        </Button>
      </div>

      {v.insights.length > 0 && (
        <ul className="space-y-1.5 rounded-lg border border-divider p-3 text-sm">
          {v.insights.map((i) => (
            <li key={`${i.kind}|${i.term ?? i.campaign}`} className="flex flex-wrap items-start gap-2">
              <StatusChip tone={i.kind === "losing_top" ? "warn" : i.kind === "under_exposed" ? "good" : "neutral"}>{i.label}</StatusChip>
              <span className="min-w-0 flex-1">{i.text}</span>
              {i.action === "propose_bid" && i.term && (
                <Button size="sm" variant="secondary" loading={busy === i.term} disabled={!!busy}
                  onClick={() => post(i.term!, { action: "propose", term: i.term }, (r) => (r.done ? `Proposed: review it on Ads → Proposals${r.skipped?.length ? ` (${r.skipped.join("; ")})` : ""}` : `Nothing proposed: ${r.skipped?.join("; ") || "no keyword to raise"}`))}>
                  Propose a bid
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {!v.terms.length ? (
        <EmptyState icon={<ChartPieIcon />} title="No search terms with share data yet">
          The paid share comes from a weekly Amazon Ads report (13 weeks are filled one at a time after it&apos;s connected); total share from Brand Analytics.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Market share by search term</caption>
            <thead className="text-left text-meta text-muted-foreground">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Search term</th>
                <th className="py-1.5 pr-3 text-right font-medium">Ad impressions</th>
                <th className="py-1.5 pr-3 text-right font-medium">Paid share</th>
                <th className="py-1.5 pr-3 text-right font-medium">Paid rank</th>
                {ba && <th className="py-1.5 pr-3 text-right font-medium">Impression share</th>}
                {ba && <th className="py-1.5 pr-3 text-right font-medium">Click share</th>}
                {ba && <th className="py-1.5 pr-3 text-right font-medium">Purchase share</th>}
                {ba && <th className="py-1.5 pr-3 text-right font-medium">Organic (est.)</th>}
                <th className="py-1.5 pr-3 font-medium">13 weeks (paid)</th>
                {ba && <th className="py-1.5 pr-3 font-medium">Top 3 clicked</th>}
                <th className="py-1.5 font-medium text-right">Top of search</th>
              </tr>
            </thead>
            <tbody>
              {v.terms.map((t) => (
                <tr key={t.term} className="border-t border-divider">
                  <td className="py-1.5 pr-3">{t.term}{t.ads.length > 0 && <span className="ml-1 text-xs text-muted-foreground">{t.ads.map((a) => a.matchType).join(", ")}</span>}</td>
                  <td className="num py-1.5 pr-3 text-right">{t.adImpressions.toLocaleString("en-GB")}</td>
                  <td className="num py-1.5 pr-3 text-right">{pct(t.paid.share)}</td>
                  <td className="num py-1.5 pr-3 text-right">{t.paid.rank ?? "—"}</td>
                  {ba && <td className="num py-1.5 pr-3 text-right">{pct(t.total?.impressions)}</td>}
                  {ba && <td className="num py-1.5 pr-3 text-right">{pct(t.total?.clicks)}</td>}
                  {ba && <td className="num py-1.5 pr-3 text-right">{pct(t.total?.purchases)}</td>}
                  {ba && <td className="num py-1.5 pr-3 text-right">{pct(t.organic)}</td>}
                  <td className="py-1.5 pr-3"><Sparkline width={110} values={t.paid.series} label={`Paid share on ${t.term} over 13 weeks`} /></td>
                  {ba && <td className="py-1.5 pr-3"><Top3 t={t} /></td>}
                  <td className="py-1.5 text-right"><Tos t={t} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {v.productTargets.length > 0 && (
        <details className="text-meta">
          <summary className="cursor-pointer text-muted-foreground">Product targets ({v.productTargets.length}): ASINs your ads matched, not searches</summary>
          <table className="mt-1 w-full text-sm">
            <caption className="sr-only">Paid share on product targets</caption>
            <thead className="text-left text-meta text-muted-foreground">
              <tr>
                <th className="py-1 pr-3 font-medium">ASIN</th>
                <th className="py-1 pr-3 text-right font-medium">Ad impressions</th>
                <th className="py-1 pr-3 text-right font-medium">Paid share</th>
                <th className="py-1 text-right font-medium">Paid rank</th>
              </tr>
            </thead>
            <tbody>
              {v.productTargets.map((t) => (
                <tr key={t.term} className="border-t border-divider">
                  <td className="py-1 pr-3">{t.term.toUpperCase()}</td>
                  <td className="num py-1 pr-3 text-right">{t.adImpressions.toLocaleString("en-GB")}</td>
                  <td className="num py-1 pr-3 text-right">{pct(t.paid.share)}</td>
                  <td className="num py-1 text-right">{t.paid.rank ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {v.guarded.length > 0 && (
        <details className="text-meta text-muted-foreground">
          <summary className="cursor-pointer">{v.guarded.length} term{v.guarded.length === 1 ? "" : "s"} skipped by the minimum share guard</summary>
          <ul className="mt-1 list-disc pl-5">{v.guarded.slice(0, 30).map((g) => <li key={g}>{g}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
