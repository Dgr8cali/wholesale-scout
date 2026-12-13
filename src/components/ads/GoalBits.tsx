"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SectionTitle } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { ErrorState } from "@/components/States";
import { GOAL_ABOUT, GOAL_LABEL, GOAL_RULES, GOALS, PRESET_GOALS, type BudgetMode, type DaypartMode, type Goal, type GoalPresets, type GoalRule, type PresetGoal } from "@/lib/ads/goals";
import { RULE_LABEL } from "@/lib/ads/rules";
import { api } from "@/lib/ui/client";
import { useDirty } from "@/lib/ui/useDirty";

const TONE: Record<Goal, Tone> = { custom: "neutral", launch: "info", grow: "good", profit: "warn", defend: "info", clear_stock: "warn" };
const pct = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${(Math.round(x * 100 * 10 ** d) / 10 ** d).toFixed(d)}%`);
const gbp = (n: number | null | undefined) => (n == null ? "none set" : `£${n.toFixed(2)}`);
const BUDGET: Record<BudgetMode, string> = { both: "raise or cut", raise: "raise only (within the cap)", cut: "cut only" };
const DAYPART: Record<DaypartMode, string> = { off: "off", cuts: "cuts only (under the switch)", switch: "as the product's switch says" };

/** The product's goal, as a chip (Custom is plain). */
export function GoalBadge({ goal, title, className }: { goal: Goal | null | undefined; title?: string; className?: string }) {
  const g = goal ?? "custom";
  return <StatusChip tone={TONE[g]} icon={false} className={className} title={title ?? GOAL_ABOUT[g]}>Goal: {GOAL_LABEL[g]}</StatusChip>;
}

export interface GoalState { goal: Goal; preset: PresetGoal | null; targetAcos: number | null; note: string | null; ownTarget: number }
interface OwnBrand { own: boolean; auto: boolean; why: string; flag: boolean | null; listingBrand: string | null }

/** Own brand: Defend is only open to it. Automatic from My brands until set on the product. */
function OwnBrandSwitch({ asin, own, onChange }: { asin: string; own: OwnBrand | null; onChange: (o: OwnBrand) => void }) {
  const [busy, setBusy] = useState(false);
  if (!own) return null;
  const set = async (flag: boolean | null) => {
    setBusy(true);
    try { onChange((await api<{ ownBrand: OwnBrand }>(`/api/ads/products/${asin}/goal`, { method: "PATCH", json: { ownBrand: flag } })).ownBrand); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <label className="flex items-center gap-2 text-sm text-foreground">
        <Switch checked={own.own} disabled={busy} onCheckedChange={(v) => set(v)} aria-describedby={`own-${asin}`} /> Own brand
      </label>
      <span id={`own-${asin}`}>{own.why}{own.auto ? " (automatic)" : ""}. Defend is only for your own brand.</span>
      {!own.auto && <Button size="sm" variant="link" className="h-auto p-0 text-xs" data-text-button disabled={busy} onClick={() => set(null)}>Follow My brands</Button>}
    </div>
  );
}

export interface GoalSuggestion { id: string; asin: string; phase: "launch" | "steady"; from_goal: Goal; to_goal: Goal; reason: string }

interface Side {
  goal: Goal; label: string; targetAcos: number; bidFloor: number; bidCeiling: number; ruleCeilingMult: number; budgetCap: number | null;
  rules: { rule: GoalRule; on: boolean; how: string }[]; budget: BudgetMode; dayparting: DaypartMode; lines: string[]; note: string | null;
  counts: Record<string, number>; proposals: { rule: string; campaign: string; label: string; current: string; proposed: string; reason: string }[]; total: number;
}
interface Preview { asin: string; breakEvenAcos: number | null; from: Side; to: Side; safety: { killSwitch: boolean; maxMovePct: number; maxChanges: number; floor: number; ceiling: number; budgetCap: number | null; coolOffDays: number } }

/** On a product: its goal, a suggestion from the launch plan, and a change through a preview. */
export function GoalPanel({ asin, state, suggestion, onChanged }: { asin: string; state: GoalState | undefined; suggestion?: GoalSuggestion | null; onChanged: () => void }) {
  const cur = state?.goal ?? "custom";
  const [pick, setPick] = useState<Goal>(cur);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // The goal changed (saved, or another tab): the picker follows it.
  const [seen, setSeen] = useState<Goal>(cur);
  if (seen !== cur) { setSeen(cur); setPick(cur); }
  const [own, setOwn] = useState<OwnBrand | null>(null);
  useEffect(() => { api<{ ownBrand: OwnBrand | null }>(`/api/ads/products/${asin}/goal`).then((r) => setOwn(r.ownBrand)).catch(() => setOwn(null)); }, [asin]);
  const defendOff = own ? !own.own : false;
  const dismiss = async (id: string) => {
    try { await api(`/api/ads/goals/suggestions/${id}`, { method: "POST", json: { action: "dismiss" } }); onChanged(); } catch (e) { toast.error((e as Error).message); }
  };
  return (
    <div className="space-y-2 rounded-lg border border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <GoalBadge goal={cur} />
        <span className="text-muted-foreground">
          {cur === "custom" ? "Today's target, rules and limits." : state?.targetAcos != null ? `Target ACoS ${pct(state.targetAcos)} from break-even (own target ${pct(state.ownTarget)}).` : "Own target until break-even is known."}
          {state?.note ? ` ${state.note}.` : ""}
        </span>
        <span className="ml-auto flex items-center gap-2">
          <NativeSelect size="sm" aria-label="Goal" value={pick} onChange={(e) => setPick(e.target.value as Goal)}>
            {GOALS.map((g) => <NativeSelectOption key={g} value={g} disabled={g === "defend" && defendOff && cur !== "defend"}>{GOAL_LABEL[g]}{g === "defend" && defendOff ? " (own brand only)" : ""}</NativeSelectOption>)}
          </NativeSelect>
          <Button size="sm" variant="secondary" disabled={pick === cur || busy} onClick={() => setOpen(true)}>Preview change</Button>
        </span>
      </div>
      <OwnBrandSwitch asin={asin} own={own} onChange={setOwn} />
      {suggestion && (
        <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">{suggestion.reason} Suggested: <b>{GOAL_LABEL[suggestion.from_goal]} → {GOAL_LABEL[suggestion.to_goal]}</b>.</span>
          <Button size="sm" onClick={() => { setPick(suggestion.to_goal); setOpen(true); }}>Preview {GOAL_LABEL[suggestion.to_goal]}</Button>
          <Button size="sm" variant="ghost" onClick={() => dismiss(suggestion.id)}>Dismiss</Button>
        </div>
      )}
      {open && <GoalPreviewDialog asin={asin} goal={pick} suggestionId={suggestion?.to_goal === pick ? suggestion.id : null} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onChanged(); }} setBusy={setBusy} />}
    </div>
  );
}

function GoalPreviewDialog({ asin, goal, suggestionId, onClose, onDone, setBusy }: { asin: string; goal: Goal; suggestionId: string | null; onClose: () => void; onDone: () => void; setBusy: (b: boolean) => void }) {
  const [p, setP] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [brand, setBrand] = useState("");
  useEffect(() => {
    api<Preview>(`/api/ads/products/${asin}/goal/preview`, { method: "POST", json: { goal } }).then(setP).catch((e: Error) => setErr(e.message));
  }, [asin, goal]);
  const set = async () => {
    setSaving(true);
    setBusy(true);
    try {
      if (suggestionId) await api(`/api/ads/goals/suggestions/${suggestionId}`, { method: "POST", json: { action: "accept" } });
      else await api(`/api/ads/products/${asin}/goal`, { method: "PUT", json: { goal, ...(goal === "defend" && brand.trim() ? { brand: brand.trim() } : {}) } });
      toast.success(`Goal set to ${GOAL_LABEL[goal]}: the proposals follow it (nothing was sent to Amazon)`);
      onDone();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
      setBusy(false);
    }
  };
  const row = (label: string, a: React.ReactNode, b: React.ReactNode) => (
    <tr className="border-b border-divider align-top"><th scope="row" className="py-1.5 pr-3 text-left font-medium">{label}</th><td className="py-1.5 pr-3">{a}</td><td className="py-1.5">{b}</td></tr>
  );
  const rules = (s: Side) => s.rules.length ? <ul className="space-y-0.5">{s.rules.map((r) => <li key={r.rule} className={r.on ? "" : "text-muted-foreground"}>{RULE_LABEL[r.rule]}: {r.how}</li>)}</ul> : <span className="text-muted-foreground">your Rules settings</span>;
  const props = (s: Side) => (
    <div>
      <div className="num">{s.total}</div>
      {Object.entries(s.counts).map(([r, n]) => <div key={r} className="text-xs text-muted-foreground">{RULE_LABEL[r as GoalRule] ?? r}: {n}</div>)}
    </div>
  );
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{asin}: goal {p ? `${p.from.label} → ${p.to.label}` : `→ ${GOAL_LABEL[goal]}`}</DialogTitle>
          <DialogDescription>Nothing is sent to Amazon by changing a goal: it changes what the rules propose and what Auto applies. The safety limits below still win.</DialogDescription>
        </DialogHeader>
        {err ? <p role="alert" className="text-sm text-danger">{err}</p> : !p ? <Skeleton className="h-48 rounded-lg" /> : (
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">{GOAL_ABOUT[goal]} Break-even ACoS: {pct(p.breakEvenAcos)}.</p>
            <table className="w-full text-sm">
              <thead><tr className="border-b border-border text-left text-xs text-muted-foreground"><th className="py-1 pr-3" /><th className="py-1 pr-3">Now ({p.from.label})</th><th className="py-1">After ({p.to.label})</th></tr></thead>
              <tbody>
                {row("Target ACoS", pct(p.from.targetAcos), <b>{pct(p.to.targetAcos)}</b>)}
                {row("Bid floor / ceiling", `${gbp(p.from.bidFloor)} – ${gbp(p.from.bidCeiling)}`, `${gbp(p.to.bidFloor)} – ${gbp(p.to.bidCeiling)} (safety limits, unchanged)`)}
                {row("Rules' bid ceiling", p.from.ruleCeilingMult === 1 ? "the bid the target allows" : `× ${p.from.ruleCeilingMult}`, p.to.ruleCeilingMult === 1 ? "the bid the target allows" : `× ${p.to.ruleCeilingMult}, never above ${gbp(p.to.bidCeiling)}`)}
                {row("Rules", rules(p.from), rules(p.to))}
                {row("Budget rule", BUDGET[p.from.budget], `${BUDGET[p.to.budget]}; cap ${gbp(p.to.budgetCap)}`)}
                {row("Dayparting", DAYPART[p.from.dayparting], DAYPART[p.to.dayparting])}
                {row("Proposals now", props(p.from), props(p.to))}
              </tbody>
            </table>
            {p.to.note && <p className="rounded-lg bg-warn-soft px-3 py-2 text-warn-ink">{p.to.note}</p>}
            {!p.safety.killSwitch && <p className="text-meta text-muted-foreground">Applying is switched off (the kill switch): nothing reaches Amazon until it&apos;s on, whatever the goal.</p>}
            <p className="text-meta text-muted-foreground">Safety limits: bids {gbp(p.safety.floor)}–{gbp(p.safety.ceiling)}, budget cap {gbp(p.safety.budgetCap)}, at most {p.safety.maxMovePct}% a move and {p.safety.maxChanges} changes a run, {p.safety.coolOffDays}-day cool-off.</p>
            {goal === "defend" && (
              <label className="block space-y-1">
                <span className="font-medium">Brand name(s) to defend</span>
                <Input value={brand} onChange={(e) => setBrand(e.target.value)} placeholder="Blank: the listing's brand (Listing guard)" />
              </label>
            )}
            {p.to.proposals.length > 0 && (
              <details>
                <summary className="cursor-pointer font-medium">The proposals under {p.to.label} ({p.to.total})</summary>
                <ul className="mt-2 space-y-1">{p.to.proposals.slice(0, 30).map((x, i) => (
                  <li key={i} className="text-xs"><b>{RULE_LABEL[x.rule as GoalRule] ?? x.rule}</b> · {x.campaign} · {x.label}: {x.current} → {x.proposed}</li>
                ))}</ul>
              </details>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!p} loading={saving} onClick={set}>Set goal to {GOAL_LABEL[goal]}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ===================== Advertising → Automation → Ad settings → Goals ===================== */

type Draft = Record<PresetGoal, Record<string, string | boolean | Record<GoalRule, boolean>>>;
const toDraft = (p: GoalPresets): Draft => Object.fromEntries(PRESET_GOALS.map((g) => {
  const x = p[g] as unknown as Record<string, unknown>;
  return [g, {
    targetMult: String(x.targetMult), targetCap: x.targetCap == null ? "" : String(Math.round((x.targetCap as number) * 1000) / 10), ceilingMult: String(x.ceilingMult),
    bidDownOver: String(x.bidDownOver), bidUpUnder: String(x.bidUpUnder), budget: String(x.budget), dayparting: String(x.dayparting), rules: { ...(x.rules as Record<GoalRule, boolean>) },
    ...(g === "defend" ? { defendMult: String(x.defendMult), topTerms: String(x.topTerms) } : {}),
    ...(g === "clear_stock" ? { coverDays: String(x.coverDays) } : {}),
  }];
})) as unknown as Draft;
const fromDraft = (d: Draft) => Object.fromEntries(PRESET_GOALS.map((g) => {
  const x = d[g];
  return [g, {
    targetMult: Number(x.targetMult), targetCap: x.targetCap === "" ? null : Number(x.targetCap) / 100, ceilingMult: Number(x.ceilingMult),
    bidDownOver: Number(x.bidDownOver), bidUpUnder: Number(x.bidUpUnder), budget: x.budget, dayparting: x.dayparting, rules: x.rules,
    ...(g === "defend" ? { defendMult: Number(x.defendMult), topTerms: Number(x.topTerms) } : {}),
    ...(g === "clear_stock" ? { coverDays: Number(x.coverDays) } : {}),
  }];
}));

/** The goal presets: every value a goal works out from break-even ACoS, editable. */
export function GoalPresetsEditor() {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { dirty, settle } = useDirty(draft);
  const take = (p: GoalPresets) => { const d = toDraft(p); setDraft(d); settle(d); };
  useEffect(() => {
    api<{ presets: GoalPresets }>("/api/ads/goals/presets").then((r) => take(r.presets)).catch((e: Error) => setError(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load once
  }, []);
  if (error) return <ErrorState title="Couldn't load the goal presets" message={error} />;
  if (!draft) return <Skeleton className="h-40 rounded-lg" />;
  const set = (g: PresetGoal, k: string, v: string | boolean) => setDraft({ ...draft, [g]: { ...draft[g], [k]: v } });
  const setRule = (g: PresetGoal, r: GoalRule, v: boolean) => setDraft({ ...draft, [g]: { ...draft[g], rules: { ...(draft[g].rules as Record<GoalRule, boolean>), [r]: v } } });
  const save = async (reset = false) => {
    setBusy(true);
    try {
      const r = await api<{ presets: GoalPresets }>("/api/ads/goals/presets", { method: "PUT", json: reset ? { reset: true } : { presets: fromDraft(draft) } });
      take(r.presets);
      toast.success(reset ? "Goal presets back to the defaults" : "Goal presets saved");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const num = (g: PresetGoal, k: string, label: string, suffix?: string) => (
    <label className="flex items-center justify-between gap-2 text-sm">
      <span>{label}</span>
      <span className="flex items-center gap-1"><Input className="h-8 w-20 text-right" inputMode="decimal" value={String(draft[g][k] ?? "")} onChange={(e) => set(g, k, e.target.value)} aria-label={`${GOAL_LABEL[g]}: ${label}`} />{suffix && <span className="text-xs text-muted-foreground">{suffix}</span>}</span>
    </label>
  );
  return (
    <div className="space-y-3">
      <SectionTitle title="Goals">
        <p>Each product has one goal (on its page, Overview tab). Everything here is worked out from the product&apos;s own break-even ACoS (BE). Custom keeps today&apos;s values and isn&apos;t listed.</p>
        <p>A goal never goes above the safety limits under Apply: the kill switch, the bid floor and ceiling, the budget cap, the largest move and the cool-off.</p>
      </SectionTitle>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {PRESET_GOALS.map((g) => (
          <fieldset key={g} className="space-y-2 rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-semibold">{GOAL_LABEL[g]}</legend>
            <p className="text-meta text-muted-foreground">{GOAL_ABOUT[g]}</p>
            {num(g, "targetMult", "Target ACoS = BE ×")}
            {num(g, "targetCap", "Target cap (blank: none)", "%")}
            {num(g, "ceilingMult", "Rules' bid ceiling ×")}
            {num(g, "bidDownOver", "Bid down when ACoS > target ×")}
            {num(g, "bidUpUnder", "Bid up only under target ×")}
            {g === "defend" && num(g, "defendMult", "Brand and top terms: BE ×")}
            {g === "defend" && num(g, "topTerms", "Top converting terms")}
            {g === "clear_stock" && num(g, "coverDays", "High target while cover over", "days")}
            <label className="flex items-center justify-between gap-2 text-sm"><span>Budget rule</span>
              <NativeSelect size="sm" value={String(draft[g].budget)} onChange={(e) => set(g, "budget", e.target.value)} aria-label={`${GOAL_LABEL[g]}: budget rule`}>
                <NativeSelectOption value="both">Raise or cut</NativeSelectOption><NativeSelectOption value="raise">Raise only</NativeSelectOption><NativeSelectOption value="cut">Cut only</NativeSelectOption>
              </NativeSelect>
            </label>
            <label className="flex items-center justify-between gap-2 text-sm"><span>Dayparting</span>
              <NativeSelect size="sm" value={String(draft[g].dayparting)} onChange={(e) => set(g, "dayparting", e.target.value)} aria-label={`${GOAL_LABEL[g]}: dayparting`}>
                <NativeSelectOption value="switch">As the switch</NativeSelectOption><NativeSelectOption value="cuts">Cuts only</NativeSelectOption><NativeSelectOption value="off">Off</NativeSelectOption>
              </NativeSelect>
            </label>
            <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1">
              {GOAL_RULES.map((r) => (
                <label key={r} className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={(draft[g].rules as Record<GoalRule, boolean>)[r]} onChange={(e) => setRule(g, r, e.target.checked)} /> {RULE_LABEL[r]}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="flex gap-2">
        <Button size="sm" disabled={!dirty} loading={busy} onClick={() => save()}>Save goal presets</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(true)}>Back to the defaults</Button>
      </div>
    </div>
  );
}
