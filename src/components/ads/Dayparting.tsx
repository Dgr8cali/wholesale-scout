"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useDialogs } from "@/components/Dialogs";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { CELL_MIN_CLICKS, LOOKBACKS, MAX_BOOST_PCT, MAX_CUT_PCT, windowsOf, windowText, type DaypartSettings, type HeatCell, type Heatmap, type ScheduleHour } from "@/lib/ads/daypart";
import type { DaypartOverview } from "@/lib/server/daypart";
import { api, gbp, when } from "@/lib/ui/client";
import { cn } from "@/lib/utils";

type Sched = DaypartOverview["schedules"][number];
type Active = DaypartOverview["active"][number];
type Log = DaypartOverview["log"][number];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hhmm = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const scheduleText = (h: ScheduleHour[]) => (h.length ? windowsOf(h).map(windowText).join(", ") : "—");

/** Settings, switches, proposed schedules, heatmap, bids moved now and recent changes. */
export function DaypartEngine() {
  const [o, setO] = useState<DaypartOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => api<DaypartOverview>("/api/ads/dayparting").then((r) => { setErr(null); setO(r); }, (e: Error) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  if (err) return <ErrorState message={err} onRetry={load} />;
  if (!o) return <TableSkeleton rows={6} />;
  return (
    <div className="space-y-8">
      <Controls o={o} reload={load} />
      <Products o={o} reload={load} />
      <Schedules rows={o.schedules} />
      <HeatmapPanel products={o.products} />
      <MovedNow rows={o.active} />
      <RecentChanges rows={o.log} />
    </div>
  );
}

function Controls({ o, reload }: { o: DaypartOverview; reload: () => void }) {
  const { confirm } = useDialogs();
  const [f, setF] = useState<DaypartSettings>(o.settings);
  const [busy, setBusy] = useState(false);
  const post = async (json: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try { await api("/api/ads/dayparting", { method: "POST", json }); toast.success(ok); reload(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const save = () => post({ action: "settings", ...f }, "Dayparting settings saved; schedules recomputed");
  const revert = async () => {
    if (!(await confirm({ title: "Revert all dayparting now?", description: `Every bid dayparting has moved (${o.active.length} now) goes back to its base bid straight away (a bid you changed by hand during a window is kept), and dayparting is set to Propose so nothing moves again until you switch Apply back on.`, confirmLabel: "Revert all", destructive: true }))) return;
    setBusy(true);
    try {
      const r = await api<{ restored: number; kept: number; failed: number }>("/api/ads/dayparting", { method: "POST", json: { action: "revert" } });
      (r.failed ? toast.error : toast.success)(`Put back ${r.restored}, kept ${r.kept} changed by hand${r.failed ? `, ${r.failed} failed (retried every minute, emailed)` : ""}. Dayparting is in Propose.`);
      reload();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const num = (k: keyof DaypartSettings) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: Number(e.target.value) });
  return (
    <section aria-labelledby="dp-run" className="space-y-3">
      <h2 id="dp-run" className="text-base font-semibold">How it runs</h2>
      <p className="text-sm text-muted-foreground">
        Bids move only when all three are on: <b>Apply</b> here, the <Link className="link" href="/ads/automation?tab=settings">Apply kill switch</Link> ({o.killSwitch ? "on" : "off"}), and the product&apos;s own <b>Dayparting</b> switch below (all off).
        Each window moves a campaign&apos;s enabled keyword and target bids from their base bid (never from a moved bid), within the bid floor and ceiling, and puts the base back at the window&apos;s end, also after WS was down. A bid changed in Amazon during a window is kept as the new base. A campaign whose bids another tool (such as AdPilotPro) or you changed in the last 7 days is left alone.
      </p>
      {o.offReason && <p className="text-sm text-danger">Dayparting set itself to Propose{o.offAt ? ` on ${hhmm(o.offAt)}` : ""}: {o.offReason}</p>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        <div className="space-y-1">
          <Label htmlFor="dp-mode">Mode</Label>
          <NativeSelect id="dp-mode" value={f.apply ? "apply" : "propose"} onChange={(e) => setF({ ...f, apply: e.target.value === "apply" })}>
            <NativeSelectOption value="propose">Propose</NativeSelectOption>
            <NativeSelectOption value="apply">Apply</NativeSelectOption>
          </NativeSelect>
        </div>
        <div className="space-y-1"><Label htmlFor="dp-cut">Cut, %</Label><Input id="dp-cut" type="number" min={1} max={MAX_CUT_PCT} value={f.cutPct} onChange={num("cutPct")} /></div>
        <div className="space-y-1"><Label htmlFor="dp-boost">Raise, % (0 off)</Label><Input id="dp-boost" type="number" min={0} max={MAX_BOOST_PCT} value={f.boostPct} onChange={num("boostPct")} /></div>
        <div className="space-y-1">
          <Label htmlFor="dp-look">Based on</Label>
          <NativeSelect id="dp-look" value={String(f.lookbackDays)} onChange={(e) => setF({ ...f, lookbackDays: Number(e.target.value) })}>
            {LOOKBACKS.map((d) => <NativeSelectOption key={d} value={String(d)}>{d} days</NativeSelectOption>)}
          </NativeSelect>
        </div>
        <div className="space-y-1"><Label htmlFor="dp-clicks">Min clicks an hour</Label><Input id="dp-clicks" type="number" min={3} value={f.minClicks} onChange={num("minClicks")} /></div>
        <div className="space-y-1"><Label htmlFor="dp-factor">ACoS × target</Label><Input id="dp-factor" type="number" step="0.1" min={1} max={5} value={f.acosFactor} onChange={num("acosFactor")} /></div>
        <div className="space-y-1"><Label htmlFor="dp-orders">Few orders, at most</Label><Input id="dp-orders" type="number" min={0} max={10} value={f.maxOrders} onChange={num("maxOrders")} /></div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={save} disabled={busy}>Save</Button>
        <Button variant="outline" onClick={() => post({ action: "recompute" }, "Schedules recomputed")} disabled={busy}>Recompute schedules</Button>
        <Button variant="destructive" onClick={revert} disabled={busy}>Revert all dayparting now{o.active.length ? ` (${o.active.length})` : ""}</Button>
      </div>
    </section>
  );
}

function Products({ o, reload }: { o: DaypartOverview; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const flip = async (asin: string, on: boolean) => {
    setBusy(asin);
    try { await api("/api/ads/dayparting", { method: "POST", json: { action: "product", asin, on } }); toast.success(`Dayparting ${on ? "on" : "off"} for ${asin}${on ? "" : ": its moved bids go back within a minute"}`); reload(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const cols: DataColumn<DaypartOverview["products"][number]>[] = [
    { id: "p", header: "Product", mobile: "title", cell: (r) => <Link className="link" href={`/products/${r.asin}`}><span className="line-clamp-1">{r.title ?? r.asin}</span><span className="num text-xs text-muted-foreground">{r.asin}</span></Link> },
    { id: "c", header: "Campaigns", numeric: true, cell: (r) => r.campaigns },
    { id: "s", header: "With a schedule", numeric: true, mobile: 1, cell: (r) => r.proposed },
    { id: "v", header: "Est. saving, 30 days", numeric: true, mobile: 2, cell: (r) => gbp(r.saving30) },
    { id: "on", header: "Dayparting", mobile: 3, cell: (r) => <Switch aria-label={`Dayparting for ${r.asin}`} checked={r.daypart} disabled={busy === r.asin} onCheckedChange={(v) => flip(r.asin, v)} /> },
  ];
  return (
    <section aria-labelledby="dp-products" className="space-y-2">
      <h2 id="dp-products" className="text-base font-semibold">Products</h2>
      <DataTable rows={o.products} columns={cols} getRowId={(r) => r.asin} paged={false} empty={{ title: "No products with hourly data yet" }} />
    </section>
  );
}

function Schedules({ rows }: { rows: Sched[] }) {
  const cols: DataColumn<Sched>[] = [
    { id: "c", header: "Campaign", mobile: "title", sortValue: (r) => r.campaign_name ?? r.campaign_id, cell: (r) => <span className="block max-w-72"><span className="line-clamp-2">{r.campaign_name ?? r.campaign_id}</span><span className="num text-xs text-muted-foreground">{r.asin ?? "no product"} · target {r.target_acos != null ? `${Math.round(Number(r.target_acos) * 100)}%` : "—"}</span></span> },
    { id: "h", header: "Proposed schedule (UK)", mobile: 1, cell: (r) => <span className="text-xs" title={r.hours.map((h) => `${String(h.hour).padStart(2, "0")}:00 ${h.pct}%: ${h.reason}`).join("\n")}>{scheduleText(r.hours)}</span> },
    { id: "v", header: "Saving, 30 days", numeric: true, mobile: 2, sortValue: (r) => r.saving30, cell: (r) => gbp(r.saving30) },
    { id: "x", header: "Extra spend", numeric: true, cell: (r) => (r.extra_spend30 ? gbp(r.extra_spend30) : "—") },
    { id: "risk", header: "Sales in cut hours", numeric: true, cell: (r) => (r.hours.some((h) => h.pct < 0) ? gbp(r.sales_at_risk30) : "—") },
    { id: "st", header: "Status", mobile: 3, cell: (r) => <StatusChip tone={r.tone} icon={false} className="whitespace-normal text-left">{r.status}</StatusChip> },
  ];
  return (
    <section aria-labelledby="dp-sched" className="space-y-2">
      <h2 id="dp-sched" className="text-base font-semibold">Proposed schedules</h2>
      <p className="text-sm text-muted-foreground">Per campaign, from its hourly data. The saving is the last 30 days&apos; spend in the cut hours × the cut (the same clicks at a lower bid); fewer clicks and some of those hours&apos; sales may go too. Hover a schedule for each hour&apos;s reason.</p>
      <DataTable rows={rows} columns={cols} getRowId={(r) => r.campaign_id} paged={false} initialSort={{ id: "v", desc: true }} empty={{ title: "No schedules yet", description: "They're worked out from the hourly data: import a report below." }} />
    </section>
  );
}

type Metric = "cost" | "orders" | "acos" | "cvr";
const METRIC: Record<Metric, { label: string; value: (c: HeatCell) => number | null; fmt: (c: HeatCell) => string; worse: boolean }> = {
  cost: { label: "Spend", value: (c) => c.cost, fmt: (c) => (c.cost ? `£${c.cost.toFixed(c.cost < 10 ? 2 : 0)}` : ""), worse: false },
  orders: { label: "Orders", value: (c) => c.orders, fmt: (c) => (c.orders ? String(c.orders) : ""), worse: false },
  acos: { label: "ACoS", value: (c) => (c.acos === Infinity ? null : c.acos), fmt: (c) => (c.acos == null ? "" : c.acos === Infinity ? "∞" : `${Math.round(c.acos * 100)}%`), worse: true },
  cvr: { label: "Conversion", value: (c) => c.cvr, fmt: (c) => (c.cvr == null ? "" : `${Math.round(c.cvr * 100)}%`), worse: false },
};

function HeatmapPanel({ products }: { products: DaypartOverview["products"] }) {
  const [asin, setAsin] = useState(products[0]?.asin ?? "");
  const [campaign, setCampaign] = useState("");
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState<Metric>("cost");
  const [h, setH] = useState<(Heatmap & { campaigns: { campaignId: string; name: string | null }[]; schedule: ScheduleHour[] }) | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!asin) return;
    const q = new URLSearchParams({ days: String(days), ...(campaign ? { campaign } : { asin }) });
    api<typeof h>(`/api/ads/dayparting/heatmap?${q}`).then((r) => { setErr(null); setH(r); }, (e: Error) => setErr(e.message));
  }, [asin, campaign, days]);
  const m = METRIC[metric];
  const max = useMemo(() => Math.max(0, ...(h?.cells ?? []).map((c) => m.value(c) ?? 0)), [h, m]);
  const cut = new Map((h?.schedule ?? []).map((s) => [s.hour, s.pct]));
  if (!products.length) return null;
  return (
    <section aria-labelledby="dp-heat" className="space-y-3">
      <h2 id="dp-heat" className="text-base font-semibold">Heatmap: hour of day × day of week</h2>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1"><Label htmlFor="hm-p">Product</Label>
          <NativeSelect id="hm-p" value={asin} onChange={(e) => { setAsin(e.target.value); setCampaign(""); }}>
            {products.map((p) => <NativeSelectOption key={p.asin} value={p.asin}>{p.asin}{p.title ? ` · ${p.title.slice(0, 40)}` : ""}</NativeSelectOption>)}
          </NativeSelect></div>
        <div className="space-y-1"><Label htmlFor="hm-c">Campaign</Label>
          <NativeSelect id="hm-c" value={campaign} onChange={(e) => setCampaign(e.target.value)}>
            <NativeSelectOption value="">All the product&apos;s campaigns</NativeSelectOption>
            {(h?.campaigns ?? []).map((c) => <NativeSelectOption key={c.campaignId} value={c.campaignId}>{(c.name ?? c.campaignId).slice(0, 60)}</NativeSelectOption>)}
          </NativeSelect></div>
        <div className="space-y-1"><Label htmlFor="hm-d">Last</Label>
          <NativeSelect id="hm-d" value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
            {LOOKBACKS.map((d) => <NativeSelectOption key={d} value={String(d)}>{d} days</NativeSelectOption>)}
          </NativeSelect></div>
        <div className="space-y-1"><Label htmlFor="hm-m">Show</Label>
          <NativeSelect id="hm-m" value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
            {(Object.keys(METRIC) as Metric[]).map((k) => <NativeSelectOption key={k} value={k}>{METRIC[k].label}</NativeSelectOption>)}
          </NativeSelect></div>
      </div>
      {err && <ErrorState compact message={err} />}
      {h && (
        <>
          {h.warning && <p className="text-sm text-warn-ink">{h.warning}</p>}
          <p className="text-xs text-muted-foreground">
            {h.from ? `${h.from} to ${h.to}, ${h.days} days with data` : "No data"} · spend {gbp(h.totals.cost)}, {h.totals.clicks} clicks, {h.totals.orders} orders.
            Greyed cells have under {CELL_MIN_CLICKS} clicks.{campaign && h.schedule.length ? " Hours under a line are in the proposed schedule (red: cut, green: raise)." : ""}
          </p>
          <div className="overflow-x-auto">
            <table className="border-separate border-spacing-0.5 text-xs">
              <caption className="sr-only">{m.label} by day of week and hour</caption>
              <thead><tr><th scope="col" className="w-8" />{Array.from({ length: 24 }, (_, i) => (
                <th key={i} scope="col" className={cn("num w-9 font-normal text-muted-foreground", cut.get(i) && (cut.get(i)! < 0 ? "border-b-2 border-danger" : "border-b-2 border-success"))}>{String(i).padStart(2, "0")}</th>
              ))}</tr></thead>
              <tbody>{DAYS.map((d, wi) => (
                <tr key={d}><th scope="row" className="pr-1 text-left font-normal text-muted-foreground">{d}</th>
                  {h.cells.filter((c) => c.weekday === wi + 1).map((c) => {
                    const v = m.value(c);
                    const share = max > 0 && v != null ? v / max : 0;
                    return (
                      <td key={c.hour} title={`${d} ${String(c.hour).padStart(2, "0")}:00 · £${c.cost.toFixed(2)} spend, ${c.clicks} clicks, ${c.orders} orders, ACoS ${c.acos == null ? "—" : c.acos === Infinity ? "no sales" : `${Math.round(c.acos * 100)}%`}`}
                        // Too few clicks to read: greyed (muted text on a dashed outline, no colour), still legible.
                        className={cn("num h-7 w-9 rounded-sm text-center", c.thin && "text-muted-foreground outline-1 -outline-offset-1 outline-border outline-dashed")}
                        style={{ background: !c.thin && v != null && share > 0 ? `color-mix(in oklch, var(${m.worse ? "--destructive" : "--primary"}) ${Math.round(10 + share * 60)}%, transparent)` : undefined }}>
                        {m.fmt(c)}
                      </td>
                    );
                  })}
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function MovedNow({ rows }: { rows: Active[] }) {
  const cols: DataColumn<Active>[] = [
    { id: "e", header: "Keyword / target", mobile: "title", cell: (r) => <span className="num text-xs">{r.entity_type === "keywords" ? "Keyword" : "Target"} {r.entity_id}</span> },
    { id: "c", header: "Campaign", cell: (r) => <span className="num text-xs">{r.campaign_id}</span> },
    { id: "b", header: "Base bid", numeric: true, mobile: 1, cell: (r) => gbp(r.base_bid) },
    { id: "n", header: "Now", numeric: true, mobile: 2, cell: (r) => `${gbp(r.applied_bid)} (${r.pct > 0 ? "+" : ""}${r.pct}%)` },
    { id: "u", header: "Back at", mobile: 3, cell: (r) => <span className={cn(Date.parse(r.window_end) < Date.now() && "text-danger")}>{hhmm(r.window_end)}{r.last_error ? ` · ${r.last_error}` : ""}</span> },
  ];
  return (
    <section aria-labelledby="dp-active" className="space-y-2">
      <h2 id="dp-active" className="text-base font-semibold">Bids moved now</h2>
      <DataTable rows={rows} columns={cols} getRowId={(r) => `${r.entity_type}:${r.entity_id}`} paged={false} empty={{ title: "None", description: "Every bid is at its base." }} />
    </section>
  );
}

function RecentChanges({ rows }: { rows: Log[] }) {
  const cols: DataColumn<Log>[] = [
    { id: "t", header: "When", mobile: "title", cell: (r) => when(r.applied_at) },
    { id: "w", header: "What", mobile: 1, cell: (r) => (r.rule === "dayparting" ? (Number(r.new_value) < Number(r.old_value) ? "Cut" : "Raised") : r.change?.kept ? "Kept your change" : "Put back") },
    { id: "e", header: "Keyword / target", cell: (r) => <span className="num text-xs">{r.entity_type === "keywords" ? "Keyword" : "Target"} {r.entity_id}</span> },
    { id: "v", header: "Bid", numeric: true, mobile: 2, cell: (r) => `£${Number(r.old_value).toFixed(2)} → £${Number(r.new_value).toFixed(2)}` },
    { id: "s", header: "Result", mobile: 3, cell: (r) => (r.api_status === "applied" ? <StatusChip tone="good">Done</StatusChip> : <StatusChip tone="bad" title={r.api_error ?? undefined}>Error</StatusChip>) },
  ];
  return (
    <section aria-labelledby="dp-log" className="space-y-2">
      <h2 id="dp-log" className="text-base font-semibold">Recent dayparting changes</h2>
      <p className="text-sm text-muted-foreground">Also in <Link className="link" href="/ads/proposals?tab=log">Proposals → Change log</Link>, where a cut can be undone (the base bid goes back; the window still ends as planned).</p>
      <DataTable rows={rows} columns={cols} getRowId={(r) => `${r.applied_at}:${r.entity_type}:${r.entity_id}:${r.rule}`} pageSize={25} empty={{ title: "Nothing yet", description: "Dayparting hasn't moved a bid." }} />
    </section>
  );
}
