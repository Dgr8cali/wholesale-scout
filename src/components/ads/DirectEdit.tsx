"use client";

/**
 * Direct edits from WS: a small form per row (keyword, target, ad group, campaign, negative), a bulk bar for ticked
 * keyword rows, the campaign detail view, and the product's Recent edits. Every edit is previewed first: the server
 * reads Amazon's live values and checks the rules (src/lib/ads/edit.ts), then Send applies what passes.
 */
import { PencilIcon, PlusIcon, Undo2Icon } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { SectionTitle } from "@/components/ui/info-tip";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { API_PLACEMENTS, type ApiPlacement } from "@/lib/ads/apply";
import { PLACEMENT_LABEL, STRATEGIES, type Confirm, type EditInput, type EditStatus, type Need, type Strategy } from "@/lib/ads/edit";
import { api, when } from "@/lib/ui/client";
import { cn } from "@/lib/utils";

interface EditResult {
  index: number; what: string; status: EditStatus; message: string | null; needs: Need[];
  sent: "applied" | "error" | null; error: string | null; daypart: { sent: number; until: string } | null;
}
interface EditRun { enabled: boolean; sent: boolean; results: EditResult[]; message: string | null }

const money = (v: number | null | undefined) => (v == null ? "" : String(Number(v)));
const gbp = (v: number | null | undefined) => (v == null ? "—" : `£${Number(v).toFixed(2)}`);
const lc = (s: string | null | undefined) => (/paused/i.test(s ?? "") ? "paused" : /archived/i.test(s ?? "") ? "archived" : "enabled");
const NEED_LABEL: Record<Need, string> = {
  archive: "Archive: I understand Amazon can't undo it",
  bigMove: "I want this move of more than 50%",
  noCap: "I understand there's no cap on this product's daily budget",
};
const TONE: Record<string, Tone> = { go: "good", applied: "good", stale: "warn", confirm: "info", blocked: "bad", error: "bad" };
const STATUS_TEXT: Record<string, string> = { go: "Ready", applied: "Sent", stale: "Stale", confirm: "Needs a tick", blocked: "Blocked", error: "API error" };

/* ===================== the dialog: form → preview → sent ===================== */

/**
 * The edit dialog. `form` draws the fields and calls `submit` with the edits; `edits` skips the form (bulk).
 * Preview reads Amazon now; Send applies what passes, with the ticks given.
 */
