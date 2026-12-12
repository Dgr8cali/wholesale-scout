"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { InfoTip, SectionTitle } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/ui/client";
import { useDirty } from "@/lib/ui/useDirty";

interface Product { asin: string; title: string | null; floor: number | null; ceiling: number | null; budgetCap: number | null; budgetNow: number }
interface Settings { enabled: boolean; autoEnabled: boolean; autoOffReason: string | null; autoOffAt: string | null; emailConfigured: boolean; floor: number; ceiling: number; maxMovePct: number; maxChanges: number; products: Product[] }
type ProductForm = { asin: string; floor: string; ceiling: string; budgetCap: string };
interface Form { enabled: boolean; autoEnabled: boolean; floor: string; ceiling: string; maxMovePct: string; maxChanges: string; products: ProductForm[] }

const toForm = (s: Settings): Form => ({
  enabled: s.enabled, autoEnabled: s.autoEnabled, floor: s.floor.toFixed(2), ceiling: s.ceiling.toFixed(2), maxMovePct: String(s.maxMovePct), maxChanges: String(s.maxChanges),
  products: s.products.map((p) => ({ asin: p.asin, floor: p.floor?.toFixed(2) ?? "", ceiling: p.ceiling?.toFixed(2) ?? "", budgetCap: p.budgetCap?.toFixed(2) ?? "" })),
});

/**
 * Ad settings → Apply: the kill switch (off until you turn it on) and the limits every apply run is
 * held to on the server, whatever a rule proposes.
 */
