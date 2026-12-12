"use client";

import { RefreshCwIcon, SparklesIcon } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CostLine, DataSent, Uncited, type Run } from "@/components/ads/AiPanels";
import { EmptyState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import type { ReviewResult } from "@/lib/ads/ai";
import { RULES } from "@/lib/ads/rules";
import { api } from "@/lib/ui/client";

const lastMonth = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
};
const monthName = (m: string) => new Date(`${m}-01`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const VERDICT: Record<string, Tone> = { worked: "good", "did not work": "bad", "too early": "warn", "not measurable": "neutral" };

/**
 * Automation → Monthly AI review: Claude's review of a month, per product then account-wide, whether
 * last month's applied batches worked, and three recommendations mapped to the rules. Run on your
 * click (or on the 1st, if turned on in Ad settings). Needs a <Suspense> (useSearchParams).
 */
export function MonthlyReview() {
  const params = useSearchParams();
  const router = useRouter();
  const asked = params.get("month") ?? "";
  const month = /^\d{4}-\d{2}$/.test(asked) ? asked : lastMonth();
  const [loaded, setLoaded] = useState<{ month: string; run: Run<ReviewResult> | null } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api<{ latest: Run<ReviewResult> | null }>(`/api/ads/ai/review?month=${month}`)
      .then((r) => { if (live) setLoaded({ month, run: r.latest && { ...r.latest, cached: true } }); })
      .catch((e: Error) => toast.error(e.message));
    return () => { live = false; };
  }, [month]);
  const ready = loaded?.month === month;
  const run = ready ? loaded.run : null;

  const go = async (force: boolean) => {
    setBusy(true);
    try {
      setLoaded({ month, run: await api<Run<ReviewResult>>("/api/ads/ai/review", { method: "POST", json: { month, force } }) });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ruleLabel = (id: string) => RULES.find((r) => r.id === id)?.label;

  return (
    <div className="max-w-4xl space-y-6">
      <p className="text-sm text-muted-foreground">The monthly AI review of {monthName(month)}: what worked, and three recommendations. Claude reads the month&apos;s figures, per product then account-wide, and checks whether last month&apos;s applied batches worked (14 days before against 14 after). It never sets bids or budgets: changes still come from the rules. It runs when you click, or on the 1st at 06:00 if that&apos;s on in Ad settings.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input type="month" className="w-40" aria-label="Month" value={month} onChange={(e) => { if (e.target.value) router.replace(`/ads/automation?tab=review&month=${e.target.value}`, { scroll: false }); }} />
        {run
          ? <Button variant="secondary" loading={busy} onClick={() => go(true)} title="Ask again even if the data hasn't changed"><RefreshCwIcon /> Re-run</Button>
          : <Button disabled={!ready} loading={busy} onClick={() => go(false)}><SparklesIcon /> Run review</Button>}
      </div>

      {busy && <p className="text-sm text-muted-foreground">Reviewing {monthName(month)}… (about 30 seconds)</p>}
      {ready && !run && !busy && (
        <EmptyState icon={<SparklesIcon />} title={`No review of ${monthName(month)} yet`} action={<Button variant="secondary" onClick={() => go(false)}><SparklesIcon /> Run review</Button>}>
          Run review asks Claude once; what it cost shows here afterwards.
        </EmptyState>
      )}

      {run && (
        <>
          <section className="space-y-2">
            <h2 className="section-label">Recommendations</h2>
            <ol className="space-y-2">
              {run.result.recommendations.map((r) => (
                <li key={r.rank} className="panel p-4 text-sm">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <span className="num font-semibold text-link">{r.rank}.</span>
                    <b>{r.title}</b>
                    {r.expected_profit_gbp_month != null && <span className="text-xs text-success">about <span className="num">£{r.expected_profit_gbp_month.toFixed(0)}</span> a month</span>}
                    <span className="ml-auto text-xs">
                      {r.maps_to === "manual" ? <span className="text-muted-foreground">Manual action</span> : <Link className="link" href="/ads/automation">Rule: {ruleLabel(r.maps_to) ?? r.maps_to}</Link>}
                    </span>
                  </div>
                  <p className="mt-1">{r.detail}</p>
                </li>
              ))}
            </ol>
          </section>

          <section className="space-y-2">
            <h2 className="section-label">Did last month&apos;s changes work?</h2>
            {run.result.batches.length
              ? <ul className="space-y-2">{run.result.batches.map((b) => (
                  <li key={b.label} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"><b>{b.label}</b> <StatusChip tone={VERDICT[b.verdict] ?? "neutral"}>{b.verdict[0].toUpperCase() + b.verdict.slice(1)}</StatusChip> <span>{b.detail}</span></li>
                ))}</ul>
              : <p className="text-sm text-muted-foreground">No batches were uploaded between the start of the previous month and the end of this one, so there&apos;s nothing to measure yet.</p>}
          </section>

          <section className="space-y-3">
            <h2 className="section-label">By product</h2>
            {run.result.products.map((p) => (
              <div key={p.asin} className="text-sm"><span className="num text-xs text-muted-foreground">{p.asin}</span><p className="whitespace-pre-line">{p.narrative}</p></div>
            ))}
          </section>

          <section className="space-y-2">
            <h2 className="section-label">Account-wide</h2>
            <p className="whitespace-pre-line text-sm">{run.result.account_narrative}</p>
          </section>

          <div className="space-y-1">
            <Uncited list={run.uncited} />
            <CostLine run={run} what="review" />
          </div>
        </>
      )}
      <DataSent key={month} url={`/api/ads/ai/review?month=${month}&preview=1`} />
    </div>
  );
}
