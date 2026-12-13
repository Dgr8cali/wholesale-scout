"use client";

import { PlayIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/ui/info-tip";
import { Kpi } from "@/components/ui/kpi";
import { Skeleton } from "@/components/ui/skeleton";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { api, when } from "@/lib/ui/client";
import type { ReviewOverview, RunResult } from "@/lib/server/reviewRequests";
import type { ReviewsSince } from "@/lib/server/reviewTracker";

const LABEL: Record<string, string> = { orders: "orders listed", added: "new", sent: "sent", not_eligible: "not yet eligible", expired: "expired", error: "errors", pending: "not checked" };
const resultText = (r: RunResult | null) => (r ? Object.entries(r).filter(([, n]) => n).map(([k, n]) => `${n} ${LABEL[k] ?? k}`).join(", ") || "nothing to check" : "—");

/** Settings → Review requests: Amazon's own Request a Review for every eligible order, automatically (off until switched on). */
export function ReviewRequestsTab() {
  const [o, setO] = useState<ReviewOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [since, setSince] = useState<ReviewsSince | null>(null);
  const load = useCallback(() => api<ReviewOverview>("/api/reviews").then(setO).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { load(); api<ReviewsSince>("/api/reviews/tracker").then(setSince).catch(() => setSince(null)); }, [load]);
  if (error) return <ErrorState title="Couldn't load review requests" message={error} />;
  if (!o) return <Skeleton className="h-60 rounded-lg" />;

  const toggle = async (on: boolean) => {
    setBusy("switch");
    try {
      setO(await api<ReviewOverview>("/api/reviews", { method: "PUT", json: { enabled: on } }));
      toast.success(on ? "Review requests will be sent automatically, daily from 10:00" : "Automatic review requests are off");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const run = async () => {
    setBusy("run");
    try {
      const r = await api<{ tick: { state: string; checked?: number; error?: string }; overview: ReviewOverview }>("/api/reviews/run", { method: "POST" });
      setO(r.overview);
      if (r.tick.state === "needs reconnect") toast.error("Amazon rejected the SP-API token: it needs reconnecting");
      else if (r.tick.state === "running") toast.success(`Checked ${r.tick.checked ?? 0} orders; the rest carry on in the background`);
      else if (r.tick.state === "finished") toast.success(`Run finished: ${resultText(r.overview.lastRun.result)}`);
      else toast.message(`Not run: ${r.tick.state}`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  return (
    <div className="space-y-4">
      <section className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <SectionTitle title="Review requests">
            <p>Once a day from 10:00 UK time, the app asks Amazon which shipped orders from the last 35 days can get its <b>Request a Review</b> (Amazon&apos;s own email: no text of ours, no incentive), and sends it for every one Amazon offers it for. Nothing is filtered: product, rating, returns and messages make no difference. Amazon offers it 5 to 30 days after delivery, so an order waits until then.</p>
            <p>An order is never sent twice. No buyer names, emails or addresses are read or kept: only the order ID, its ASIN and dates.</p>
          </SectionTitle>
          <Button variant="secondary" onClick={run} loading={busy === "run"} disabled={!o.enabled || !o.configured || !!busy} title={!o.enabled ? "Switch it on first" : undefined}><PlayIcon /> Run now</Button>
        </div>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <Switch checked={o.enabled} disabled={busy === "switch" || !o.configured} onCheckedChange={toggle} />
          <span className="font-medium">Send review requests automatically</span>
          {o.enabled ? <StatusChip tone="good">On</StatusChip> : <StatusChip tone="neutral">Off</StatusChip>}
        </label>
        {!o.configured && <p className="text-sm text-warn-ink">SP-API isn&apos;t set up on the server (SPAPI_CLIENT_ID, SPAPI_CLIENT_SECRET, SPAPI_REFRESH_TOKEN).</p>}
        {o.needsReconnect && (
          <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger"><b>Needs reconnect:</b> Amazon rejected the SP-API token, so the job has stopped. Authorise the app again in Seller Central and put the new refresh token in SPAPI_REFRESH_TOKEN on the server, then press Run now.{o.reconnectReason ? ` (${o.reconnectReason})` : ""}</p>
        )}
      </section>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Sent, last 7 days" value={o.sentWeek} />
        <Kpi label="Sent this month" value={o.sentMonth} />
        <Kpi label="Waiting for their window" value={o.waiting} hint="Checked again daily" />
        <Kpi label="Expired" value={o.expired} hint="Window closed or Amazon declined" />
        <Kpi label="Errors" value={o.errors} hint="Tried again on the next run" />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Kpi
          label="Reviews gained since requests started"
          value={since?.gained == null ? "—" : `${since.gained > 0 ? "+" : ""}${since.gained}`}
          hint={since?.from
            ? <>Ratings across your own products (Ads products; wholesale listings share their ratings with other sellers, so they aren&apos;t counted) since the first request ({new Date(`${since.from}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}), from Keepa daily. Amazon doesn&apos;t say which buyer left which review: a correlation, not a match.</>
            : "Shows once the first request has been sent."}
        />
      </div>

      <section className="panel space-y-2 p-4 text-sm sm:p-5">
        <h2 className="section-label">Last run</h2>
        {o.lastRun.startedAt ? (
          <p>
            {o.lastRun.running ? <StatusChip tone="info">Running</StatusChip> : <StatusChip tone={o.lastRun.error ? "warn" : "good"}>Finished</StatusChip>}{" "}
            Started {when(o.lastRun.startedAt)} ({o.lastRun.trigger === "manual" ? "Run now" : "daily"}){o.lastRun.finishedAt ? `, finished ${when(o.lastRun.finishedAt)}` : ""}: {resultText(o.lastRun.result)}
          </p>
        ) : <p className="text-muted-foreground">Not run yet.</p>}
        {o.lastRun.error && <p className="text-danger">{o.lastRun.error}</p>}
        {o.recentErrors.length > 0 && (
          <ul className="space-y-1 text-muted-foreground">{o.recentErrors.map((e) => <li key={e.orderId}><span className="num text-foreground">{e.orderId}</span>: {e.error}</li>)}</ul>
        )}
      </section>
      <section className="panel space-y-2 p-4 text-sm" aria-labelledby="orders-api">
        <h3 id="orders-api" className="font-medium">Orders API</h3>
        <p className="text-muted-foreground">Amazon removes Orders v0 on 27 Mar 2027. Side by side, the orders still come from v0 and v2026-01-01 is read and compared each run; switch to v2026 after a week with no differences.</p>
        <label className="flex flex-wrap items-center gap-2">
          <span>Orders come from</span>
          <NativeSelect value={o.ordersApi} onChange={async (e) => {
            try { setO(await api<ReviewOverview>("/api/reviews", { method: "PUT", json: { ordersApi: e.target.value } })); toast.success("Orders API switched"); } catch (err) { toast.error((err as Error).message); }
          }}>
            <NativeSelectOption value="v0">v0 only</NativeSelectOption>
            <NativeSelectOption value="side_by_side">v0, with v2026-01-01 compared</NativeSelectOption>
            <NativeSelectOption value="v2026">v2026-01-01</NativeSelectOption>
          </NativeSelect>
        </label>
        {o.ordersCompare.length > 0 ? (
          <ul className="space-y-1 text-muted-foreground">{o.ordersCompare.map((c) => (
            <li key={c.runAt}>{when(c.runAt)}: {c.error ? <span className="text-danger">v2026 failed: {c.error}</span> : <>v0 {c.v0}, v2026 {c.v2026}; only in v0 {c.onlyV0}, only in v2026 {c.onlyV2026}, dates differ {c.mismatched}</>}</li>
          ))}</ul>
        ) : <p className="text-muted-foreground">No side-by-side run yet.</p>}
      </section>
    </div>
  );
}
