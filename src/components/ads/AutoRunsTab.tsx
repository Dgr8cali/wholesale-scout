"use client";

import { BotIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { EmptyState, ErrorState } from "@/components/States";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { api } from "@/lib/ui/client";

interface Counts { applied: number; stale: number; changed_elsewhere: number; cooling: number; limit: number; cap: number; other: number; errors: number }
interface Product extends Counts {
  asin: string; title: string | null; notRun?: boolean;
  proposals: { proposalId: string; rule: string; label: string; status: string; message: string | null }[];
}
interface Run { id: string; run_at: string; status: "done" | "stopped" | "skipped"; reason: string | null; change_run_id: string | null; products: Product[]; emailed: boolean }
interface Data { runs: Run[]; autoEnabled: boolean; killSwitch: boolean; offReason: string | null; offAt: string | null; emailConfigured: boolean }

const COUNTS: [keyof Counts, string][] = [["applied", "applied"], ["stale", "stale"], ["changed_elsewhere", "changed elsewhere"], ["cooling", "cooling off"], ["limit", "limit"], ["cap", "budget cap"], ["other", "other"], ["errors", "errors"]];
const STATUS: Record<Run["status"], { tone: Tone; label: string }> = { done: { tone: "good", label: "Done" }, stopped: { tone: "bad", label: "Stopped" }, skipped: { tone: "neutral", label: "Skipped" } };
const PROPOSAL_LABEL: Record<string, string> = { applied: "applied", stale: "stale", changed_elsewhere: "changed elsewhere", cooling: "cooling off", blocked: "blocked", waiting: "waiting (limit)", error: "error", "not run": "not run", "not sent": "not sent" };
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const countsText = (c: Counts) => COUNTS.filter(([k]) => c[k]).map(([k, l]) => `${c[k]} ${l}`).join(", ") || "nothing to apply";

/** Proposals → Auto runs: each scheduled run, product by product, with links to its change-log rows. */
export function AutoRunsTab() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<Data>("/api/ads/auto-runs").then(setData).catch((e: Error) => setError(e.message)); }, []);
  if (error) return <ErrorState title="Couldn't load the auto runs" message={error} />;
  if (!data) return <TableSkeleton rows={4} columns={4} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>Auto-apply</span>{data.autoEnabled ? <StatusChip tone="warn">On</StatusChip> : <StatusChip tone="neutral">Off</StatusChip>}
        <span className="ml-2">Kill switch</span>{data.killSwitch ? <StatusChip tone="warn">On</StatusChip> : <StatusChip tone="neutral">Off: nothing is sent</StatusChip>}
        <Link className="link ml-2" href="/ads/rules">Switches and limits (Rules → Ad settings → Apply)</Link>
      </div>
      {data.offReason && !data.autoEnabled && <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">Auto-apply switched itself off{data.offAt ? ` (${when(data.offAt)})` : ""}: {data.offReason}</p>}
      {!data.emailConfigured && <p className="text-xs text-muted-foreground">Run summaries aren&apos;t emailed yet: email isn&apos;t set up on the server (SMTP_HOST, SMTP_USER, SMTP_PASS and ALERT_EMAIL_TO; see Settings → Notifications).</p>}
      <p className="max-w-3xl text-sm text-muted-foreground">At 07:00 UK, on each product&apos;s days, proposals from rules set to Auto are applied for products with Auto-apply on, within the Apply limits. Skipped: <b>stale</b> (Amazon differs from when proposed), <b>changed elsewhere</b> (changed outside WS since WS last recorded it), <b>cooling off</b> (WS changed it in the last 7 days), <b>limit</b> (bid or per-run limits), <b>budget cap</b>.</p>
      {!data.runs.length ? (
        <EmptyState icon={<BotIcon />} title="No automatic runs yet">Runs appear here once Auto-apply, a product&apos;s own switch and a rule in Auto mode are all on.</EmptyState>
      ) : (
        <ol className="space-y-3">
          {data.runs.map((r) => (
            <li key={r.id} className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip tone={STATUS[r.status].tone}>{STATUS[r.status].label}</StatusChip>
                <span className="num font-medium">{when(r.run_at)}</span>
                {r.change_run_id && r.products.some((p) => p.applied || p.errors) && <Link className="link text-sm" href={`/ads/proposals?tab=log&run=${r.change_run_id}`}>Change-log rows (undo)</Link>}
                <span className="text-xs text-muted-foreground">{r.emailed ? "Summary emailed" : "Not emailed"}</span>
              </div>
              {r.reason && <p className={r.status === "stopped" ? "text-sm text-danger" : "text-sm text-muted-foreground"}>{r.reason}</p>}
              {r.products.length > 0 && (
                <ul className="space-y-1.5 text-sm">
                  {r.products.map((p) => (
                    <li key={p.asin}>
                      <span className="num">{p.asin}</span>{p.title && <span className="text-muted-foreground"> · {p.title}</span>}: {p.notRun ? "not run (the run stopped first)" : countsText(p)}
                      {p.proposals.some((x) => x.status !== "applied") && (
                        <ul className="ml-4 list-disc text-xs text-muted-foreground">
                          {p.proposals.filter((x) => x.status !== "applied").map((x) => <li key={x.proposalId}><span className="text-foreground">{x.label}</span>: {PROPOSAL_LABEL[x.status] ?? x.status}{x.message ? ` (${x.message})` : ""}</li>)}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
