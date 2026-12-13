"use client";

import { ArrowUpRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/ui/info-tip";
import { FormSkeleton } from "@/components/ui/skeletons";
import { StatusChip } from "@/components/ui/status-chip";
import type { AmazonRulesView } from "@/lib/server/amazonWatch";
import { api, when } from "@/lib/ui/client";

const dateOf = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const HOW: Record<string, string> = { docs: "published docs", api: "Amazon's API", notice: "Amazon notice", you: "given by you" };

/**
 * Settings → Amazon → Rules we depend on (Step 7.6): every Amazon limit, window, API version and removal date
 * WS's code relies on, with its source and when it was checked (docs/AMAZON_RULES.md is the same list), and the
 * daily Amazon changes watch: what it reads and what changed.
 */
export function AmazonRulesTab() {
  const [v, setV] = useState<AmazonRulesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"check" | "seen" | null>(null);
  useEffect(() => { api<AmazonRulesView>("/api/amazon-rules").then(setV).catch((e: Error) => setError(e.message)); }, []);
  if (error) return <ErrorState title="Couldn't load the Amazon rules" message={error} />;
  if (!v) return <FormSkeleton fields={6} />;

  const post = async (action: "check_now" | "seen") => {
    setBusy(action === "check_now" ? "check" : "seen");
    try {
      const r = await api<{ view: AmazonRulesView; tick?: { state: string; changes?: number; errors?: string[] }; seen?: number }>("/api/amazon-rules", { method: "POST", json: { action } });
      setV(r.view);
      if (r.tick) toast.success(r.tick.state === "checked" ? `Checked: ${r.tick.changes ? `${r.tick.changes} changed` : "nothing changed"}${r.tick.errors?.length ? `; ${r.tick.errors.length} couldn't be read` : ""}` : `Not checked: ${r.tick.state}`);
      else toast.success(`${r.seen ?? 0} marked read`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const unseen = v.watch.changes.filter((c) => !c.seenAt);

  return (
    <div className="space-y-6">
      <section className="panel space-y-4 p-4 sm:p-5">
        <SectionTitle title="Rules we depend on">
          Every Amazon limit, window, API version and removal date WS&apos;s code relies on, where it&apos;s stated and when it was last checked. A rule not checked for 90 days shows <b>re-check</b>; one with no public page to cite shows <b>add source</b>. The same list is in docs/AMAZON_RULES.md.
        </SectionTitle>
        <ul className="divide-y rounded-md border">
          {v.rules.map((r) => (
            <li key={r.id} className="space-y-1 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{r.rule}</span>
                <span className="text-xs text-muted-foreground">{r.area}</span>
                {r.flags.map((f) => <StatusChip key={f} tone={f === "re-check" ? "warn" : "neutral"}>{f}</StatusChip>)}
                <StatusChip tone={r.confirmed.startsWith("confirmed") ? "good" : r.confirmed.startsWith("partly") ? "neutral" : "warn"}>{r.confirmed.replace(/ \(.*$/, "")}</StatusChip>
              </div>
              <p>{r.value}</p>
              <p className="text-xs text-muted-foreground">
                {r.sourceUrl ? <a className="link inline-flex items-center gap-0.5" href={r.sourceUrl} target="_blank" rel="noreferrer">{r.source} <ArrowUpRightIcon className="size-3" aria-hidden /></a> : r.source}
                {" · "}{r.checked ? `checked ${dateOf(r.checked)} (${HOW[r.how]})` : "not checked yet"}{" · "}used in {r.usedIn}
              </p>
              {/\(/.test(r.confirmed) && <p className="text-xs text-muted-foreground">{r.confirmed[0].toUpperCase() + r.confirmed.slice(1)}</p>}
              {r.note && <p className="text-xs text-muted-foreground">{r.note}</p>}
              <p className="text-xs text-muted-foreground"><code>{r.id}</code></p>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel space-y-4 p-4 sm:p-5">
        <SectionTitle title="Amazon changes">
          Once a day from 06:00 UK WS reads the SP-API deprecation schedule, the SP-API release notes, the Ads API release notes and the Product Type Definitions of the product types you sell, and compares each with the day before. When one changes you get a Today line and an &ldquo;Amazon changes&rdquo; email (Settings → General → Notifications) with the lines added and removed. Read-only: nothing is sent to Amazon.
        </SectionTitle>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">{!v.watch.configured ? "Not set up: the migration isn't applied" : v.watch.lastFinishedAt ? `Last checked ${when(v.watch.lastFinishedAt)}` : "Not checked yet: the first check stores today's pages to compare with"}</span>
          <Button size="sm" variant="outline" disabled={busy !== null || !v.watch.configured} onClick={() => post("check_now")}>{busy === "check" ? "Checking…" : "Check now"}</Button>
          {unseen.length > 0 && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => post("seen")}>{busy === "seen" ? "Marking…" : `Mark ${unseen.length} read`}</Button>}
        </div>
        {v.watch.lastError && <p className="rounded-md border border-warn/40 bg-warn-soft p-3 text-sm">Couldn&apos;t read: {v.watch.lastError}</p>}
        {v.watch.sources.length > 0 && (
          <ul className="divide-y rounded-md border text-sm">
            {v.watch.sources.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 p-3">
                {s.url ? <a className="link inline-flex items-center gap-0.5" href={s.url} target="_blank" rel="noreferrer">{s.label} <ArrowUpRightIcon className="size-3" aria-hidden /></a> : <span>{s.label}</span>}
                <span className="text-xs text-muted-foreground"><span className="num">{s.lines.toLocaleString("en-GB")}</span> lines · last changed {s.fetchedAt ? when(s.fetchedAt) : "—"}</span>
              </li>
            ))}
          </ul>
        )}
        {v.watch.changes.length === 0 ? <p className="text-sm text-muted-foreground">No changes found yet.</p> : (
          <ul className="space-y-3">
            {v.watch.changes.map((c) => (
              <li key={c.id} className="space-y-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{c.label}</span>
                  <span className="text-xs text-muted-foreground">{when(c.detectedAt)}</span>
                  {!c.seenAt && <StatusChip tone="info">new</StatusChip>}
                  {c.url && <a className="link inline-flex items-center gap-0.5 text-xs" href={c.url} target="_blank" rel="noreferrer">source <ArrowUpRightIcon className="size-3" aria-hidden /></a>}
                </div>
                <div className="max-h-72 overflow-auto rounded bg-muted/40 p-2 font-mono text-xs leading-relaxed">
                  {c.diff.added.map((l, i) => <div key={`a${i}`} className="text-success"><span aria-label="added">+ </span>{l}</div>)}
                  {c.diff.removed.map((l, i) => <div key={`r${i}`} className="text-danger"><span aria-label="removed">− </span>{l}</div>)}
                  {c.diff.more > 0 && <div className="text-muted-foreground">… and {c.diff.more} more lines</div>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
