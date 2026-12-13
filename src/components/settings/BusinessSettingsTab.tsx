"use client";

import { LoaderIcon, RefreshCwIcon } from "lucide-react";
import { SectionTitle } from "@/components/ui/info-tip";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useDialogs } from "@/components/Dialogs";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { PRICE_BASES, PRICE_BASIS_LABEL, type PriceBasis } from "@/lib/screening/config";
import { api } from "@/lib/ui/client";
import { cn } from "@/lib/utils";
import { FormSkeleton } from "@/components/ui/skeletons";

interface Business { vatRegistered: boolean; vatRate: number; qogitaRegion: "UK" | "EU"; priceBasis: PriceBasis; launchCapital: number; myBrands: string[] }
interface Change { id: string; runId: string; asin: string | null; title: string | null; before: number | null; after: number | null; change: number }
interface Status { job: { id: string; started_at: string; basis: string } | null; pending: number; runs: number; done: boolean; changed: number; top: Change[] }

/** The recalculation's status, again every 5 seconds until it's done. */
async function watchStatus(jobId: string | undefined, onStatus: (s: Status) => void, timer: { current: ReturnType<typeof setTimeout> | null }) {
  try {
    const s = await api<Status>(`/api/business/recalculate${jobId ? `?job=${jobId}` : ""}`);
    onStatus(s);
    if (s.job && !s.done) timer.current = setTimeout(() => watchStatus(s.job!.id, onStatus, timer), 5000);
  } catch { /* tried again on the next visit */ }
}

const gbp = (v: number | null) => (v == null ? "—" : `£${v.toFixed(2)}`);

/**
 * Settings → Business: VAT registration (every profit figure follows it: wholesale screening, the
 * buy plan, Gatekeeper's Gate 6, the Tracker), the VAT rate, the Qogita account's region, and
 * Recalculate all for the saved results.
 */
