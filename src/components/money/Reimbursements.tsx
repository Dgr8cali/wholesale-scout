"use client";

import { ClipboardCopyIcon, ClockIcon, FileCheck2Icon, PoundSterlingIcon, ReceiptIcon, RefreshCwIcon, RotateCcwIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useDialogs } from "@/components/Dialogs";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { SectionTitle } from "@/components/ui/info-tip";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { ChipToggle } from "@/components/ui/chip-toggle";
import { PORTAL_URL, type ClaimStatus, type ClaimType } from "@/lib/reimb/checks";
import { api } from "@/lib/ui/client";

interface Claim {
  id: string; type: ClaimType; typeLabel: string; asin: string | null; fnsku: string | null; sku: string | null; units: number; value: number;
  unitPrice: number | null; unitCost: number | null; eventDate: string; claimFrom: string | null; deadline: string | null; daysLeft: number | null;
  evidence: { summary: string; facts: { label: string; value: string }[] }; status: ClaimStatus; statusReason: string | null; caseId: string | null;
  trid: string | null; needsTrid: boolean;
  filedAt: string | null; reimbursedAt: string | null; reimbursementId: string | null;
}
interface Overview {
  configured: boolean;
  sync: { pass: string | null; backfilledAt: string | null; lastFinishedAt: string | null; lastError: string | null; unavailable: Record<string, string>; stats: { lastPass?: Record<string, number>; stored?: Record<string, number> }; queue: { queued: number; requested: number; failed: number } };
  totals: { open: number; openValue: number; review: number; reviewValue: number; filed: number; filedValue: number; reimbursed90: number; reimbursed90Count: number; dueIn7: number };
  byType: { type: ClaimType; label: string; open: number; value: number }[];
  claims: Claim[];
}

const gbp = (v: number | null | undefined) => (v == null ? "—" : `£${v.toFixed(2)}`);
const day = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const STATUS: Record<ClaimStatus, { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "info" }, review: { label: "For review", tone: "neutral" }, filed: { label: "Filed", tone: "warn" }, reimbursed: { label: "Reimbursed", tone: "good" }, dismissed: { label: "Dismissed", tone: "neutral" },
};
const SOURCE: Record<string, string> = { ledger: "Inventory ledger", reimbursements: "Reimbursements", returns: "Customer returns", inbound: "Inbound shipments (v2024-03-20)", inboundV0: "Inbound shipments (v0)" };
type Filter = "open" | "review" | "filed" | "done" | "all";

