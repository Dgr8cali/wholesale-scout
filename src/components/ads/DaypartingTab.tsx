"use client";

import { FileUpIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { DaypartEngine } from "@/components/ads/Dayparting";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/States";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { FileDrop } from "@/components/ui/file-drop";
import { Kpi } from "@/components/ui/kpi";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip } from "@/components/ui/status-chip";
import { HOURLY_COLUMNS_HINT } from "@/lib/ads/hourly";
import type { HourlyImport, HourlyStatus } from "@/lib/server/adsHourly";
import { api, when } from "@/lib/ui/client";

const day = (d: string | null) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—");
const STATUS: Record<HourlyImport["status"], { label: string; tone: "good" | "bad" | "neutral" }> = {
  imported: { label: "Imported", tone: "good" }, failed: { label: "Failed", tone: "bad" }, skipped: { label: "Skipped", tone: "neutral" },
};

/** When an emailed report's signed link stops working: "until 15 Dec 12:28", or "expired 15 Dec 12:28". */
function linkExpiry(r: HourlyImport) {
  if (!r.link_expires_at) return null;
  const t = new Date(r.link_expires_at);
  const at = t.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
  return t.getTime() > Date.now() ? <span className="text-xs text-muted-foreground">Link works until {at}</span> : <span className="text-xs text-warn-ink">Link expired {at}</span>;
}

const cols = (reprocess: (r: HourlyImport) => void, busyId: string | null): DataColumn<HourlyImport>[] => [
  { id: "at", header: "Received", mobile: "title", sortValue: (r) => r.received_at, cell: (r) => when(r.received_at) },
  { id: "source", header: "From", mobile: 1, cell: (r) => (r.source === "email" ? "Report email" : "Upload") },
  { id: "status", header: "Result", mobile: 2, cell: (r) => <StatusChip tone={STATUS[r.status].tone}>{STATUS[r.status].label}</StatusChip> },
  { id: "range", header: "Days", cell: (r) => (r.date_from ? `${day(r.date_from)} – ${day(r.date_to)}` : "—") },
  { id: "rows", header: "Rows", numeric: true, cell: (r) => r.rows },
  { id: "note", header: "Note", cell: (r) => (
    <div className="space-y-0.5">
      <span className="text-xs text-muted-foreground">{r.error ?? r.file_name ?? ""}</span>
      {r.status !== "imported" && <div>{linkExpiry(r)}</div>}
    </div>
  ) },
  { id: "act", header: "", cell: (r) => (r.source === "email" && r.email_id && r.status !== "imported"
    ? <Button size="sm" variant="outline" disabled={busyId !== null} onClick={() => reprocess(r)} title="Read the email again and retry the import">{busyId === r.id ? "Reprocessing…" : "Reprocess"}</Button>
    : null) },
];

/**
 * Automation → Dayparting: lower bids in the hours that waste money (and, optionally, raise them in
 * the hours that sell), from hourly data per campaign, with the hourly data it works from.
 */
export function DaypartingTab() {
  return (
    <div className="space-y-8">
      <p className="text-sm text-muted-foreground">Lower bids in the hours that waste money (and, optionally, raise them in the hours that sell), from hourly data per campaign. UK time. WS moves the bids itself and puts the base bid back at each window&apos;s end.</p>
      <DaypartEngine />
      <HourlyData />
    </div>
  );
}

function HourlyData() {
  const [s, setS] = useState<HourlyStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<HourlyStatus>("/api/ads/hourly").then((r) => { setErr(null); setS(r); }, (e: Error) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const [reprocessing, setReprocessing] = useState<string | null>(null);
  const reprocess = async (r: HourlyImport) => {
    setReprocessing(r.id);
    try {
      const x = await api<{ status: string; detail: string }>("/api/ads/hourly/reprocess", { method: "POST", json: { importId: r.id } });
      if (x.status === "imported") toast.success(`Imported: ${x.detail}`);
      else toast.error(`Still ${x.status}: ${x.detail}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setReprocessing(null);
      load();
    }
  };

  const upload = async (files: FileList) => {
    const f = files[0];
    if (!f) return;
    setBusy(true);
    try {
      const r = await api<{ rows: number; campaigns: number; dateFrom: string; dateTo: string; warnings: string[] }>("/api/ads/hourly", { method: "POST", json: { name: f.name, text: await f.text() } });
      toast.success(`Imported ${r.rows} hourly rows for ${r.campaigns} campaigns, ${day(r.dateFrom)} – ${day(r.dateTo)}`);
      for (const w of r.warnings) toast.warning(w);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const c = s?.coverage;
  return (
    <div className="space-y-6">
      {err && <ErrorState message={err} onRetry={load} />}
      {!s && !err && <TableSkeleton rows={4} />}
      {s && c && (
        <>
          <section aria-labelledby="hourly-data" className="space-y-3">
            <h2 id="hourly-data" className="text-base font-semibold">Hourly data</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Kpi label="Days" value={c.days} hint={c.from ? `${day(c.from)} – ${day(c.to)}` : "none yet"} />
              <Kpi label="Campaigns" value={c.campaigns} hint={`${c.linked} linked to a product`} />
              <Kpi label="Gaps" value={c.missingDays.length} hint={c.missingDays.length ? c.missingDays.slice(0, 3).map(day).join(", ") : "no missing days"} />
              <Kpi label="Report email" value={s.inbound.webhookSecret && s.inbound.apiKey ? "Set up" : "Not set up"} hint={s.imports.find((i) => i.source === "email") ? `last ${when(s.imports.find((i) => i.source === "email")!.received_at)}` : "none received yet"} />
            </div>
            {c.days > 0 && c.days < 14 && <p className="text-sm text-warn-ink">Under 14 days of hourly data: the heatmap and any schedule need at least 14 days to mean much.</p>}
          </section>
          <FileDrop onFiles={upload} busy={busy} size="compact" icon={<FileUpIcon />} accept=".csv,text/csv"
            title="Upload an hourly campaign report (.csv)"
            hint={`For a backfill, or a day the email didn't come. Columns: ${HOURLY_COLUMNS_HINT}. Re-uploading the same days replaces them.`} />
          <section aria-labelledby="hourly-imports" className="space-y-2">
            <h2 id="hourly-imports" className="text-base font-semibold">Latest imports</h2>
            <DataTable rows={s.imports} columns={cols(reprocess, reprocessing)} getRowId={(r) => r.id} paged={false} empty={{ title: "No hourly report imported yet", description: "Upload one above, or set up the report email." }} />
          </section>
        </>
      )}
    </div>
  );
}
