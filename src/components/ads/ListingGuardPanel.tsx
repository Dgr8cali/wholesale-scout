"use client";

import { ChevronRightIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { TextButton } from "@/components/ui/text-button";
import { ALERT_TITLE, CHANGE_KINDS } from "@/lib/listingWatch/kinds";
import type { GuardChange, ListingGuard } from "@/lib/server/listingGuard";
import { api, when } from "@/lib/ui/client";
import { cn } from "@/lib/utils";

const SEV: Record<string, Tone> = { ERROR: "bad", WARNING: "warn", INFO: "neutral" };

function Change({ c, onDismiss }: { c: GuardChange; onDismiss: (id: string) => void }) {
  const open = !c.resolvedAt && !c.dismissedAt;
  const change = CHANGE_KINDS.includes(c.kind);
  return (
    <li className={cn("rounded-lg px-3 py-2 text-sm", open ? (change ? "bg-warn-soft" : "bg-danger-soft") : "")}>
      <div className="flex flex-wrap items-start gap-2">
        <StatusChip tone={open ? (change ? "warn" : "bad") : "neutral"}>{ALERT_TITLE[c.kind]}</StatusChip>
        {c.notByMe && <StatusChip tone="bad" icon={false}>Changed, not by you</StatusChip>}
        <span className="min-w-0 flex-1 break-words">{change ? c.detail.split("\n")[0] : c.detail}</span>
        <span className="text-xs text-muted-foreground">{when(c.createdAt)}{c.emailed ? " · emailed" : ""}{c.resolvedAt ? ` · ended ${when(c.resolvedAt)}` : ""}</span>
        {open && <Button size="icon-sm" variant="ghost" aria-label="Dismiss this alert" onClick={() => onDismiss(c.id)}><XIcon /></Button>}
      </div>
      {(c.before != null || c.after != null) && (
        <dl className="mt-1 grid gap-1 text-xs sm:grid-cols-[4rem_1fr]">
          <dt className="text-muted-foreground">Before</dt><dd className="whitespace-pre-line break-words">{c.kind === "listing_image" && c.before ? <a className="link" href={c.before} target="_blank" rel="noreferrer">{c.before}</a> : c.before ?? "—"}</dd>
          <dt className="text-muted-foreground">After</dt><dd className="whitespace-pre-line break-words">{c.kind === "listing_image" && c.after ? <a className="link" href={c.after} target="_blank" rel="noreferrer">{c.after}</a> : c.after ?? "—"}</dd>
        </dl>
      )}
    </li>
  );
}

/** A product's Listing guard section: the listing as shoppers see it, its status and issues, and its change history. */
export function ListingGuardPanel({ asin }: { asin: string }) {
  const [open, setOpen] = useState(false);
  const [g, setG] = useState<ListingGuard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const load = useCallback(() => { api<ListingGuard>(`/api/listing-guard?asin=${asin}`).then((x) => { setG(x); setError(null); }).catch((e: Error) => setError(e.message)); }, [asin]);
  useEffect(() => { load(); }, [load]);
  const dismiss = async (id: string) => {
    try { await api("/api/listing-watch", { method: "POST", json: { action: "dismiss", id } }); load(); } catch (e) { toast.error((e as Error).message); }
  };
  const check = async () => {
    setBusy(true);
    try {
      const r = await api<{ check: { ok: boolean; alerts: number; error?: string }; guard: ListingGuard }>("/api/listing-guard", { method: "POST", json: { action: "check", asin } });
      setG(r.guard);
      if (r.check.ok) toast.success(r.check.alerts ? `Checked: ${r.check.alerts} new alert${r.check.alerts === 1 ? "" : "s"}` : "Checked: nothing new");
      else toast.error(r.check.error ?? "Couldn't check");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const l = g?.latest;
  const openOnes = g?.changes.filter((c) => !c.resolvedAt && !c.dismissedAt) ?? [];
  const shown = all ? g?.changes ?? [] : (g?.changes ?? []).slice(0, 8);

  return (
    <div>
      <TextButton aria-expanded={open} className="text-meta font-medium" onClick={() => setOpen((v) => !v)}>
        <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} /> Listing guard
        {l && <span className="ml-1 font-normal text-muted-foreground">{g?.suppressed ? "not buyable" : l.status ? (l.status.includes("BUYABLE") ? "buyable" : l.status.join(", ").toLowerCase()) : "catalog only"} · {l.issues.length} issue{l.issues.length === 1 ? "" : "s"}</span>}
        {!!openOnes.length && <StatusChip tone="bad" className="ml-1">{openOnes.length} alert{openOnes.length === 1 ? "" : "s"}</StatusChip>}
      </TextButton>
      {open && (
        <div className="mt-2 space-y-3">
          {error ? <ErrorState title="Couldn't load the listing guard" message={error} onRetry={load} /> : !g ? <Skeleton className="h-32 rounded-xl" /> : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <span>{l ? `Last read ${when(l.checkedAt)}` : "Not read yet"}{g.sku ? ` · SKU ${g.sku}` : " · no SKU of yours found: catalog only"}. Read daily from 07:30 UK.{g.run.reason ? ` Off: ${g.run.reason}.` : g.lastError ? ` Last attempt failed: ${g.lastError}` : ""}</span>
                <InfoTip label="About the listing guard">
                  <p>Once a day the app reads your listing (status, issues, price) and the catalog entry shoppers see (title, brand, main image, bullet points, category) from Amazon, read-only, and compares it with the last read.</p>
                  <p>&ldquo;Changed, not by you&rdquo;: Amazon doesn&apos;t say who edited a listing, so a change is flagged when the catalog changed but your own listing wasn&apos;t updated between the two reads (so it didn&apos;t come from your Seller Central edits). Nothing is edited here.</p>
                </InfoTip>
                <Button size="sm" variant="ghost" onClick={check} disabled={busy || !!g.run.reason} loading={busy}><RefreshCwIcon /> Check now</Button>
              </div>

              {l && (
                <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
                  {l.mainImage ? (
                    // eslint-disable-next-line @next/next/no-img-element -- Amazon's image host, shown as is
                    <img src={l.mainImage} alt={`Main image of ${asin}`} className="size-32 rounded-lg border border-border bg-card object-contain" />
                  ) : <div className="flex size-32 items-center justify-center rounded-lg bg-subtle text-xs text-muted-foreground">No main image</div>}
                  <div className="min-w-0 space-y-1 text-sm">
                    <p className="font-medium">{l.title ?? "No title"}</p>
                    <p className="text-muted-foreground">{l.brand ? `Brand ${l.brand}` : "No brand"}{l.category ? ` · ${l.category}` : ""}{l.price != null ? ` · your price £${l.price.toFixed(2)}` : l.status ? " · no price" : ""}</p>
                    {l.status && <p>Status: {l.status.length ? l.status.map((x) => <StatusChip key={x} tone={x === "BUYABLE" ? "good" : "info"} className="mr-1">{x.toLowerCase()}</StatusChip>) : <StatusChip tone="bad">none</StatusChip>}{g.suppressed && <span className="text-danger"> {g.suppressed}</span>}</p>}
                    {l.bullets.length > 0 && <ul className="ml-4 list-disc space-y-0.5 text-xs">{l.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}
                  </div>
                </div>
              )}

              {l && l.issues.length > 0 && (
                <div className="space-y-1">
                  <h3 className="section-label">Issues Amazon reports</h3>
                  <ul className="space-y-1 text-sm">
                    {l.issues.map((i, k) => (
                      <li key={`${i.code}-${k}`} className="flex flex-wrap items-start gap-2">
                        <StatusChip tone={SEV[i.severity] ?? "neutral"}>{i.severity.toLowerCase()}</StatusChip>
                        <span className="min-w-0 flex-1 break-words"><span className="num text-muted-foreground">{i.code}</span> {i.message}{i.enforcement.length ? <span className="text-danger"> ({i.enforcement.join(", ").toLowerCase().replace(/_/g, " ")})</span> : null}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="space-y-1">
                <h3 className="section-label">Alerts and changes</h3>
                {g.changes.length ? (
                  <ul className="space-y-1">
                    {shown.map((c) => <Change key={c.id} c={c} onDismiss={dismiss} />)}
                    {g.changes.length > 8 && <li><TextButton onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${g.changes.length}`}</TextButton></li>}
                  </ul>
                ) : <p className="text-sm text-muted-foreground">No changes recorded yet: the first read is the baseline.</p>}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
