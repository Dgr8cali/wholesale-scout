"use client";

import { ChevronRightIcon, StarIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Sparkline } from "@/components/results/Sparkline";
import { Button } from "@/components/ui/button";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { InfoTip } from "@/components/ui/info-tip";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/ui/status-chip";
import { TextButton } from "@/components/ui/text-button";
import type { ReviewWeek } from "@/lib/reviews/tracker";
import type { ProductReviews } from "@/lib/server/reviewTracker";
import { api } from "@/lib/ui/client";
import { cn } from "@/lib/utils";

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const signed = (v: number | null, dp = 0) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(dp)}`);

const COLS: DataColumn<ReviewWeek>[] = [
  { id: "week", header: "Week of", mobile: "title", cell: (r) => <span className="num whitespace-nowrap">{day(r.week)}</span> },
  { id: "sent", header: "Requests sent", numeric: true, mobile: 1, cell: (r) => r.requestsSent },
  { id: "gained", header: "Ratings gained", numeric: true, mobile: 2, cell: (r) => signed(r.ratingsGained) },
  { id: "change", header: "Star rating change", numeric: true, mobile: 3, cell: (r) => <span className={r.ratingChange != null && r.ratingChange < 0 ? "text-danger" : undefined}>{signed(r.ratingChange, 1)}</span> },
  { id: "end", header: "At the week's end", numeric: true, cell: (r) => (r.ratingAtEnd == null && r.ratingsAtEnd == null ? "—" : `${r.ratingAtEnd?.toFixed(1) ?? "—"}★ · ${r.ratingsAtEnd ?? "—"}`) },
];

/** A product's Reviews section on the dashboard: rating, ratings count, the trend, requests vs ratings by week, alerts. */
export function ReviewsPanel({ asin }: { asin: string }) {
  const [open, setOpen] = useState(true);
  const [r, setR] = useState<ProductReviews | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { api<ProductReviews>(`/api/reviews/tracker?asin=${asin}`).then((x) => { setR(x); setError(null); }).catch((e: Error) => setError(e.message)); }, [asin]);
  useEffect(() => { load(); }, [load]);
  const dismiss = async (id: string) => {
    try { await api("/api/reviews/tracker", { method: "POST", json: { action: "dismiss", id } }); load(); } catch (e) { toast.error((e as Error).message); }
  };

  return (
    <div>
      <TextButton aria-expanded={open} className="text-meta font-medium" onClick={() => setOpen((v) => !v)}>
        <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} /> Reviews
        {r?.latest && <span className="num ml-1 font-normal text-muted-foreground">{r.latest.rating?.toFixed(1) ?? "—"}★ · {r.latest.ratings ?? "—"} ratings</span>}
        {!!r?.alerts.length && <StatusChip tone="bad" className="ml-1">{r.alerts.length} alert{r.alerts.length === 1 ? "" : "s"}</StatusChip>}
      </TextButton>
      {open && (
        <div className="mt-2 space-y-3">
          {error ? <ErrorState title="Couldn't load the reviews" message={error} onRetry={load} /> : !r ? <Skeleton className="h-32 rounded-xl" /> : (
            <>
              {r.alerts.map((a) => (
                <div key={a.id} role="alert" className="flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  <span className="flex-1"><b>{a.kind === "rating_drop" ? "Star rating down" : "New 1- or 2-star rating"}</b>: {a.detail}</span>
                  <Button size="icon-sm" variant="ghost" aria-label="Dismiss this alert" onClick={() => dismiss(a.id)}><XIcon /></Button>
                </div>
              ))}
              {!r.latest ? (
                <p className="text-sm text-muted-foreground">{r.lastRun.on ? `No ratings yet: Keepa shows none for this product (checked ${day(r.lastRun.on)}). They're read again daily from 10:30 UK time.` : "No ratings recorded yet: the tracker reads them from Keepa once a day from 10:30 UK time."}{r.lastRun.error ? ` Last attempt: ${r.lastRun.error}` : ""}</p>
              ) : (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                  <span className="flex items-center gap-1"><StarIcon aria-hidden className="size-4 text-warn" /><b className="num text-lg">{r.latest.rating?.toFixed(1) ?? "—"}</b> stars</span>
                  <span><b className="num text-lg">{r.latest.ratings ?? "—"}</b> ratings</span>
                  <span className="flex items-center gap-2 text-muted-foreground">Ratings, 90 days <Sparkline values={r.series.map((d) => d.ratings)} width={120} label="Ratings count, last 90 days" /></span>
                  <span className="flex items-center gap-2 text-muted-foreground">Stars <Sparkline values={r.series.map((d) => d.rating)} width={120} label="Star rating, last 90 days" /></span>
                  <span className="text-meta text-muted-foreground">As of {day(r.latest.day)} · Keepa{r.since ? `, history from ${day(r.since)}` : ""}</span>
                </div>
              )}
              <div className="flex items-center gap-1 text-meta font-medium">
                Last 8 weeks: requests sent vs ratings gained
                <InfoTip label="About this table">Requests are counted in the week they were sent (Monday to Sunday, UK time); ratings gained are Amazon&apos;s ratings count at the week&apos;s end less at its start, and the star rating&apos;s change likewise.</InfoTip>
              </div>
              <DataTable rows={r.weeks} columns={COLS} getRowId={(w) => w.week} caption="Review requests sent and ratings gained per week" dense paged={false} />
              <p className="text-xs text-muted-foreground">Amazon doesn&apos;t say which buyer left which review, so requests and ratings are a correlation, not a match. A new 1- or 2-star rating is worked out from the rating and the count (Keepa has no per-star counts), so it&apos;s flagged only when the numbers leave no other way.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