export function BusinessSettingsTab() {
  const [b, setB] = useState<Business | null>(null);
  const [saved, setSaved] = useState<Business | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  // The brands box as typed (blank lines kept while typing); the saved list is trimmed.
  const [brandsText, setBrandsText] = useState<string | null>(null);
  const { confirm } = useDialogs();
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const timer = poll;
    api<Business>("/api/business").then((r) => { setB(r); setSaved(r); }).catch((e: Error) => setError(e.message));
    watchStatus(undefined, setStatus, timer);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, []);

  if (error) return <ErrorState title="Couldn't load the business settings" message={error} />;
  if (!b || !saved) return <div className="space-y-4"><FormSkeleton fields={4} /><FormSkeleton fields={6} /></div>;
  const changed = JSON.stringify(b) !== JSON.stringify(saved);
  const basisChanged = b.vatRegistered !== saved.vatRegistered || b.vatRate !== saved.vatRate || b.priceBasis !== saved.priceBasis;

  const save = async () => {
    setBusy(true);
    try {
      const r = await api<{ settings: Business; profilesUpdated: number }>("/api/business", { method: "PUT", json: b });
      setB(r.settings); setSaved(r.settings); setBrandsText(null);
      toast.success("Business settings saved", basisChanged ? { description: `${r.profilesUpdated} screening profile${r.profilesUpdated === 1 ? "" : "s"} now on these settings. Screenings made on the old ones show as stale: Re-check them, or Recalculate all.` } : undefined);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const recalc = async () => {
    if (!(await confirm({ title: "Recalculate all saved results?", description: `Every finished run is re-screened on the current basis (${saved.vatRegistered ? `VAT registered at ${saved.vatRate}%` : "not VAT registered"}) from its stored data: no Amazon or Keepa calls. It runs in the background; the biggest profit changes show here when it's done. Private-label candidates follow the setting at once.`, confirmLabel: "Recalculate all" }))) return;
    setBusy(true);
    try {
      const r = await api<{ jobId: string; runs: number; results: number }>("/api/business/recalculate", { method: "POST" });
      toast.success(`Re-screening ${r.runs} run${r.runs === 1 ? "" : "s"} (${r.results.toLocaleString("en-GB")} results)`);
      if (poll.current) clearTimeout(poll.current);
      await watchStatus(r.jobId, setStatus, poll);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="panel space-y-4 p-4 sm:p-5">
        <div className="space-y-1">
          <SectionTitle title={<>VAT</>}>Every profit, ROI and margin in the app follows this: wholesale screening and results, the buy plan, the Tracker, and Private label&apos;s Gate 6. Each figure carries a small <b>VAT reg.</b> or <b>Non-VAT</b> tag for the basis it&apos;s on.</SectionTitle>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={b.vatRegistered} onCheckedChange={(on) => setB({ ...b, vatRegistered: on })} />
          VAT registered
        </label>
        <div className="grid max-w-xl gap-3 sm:grid-cols-2">
          <label className="space-y-1.5"><span className="field-label">VAT rate (%)</span>
            <Input className="num" type="number" step="any" value={b.vatRate} onChange={(e) => setB({ ...b, vatRate: Number(e.target.value) })} /></label>
        </div>
        <ul className="max-w-3xl list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
          {b.vatRegistered ? <>
            <li>Revenue is the Amazon sale price ÷ {(1 + b.vatRate / 100).toFixed(2)}: the output VAT is HMRC&apos;s.</li>
            <li>Cost of goods is the supplier&apos;s price ex-VAT (a supplier pricing inc-VAT is divided by {(1 + b.vatRate / 100).toFixed(2)}).</li>
            <li>Amazon&apos;s referral, FBA and storage fees count ex-VAT (the VAT on them is reclaimed); the digital services fee stays.</li>
            <li>Import VAT on a private-label order is reclaimed: it isn&apos;t in the landed cost (it&apos;s still cash on the day).</li>
            <li>VAT payable per unit (output VAT less input VAT) shows as information, not a cost.</li>
          </> : <>
            <li>Revenue is the full sale price; VAT on Amazon&apos;s fees and on the goods is a cost.</li>
          </>}
        </ul>
      </section>

      <section className="panel space-y-4 p-4 sm:p-5">
        <div className="space-y-1">
          <SectionTitle title={<>Price basis for profit</>}>The sell price every screening works profit out at: the referral fee, profit, ROI, margin, the Fee engine gate and the score. Every card also shows the profit at the current Buy Box and at the 90-day median side by side, and says which the gates used. With no current Buy Box (suppressed, no offers) it falls back to the 90-day median and says so. Screenings made on another basis show a <b>stale</b> banner until re-checked.</SectionTitle>
        </div>
        <label className="block max-w-xl space-y-1.5"><span className="field-label">Price basis</span>
          <NativeSelect className="w-full" value={b.priceBasis} onChange={(e) => setB({ ...b, priceBasis: e.target.value as PriceBasis })}>
            {PRICE_BASES.map((k) => <NativeSelectOption key={k} value={k}>{PRICE_BASIS_LABEL[k]}{k === "lower90" ? " (default)" : ""}</NativeSelectOption>)}
          </NativeSelect></label>
        <p className="max-w-3xl text-xs text-muted-foreground">Current Buy Box matches SellerAmp. Conservative scores on the lower of the current Buy Box and its 90-day median, so a temporary spike doesn&apos;t flatter the profit.</p>
      </section>

      <section className="panel space-y-4 p-4 sm:p-5">
        <div className="space-y-1">
          <SectionTitle title={<>Qogita</>}>Which Qogita account the app&apos;s login (QOGITA_EMAIL, QOGITA_PASSWORD) is. UK prices come in £ with shipping included and ex-VAT (supplier &ldquo;Qogita UK&rdquo;): no conversion. EU prices are € and converted at the day&apos;s ECB rate (supplier &ldquo;Qogita EU&rdquo;). A pull or import that comes back in the other currency says so.</SectionTitle>
        </div>
        <label className="block max-w-xs space-y-1.5"><span className="field-label">Region</span>
          <NativeSelect className="w-full" value={b.qogitaRegion} onChange={(e) => setB({ ...b, qogitaRegion: e.target.value as "UK" | "EU" })}>
            <NativeSelectOption value="UK">UK (GBP)</NativeSelectOption>
            <NativeSelectOption value="EU">EU (EUR)</NativeSelectOption>
          </NativeSelect></label>
        <p className="text-xs text-muted-foreground">Each supplier&apos;s <b>Supplier prices are: ex-VAT / inc-VAT</b> is on its page under <Link className="link" href="/suppliers">Suppliers</Link>.</p>
      </section>

      <section className="panel space-y-4 p-4 sm:p-5">
        <div className="space-y-1">
          <SectionTitle title={<>Private label</>}>The capital a whole launch must fit, with its 10% buffer: Gatekeeper&apos;s Gate 7 and scorecard line 9, and the budget bar on the Launch checklist. A candidate&apos;s own <b>Capital for this launch (£)</b> in Gate 7 takes priority when set.</SectionTitle>
        </div>
        <label className="block max-w-xs space-y-1.5"><span className="field-label">Launch capital (£)</span>
          <Input className="num" type="number" min={1} step="any" value={b.launchCapital} onChange={(e) => setB({ ...b, launchCapital: Number(e.target.value) })} /></label>
      </section>

      <section className="panel space-y-4 p-4 sm:p-5">
        <div className="space-y-1">
          <SectionTitle title={<>My brands</>}>Your own brands, one a line. A product whose listing brand (from Listing guard) is one of these counts as your own brand, so the Ads goal <b>Defend</b> is open to it; case, accents and punctuation don&apos;t matter. A product can also be marked on its page (Overview → Goal → Own brand), which wins over this list.</SectionTitle>
        </div>
        <label className="block max-w-md space-y-1.5"><span className="field-label">Brands</span>
          <textarea className="min-h-24 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm" value={brandsText ?? b.myBrands.join("\n")}
            onChange={(e) => { setBrandsText(e.target.value); setB({ ...b, myBrands: e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) }); }} /></label>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button loading={busy} disabled={!changed || !(b.launchCapital > 0)} onClick={save}>Save</Button>
        {changed && <span className="text-sm text-muted-foreground">Unsaved changes</span>}
      </div>

      <section className="panel space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <SectionTitle title={<>Recalculate all</>}>Saved results keep the basis they were screened on until they&apos;re recalculated. This re-screens every finished run from its stored data (no Amazon or Keepa calls) and shows the 20 biggest profit changes.</SectionTitle>
          </div>
          <Button variant="secondary" disabled={busy || changed} onClick={recalc} title={changed ? "Save first" : undefined}><RefreshCwIcon /> Recalculate all</Button>
        </div>
        {status?.job && (
          <div className="space-y-2 text-sm">
            <p className="text-muted-foreground">
              {new Date(status.job.started_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · {status.job.basis} · {status.done ? `done: ${status.changed.toLocaleString("en-GB")} result${status.changed === 1 ? "" : "s"} changed` : <><LoaderIcon className="inline size-3.5 animate-spin" /> {status.pending} of {status.runs} runs still re-screening</>}
            </p>
            {status.top.length > 0 && (
              <DataTable
                rows={status.top}
                getRowId={(c) => c.id}
                caption="Biggest profit changes"
                initialSort={{ id: "change", desc: true }}
                columns={[
                  { id: "product", header: "Product", mobile: "title", className: "max-w-96 truncate", sortValue: (c) => c.asin, cell: (c) => <><Link className="link" href={`/runs/${c.runId}`}>{c.asin ?? "—"}</Link> <span className="text-muted-foreground">{c.title?.slice(0, 70)}</span></> },
                  { id: "before", header: "Profit before", numeric: true, mobile: 1, sortValue: (c) => c.before, cell: (c) => gbp(c.before) },
                  { id: "after", header: "After", numeric: true, mobile: 2, sortValue: (c) => c.after, cell: (c) => gbp(c.after) },
                  { id: "change", header: "Change", numeric: true, mobile: 3, sortValue: (c) => Math.abs(c.change), cell: (c) => <span className={cn("font-semibold", c.change > 0 ? "text-success" : "text-danger")}>{c.change > 0 ? "+" : ""}{gbp(c.change)}</span> },
                ]}
              />
            )}
          </div>
        )}
      </section>
    </div>
  );
}