function Tile({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: string; hint?: string }) {
  return (
    <div className="panel flex min-w-0 flex-col gap-1 p-3">
      <span aria-hidden className="text-primary-ink [&_svg]:size-4">{icon}</span>
      <span className="text-meta text-muted-foreground">{label}</span>
      <span className="num text-xl font-semibold">{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

/** Money → Profit → Reimbursements: possible FBA reimbursement claims. Read-only: you file each case yourself. */
export function Reimbursements() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("open");
  const dialogs = useDialogs();
  const load = useCallback(() => api<Overview>("/api/reimbursements").then(setData).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);

  if (error) return <ErrorState title="Couldn't load reimbursements" message={error} />;
  if (!data) return <TableSkeleton rows={6} columns={7} />;

  const act = async (c: Claim, body: Record<string, unknown>, done: string) => {
    setBusy(c.id);
    try { await api(`/api/reimbursements/claims/${c.id}`, { method: "POST", json: body }); toast.success(done); await load(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  /** Ask for the portal's TRID and save it; null when you'd rather not now. */
  const askTrid = async (c: Claim): Promise<string | null> => {
    const trid = await dialogs.prompt({
      title: "Transaction item ID (TRID) first",
      label: "TRID from Amazon's portal",
      description: "Amazon's case form asks for the transaction item ID, and no Amazon API gives it. Open Amazon's Inventory Defect and Reimbursement portal (the link on the row), find this unit, check Amazon hasn't already reconciled it, and paste its TRID here. Leave it empty to copy without one.",
      confirmLabel: "Save and copy",
    });
    if (!trid) return null;
    await api(`/api/reimbursements/claims/${c.id}`, { method: "POST", json: { action: "trid", trid } });
    return trid;
  };
  const copy = async (c: Claim) => {
    try {
      if (c.needsTrid && (await askTrid(c))) await load();
      const r = await api<{ text: string; needsTrid: boolean }>(`/api/reimbursements/claims/${c.id}`);
      await navigator.clipboard.writeText(r.text);
      if (r.needsTrid) toast.warning("Case text copied without a TRID: fetch it from Amazon's portal and add it before filing");
      else toast.success("Case text copied: paste it into a Seller Central case, then mark the claim Filed");
    } catch (e) { toast.error((e as Error).message); }
  };
  const file = async (c: Claim) => {
    const caseId = await dialogs.prompt({ title: "Mark as filed", label: "Seller Central case ID", description: "WS marks it Reimbursed when a reimbursement with this case ID (or one that settles the units) appears. Leave it empty if you don't have one yet.", confirmLabel: "Mark filed" });
    if (caseId == null && !(await dialogs.confirm({ title: "Mark as filed without a case ID?", description: "It's still marked Reimbursed when a reimbursement settles its units.", confirmLabel: "Mark filed" }))) return;
    await act(c, { action: "file", caseId }, "Marked as filed");
  };
  const dismiss = async (c: Claim) => {
    const reason = await dialogs.prompt({ title: "Dismiss this claim", label: "Why?", description: "Kept as Dismissed with your reason; it doesn't come back as Open.", confirmLabel: "Dismiss" });
    if (!reason) return;
    await act(c, { action: "dismiss", reason }, "Dismissed");
  };
  const refresh = async () => {
    setBusy("refresh");
    try {
      const r = await api<{ started: boolean; pass: string | null; reason?: string }>("/api/reimbursements/refresh", { method: "POST" });
      if (r.started) toast.success(r.pass === "backfill" ? "Reading 18 months of reports: it carries on in the background (about an hour)" : "Reading the recent weeks: it carries on in the background");
      else toast.info(r.reason ?? "Already running");
      await load();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  const s = data.sync, t = data.totals;
  const rows = data.claims.filter((c) => filter === "all" || (filter === "open" ? c.status === "open" : filter === "review" ? c.status === "review" : filter === "filed" ? c.status === "filed" : c.status === "reimbursed" || c.status === "dismissed"));
  const counts = { open: t.open, review: t.review, filed: t.filed, done: data.claims.filter((c) => c.status === "reimbursed" || c.status === "dismissed").length, all: data.claims.length };
  const cols: DataColumn<Claim>[] = [
    { id: "type", header: "Type", mobile: "title", sortValue: (c) => c.typeLabel, cell: (c) => <span className="whitespace-nowrap">{c.typeLabel}</span> },
    {
      id: "item", header: "ASIN / FNSKU", sortValue: (c) => c.asin ?? c.fnsku ?? "",
      cell: (c) => <span className="num block whitespace-nowrap">{c.asin ? <Link className="link" href={`/products/${c.asin}`}>{c.asin}</Link> : "—"}<span className="block text-xs text-muted-foreground">{c.fnsku ?? ""}{c.sku ? ` · ${c.sku}` : ""}</span></span>,
    },
    { id: "units", header: "Units", numeric: true, sortValue: (c) => c.units, cell: (c) => c.units },
    {
      id: "value", header: "£ estimated", numeric: true, mobile: 1, sortValue: (c) => c.value,
      cell: (c) => <span title={c.type === "fee_change" ? `Fee rise ${gbp(c.unitPrice)} a unit × ${c.units}` : `${c.units} × average sale price ${gbp(c.unitPrice)}`}>{gbp(c.value)}<span className="block text-xs text-muted-foreground">{c.type === "fee_change" ? `+${gbp(c.unitPrice)}/unit` : c.unitCost != null ? `cost ${gbp(c.unitCost)}/unit` : "no unit cost"}</span></span>,
    },
    {
      id: "evidence", header: "Evidence", className: "min-w-[18rem] max-w-[28rem]",
      cell: (c) => (
        <div className="space-y-1 text-xs">
          <p className="text-sm">{c.evidence.summary}</p>
          {c.evidence.facts.length > 0 && <p className="num text-muted-foreground">{c.evidence.facts.map((f) => `${f.label}: ${f.value}`).join(" · ")}</p>}
          <p>{c.trid ? <span className="num">TRID {c.trid} · </span> : c.needsTrid ? <span className="text-warn-ink">No TRID yet · </span> : null}<a className="link" href={PORTAL_URL} target="_blank" rel="noreferrer">Check in Amazon&apos;s portal</a></p>
        </div>
      ),
    },
    {
      id: "deadline", header: "Deadline", mobile: 2, sortValue: (c) => c.deadline ?? "9999",
      cell: (c) => (c.deadline
        ? <span className={`num whitespace-nowrap ${c.status === "open" && c.daysLeft != null && c.daysLeft <= 7 ? "font-semibold text-danger" : ""}`}>{day(c.deadline)}{c.daysLeft != null && c.status === "open" && <span className="block text-xs font-normal text-muted-foreground">{c.daysLeft < 0 ? "passed" : c.daysLeft === 0 ? "today" : `${c.daysLeft} day${c.daysLeft === 1 ? "" : "s"} left`}</span>}</span>
        : <span className="text-muted-foreground">{c.type === "fee_change" ? "Flag only" : "—"}</span>),
    },
    {
      id: "status", header: "Status", mobile: 3, sortValue: (c) => c.status,
      cell: (c) => <span className="block"><StatusChip tone={STATUS[c.status].tone}>{STATUS[c.status].label}</StatusChip>{(c.statusReason || c.caseId) && <span className="mt-0.5 block max-w-[14rem] text-xs text-muted-foreground">{c.caseId ? `Case ${c.caseId}. ` : ""}{c.statusReason ?? ""}</span>}</span>,
    },
    {
      id: "actions", header: <span className="sr-only">Actions</span>, pinEnd: true,
      cell: (c) => (
        <div className="flex flex-wrap justify-end gap-1">
          {c.status !== "reimbursed" && <Button size="sm" variant="secondary" onClick={() => copy(c)}><ClipboardCopyIcon /> Copy case text</Button>}
          {(c.status === "open" || c.status === "review") && <Button size="sm" variant="ghost" onClick={() => file(c)} loading={busy === c.id}><FileCheck2Icon /> Mark filed</Button>}
          {(c.status === "open" || c.status === "review" || c.status === "filed") && <Button size="sm" variant="ghost" onClick={() => dismiss(c)} disabled={busy === c.id}><XIcon /> Dismiss</Button>}
          {(c.status === "dismissed" || c.status === "filed") && <Button size="sm" variant="ghost" onClick={() => act(c, { action: "reopen" }, "Back to Open")} disabled={busy === c.id}><RotateCcwIcon /> Reopen</Button>}
        </div>
      ),
    },
  ];
  const missing = Object.entries(s.unavailable);

  return (
    <div className="space-y-6">
      <div role="status" className="flex flex-wrap items-start justify-between gap-3 text-sm text-muted-foreground">
        <div className="space-y-1">
          {!data.configured && <p className="text-danger">SP-API isn&apos;t set up on the server (SPAPI_*): nothing can be read.</p>}
          {s.pass && <p>Reading Amazon&apos;s reports ({s.pass === "backfill" ? "the last 18 months" : "the recent weeks"}): {s.queue.requested} with Amazon, {s.queue.queued} to ask for. It carries on in the background, a few reports every 5 minutes.</p>}
          {!s.pass && <p>{s.lastFinishedAt ? <>Last read {when(s.lastFinishedAt)}. The next from 05:45 UK.</> : "Not read yet: the first read (18 months) starts on its own within a minute or two, or press Refresh now."}</p>}
          {s.lastError && <p className="text-danger">Last error: {s.lastError}</p>}
          {missing.map(([k, v]) => <p key={k} className="text-warn-ink">{SOURCE[k] ?? k}: not available ({v}).{(k === "inbound" || k === "inboundV0") && s.unavailable.inbound && s.unavailable.inboundV0 ? " The inbound shortfall check doesn't run." : ""}</p>)}
        </div>
        <Button variant="secondary" onClick={refresh} loading={busy === "refresh"} disabled={!data.configured || !!s.pass}><RefreshCwIcon /> Refresh now</Button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile icon={<ReceiptIcon />} label="Open possible claims" value={String(t.open)} hint={[t.filed ? `${t.filed} filed, waiting (${gbp(t.filedValue)})` : "", t.review ? `${t.review} for review (${gbp(t.reviewValue)}, not counted)` : ""].filter(Boolean).join(" · ") || undefined} />
        <Tile icon={<PoundSterlingIcon />} label="£ estimated (open)" value={gbp(t.openValue)} hint="Units × your average sale price" />
        <Tile icon={<ClockIcon />} label="Deadline in 7 days" value={String(t.dueIn7)} hint="Open claims" />
        <Tile icon={<FileCheck2Icon />} label="Reimbursed, last 90 days" value={gbp(t.reimbursed90)} hint={`${t.reimbursed90Count} reimbursement${t.reimbursed90Count === 1 ? "" : "s"} from Amazon`} />
      </div>

      <section className="space-y-3">
        <SectionTitle title="Possible claims">
          Each row is evidence for a case you file yourself in Seller Central (WS never files one): copy the case text, file it, then mark it Filed. WS marks it Reimbursed when a matching reimbursement appears. Deadlines come from the waiting periods and claim windows in <Link className="link" href="/settings?tab=reimbursements">Settings → Amazon → Reimbursements</Link>; check them against Amazon&apos;s current policy. Sorted by value, then deadline. <b>For review</b>: returns with a customer-damaged disposition, which Amazon usually reconciles as ineligible; they aren&apos;t counted in the £ open. No Amazon API gives its verdict or the transaction item ID (TRID) the case form asks for, so check each unit in <a className="link" href={PORTAL_URL} target="_blank" rel="noreferrer">Amazon&apos;s Inventory Defect and Reimbursement portal</a> first.
        </SectionTitle>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show">
          {(["open", "review", "filed", "done", "all"] as const).map((f) => (
            <ChipToggle key={f} pressed={filter === f} onPressedChange={() => setFilter(f)}>{f === "open" ? "Open" : f === "review" ? "For review" : f === "filed" ? "Filed" : f === "done" ? "Reimbursed or dismissed" : "All"} ({counts[f]})</ChipToggle>
          ))}
        </div>
        <DataTable rows={rows} columns={cols} getRowId={(c) => c.id} storageKey="reimb.claims" caption="Possible reimbursement claims"
          empty={{ icon: <ReceiptIcon />, title: filter === "open" ? "No open possible claims" : "Nothing here", description: s.lastFinishedAt ? "Nothing Amazon may owe you was found in the data read so far." : "The reports are read in the background first." }} />
        {data.byType.some((b) => b.open) && (
          <p className="text-xs text-muted-foreground">{data.byType.filter((b) => b.open).map((b) => `${b.label}: ${b.open} (${gbp(b.value)})`).join(" · ")}</p>
        )}
      </section>

      {s.stats.stored && (
        <p className="text-xs text-muted-foreground">
          Stored: {Object.entries(s.stats.stored).map(([k, v]) => `${SOURCE[k] ?? k} ${v}`).join(", ")}.
          {s.stats.lastPass && <> Last read: {Object.entries(s.stats.lastPass).map(([k, v]) => `${SOURCE[k] ?? k} ${v}`).join(", ")}.</>}
          {" "}Refunds come from Profit&apos;s financial events (the last 180 days).
        </p>
      )}
    </div>
  );
}