export function ApplySettingsBox() {
  const [data, setData] = useState<Settings | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { dirty, settle } = useDirty(form);
  const take = (s: Settings) => { setData(s); const f = toForm(s); setForm(f); settle(f); };
  useEffect(() => {
    api<Settings>("/api/ads/apply/settings").then(take).catch((e: Error) => setError(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load once, on open
  }, []);
  if (error) return <p className="text-sm text-danger">Couldn&apos;t load the Apply settings: {error}</p>;
  if (!form || !data) return <Skeleton className="h-40 rounded-lg" />;
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const setP = (asin: string, patch: Partial<ProductForm>) => set({ products: form.products.map((p) => (p.asin === asin ? { ...p, ...patch } : p)) });
  const save = async () => {
    setBusy(true);
    try {
      take(await api<Settings>("/api/ads/apply/settings", { method: "PUT", json: { ...form, floor: Number(form.floor), ceiling: Number(form.ceiling), maxMovePct: Number(form.maxMovePct), maxChanges: Number(form.maxChanges) } }));
      toast.success(`Apply settings saved: applying is ${form.enabled ? "on" : "off"}, Auto-apply ${form.autoEnabled ? "on" : "off"}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-4 border-t pt-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SectionTitle title="Apply">
          Proposals you apply go straight to Amazon Ads through the API. These limits are checked on the server before anything is sent, whatever a rule proposes, for Apply now and for automatic runs alike.
        </SectionTitle>
        <Button onClick={save} disabled={!dirty} loading={busy}>Save</Button>
      </div>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <Switch checked={form.enabled} onCheckedChange={(v) => set({ enabled: v })} aria-describedby="apply-switch-help" />
        <span className="font-medium">Allow applying to Amazon Ads</span>
        {data.enabled ? <StatusChip tone="warn">On</StatusChip> : <StatusChip tone="neutral">Off: nothing can be applied</StatusChip>}
      </label>
      <p id="apply-switch-help" className="text-xs text-muted-foreground">The kill switch. While it&apos;s off, Apply, Undo and automatic runs send nothing to Amazon. Export bulk sheet still works.</p>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <Switch checked={form.autoEnabled} onCheckedChange={(v) => set({ autoEnabled: v })} aria-describedby="auto-switch-help" />
        <span className="font-medium">Auto-apply</span>
        {data.autoEnabled ? <StatusChip tone="warn">On</StatusChip> : <StatusChip tone="neutral">Off: no scheduled runs</StatusChip>}
      </label>
      <div id="auto-switch-help" className="space-y-1 text-xs text-muted-foreground">
        <p>Scheduled runs: after the daily Ads pull the rules run again (about 06:45 UK), then at 07:00 UK proposals from rules set to Auto are applied, only for products with &ldquo;Auto-apply for this product&rdquo; on (Dashboard → the product&apos;s Price, costs and target panel) and only on their days (Saturday unless you pick others). Off stops only the scheduled runs: Apply now still works while the kill switch is on.</p>
        <p>A run skips anything changed outside WS since WS last recorded it (another tool or a hand edit) and anything WS changed in the last 7 days. 3 or more API errors, or a rejected token, stop the run and switch Auto-apply off. Each run is listed in Proposals → Auto runs.</p>
      </div>
      {data.autoOffReason && !data.autoEnabled && <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">Auto-apply switched itself off{data.autoOffAt ? ` on ${new Date(data.autoOffAt).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" })}` : ""}: {data.autoOffReason}</p>}
      {!data.emailConfigured && <p className="text-xs text-muted-foreground">Run summaries aren&apos;t emailed yet: email isn&apos;t set up on the server (SMTP_HOST, SMTP_USER, SMTP_PASS and ALERT_EMAIL_TO; see Settings → Notifications). They&apos;re still listed in Proposals → Auto runs.</p>}
      <div className="flex flex-wrap items-end gap-4">
        <label className="block w-36 space-y-1.5"><span className="field-label">Bid floor (£)</span>
          <Input className="num" type="number" step="0.01" min={0.02} value={form.floor} onChange={(e) => set({ floor: e.target.value })} /></label>
        <label className="block w-36 space-y-1.5"><span className="field-label">Bid ceiling (£)</span>
          <Input className="num" type="number" step="0.01" min={0.02} value={form.ceiling} onChange={(e) => set({ ceiling: e.target.value })} /></label>
        <label className="block w-44 space-y-1.5">
          <span className="flex items-center gap-1"><span className="field-label">Largest bid move (%)</span>
            <InfoTip label="About the bid move limit"><p>A bid moves at most this share of its live bid in one run: at 25%, £0.40 can go to £0.30–£0.50. A bigger proposal is applied at the limit, and the result says so.</p></InfoTip></span>
          <Input className="num" type="number" step="1" min={1} max={100} value={form.maxMovePct} onChange={(e) => set({ maxMovePct: e.target.value })} /></label>
        <label className="block w-48 space-y-1.5"><span className="field-label">Changes per product per run</span>
          <Input className="num" type="number" step="1" min={1} max={500} value={form.maxChanges} onChange={(e) => set({ maxChanges: e.target.value })} /></label>
      </div>
      <p className="text-xs text-muted-foreground">Defaults £0.20 to £0.80, 25%, 25 changes. Proposals past the per-run limit wait for the next run. A value Amazon has changed since the import is skipped as stale.</p>
      {form.products.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-sm">
            <caption className="sr-only">Limits per product</caption>
            <thead><tr className="text-left text-xs text-muted-foreground">
              <th scope="col" className="py-1 pr-3 font-medium">Product</th>
              <th scope="col" className="py-1 pr-3 font-medium">Bid floor (£)</th>
              <th scope="col" className="py-1 pr-3 font-medium">Bid ceiling (£)</th>
              <th scope="col" className="py-1 pr-3 font-medium">Daily budget cap (£)</th>
              <th scope="col" className="py-1 font-medium">Enabled budgets now</th>
            </tr></thead>
            <tbody>{form.products.map((p) => {
              const d = data.products.find((x) => x.asin === p.asin)!;
              const name = d.title ? `${p.asin} ${d.title}` : p.asin;
              return (
                <tr key={p.asin} className="border-t">
                  <th scope="row" className="max-w-[16rem] truncate py-1.5 pr-3 text-left font-normal" title={name}><span className="num">{p.asin}</span>{d.title && <span className="text-muted-foreground"> · {d.title}</span>}</th>
                  <td className="py-1.5 pr-3"><Input aria-label={`Bid floor for ${p.asin}`} className="num w-24" type="number" step="0.01" placeholder={form.floor} value={p.floor} onChange={(e) => setP(p.asin, { floor: e.target.value })} /></td>
                  <td className="py-1.5 pr-3"><Input aria-label={`Bid ceiling for ${p.asin}`} className="num w-24" type="number" step="0.01" placeholder={form.ceiling} value={p.ceiling} onChange={(e) => setP(p.asin, { ceiling: e.target.value })} /></td>
                  <td className="py-1.5 pr-3"><Input aria-label={`Daily budget cap for ${p.asin}`} className="num w-28" type="number" step="0.01" placeholder="Not set" value={p.budgetCap} onChange={(e) => setP(p.asin, { budgetCap: e.target.value })} /></td>
                  <td className="num py-1.5">£{d.budgetNow.toFixed(2)}</td>
                </tr>
              );
            })}</tbody>
          </table>
          <p className="mt-2 text-xs text-muted-foreground">Leave a floor or ceiling blank to use the defaults above. A blank budget cap blocks budget changes for that product; with a cap, a rise that takes its enabled campaigns&apos; total over it is blocked (cuts always go).</p>
        </div>
      )}
    </section>
  );
}
