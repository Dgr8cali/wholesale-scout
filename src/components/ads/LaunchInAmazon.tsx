"use client";

/**
 * Launch in Amazon: the launch sheet's structure created through the Ads API. The dialog previews it first (the
 * full tree, counts, the daily budget total against the product's cap, every bid against its floor and ceiling,
 * duplicates already running), with "Create paused" on by default. The Launches list shows each launch with its
 * items, and Enable launch, Retry and Archive this launch.
 */
import { ArchiveIcon, PlayIcon, RefreshCwIcon, SendIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import type { LaunchInput } from "@/lib/ads/launch";
import type { LaunchCheck, LaunchItem, LaunchItemKind, LaunchLimits } from "@/lib/ads/launchApi";
import { api, when } from "@/lib/ui/client";

interface Preview { enabled: boolean; connected: boolean; paused: boolean; items: LaunchItem[]; check: LaunchCheck; warnings: string[]; notes: string[]; limits: LaunchLimits }
interface ItemRow { key: string; kind: LaunchItemKind; parent: string | null; seq: number; label: string; body: Record<string, unknown>; final_state: string; amazon_id: string | null; status: string; error: string | null }
export interface LaunchView {
  id: string; asin: string; paused: boolean; status: "creating" | "failed" | "paused" | "enabled" | "archived"; error: string | null;
  created_at: string; enabled_at: string | null; archived_at: string | null; items: ItemRow[]; created: number; failed: number; total: number; dailyBudget: number;
}
interface Result { status: "blocked" | "created" | "failed" | "enabled" | "archived"; message: string | null; launch: LaunchView | null }

const gbp = (v: number) => `£${v.toFixed(2)}`;
const NOUN: Record<LaunchItemKind, [string, string]> = {
  campaign: ["campaign", "campaigns"], adGroup: ["ad group", "ad groups"], productAd: ["product ad", "product ads"], keyword: ["keyword", "keywords"],
  target: ["product target", "product targets"], autoTarget: ["auto targeting group", "auto targeting groups"], negativeKeyword: ["negative keyword", "negative keywords"],
};
const ORDER: LaunchItemKind[] = ["campaign", "adGroup", "productAd", "keyword", "target", "autoTarget", "negativeKeyword"];
const countText = (c: Record<LaunchItemKind, number>) => ORDER.filter((k) => c[k]).map((k) => `${c[k]} ${NOUN[k][c[k] === 1 ? 0 : 1]}`).join(" · ");
const LAUNCH_TONE: Record<LaunchView["status"], Tone> = { creating: "info", failed: "bad", paused: "warn", enabled: "good", archived: "neutral" };
const ITEM_TONE: Record<string, Tone> = { created: "good", error: "bad", unknown: "warn", sending: "info", pending: "neutral", archived: "neutral" };
const ITEM_TEXT: Record<string, string> = { created: "Created", error: "Failed", unknown: "No answer", sending: "Sending", pending: "Not sent", archived: "Archived" };
const NO_CAP = "I understand there's no cap on this product's daily budget";
const ARCHIVE_TICK = "Archive: I understand Amazon can't undo it";

/** What an item is, in a line: its bid, budget, match type or state. */
function itemDetail(it: { kind: LaunchItemKind; body: Record<string, unknown> }): string {
  const b = it.body;
  const bid = typeof b.bid === "number" ? `bid ${gbp(b.bid)}` : typeof b.defaultBid === "number" ? `default bid ${gbp(b.defaultBid)}` : null;
  if (it.kind === "campaign") {
    const db = b.dynamicBidding as { strategy?: string; placementBidding?: { placement: string; percentage: number }[] } | undefined;
    return [b.targetingType === "AUTO" ? "auto" : "manual", `${gbp((b.budget as { budget: number }).budget)}/day`, db?.strategy === "LEGACY_FOR_SALES" ? "dynamic bids - down only" : db?.strategy,
      ...(db?.placementBidding ?? []).map((p) => `${p.placement.replace("PLACEMENT_", "").replace(/_/g, " ").toLowerCase()} +${p.percentage}%`), `starts ${b.startDate}`, String(b.state).toLowerCase()].filter(Boolean).join(" · ");
  }
  return [bid, String(b.state ?? "").toLowerCase()].filter(Boolean).join(" · ");
}

/** The launch as a tree: each campaign with its ad group, product ad, targeting and negatives. */
function Tree({ items, bad, status }: { items: { key: string; kind: LaunchItemKind; parent: string | null; label: string; body: Record<string, unknown> }[]; bad?: Set<string>; status?: Map<string, ItemRow> }) {
  const kids = (key: string) => items.filter((i) => i.parent === key);
  const row = (it: (typeof items)[number]) => {
    const s = status?.get(it.key);
    return (
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 break-words"><span className="text-muted-foreground">{NOUN[it.kind][0]}:</span> <span className={it.kind === "campaign" ? "font-medium" : undefined}>{it.label}</span></span>
        <span className="flex items-center gap-2 text-meta text-muted-foreground">
          {itemDetail(it)}
          {bad?.has(it.key) && <StatusChip tone="bad">Outside floor/ceiling</StatusChip>}
          {s && <StatusChip tone={ITEM_TONE[s.status] ?? "neutral"} title={s.error ?? s.amazon_id ?? undefined}>{ITEM_TEXT[s.status] ?? s.status}</StatusChip>}
        </span>
        {s?.error && <p className="basis-full text-meta text-danger">{s.error}</p>}
      </div>
    );
  };
  return (
    <ul className="space-y-2 text-sm" aria-label="What the launch creates">
      {items.filter((i) => i.kind === "campaign").map((c) => (
        <li key={c.key} className="rounded-lg border border-divider px-3 py-2">
          {row(c)}
          <ul className="mt-1 space-y-1 border-l border-divider pl-3">
            {kids(c.key).map((ag) => (
              <li key={ag.key}>
                {row(ag)}
                <ul className="mt-1 space-y-0.5 border-l border-divider pl-3">{kids(ag.key).map((x) => <li key={x.key}>{row(x)}</li>)}</ul>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** "Launch in Amazon", next to "Create launch sheet": the preview dialog, then the launch. */
export function LaunchInAmazonButton({ input, disabled, onLaunched }: { input: LaunchInput | null; disabled?: boolean; onLaunched?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" disabled={disabled || !input} onClick={() => setOpen(true)}><SendIcon /> Launch in Amazon</Button>
      {open && input && <LaunchDialog input={input} onClose={() => setOpen(false)} onLaunched={onLaunched} />}
    </>
  );
}

function LaunchDialog({ input, onClose, onLaunched }: { input: LaunchInput; onClose: () => void; onLaunched?: () => void }) {
  const [paused, setPaused] = useState(true);
  const [noCap, setNoCap] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const load = useCallback((p: boolean) => api<Preview>("/api/ads/launch/amazon", { method: "POST", json: { action: "preview", input, paused: p } })
    .then((r) => { setPreview(r); setErr(null); }).catch((e: Error) => setErr(e.message)), [input]);
  useEffect(() => { void load(true); }, [load]);

  const togglePaused = (p: boolean) => { setPaused(p); setPreview(null); void load(p); };
  const launch = async () => {
    setBusy(true);
    try {
      const r = await api<Result>("/api/ads/launch/amazon", { method: "POST", json: { action: "launch", input, paused, noCap } });
      if (r.status === "blocked") { toast.error(r.message ?? "Not launched"); return; }
      setResult(r);
      if (r.status === "created") toast.success(paused ? "Created paused in Amazon: review it there, then Enable launch" : "Launched in Amazon: enabled, and the 60-day plan starts today");
      else toast.error(r.message ?? "The launch stopped");
      onLaunched?.();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const c = preview?.check;
  const bad = new Set(c?.bids.filter((x) => !x.ok).map((x) => x.key) ?? []);
  const needsTick = !!c?.needs.includes("noCap");
  const sendable = !!preview && preview.enabled && preview.connected && !c!.problems.length && (!needsTick || noCap);

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Launch {input.asin} in Amazon</DialogTitle>
          <DialogDescription>The launch sheet&apos;s campaigns, created through the Ads API in order: campaigns, ad groups, product ads, targeting, negatives. If a step fails, the launch stops and shows what was created.</DialogDescription>
        </DialogHeader>
        {result?.launch ? <LaunchCard launch={result.launch} onChange={(l) => setResult({ ...result, launch: l })} open /> : (
          <div className="space-y-3">
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={paused} disabled={busy} onChange={(e) => togglePaused(e.target.checked)} />
              <span><b>Create paused</b> <span className="text-muted-foreground">(recommended) Everything is created paused so you can check it in Amazon, then switch it on with Enable launch. The 60-day plan starts when it&apos;s enabled.</span></span>
            </label>
            {err && <p role="alert" className="text-sm text-danger">{err}</p>}
            {!preview && !err && <p className="text-sm text-muted-foreground">Checking it against Amazon…</p>}
            {preview && c && (
              <>
                <div className="rounded-lg bg-muted/40 px-3 py-2 text-sm">
                  <p>{countText(c.counts)}</p>
                  <p className="text-muted-foreground">Daily budget {gbp(c.totalBudget)} · the product&apos;s enabled campaigns now {gbp(c.budgetNow)} · cap {preview.limits.budgetCap != null ? gbp(preview.limits.budgetCap) : "none set"} · bids {gbp(preview.limits.floor)}–{gbp(preview.limits.ceiling)}</p>
                </div>
                {!preview.enabled && <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">Applying is switched off (Rules → Ad settings → Apply): nothing can be sent.</p>}
                {c.problems.map((p) => <p key={p} role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{p}</p>)}
                {[...preview.warnings, ...c.warnings].map((w) => <p key={w} className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">{w}</p>)}
                {preview.notes.map((n) => <p key={n} className="text-meta text-muted-foreground">{n}</p>)}
                <Tree items={preview.items} bad={bad} />
                {needsTick && (
                  <label className="flex cursor-pointer items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={noCap} onChange={(e) => setNoCap(e.target.checked)} /> {NO_CAP}
                  </label>
                )}
              </>
            )}
          </div>
        )}
        <DialogFooter>
          {result ? <Button onClick={onClose}>Done</Button> : (
            <>
              <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={launch} loading={busy} disabled={busy || !sendable}><SendIcon /> {paused ? "Create paused in Amazon" : "Create enabled in Amazon"}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** One launch: its status, items, and what can be done with it now. */
export function LaunchCard({ launch, onChange, open: startOpen = false }: { launch: LaunchView; onChange: (l: LaunchView) => void; open?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [needNoCap, setNeedNoCap] = useState(false);
  const [noCap, setNoCap] = useState(false);
  const [archiveTick, setArchiveTick] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const act = async (action: "retry" | "enable" | "archive") => {
    setBusy(action);
    try {
      const r = await api<Result>(`/api/ads/launch/amazon/${launch.id}`, { method: "POST", json: { action, noCap, archive: archiveTick } });
      if (r.launch) onChange(r.launch);
      if (r.status === "blocked" && /no daily budget cap/.test(r.message ?? "")) setNeedNoCap(true);
      if (r.status === "enabled") toast.success("Enabled in Amazon: the 60-day plan starts today");
      else if (r.status === "created") toast.success(launch.paused ? "Everything is created (paused)" : "Everything is created and enabled");
      else if (r.status === "archived") toast.success("Archived in Amazon");
      else toast.error(r.message ?? `Not done (${r.status})`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const status = new Map(launch.items.map((i) => [i.key, i]));
  const created = launch.items.filter((i) => i.status === "created");
  const notCreated = launch.items.filter((i) => i.status !== "created" && i.status !== "archived");
  return (
    <div className="space-y-2 rounded-lg border border-divider p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium"><span className="num">{launch.asin}</span> · {gbp(launch.dailyBudget)}/day · {launch.created} of {launch.total} created</p>
          <p className="text-meta text-muted-foreground">Created {when(launch.created_at)}{launch.paused ? " paused" : " enabled"}{launch.enabled_at ? ` · enabled ${when(launch.enabled_at)}` : ""}{launch.archived_at ? ` · archived ${when(launch.archived_at)}` : ""}</p>
        </div>
        <StatusChip tone={LAUNCH_TONE[launch.status]}>{launch.status === "paused" ? "Paused, ready to enable" : launch.status === "failed" ? "Stopped" : launch.status[0].toUpperCase() + launch.status.slice(1)}</StatusChip>
      </div>
      {launch.error && <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{launch.error}</p>}
      {launch.status === "failed" && (
        <p className="text-sm text-muted-foreground">Created: {created.length ? created.map((i) => i.label).slice(0, 6).join(", ") + (created.length > 6 ? ` and ${created.length - 6} more` : "") : "nothing"}. Not created: {notCreated.length}. Retry sends only what isn&apos;t there yet (anything sent without an answer is looked up first), or archive what was created.</p>
      )}
      <details open={startOpen}>
        <summary className="cursor-pointer text-sm text-muted-foreground">Items</summary>
        <div className="mt-2"><Tree items={launch.items} status={status} /></div>
      </details>
      {launch.status !== "archived" && launch.status !== "creating" && (
        <div className="space-y-2">
          {needNoCap && (
            <label className="flex cursor-pointer items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={noCap} onChange={(e) => setNoCap(e.target.checked)} /> {NO_CAP}</label>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {launch.status === "paused" && <Button size="sm" onClick={() => act("enable")} loading={busy === "enable"} disabled={!!busy || (needNoCap && !noCap)}><PlayIcon /> Enable launch</Button>}
            {launch.status === "failed" && <Button size="sm" onClick={() => act("retry")} loading={busy === "retry"} disabled={!!busy || (needNoCap && !noCap)}><RefreshCwIcon /> Retry</Button>}
            {!confirmArchive
              ? <Button size="sm" variant="ghost" onClick={() => setConfirmArchive(true)} disabled={!!busy}><ArchiveIcon /> {launch.status === "failed" ? "Archive everything created by this launch" : "Archive this launch"}</Button>
              : (
                <span className="flex flex-wrap items-center gap-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="checkbox" checked={archiveTick} onChange={(e) => setArchiveTick(e.target.checked)} /> {ARCHIVE_TICK}</label>
                  <Button size="sm" variant="destructive" onClick={() => act("archive")} loading={busy === "archive"} disabled={!!busy || !archiveTick}>Archive in Amazon</Button>
                  <Button size="sm" variant="ghost" onClick={() => { setConfirmArchive(false); setArchiveTick(false); }} disabled={!!busy}>Cancel</Button>
                </span>
              )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Ads → Launch → Launches: every launch made through the API, newest first. */
export function Launches({ refresh }: { refresh?: unknown }) {
  const [list, setList] = useState<LaunchView[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<{ launches: LaunchView[] }>("/api/ads/launch/amazon").then((r) => { setList(r.launches); setErr(null); }).catch((e: Error) => setErr(e.message));
  }, [refresh]);
  if (err) return <p role="alert" className="text-sm text-danger">{err}</p>;
  if (!list) return <p className="text-sm text-muted-foreground">Loading launches…</p>;
  if (!list.length) return <p className="text-sm text-muted-foreground">No launches through the API yet. &quot;Launch in Amazon&quot; creates one; the launch sheet stays the fallback.</p>;
  return (
    <div className="space-y-3">
      {list.map((l) => <LaunchCard key={l.id} launch={l} onChange={(n) => setList((xs) => xs?.map((x) => (x.id === n.id ? n : x)) ?? null)} />)}
    </div>
  );
}
