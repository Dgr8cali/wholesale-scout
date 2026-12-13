"use client";

import { CheckCircle2Icon, CircleHelpIcon, RefreshCwIcon, SendIcon, SparklesIcon, Undo2Icon, XCircleIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SectionTitle } from "@/components/ui/info-tip";
import { StatusChip } from "@/components/ui/status-chip";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { costTxt } from "@/lib/ads/ai";
import { bytes } from "@/lib/pl/listing";
import { backendLimit, highlightsLimit, sendProblems, titleLimit, wordDiff, type Audit, type AuditCheck, type FieldChange, type ListingText } from "@/lib/listing/optimiser";
import type { ListingChangeView, ListingOptimiserView } from "@/lib/server/listingOptimiser";
import { api } from "@/lib/ui/client";

const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "—");
const tone = (score: number) => (score >= 80 ? "good" : score >= 60 ? "warn" : "bad");
const n = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString("en-GB"));

/** An Amazon issue row's own action: "Resolved – stale" (or Undo on one already marked). */
type IssueAction = (kind: "resolve" | "unresolve", code: string) => void;

function CheckRow({ c, onIssue }: { c: AuditCheck; onIssue?: IssueAction }) {
  const Icon = c.state === "pass" ? CheckCircle2Icon : c.state === "fail" ? XCircleIcon : CircleHelpIcon;
  return (
    <li className="flex gap-2 text-sm">
      <Icon aria-hidden className={`mt-0.5 size-4 flex-none ${c.state === "pass" ? "text-success" : c.state === "fail" ? (c.level === "error" ? "text-danger" : "text-warn-ink") : "text-muted-foreground"}`} />
      <span className="min-w-0">
        <span className="font-medium">{c.label}</span>
        {c.info && <StatusChip tone="neutral" className="ml-2" title="Shown for reference; not scored here">not scored here</StatusChip>}
        {c.share != null && c.share > 0 && c.share < 1 && <span className="num ml-2 text-xs text-muted-foreground">{Math.round(c.share * 100)}% credit</span>}
        <span className="sr-only">: {c.state === "pass" ? "passed" : c.state === "fail" ? "failed" : "not known"}</span>
        <span className="text-muted-foreground"> · {c.detail}</span>
        {c.fix && c.state !== "pass" && <span className="block text-foreground">Fix: {c.fix}</span>}
        {onIssue && c.id.startsWith("issue_") && (
          <Button size="sm" variant="ghost" className="mt-1" title="Only when it comes from an old rejected submission and every live image is fine. If Amazon still reports it after the next refresh, it comes back."
            onClick={() => onIssue("resolve", c.id.slice("issue_".length))}>Mark resolved – stale</Button>
        )}
        {onIssue && c.id.startsWith("resolved_") && (
          <Button size="sm" variant="ghost" className="mt-1" onClick={() => onIssue("unresolve", c.id.slice("resolved_".length))}><Undo2Icon /> Count it again</Button>
        )}
      </span>
    </li>
  );
}

function Checks({ audit, onIssue }: { audit: Audit; onIssue?: IssueAction }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {audit.groups.map((g) => (
        <section key={g.group} className="panel space-y-2 p-4" aria-label={g.label}>
          <p className="flex items-center justify-between font-medium">{g.label}<span className="num text-sm text-muted-foreground">{g.decided ? `${g.score} / ${g.max}` : "not scored yet"}</span></p>
          <ul className="space-y-2">{audit.checks.filter((c) => c.group === g.group).map((c) => <CheckRow key={c.id} c={c} onIssue={onIssue} />)}</ul>
        </section>
      ))}
    </div>
  );
}

function Diff({ a, b }: { a: string; b: string }) {
  const parts = useMemo(() => wordDiff(a, b), [a, b]);
  return (
    <div className="grid gap-2 md:grid-cols-2">
      <p className="rounded-md bg-muted/40 p-2 text-sm"><span className="sr-only">Now: </span>{parts.filter((p) => p.kind !== "add").map((p, i) => <span key={i} className={p.kind === "del" ? "bg-danger-soft line-through" : ""}>{p.text}</span>)}</p>
      <p className="rounded-md bg-muted/40 p-2 text-sm"><span className="sr-only">Draft: </span>{parts.filter((p) => p.kind !== "del").map((p, i) => <span key={i} className={p.kind === "add" ? "bg-success-soft" : ""}>{p.text}</span>)}</p>
    </div>
  );
}

