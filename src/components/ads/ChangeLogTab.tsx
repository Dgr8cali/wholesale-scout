"use client";

import { HistoryIcon, Undo2Icon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip } from "@/components/ui/status-chip";
import { GOAL_LABEL, type Goal } from "@/lib/ads/goals";
import { api } from "@/lib/ui/client";

interface LogRow {
  id: string; applied_at: string; run_id: string | null; product_asin: string | null; rule: string;
  entity_type: string; entity_id: string | null; field: string; old_value: string | null; new_value: string | null;
  api_status: "applied" | "error"; api_error: string | null; source: string; undo_of: string | null; undone_by: string | null;
}

const ENTITY: Record<string, string> = { keywords: "Keyword", targets: "Target", campaigns: "Campaign", adGroups: "Ad group", productAds: "Product ad", negativeKeywords: "Negative keyword", campaignNegativeKeywords: "Campaign negative", negativeTargets: "Negative ASIN", campaignNegativeTargets: "Campaign negative ASIN",
  sbCampaigns: "SB campaign", sbAdGroups: "SB ad group", sbAds: "SB ad", sbKeywords: "SB keyword", sbNegativeKeywords: "SB negative keyword", sbTargets: "SB target",
  sdCampaigns: "SD campaign", sdAdGroups: "SD ad group", sdProductAds: "SD product ad", sdTargets: "SD target", sdNegativeTargets: "SD negative ASIN",
  sbAsset: "SB creative asset", product: "Product" };
const fieldName = (f: string) => (f.startsWith("placement:") ? `${f.slice(20).replace(/_/g, " ").toLowerCase()} placement` : f);
function value(field: string, v: string | null): string {
  if (v == null) return "—";
  if (field === "create") {
    try { const o = JSON.parse(v) as { text?: string; asin?: string; matchType?: string; bid?: number }; return [o.text ?? o.asin, o.matchType?.toLowerCase(), o.bid != null ? `£${o.bid.toFixed(2)}` : null].filter(Boolean).join(" · "); } catch { return v; }
  }
  if (field === "bid" || field === "budget") return Number.isFinite(Number(v)) ? `£${Number(v).toFixed(2)}` : v;
  if (field.startsWith("placement:")) return `+${v}%`;
  if (field === "goal") return GOAL_LABEL[v as Goal] ?? v;
  return v;
}
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Proposals → Change log: every change sent to Amazon Ads, with an undo for each one applied. */
export function ChangeLogTab({ asin }: { asin?: string } = {}) {
  const [rows, setRows] = useState<LogRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // ?run=: one run's rows (from Auto runs).
  const run = useSearchParams().get("run");
  // asin: one product's rows (its page's History tab).
  const query = new URLSearchParams([...(run ? [["run", run]] : []), ...(asin ? [["asin", asin]] : [])]).toString();
  const load = useCallback(() => api<{ rows: LogRow[] }>(`/api/ads/change-log${query ? `?${query}` : ""}`).then((r) => setRows(r.rows)).catch((e: Error) => setError(e.message)), [query]);
  useEffect(() => { load(); }, [load]);
  if (error) return <ErrorState title="Couldn't load the change log" message={error} />;
  if (!rows) return <TableSkeleton rows={6} columns={6} />;

  const undo = async (id: string) => {
    setBusy(id);
    try {
      const r = await api<{ status: string; message: string | null }>(`/api/ads/change-log/${id}/undo`, { method: "POST" });
      if (r.status === "applied") toast.success("Undone: the old value is back at Amazon");
      else toast.error(r.message ?? `Not undone (${r.status})`);
      await load();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  const columns: DataColumn<LogRow>[] = [
    { id: "when", header: "When", sortValue: (r) => r.applied_at, cell: (r) => <span className="num whitespace-nowrap">{when(r.applied_at)}</span> },
    {
      id: "what", header: "Change", mobile: "title", className: "min-w-[14rem]", sortValue: (r) => r.entity_type + r.field,
      cell: (r) => (
        <div className="min-w-0">
          <div className="font-medium">{r.undo_of ? "Undo: " : ""}{ENTITY[r.entity_type] ?? r.entity_type} {r.field === "create" ? "created" : fieldName(r.field)}</div>
          <div className="text-meta text-muted-foreground">{r.product_asin && <span className="num">{r.product_asin}</span>} · {r.rule.replace(/_/g, " ")}{r.source === "auto" && " · auto"}{r.source === "launch" && " · launch"}{r.source === "mcp" && " · via Claude"}{r.entity_id && <> · <span className="num">{r.entity_id}</span></>}</div>
        </div>
      ),
    },
    { id: "value", header: "Old → new", mobile: 1, cell: (r) => <span className="whitespace-nowrap"><span className="text-muted-foreground">{value(r.field, r.old_value)}</span> → <b>{r.field === "create" && r.new_value === "deleted" ? "deleted" : value(r.field, r.new_value)}</b></span> },
    {
      id: "status", header: "Result", mobile: 2, sortValue: (r) => r.api_status,
      cell: (r) => r.api_status === "applied"
        ? <>{r.undone_by ? <StatusChip tone="neutral">Undone</StatusChip> : <StatusChip tone="good">Applied</StatusChip>}</>
        : <span><StatusChip tone="bad">Error</StatusChip>{r.api_error && <span className="block max-w-[22rem] text-meta text-danger">{r.api_error}</span>}</span>,
    },
    {
      id: "act", header: <span className="sr-only">Undo</span>, mobile: 3, className: "text-right whitespace-nowrap",
      cell: (r) => r.api_status !== "applied" || r.undone_by || r.undo_of || r.source === "launch" ? null : confirm === r.id ? (
        <span className="inline-flex gap-1">
          <Button size="sm" variant="destructive" loading={busy === r.id} disabled={!!busy && busy !== r.id} onClick={() => undo(r.id)}>{r.rule === "goal" ? "Put the old goal back" : "Send old value back"}</Button>
          <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setConfirm(null)}>Cancel</Button>
        </span>
      ) : (
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setConfirm(r.id)}><Undo2Icon /> Undo</Button>
      ),
    },
  ];
  return (
    <div className="space-y-3">
      {run && <p role="status" className="text-sm">Showing one automatic run&apos;s changes. <Link className="link" href="/ads/proposals?tab=log">Show every change</Link></p>}
      <p className="max-w-3xl text-sm text-muted-foreground">Every change sent to Amazon Ads through the API, item by item, and every product goal change (WS only: nothing sent). Undo sends the old value back through the same call (something created is deleted), only while applying is switched on and only if Amazon still has the value that was applied. Each undo is its own row.</p>
      <DataTable
        rows={rows}
        columns={columns}
        getRowId={(r) => r.id}
        storageKey="ads.changeLog"
        caption="Change log"
        empty={{ icon: <HistoryIcon />, title: "Nothing applied yet", description: "Changes you apply from To review appear here, with an undo for each." }}
      />
    </div>
  );
}