export function EditDialog({ open, onOpenChange, title, description, form, edits, onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: ReactNode;
  form?: (submit: (edits: EditInput[]) => void) => ReactNode; edits?: EditInput[]; onDone?: () => void;
}) {
  // Opened with edits (bulk), it starts by reading Amazon for them.
  const [inputs, setInputs] = useState<EditInput[] | null>(edits?.length ? edits : null);
  const [preview, setPreview] = useState<EditRun | null>(null);
  const [done, setDone] = useState<EditRun | null>(null);
  const [confirm, setConfirm] = useState<Confirm>({});
  const [busy, setBusy] = useState(!!edits?.length);
  const [err, setErr] = useState<string | null>(null);

  const reset = useCallback(() => { setInputs(null); setPreview(null); setDone(null); setConfirm({}); setErr(null); }, []);
  const fetchPreview = useCallback((xs: EditInput[]) => api<EditRun>("/api/ads/edit", { method: "POST", json: { action: "preview", edits: xs } })
    .then((r) => { setPreview(r); setBusy(false); }, (e: Error) => { setErr(e.message); setBusy(false); }), []);
  useEffect(() => { if (edits?.length) fetchPreview(edits); }, [edits, fetchPreview]);
  const check = (xs: EditInput[]) => { setInputs(xs); setBusy(true); setErr(null); setDone(null); fetchPreview(xs); };

  const send = async () => {
    if (!inputs) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<EditRun>("/api/ads/edit", { method: "POST", json: { action: "apply", edits: inputs, confirm } });
      setDone(r);
      if (r.sent) onDone?.();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const needs = [...new Set((preview?.results ?? []).filter((r) => r.status === "confirm").flatMap((r) => r.needs))];
  const sendable = (preview?.results ?? []).some((r) => r.status === "go" || (r.status === "confirm" && r.needs.every((n) => confirm[n])));
  const shown = done ?? preview;
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) reset(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {!shown && form && !busy && form(check)}
        {busy && <p className="text-sm text-muted-foreground">{inputs && !preview ? "Reading the live values from Amazon…" : "Sending…"}</p>}
        {err && <p role="alert" className="text-sm text-danger">{err}</p>}
        {shown && (
          <div className="space-y-3">
            {shown.message && <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">{shown.message}</p>}
            <ul className="space-y-2" aria-label={done ? "What was sent" : "Preview"}>
              {shown.results.map((r) => {
                const s = r.sent ?? r.status;
                return (
                  <li key={r.index} className="rounded-lg border border-divider px-3 py-2 text-sm">
                    <div className="flex items-start justify-between gap-3"><span className="min-w-0 break-words">{r.what}</span><StatusChip tone={TONE[s] ?? "neutral"}>{STATUS_TEXT[s] ?? s}</StatusChip></div>
                    {(r.error ?? r.message) && <p className="mt-1 text-meta text-muted-foreground">{r.error ?? r.message}</p>}
                    {r.daypart && <p className="mt-1 text-meta text-muted-foreground">Dayparting has this bid moved now: Amazon got £{r.daypart.sent.toFixed(2)} from the new base until {when(r.daypart.until)}, then the new base goes back.</p>}
                  </li>
                );
              })}
            </ul>
            {!done && needs.length > 0 && (
              <fieldset className="space-y-1.5">
                <legend className="sr-only">Confirm</legend>
                {needs.map((n) => (
                  <label key={n} className="flex cursor-pointer items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={!!confirm[n]} onChange={(e) => setConfirm((c) => ({ ...c, [n]: e.target.checked }))} /> {NEED_LABEL[n]}
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        )}
        {shown && (
          <DialogFooter>
            {done ? <Button onClick={() => { onOpenChange(false); reset(); }}>Done</Button> : (
              <>
                {form && <Button variant="ghost" onClick={() => { setPreview(null); setInputs(null); }} disabled={busy}>Back</Button>}
                <Button onClick={send} disabled={busy || !sendable || !preview?.enabled}>Send to Amazon</Button>
              </>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ===================== the forms ===================== */

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block space-y-1"><span className="field-label">{label}</span>{children}</label>;
}
function StateSelect({ value, onChange, label = "State" }: { value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <Field label={label}>
      <NativeSelect value={value} onChange={(e) => onChange(e.target.value)}>
        <NativeSelectOption value="enabled">Enabled</NativeSelectOption>
        <NativeSelectOption value="paused">Paused</NativeSelectOption>
        <NativeSelectOption value="archived">Archived (can&apos;t be undone)</NativeSelectOption>
      </NativeSelect>
    </Field>
  );
}
function FormActions({ disabled }: { disabled?: boolean }) {
  return <DialogFooter><Button type="submit" disabled={disabled}>Preview</Button></DialogFooter>;
}

/** A keyword's, target's or ad group's bid (default bid) and state. */
type BidEntity = "keywords" | "targets" | "adGroups" | "sbKeywords" | "sbTargets" | "sdTargets";
export function BidStateForm({ entity, id, bid, state, submit }: { entity: BidEntity; id: string; bid: number | null; state: string | null; submit: (e: EditInput[]) => void }) {
  const [b, setB] = useState(money(bid));
  const [s, setS] = useState(lc(state));
  const field = entity === "adGroups" ? "defaultBid" : "bid";
  const edits: EditInput[] = [
    ...(b !== money(bid) ? [{ entity, id, field, expected: bid == null ? null : String(bid), value: b } as EditInput] : []),
    ...(s !== lc(state) ? [{ entity, id, field: "state", expected: lc(state), value: s } as EditInput] : []),
  ];
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (edits.length) submit(edits); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={entity === "adGroups" ? "Default bid (£)" : "Bid (£)"}><Input inputMode="decimal" value={b} onChange={(e) => setB(e.target.value)} /></Field>
        <StateSelect value={s} onChange={setS} />
      </div>
      <FormActions disabled={!edits.length} />
    </form>
  );
}

export interface CampaignFields { campaign_id: string; budget: number | null; state: string | null; strategy: Strategy | null; placements: Record<ApiPlacement, number> }
type AdTypeCode = "SP" | "SB" | "SD";
/** The entity names an ad type's campaign detail edits (SB and SD have their own API). */
const ENTITIES: Record<AdTypeCode, { campaign: "campaigns" | "sbCampaigns" | "sdCampaigns"; keyword: "keywords" | "sbKeywords" | null; target: "targets" | "sbTargets" | "sdTargets" }> = {
  SP: { campaign: "campaigns", keyword: "keywords", target: "targets" },
  SB: { campaign: "sbCampaigns", keyword: "sbKeywords", target: "sbTargets" },
  SD: { campaign: "sdCampaigns", keyword: null, target: "sdTargets" },
};

/** A campaign's daily budget, state, bidding strategy and placement adjustments (SB and SD: budget and state). */
export function CampaignForm({ c, submit, adType = "SP" }: { c: CampaignFields; submit: (e: EditInput[]) => void; adType?: AdTypeCode }) {
  const entity = ENTITIES[adType].campaign, simple = adType !== "SP";
  const [budget, setBudget] = useState(money(c.budget));
  const [state, setState] = useState(lc(c.state));
  const [strategy, setStrategy] = useState<string>(c.strategy ?? "");
  const [pl, setPl] = useState<Record<ApiPlacement, string>>(() => Object.fromEntries(API_PLACEMENTS.map((p) => [p, String(c.placements[p] ?? 0)])) as Record<ApiPlacement, string>);
  const id = c.campaign_id;
  const edits: EditInput[] = [
    ...(budget !== money(c.budget) ? [{ entity, id, field: "budget", expected: c.budget == null ? null : String(c.budget), value: budget } as EditInput] : []),
    ...(state !== lc(c.state) ? [{ entity, id, field: "state", expected: lc(c.state), value: state } as EditInput] : []),
    ...(!simple && strategy && strategy !== (c.strategy ?? "") ? [{ entity: "campaigns", id, field: "strategy", expected: c.strategy, value: strategy } as EditInput] : []),
    ...(simple ? [] : API_PLACEMENTS.filter((p) => pl[p] !== String(c.placements[p] ?? 0)).map((p) => ({ entity: "campaigns", id, field: `placement:${p}`, expected: String(c.placements[p] ?? 0), value: pl[p] } as EditInput))),
  ];
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (edits.length) submit(edits); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Daily budget (£)"><Input inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} /></Field>
        <StateSelect value={state} onChange={setState} />
        {!simple && <Field label="Bidding strategy">
          <NativeSelect value={strategy} onChange={(e) => setStrategy(e.target.value)}>
            {!c.strategy && <NativeSelectOption value="">Not known (import again)</NativeSelectOption>}
            {(Object.keys(STRATEGIES) as Strategy[]).map((k) => <NativeSelectOption key={k} value={k}>{STRATEGIES[k]}</NativeSelectOption>)}
          </NativeSelect>
        </Field>}
      </div>
      {!simple && <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="field-label mb-1">Placement adjustments (%)</legend>
        {API_PLACEMENTS.map((p) => <Field key={p} label={PLACEMENT_LABEL[p]}><Input inputMode="numeric" value={pl[p]} onChange={(e) => setPl((x) => ({ ...x, [p]: e.target.value }))} /></Field>)}
      </fieldset>}
      <p className="text-meta text-muted-foreground">Values are checked against Amazon before anything is sent: a value changed there since the last import is refused, with Amazon&apos;s value shown.</p>
      <FormActions disabled={!edits.length} />
    </form>
  );
}

/** A new negative: keyword (exact or phrase) or ASIN, at ad-group or campaign level. */
export function NegativeForm({ campaignId, adGroups, text: initial = "", submit, adType = "SP" }: { campaignId: string; adGroups: { id: string; name: string | null }[]; text?: string; submit: (e: EditInput[]) => void; adType?: AdTypeCode }) {
  const [text, setText] = useState(initial);
  // SB takes ad-group negative keywords; SD ad-group negative ASINs.
  const [kind, setKind] = useState<"NEGATIVE_EXACT" | "NEGATIVE_PHRASE" | "ASIN">(adType === "SD" || (adType === "SP" && /^b0[a-z0-9]{8}$/i.test(initial.trim())) ? "ASIN" : "NEGATIVE_EXACT");
  const [where, setWhere] = useState<string>(adGroups[0]?.id ?? (adType === "SP" ? "campaign" : ""));
  const campaignLevel = where === "campaign";
  const entity = adType === "SB" ? "sbNegativeKeywords" : adType === "SD" ? "sdNegativeTargets"
    : kind === "ASIN" ? (campaignLevel ? "campaignNegativeTargets" : "negativeTargets") : campaignLevel ? "campaignNegativeKeywords" : "negativeKeywords";
  const edit: EditInput = { entity, id: null, field: "create", expected: null, campaignId, adGroupId: campaignLevel ? null : where, text, matchType: kind === "ASIN" ? null : kind };
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (text.trim()) submit([edit]); }}>
      <Field label={kind === "ASIN" ? "ASIN" : "Keyword"}><Input value={text} onChange={(e) => setText(e.target.value)} maxLength={80} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Type">
          <NativeSelect value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {adType !== "SD" && <NativeSelectOption value="NEGATIVE_EXACT">Negative exact</NativeSelectOption>}
            {adType !== "SD" && <NativeSelectOption value="NEGATIVE_PHRASE">Negative phrase</NativeSelectOption>}
            {adType !== "SB" && <NativeSelectOption value="ASIN">Negative ASIN</NativeSelectOption>}
          </NativeSelect>
        </Field>
        <Field label="Level">
          <NativeSelect value={where} onChange={(e) => setWhere(e.target.value)}>
            {adGroups.map((g) => <NativeSelectOption key={g.id} value={g.id}>Ad group: {g.name ?? g.id}</NativeSelectOption>)}
            {adType === "SP" && <NativeSelectOption value="campaign">Whole campaign</NativeSelectOption>}
          </NativeSelect>
        </Field>
      </div>
      <FormActions disabled={!text.trim()} />
    </form>
  );
}

/* ===================== buttons ===================== */

/** The pencil on a row: opens its form. */
export function EditButton({ label, title, description, form, onDone }: { label: string; title: string; description?: ReactNode; form: (submit: (e: EditInput[]) => void) => ReactNode; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={(e) => { e.stopPropagation(); setOpen(true); }}><PencilIcon /></Button>
      {open && <EditDialog open={open} onOpenChange={setOpen} title={title} description={description} form={form} onDone={onDone} />}
    </>
  );
}

/** Ticked keyword (or target) rows: set a bid (£ or ±%), pause or enable them. */
export function BulkBidBar({ rows, onDone, onClear }: { rows: { entity: "keywords" | "targets" | "sbKeywords" | "sbTargets" | "sdTargets"; id: string; bid: number | null; state: string | null }[]; onDone?: () => void; onClear: () => void }) {
  const [mode, setMode] = useState<"set" | "pct" | "paused" | "enabled">("pct");
  const [value, setValue] = useState("");
  const [edits, setEdits] = useState<EditInput[] | null>(null);
  if (!rows.length) return null;
  const build = (): EditInput[] => rows.flatMap((r): EditInput[] => {
    if (mode === "paused" || mode === "enabled") return lc(r.state) === mode ? [] : [{ entity: r.entity, id: r.id, field: "state", expected: lc(r.state), value: mode }];
    const shown = r.bid == null ? null : String(r.bid);
    return mode === "pct" ? [{ entity: r.entity, id: r.id, field: "bid", expected: shown, pct: Number(value) }] : [{ entity: r.entity, id: r.id, field: "bid", expected: shown, value }];
  });
  const needsValue = mode === "set" || mode === "pct";
  return (
    <div className="panel flex flex-wrap items-end gap-2 px-3 py-2 text-sm" role="region" aria-label="Edit the ticked rows">
      <span className="mr-1 self-center font-medium"><span className="num">{rows.length}</span> ticked</span>
      <label className="space-y-1"><span className="field-label">Change</span>
        <NativeSelect value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <NativeSelectOption value="pct">Bid by ± %</NativeSelectOption>
          <NativeSelectOption value="set">Bid to £</NativeSelectOption>
          <NativeSelectOption value="paused">Pause</NativeSelectOption>
          <NativeSelectOption value="enabled">Enable</NativeSelectOption>
        </NativeSelect></label>
      {needsValue && <label className="space-y-1"><span className="field-label">{mode === "pct" ? "% (e.g. -10)" : "£"}</span><Input className="w-24" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></label>}
      <Button size="sm" disabled={needsValue && !(value.trim() && Number.isFinite(Number(value)))} onClick={() => { const b = build(); if (b.length) setEdits(b); }}>Preview</Button>
      <Button size="sm" variant="ghost" onClick={onClear}>Clear</Button>
      {edits && <EditDialog open onOpenChange={(o) => { if (!o) setEdits(null); }} title={`Edit ${rows.length} row${rows.length === 1 ? "" : "s"}`} edits={edits} onDone={() => { onClear(); onDone?.(); }} />}
    </div>
  );
}

/** "Add negative" for a search term (or any keyword text), in a campaign. */
export function AddNegativeButton({ campaign, text, onDone, label = "Add negative" }: { campaign: string; text?: string; onDone?: () => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<CampaignDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open || d) return;
    api<CampaignDetail>(`/api/ads/edit/campaign?id=${encodeURIComponent(campaign)}`).then(setD, (e: Error) => setErr(e.message));
  }, [open, d, campaign]);
  return (
    <>
      <Button variant="ghost" size="xs" onClick={(e) => { e.stopPropagation(); setOpen(true); }}><PlusIcon /> {label}</Button>
      {open && (d?.campaign.campaign_id
        ? <EditDialog open onOpenChange={setOpen} title={`Add a negative in ${d.campaign.name}`} onDone={onDone}
            form={(submit) => <NegativeForm campaignId={d.campaign.campaign_id!} adType={(d.campaign.ad_type ?? "SP") as AdTypeCode} adGroups={d.adGroups.map((g) => ({ id: g.ad_group_id, name: g.name }))} text={text} submit={submit} />} />
        : <Dialog open onOpenChange={setOpen}><DialogContent><DialogHeader><DialogTitle>Add negative</DialogTitle></DialogHeader><p className="text-sm text-muted-foreground">{err ?? (d ? "This campaign has no Amazon ID yet: import a bulk export first." : "Loading…")}</p></DialogContent></Dialog>)}
    </>
  );
}

/* ===================== the campaign detail ===================== */

interface CampaignDetail {
  campaign: { id: string; campaign_id: string | null; name: string; asin: string | null; state: string | null; budget: number | null; bidding_strategy: string | null; targeting: string | null; strategy: Strategy | null; placements: Record<ApiPlacement, number>; ad_type?: string | null };
  adGroups: { ad_group_id: string; name: string | null; default_bid: number | null; state: string | null }[];
  keywords: { keyword_id: string; ad_group_id: string | null; keyword_text: string; match_type: string; bid: number | null; state: string | null }[];
  targets: { target_id: string; ad_group_id: string | null; expression: string | null; bid: number | null; state: string | null }[];
  negatives: { keyword_id: string; ad_group_id: string | null; keyword_text: string; match_type: string; state: string | null; level: string }[];
}

/** The campaign's own detail view: its settings, ad groups, keywords, targets and negatives, each editable. */
export function CampaignDetailButton({ campaign, name, onDone }: { campaign: string; name: string; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="icon-xs" aria-label={`Edit ${name}`} title={`Edit ${name}`} onClick={(e) => { e.stopPropagation(); setOpen(true); }}><PencilIcon /></Button>
      {open && <CampaignDetailDialog campaign={campaign} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

function CampaignDetailDialog({ campaign, onClose, onDone }: { campaign: string; onClose: () => void; onDone?: () => void }) {
  const [d, setD] = useState<CampaignDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const load = useCallback(() => api<CampaignDetail>(`/api/ads/edit/campaign?id=${encodeURIComponent(campaign)}`).then((r) => { setErr(null); setD(r); }, (e: Error) => setErr(e.message)), [campaign]);
  useEffect(() => { load(); }, [load]);
  const changed = () => { load(); onDone?.(); };
  const c = d?.campaign;
  const t = ((c?.ad_type ?? "SP") as AdTypeCode), E = ENTITIES[t];
  const live = (s: string | null) => !/archived/i.test(s ?? "");
  const kws = (d?.keywords ?? []).filter((k) => live(k.state)), tgs = (d?.targets ?? []).filter((t) => live(t.state));
  const group = (id: string | null) => d?.adGroups.find((g) => g.ad_group_id === id)?.name ?? id ?? "—";
  const tick = (k: string) => setSel((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const bulkRows = [
    ...kws.filter((k) => sel.has(`k:${k.keyword_id}`)).map((k) => ({ entity: E.keyword ?? "keywords", id: k.keyword_id, bid: k.bid, state: k.state })),
    ...tgs.filter((x) => sel.has(`t:${x.target_id}`)).map((x) => ({ entity: E.target, id: x.target_id, bid: x.bid, state: x.state })),
  ];
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{c?.name ?? "Campaign"}{t !== "SP" && <span className="ml-2 text-sm font-normal text-muted-foreground">{t === "SB" ? "Sponsored Brands" : "Sponsored Display"}</span>}</DialogTitle>
          <DialogDescription>{c ? [c.asin, c.targeting?.toLowerCase(), lc(c.state), c.budget != null ? `${gbp(c.budget)}/day` : null, c.bidding_strategy].filter(Boolean).join(" · ") : "Loading…"}</DialogDescription>
        </DialogHeader>
        {err && <p role="alert" className="text-sm text-danger">{err}</p>}
        {c && !c.campaign_id && <p className="text-sm text-muted-foreground">No Amazon ID for this campaign yet: import a bulk export first.</p>}
        {c?.campaign_id && d && (
          <div className="space-y-5">
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Campaign</h3>
                <EditButton label={t === "SP" ? "Edit the campaign's budget, state, strategy and placements" : "Edit the campaign's budget and state"} title={`Edit ${c.name}`} onDone={changed}
                  form={(submit) => <CampaignForm adType={t} c={{ campaign_id: c.campaign_id!, budget: c.budget, state: c.state, strategy: c.strategy, placements: c.placements }} submit={submit} />} /></div>
              {t === "SP" && <p className="text-meta text-muted-foreground">Placements: {API_PLACEMENTS.map((p) => `${PLACEMENT_LABEL[p]} +${c.placements[p] ?? 0}%`).join(" · ")}</p>}
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-semibold">Ad groups <span className="num">({d.adGroups.length})</span></h3>
              <ul className="divide-y divide-divider text-sm">{d.adGroups.filter((g) => live(g.state)).map((g) => (
                <li key={g.ad_group_id} className="flex items-center justify-between gap-2 py-1.5"><span>{g.name ?? g.ad_group_id} <span className="text-meta text-muted-foreground">default bid {gbp(g.default_bid)} · {lc(g.state)}</span></span>
                  {t === "SP" && <EditButton label={`Edit ad group ${g.name ?? g.ad_group_id}`} title={`Ad group ${g.name ?? g.ad_group_id}`} onDone={changed} form={(submit) => <BidStateForm entity="adGroups" id={g.ad_group_id} bid={g.default_bid} state={g.state} submit={submit} />} />}</li>
              ))}</ul>
            </section>

            {(kws.length > 0 || tgs.length > 0) && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">Keywords and targets <span className="num">({kws.length + tgs.length})</span></h3>
                <BulkBidBar rows={bulkRows} onClear={() => setSel(new Set())} onDone={changed} />
                <ul className="divide-y divide-divider text-sm">
                  {kws.map((k) => (
                    <li key={k.keyword_id} className="flex items-center gap-2 py-1.5">
                      <input type="checkbox" aria-label={`Tick ${k.keyword_text}`} checked={sel.has(`k:${k.keyword_id}`)} onChange={() => tick(`k:${k.keyword_id}`)} />
                      <span className={cn("min-w-0 flex-1", lc(k.state) === "paused" && "text-muted-foreground")}>{k.keyword_text} <span className="text-meta text-muted-foreground">{k.match_type.toLowerCase()} · {group(k.ad_group_id)} · {lc(k.state)}</span></span>
                      <span className="num">{gbp(k.bid)}</span>
                      <EditButton label={`Edit ${k.keyword_text}`} title={`Keyword: ${k.keyword_text} (${k.match_type.toLowerCase()})`} onDone={changed} form={(submit) => <BidStateForm entity={E.keyword ?? "keywords"} id={k.keyword_id} bid={k.bid} state={k.state} submit={submit} />} />
                    </li>
                  ))}
                  {tgs.map((t) => (
                    <li key={t.target_id} className="flex items-center gap-2 py-1.5">
                      <input type="checkbox" aria-label={`Tick ${t.expression ?? t.target_id}`} checked={sel.has(`t:${t.target_id}`)} onChange={() => tick(`t:${t.target_id}`)} />
                      <span className={cn("min-w-0 flex-1", lc(t.state) === "paused" && "text-muted-foreground")}>{t.expression ?? t.target_id} <span className="text-meta text-muted-foreground">target · {group(t.ad_group_id)} · {lc(t.state)}</span></span>
                      <span className="num">{gbp(t.bid)}</span>
                      <EditButton label={`Edit target ${t.expression ?? t.target_id}`} title={`Target: ${t.expression ?? t.target_id}`} onDone={changed} form={(submit) => <BidStateForm entity={E.target} id={t.target_id} bid={t.bid} state={t.state} submit={submit} />} />
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Negatives <span className="num">({d.negatives.length})</span></h3>
                <AddNegativeButton campaign={c.campaign_id!} onDone={changed} /></div>
              <ul className="divide-y divide-divider text-sm">{d.negatives.map((n) => <NegativeRow key={n.keyword_id} n={n} group={group(n.ad_group_id)} onDone={changed} adType={t} />)}</ul>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function NegativeRow({ n, group, onDone, adType = "SP" }: { n: CampaignDetail["negatives"][number]; group: string; onDone: () => void; adType?: AdTypeCode }) {
  const [edits, setEdits] = useState<EditInput[] | null>(null);
  const asin = /^b0[a-z0-9]{8}$/i.test(n.keyword_text.trim());
  const campaignLevel = n.level === "campaign";
  const entity = adType === "SB" ? "sbNegativeKeywords" : adType === "SD" ? "sdNegativeTargets"
    : asin ? (campaignLevel ? "campaignNegativeTargets" : "negativeTargets") : campaignLevel ? "campaignNegativeKeywords" : "negativeKeywords";
  return (
    <li className="flex items-center justify-between gap-2 py-1.5">
      <span>{n.keyword_text} <span className="text-meta text-muted-foreground">{n.match_type.toLowerCase()} · {campaignLevel ? "campaign" : group}</span></span>
      <Button variant="ghost" size="xs" onClick={() => setEdits([{ entity, id: n.keyword_id, field: "archive", expected: "enabled" }])}>Archive</Button>
      {edits && <EditDialog open onOpenChange={(o) => { if (!o) setEdits(null); }} title={`Archive negative ${n.keyword_text}`} edits={edits} onDone={onDone} />}
    </li>
  );
}

/* ===================== the Keywords page ===================== */

/** The Keywords page: edit the product's keywords with this text (any match type). */
export function KeywordTextEditButton({ asin, text, onDone }: { asin: string; text: string; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<{ keyword_id: string; keyword_text: string; match_type: string; bid: number | null; state: string | null; campaignName: string }[] | null>(null);
  useEffect(() => {
    if (!open) return;
    api<{ keywords: NonNullable<typeof rows> }>(`/api/ads/edit/keywords?asin=${asin}&text=${encodeURIComponent(text)}`).then((r) => setRows(r.keywords), () => setRows([]));
  }, [open, asin, text]);
  return (
    <>
      <Button variant="ghost" size="icon-xs" aria-label={`Edit the bids of ${text}`} title={`Edit the bids of ${text}`} onClick={() => setOpen(true)}><PencilIcon /></Button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="sm:max-w-xl">
            <DialogHeader><DialogTitle>{text}</DialogTitle><DialogDescription>Your keywords with this text, in every campaign.</DialogDescription></DialogHeader>
            {!rows ? <p className="text-sm text-muted-foreground">Loading…</p> : !rows.length ? <p className="text-sm text-muted-foreground">No live keyword with this text (only search terms).</p> : (
              <ul className="divide-y divide-divider text-sm">{rows.map((k) => (
                <li key={k.keyword_id} className="flex items-center gap-2 py-1.5">
                  <span className="min-w-0 flex-1">{k.match_type.toLowerCase()} <span className="text-meta text-muted-foreground">{k.campaignName} · {lc(k.state)}</span></span>
                  <span className="num">{gbp(k.bid)}</span>
                  <EditButton label={`Edit ${k.keyword_text} ${k.match_type.toLowerCase()}`} title={`Keyword: ${k.keyword_text} (${k.match_type.toLowerCase()})`} onDone={() => { setOpen(false); onDone?.(); }} form={(submit) => <BidStateForm entity="keywords" id={k.keyword_id} bid={k.bid} state={k.state} submit={submit} />} />
                </li>
              ))}</ul>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/* ===================== Recent edits ===================== */

interface RecentEdit { id: string; applied_at: string; what: string; api_status: string; api_error: string | null; undo_of: string | null; undone_by: string | null; field: string; new_value: string | null }

/** The product page's Recent edits, with Undo. */
/** `onChanged`: the page reloads its data after an undo, so its tables show Amazon's state again. */
export function RecentEdits({ asin, refresh, onChanged }: { asin: string; refresh?: unknown; onChanged?: () => void }) {
  const [rows, setRows] = useState<RecentEdit[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => api<{ edits: RecentEdit[] }>(`/api/ads/edit?asin=${asin}`).then((r) => setRows(r.edits), () => setRows([])), [asin]);
  useEffect(() => { load(); }, [load, refresh]);
  if (!rows?.length) return null;
  const undo = async (id: string) => {
    setMsg(null);
    try {
      const r = await api<{ status: string; message: string | null }>(`/api/ads/change-log/${id}/undo`, { method: "POST" });
      setMsg(r.status === "applied" ? "Undone." : r.message ?? r.status);
      if (r.status === "applied") onChanged?.();
    } catch (e) { setMsg((e as Error).message); }
    load();
  };
  const undoable = (r: RecentEdit) => r.api_status === "applied" && !r.undo_of && !r.undone_by && !(r.field === "state" && r.new_value === "archived");
  return (
    <section className="space-y-2">
      <SectionTitle title={<>Recent edits <span className="num">({rows.length})</span></>}>Changes you made here (source: manual). Each can be undone while Amazon still has the value you set; every one is also in Proposals → Change log.</SectionTitle>
      {msg && <p role="status" className="text-sm text-muted-foreground">{msg}</p>}
      <ul className="panel divide-y divide-divider text-sm">{rows.map((r) => (
        <li key={r.id} className="flex items-center gap-3 px-3 py-2">
          <span className="w-28 shrink-0 text-meta text-muted-foreground">{when(r.applied_at)}</span>
          <span className={cn("min-w-0 flex-1 break-words", r.undone_by && "text-muted-foreground line-through")}>{r.what}{r.api_status === "error" && <span className="text-danger"> (API error{r.api_error ? `: ${r.api_error}` : ""})</span>}</span>
          {undoable(r) && <Button variant="ghost" size="xs" onClick={() => undo(r.id)}><Undo2Icon /> Undo</Button>}
        </li>
      ))}</ul>
    </section>
  );
}