function Counter({ value, max, unit }: { value: number; max: number | null; unit: string }) {
  return <span className={`num text-xs ${max != null && value > max ? "text-danger" : "text-muted-foreground"}`}>{value}{max != null ? ` / ${max}` : ""} {unit}</span>;
}

/** Send to Amazon: the fields that change, Amazon's validation preview, then the real submit. */
function SendDialog({ asin, open, draft, preset, onClose, onDone }: { asin: string; open: boolean; draft: ListingText | null; preset: { id: string; status: string; changes: FieldChange[]; preview: ListingChangeView["preview"]; error: string | null } | null; onClose: () => void; onDone: () => void }) {
  const [res, setRes] = useState<typeof preset>(preset);
  const [busy, setBusy] = useState(false);
  const preview = async () => {
    setBusy(true);
    try { setRes(await api(`/api/listing/${asin}`, { method: "POST", json: { action: "preview", draft } })); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const submit = async () => {
    if (!res) return;
    setBusy(true);
    try {
      const r = await api<{ status: string; submissionId: string | null; error: string | null }>(`/api/listing/${asin}`, { method: "POST", json: { action: "submit", changeId: res.id } });
      if (r.status === "accepted" || r.status === "submitted") toast.success(`Sent to Amazon${r.submissionId ? ` (submission ${r.submissionId})` : ""}: Amazon is processing it`);
      else toast.error(`Amazon didn't accept it: ${r.error ?? r.status}`);
      onDone(); onClose();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const close = async () => {
    if (res?.status === "previewed") await api(`/api/listing/${asin}`, { method: "POST", json: { action: "cancel", changeId: res.id } }).catch(() => null);
    setRes(null); onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) void close(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Send to Amazon</DialogTitle>
          <DialogDescription>First Amazon checks the change without applying it (validation preview). Only then can you submit it. The current values are kept so Undo can send them back.</DialogDescription>
        </DialogHeader>
        {res ? (
          <div className="space-y-3">
            <ul className="space-y-2">
              {res.changes.map((c) => (
                <li key={c.field} className="text-sm">
                  <p className="font-medium">{c.label} changes to:</p>
                  <ol className="list-decimal space-y-1 pl-5">{c.new.map((v, i) => <li key={i}>{v}</li>)}</ol>
                </li>
              ))}
            </ul>
            <div className="rounded-md border p-3 text-sm" role="status">
              <p className="font-medium">Amazon&apos;s validation preview: {res.preview?.status ?? "no answer"}</p>
              {res.error && <p className="text-danger">{res.error}</p>}
              {res.preview?.issues.length ? <ul className="mt-1 list-disc pl-5">{res.preview.issues.map((i, k) => <li key={k}>{i.severity} {i.code}: {i.message}</li>)}</ul> : res.status === "previewed" ? <p className="text-muted-foreground">No issues: ready to submit.</p> : null}
            </div>
          </div>
        ) : <p className="text-sm text-muted-foreground">Check the draft with Amazon first. Nothing changes on Amazon until you press Submit.</p>}
        <DialogFooter>
          <Button variant="secondary" onClick={() => void close()}>Cancel</Button>
          {!res && <Button disabled={busy} onClick={preview}>Check with Amazon</Button>}
          {res && res.status !== "previewed" && !preset && <Button disabled={busy} variant="secondary" onClick={preview}>Check again</Button>}
          {res?.status === "previewed" && <Button disabled={busy} onClick={submit}><SendIcon /> Submit to Amazon</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Results({ r }: { r: NonNullable<ListingChangeView["results"]> }) {
  const row = (label: string, f: (w: NonNullable<typeof r.before>) => string) => (
    <tr><th scope="row" className="pr-3 text-left font-normal text-muted-foreground">{label}</th><td className="num pr-3">{r.before ? f(r.before) : "waiting"}</td><td className="num">{r.after ? f(r.after) : `after ${r.afterTo}`}</td></tr>
  );
  return (
    <div className="text-sm">
      <table className="mt-1">
        <thead><tr><th /><th scope="col" className="pr-3 text-left font-medium">14 days before</th><th scope="col" className="text-left font-medium">14 days after</th></tr></thead>
        <tbody>
          {row("Sessions", (w) => n(w.sessions))}
          {row("Conversion (units ÷ sessions)", (w) => (w.conversion == null ? "—" : `${w.conversion}%`))}
          {row("Impression share (Brand Analytics)", (w) => (w.sqpShare == null ? "—" : `${w.sqpShare}%`))}
        </tbody>
      </table>
      <p className="mt-1 text-xs text-muted-foreground">{r.note}</p>
    </div>
  );
}

/** Product page → Listing & Buy Box: the listing optimiser. */
export function ListingOptimiser({ asin }: { asin: string }) {
  const [v, setV] = useState<ListingOptimiserView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<ListingText | null>(null);
  const [check, setCheck] = useState<{ audit: Audit; changes: FieldChange[] } | null>(null);
  const [send, setSend] = useState<{ preset: Parameters<typeof SendDialog>[0]["preset"] } | null>(null);
  const [dismissing, setDismissing] = useState<{ term: string; reason: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(() => {
    api<ListingOptimiserView>(`/api/listing/${asin}`).then((r) => {
      setV(r); setError(null);
      setDraft((d) => d ?? (r.draft ? { title: r.draft.title, highlights: r.draft.highlights ?? "", bullets: r.draft.bullets, backend: r.draft.backend } : null));
    }).catch((e: Error) => setError(e.message));
  }, [asin]);
  useEffect(() => { load(); }, [load]);

  // The checks re-run on the draft as it's edited.
  const recheck = useCallback((d: ListingText) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { api<{ audit: Audit; changes: FieldChange[] }>(`/api/listing/${asin}`, { method: "POST", json: { action: "check_draft", draft: d } }).then(setCheck).catch(() => null); }, 500);
  }, [asin]);
  useEffect(() => { if (draft) recheck(draft); }, [draft, recheck]);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action);
    try {
      const r = await api<Record<string, unknown>>(`/api/listing/${asin}`, { method: "POST", json: { action, ...extra } });
      if (action === "draft") { const d = r.draft as ListingText; setDraft(d); toast.success("Draft written: check it, edit it, then send it when you're happy"); }
      if (action === "refresh") toast.success("Read from Amazon");
      if (action === "save_draft") toast.success("Draft saved");
      if (action === "undo") setSend({ preset: r as never });
      if (action === "status") toast.success(`Status: ${String(r.status)}`);
      if (action === "resolve_issue") toast.success(`Issue ${String(extra.code)} marked resolved – stale: it comes back if Amazon still reports it after the next refresh`);
      if (action === "unresolve_issue") toast.success(`Issue ${String(extra.code)} counts again`);
      if (action === "dismiss_term") { setDismissing(null); toast.success(`"${String(extra.term)}" left out of coverage and Scout's drafts`); }
      if (action === "restore_term") toast.success(`"${String(extra.term)}" counts again`);
      load();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!v) return <p className="text-sm text-muted-foreground">Loading the listing optimiser…</p>;
  const c = v.content, L = v.limits;
  const current: ListingText = { title: c?.title ?? "", highlights: c?.highlights ?? "", bullets: c?.bullets ?? [], backend: c?.backend ?? "" };
  const blocked = draft ? sendProblems(draft, L) : [];
  const setField = (patch: Partial<ListingText>) => setDraft((d) => ({ ...(d ?? current), ...patch }));
  const bulletSlots = Math.max(5, draft?.bullets.length ?? 0);

  return (
    <section className="space-y-5" aria-labelledby="listing-optimiser">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <SectionTitle title={<span id="listing-optimiser">Listing optimiser</span>}>
            {v.scope.editable ? "Your own brand: Scout can draft improvements and you can send them to Amazon (checked by Amazon first)." : v.scope.why}
          </SectionTitle>
          <p className="text-xs text-muted-foreground">
            {c ? <>Read from Amazon {when(c.fetchedAt)} · product type {c.productType ?? "unknown"}{L ? <> · limits from Product Type Definitions ({when(L.fetchedAt)})</> : " · Amazon's limits not read yet"}</> : "Not read from Amazon yet: it's read each morning with the listing guard."}
          </p>
        </div>
        {v.audit && <StatusChip tone={tone(v.audit.score)} className="text-base">Score {v.audit.score}</StatusChip>}
        <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => act("refresh")}><RefreshCwIcon /> Refresh from Amazon</Button>
      </div>

      {v.audit && v.topFixes.length > 0 && (
        <div className="panel p-4">
          <p className="font-medium">Fix first</p>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm">{v.topFixes.map((f) => <li key={f.id}><span className="font-medium">{f.label}:</span> {f.fix}</li>)}</ol>
        </div>
      )}

      {v.audit && <Checks audit={v.audit} onIssue={v.scope.editable ? (k, code) => act(k === "resolve" ? "resolve_issue" : "unresolve_issue", { code }) : undefined} />}

      {v.audit && (v.audit.coverage.length > 0 || v.dismissed.length > 0) && (
        <section className="panel overflow-x-auto p-4" aria-label="Keyword coverage">
          <p className="font-medium">Top converting search terms, last 90 days (ads and Brand Analytics)</p>
          {v.audit.coverage.length > 0 && (
            <table className="mt-2 w-full text-sm">
              <thead><tr className="text-left text-muted-foreground"><th scope="col" className="py-1 font-normal">Term</th><th scope="col" className="num font-normal">Impressions</th><th scope="col" className="num font-normal">Clicks</th><th scope="col" className="num font-normal">Purchases</th><th scope="col" className="font-normal">Title</th><th scope="col" className="font-normal">Bullets</th><th scope="col" className="font-normal">Backend</th>{v.scope.editable && <th scope="col" className="font-normal"><span className="sr-only">Relevance</span></th>}</tr></thead>
              <tbody>
                {v.audit.coverage.map((r) => (
                  <tr key={r.term} className="border-t align-top">
                    <td className="py-1">{r.term}{!r.covered && <StatusChip tone="warn" className="ml-2">missing</StatusChip>}
                      {dismissing?.term === r.term && (
                        <form className="mt-1 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); act("dismiss_term", { term: r.term, reason: dismissing.reason }); }}>
                          <label className="sr-only" htmlFor={`why-${r.term}`}>Why it isn&apos;t relevant</label>
                          <Input id={`why-${r.term}`} autoFocus className="h-8 w-64" placeholder="Why? e.g. 14-day organiser; this box is 7-day" value={dismissing.reason} onChange={(e) => setDismissing({ term: r.term, reason: e.target.value })} />
                          <Button size="sm" type="submit" disabled={!!busy || !dismissing.reason.trim()}>Leave it out</Button>
                          <Button size="sm" type="button" variant="ghost" onClick={() => setDismissing(null)}>Cancel</Button>
                        </form>
                      )}
                    </td>
                    <td className="num">{n(r.impressions)}</td><td className="num">{n(r.clicks)}</td><td className="num">{n(r.purchases)}</td>
                    <td>{r.inTitle ? "yes" : "—"}</td><td>{r.inBullets ? "yes" : "—"}</td><td>{r.inBackend ? "yes" : "—"}</td>
                    {v.scope.editable && <td>{dismissing?.term !== r.term && <Button size="sm" variant="ghost" title="Leave this term out of keyword coverage and Scout's drafts (you can restore it)" onClick={() => setDismissing({ term: r.term, reason: "" })}>Not relevant</Button>}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {v.dismissed.length > 0 && (
            <div className="mt-3 border-t pt-3 text-sm">
              <p className="font-medium">Not relevant to this product</p>
              <p className="text-xs text-muted-foreground">Left out of keyword coverage and Scout&apos;s drafts.</p>
              <ul className="mt-1 space-y-1">
                {v.dismissed.map((d) => (
                  <li key={d.term} className="flex flex-wrap items-center gap-2">
                    <span>{d.term}</span><span className="text-muted-foreground">· {d.reason} · {when(d.dismissedAt)}</span>
                    {v.scope.editable && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act("restore_term", { term: d.term })}><Undo2Icon /> Restore</Button>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {c && (
        <section className="panel space-y-2 p-4 text-sm" aria-label="Current content">
          <p className="font-medium">On Amazon now</p>
          <p><span className="text-muted-foreground">Title:</span> {c.title ?? "—"}</p>
          <ol className="list-decimal space-y-1 pl-5">{c.bullets.map((b, i) => <li key={i}>{b}</li>)}</ol>
          {L?.highlightsAttr && <p><span className="text-muted-foreground">Item highlights:</span> {c.highlights || "—"}{c.highlights ? <span className="num ml-2 text-xs text-muted-foreground">({c.highlights.length} of {highlightsLimit(L)} characters)</span> : null}</p>}
          <p><span className="text-muted-foreground">Backend:</span> {c.backend ?? "—"}{c.backend ? <span className={`num ml-2 text-xs ${bytes(c.backend) > backendLimit(L) ? "text-danger" : "text-muted-foreground"}`}>({bytes(c.backend)} of {backendLimit(L)} bytes)</span> : null}</p>
          <p className="text-muted-foreground">{c.images.length} image{c.images.length === 1 ? "" : "s"} · main {c.mainImagePx ?? "?"}px · A+ {c.aplus == null ? "not known" : c.aplus ? "published" : "none"} · {c.browseNode ?? "browse node not known"} · brand {c.brand ?? "—"}</p>
          <p className="text-xs text-muted-foreground">You upload images yourself in Seller Central.</p>
        </section>
      )}

      {v.scope.editable && c && (
        <section className="space-y-3" aria-label="Draft">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">Draft</p>
            {v.draft && <span className="text-xs text-muted-foreground">{v.draft.source === "scout" ? "by Scout" : "edited"}{v.draft.model ? ` · ${v.draft.source === "scout" ? "" : "Scout's draft: "}${v.draft.model}${v.draft.costGbp != null ? `, ${costTxt(v.draft.costGbp)}` : ""}` : ""} · saved {when(v.draft.updatedAt)}</span>}
            {v.draft?.outOfDate && <StatusChip tone="bad">{v.draft.outOfDate}</StatusChip>}
            <span className="ml-auto flex flex-wrap gap-2">
              <Button size="sm" disabled={!!busy} onClick={() => act("draft", { force: !!v.draft })}><SparklesIcon /> {busy === "draft" ? "Drafting…" : "Draft with Scout"}</Button>
              {draft && <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => act("save_draft", { draft })}>Save draft</Button>}
              {draft && <Button size="sm" variant="secondary" disabled={!!busy || !check?.changes.length || !v.applyEnabled || blocked.length > 0} title={!v.applyEnabled ? "The Apply kill switch is off (Rules → Ad settings → Apply)" : blocked[0]} onClick={() => setSend({ preset: null })}><SendIcon /> Send to Amazon</Button>}
            </span>
          </div>
          {!v.applyEnabled && <p className="text-xs text-muted-foreground">Sending is blocked while the Apply kill switch is off (Rules → Ad settings → Apply).</p>}
          {draft && blocked.length > 0 && <ul className="list-disc pl-5 text-sm text-danger">{blocked.map((b) => <li key={b}>Send is blocked: {b}</li>)}</ul>}
          {draft && (
            <div className="space-y-3">
              {check && <p className="text-sm">Draft score <StatusChip tone={tone(check.audit.score)}>{check.audit.score}</StatusChip> (now {v.audit?.score ?? "—"}) · {check.audit.checks.filter((k) => k.state === "fail" && k.group !== "images" && k.group !== "issues").length} draft checks failing</p>}
              <label className="block space-y-1 text-sm">
                <span className="flex justify-between"><span className="font-medium">Title</span><Counter value={draft.title.length} max={titleLimit(L)} unit="characters" /></span>
                <Textarea value={draft.title} rows={2} onChange={(e) => setField({ title: e.target.value })} />
              </label>
              <Diff a={current.title} b={draft.title} />
              {L?.highlightsAttr && (
                <>
                  <label className="block space-y-1 text-sm">
                    <span className="flex justify-between"><span className="font-medium">Item highlights</span><Counter value={(draft.highlights ?? "").length} max={highlightsLimit(L)} unit="characters" /></span>
                    <Textarea value={draft.highlights ?? ""} rows={2} onChange={(e) => setField({ highlights: e.target.value })} />
                  </label>
                  <Diff a={current.highlights ?? ""} b={draft.highlights ?? ""} />
                </>
              )}
              {Array.from({ length: bulletSlots }, (_, i) => (
                <div key={i} className="space-y-1">
                  <label className="block space-y-1 text-sm">
                    <span className="flex justify-between"><span className="font-medium">Bullet {i + 1}</span><Counter value={(draft.bullets[i] ?? "").length} max={L?.bulletMax ?? null} unit="characters" /></span>
                    <Textarea value={draft.bullets[i] ?? ""} rows={3} onChange={(e) => { const b = [...draft.bullets]; b[i] = e.target.value; setField({ bullets: b }); }} />
                  </label>
                  <Diff a={current.bullets[i] ?? ""} b={draft.bullets[i] ?? ""} />
                </div>
              ))}
              <label className="block space-y-1 text-sm">
                <span className="flex justify-between"><span className="font-medium">Backend search terms</span><Counter value={bytes(draft.backend)} max={backendLimit(L)} unit="bytes" /></span>
                <Textarea value={draft.backend} rows={3} onChange={(e) => setField({ backend: e.target.value })} />
              </label>
              <Diff a={current.backend} b={draft.backend} />
              {check && (
                <details className="panel p-4">
                  <summary className="cursor-pointer font-medium">The checks on the draft</summary>
                  <div className="mt-3"><Checks audit={check.audit} /></div>
                </details>
              )}
            </div>
          )}
        </section>
      )}

      {v.changes.length > 0 && (
        <section className="space-y-2" aria-label="Changes sent">
          <p className="font-medium">Changes sent to Amazon</p>
          <ul className="space-y-3">
            {v.changes.filter((x) => x.status !== "cancelled").map((x) => (
              <li key={x.id} className="panel space-y-2 p-4 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <StatusChip tone={x.status === "live" ? "good" : x.status === "accepted" || x.status === "submitted" ? "info" : x.status === "previewed" ? "neutral" : "bad"}>{x.status.replace("_", " ")}</StatusChip>
                  <span>{x.changes.map((ch) => ch.label).join(", ")}</span>
                  <span className="text-muted-foreground">{x.undoOf ? "undo · " : ""}{x.submittedAt ? `sent ${when(x.submittedAt)}` : `checked ${when(x.createdAt)}`}{x.submissionId ? ` · submission ${x.submissionId}` : ""}{x.amazonStatus ? ` · Amazon: ${x.amazonStatus}` : ""}</span>
                  <span className="ml-auto flex gap-2">
                    {(x.status === "accepted" || x.status === "submitted") && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act("status", { changeId: x.id })}>Check status</Button>}
                    {["accepted", "submitted", "live"].includes(x.status) && !x.undoneBy && !x.undoOf && <Button size="sm" variant="ghost" disabled={!!busy || !v.applyEnabled} onClick={() => act("undo", { changeId: x.id })}><Undo2Icon /> Undo</Button>}
                  </span>
                </p>
                {x.error && <p className="text-danger">{x.error}</p>}
                {x.amazonIssues.length > 0 && <ul className="list-disc pl-5">{x.amazonIssues.map((i, k) => <li key={k}>{i.severity} {i.code}: {i.message}</li>)}</ul>}
                {x.results && <Results r={x.results} />}
              </li>
            ))}
          </ul>
        </section>
      )}

      <SendDialog key={send ? send.preset?.id ?? "new" : "closed"} asin={asin} open={!!send} draft={draft} preset={send?.preset ?? null} onClose={() => setSend(null)} onDone={load} />
    </section>
  );
}
