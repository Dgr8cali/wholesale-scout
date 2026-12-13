"use client";

import { ArrowUpRightIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { FormSkeleton } from "@/components/ui/skeletons";
import type { ReimbSettings } from "@/lib/reimb/checks";
import { api } from "@/lib/ui/client";

interface Resp { settings: ReimbSettings; labels: Record<keyof ReimbSettings, string>; policyUrl: string }
const GROUPS: { title: string; keys: (keyof ReimbSettings)[] }[] = [
  { title: "Lost or damaged in a warehouse", keys: ["lostWaitDays", "lostWindowDays"] },
  { title: "Refunded, not returned", keys: ["refundWaitDays", "refundWindowDays"] },
  { title: "Return marked damaged", keys: ["returnWaitDays", "returnWindowDays"] },
  { title: "Inbound shortfall", keys: ["inboundWaitDays", "inboundWindowDays"] },
  { title: "Fee check (a flag, no deadline)", keys: ["feeChangePct", "feeMinUnits"] },
];

/**
 * Settings → Amazon → Reimbursements: the waiting period and claim window of each check, never
 * hardcoded: Amazon changes them, so they're yours to keep in step with its policy page.
 */
export function ReimbursementSettingsTab() {
  const [r, setR] = useState<Resp | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fill = (x: Resp) => { setR(x); setForm(Object.fromEntries(Object.entries(x.settings).map(([k, v]) => [k, String(v)]))); };
  useEffect(() => { api<Resp>("/api/reimbursements/settings").then(fill).catch((e: Error) => setError(e.message)); }, []);

  if (error) return <ErrorState title="Couldn't load the reimbursement settings" message={error} />;
  if (!r) return <FormSkeleton fields={8} />;
  const dirty = Object.entries(r.settings).some(([k, v]) => String(v) !== form[k]);
  const save = async () => {
    setBusy(true);
    try {
      const body = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, Number(v)]));
      const x = await api<Resp>("/api/reimbursements/settings", { method: "PUT", json: body });
      fill(x);
      const off = Object.entries(body).filter(([k, v]) => x.settings[k as keyof ReimbSettings] !== v).length;
      toast.success(off ? "Saved (a value out of range kept its old one; a window can't end before its wait)" : "Saved: the deadlines follow");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <section className="panel space-y-4 p-4 sm:p-5">
      <SectionTitle title="Reimbursement deadlines">
        The waiting period is how long after the event before a claim shows (Amazon often reconciles or reimburses on its own first); the claim window is how long after the event until its deadline. Used by <Link className="link" href="/ads/profit?tab=reimbursements">Money → Profit → Reimbursements</Link>.
      </SectionTitle>
      <p className="rounded-md border border-warn/40 bg-warn-soft p-3 text-sm">
        Amazon changes these. Check them against its current FBA inventory reimbursement policy before you rely on a deadline:{" "}
        <a className="link inline-flex items-center gap-0.5" href={r.policyUrl} target="_blank" rel="noreferrer">Amazon&apos;s reimbursement policy <ArrowUpRightIcon className="size-3.5" aria-hidden /></a>.
        The starting values follow Amazon UK&apos;s policy as checked on 13 Dec 2026: customer returns 45 to 105 days after the refund or replacement, lost or damaged within 60 days of the reported loss (Settings → Amazon → Rules we depend on).
      </p>
      <div className="grid gap-4 md:grid-cols-2">
        {GROUPS.map((g) => (
          <fieldset key={g.title} className="space-y-2">
            <legend className="text-sm font-medium">{g.title}</legend>
            <div className="grid grid-cols-2 gap-3">
              {g.keys.map((k) => (
                <label key={k} className="space-y-1.5"><span className="field-label">{r.labels[k]}</span>
                  <Input className="num" type="number" min={0} step={k === "feeChangePct" ? "any" : 1} value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>
              ))}
            </div>
          </fieldset>
        ))}
      </div>
      <Button onClick={save} loading={busy} disabled={!dirty}>Save</Button>
    </section>
  );
}
