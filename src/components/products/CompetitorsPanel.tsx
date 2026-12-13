"use client";

import Link from "next/link";
import { CheckIcon, PlusIcon, RefreshCwIcon, Trash2Icon, XIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CompetitorKeywords } from "@/components/ads/ReverseAsin";
import { Sparkline } from "@/components/results/Sparkline";
import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { StatusChip } from "@/components/ui/status-chip";
import { dash, SOURCE_LABEL } from "@/lib/competitors";
import type { CompetitorsView } from "@/lib/server/competitors";
import { api } from "@/lib/ui/client";

const gbp = (n: number) => `£${n.toFixed(2)}`;
const n0 = (n: number) => n.toLocaleString("en-GB");
const dayOf = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Product page → Competitors (Step 7.5): your product and up to 10 tracked competitors side by side (from the daily
 * snapshot), suggestions to approve, the changes with before and after, and the run's Amazon calls and Keepa tokens.
 * WS only suggests: nothing goes to Amazon and no bid changes from competitor events.
 */
export function CompetitorsPanel({ asin }: { asin: string }) {
  const [v, setV] = useState<CompetitorsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [add, setAdd] = useState("");
  const [pct, setPct] = useState<string | null>(null);

  const load = useCallback(() => { api<CompetitorsView>(`/api/competitors/${asin}`).then((r) => { setV(r); setError(null); }).catch((e: Error) => setError(e.message)); }, [asin]);
  useEffect(() => { load(); }, [load]);

  const act = async (action: string, extra: Record<string, unknown> = {}, ok?: string) => {
    setBusy(`${action}:${String(extra.competitor ?? "")}`);
    try {
      setV(await api<CompetitorsView>(`/api/competitors/${asin}`, { method: "POST", json: { action, ...extra } }));
      if (ok) toast.success(ok);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!v) return <p className="text-sm text-muted-foreground">Loading competitors…</p>;
  const tracked = v.rows.filter((r) => !r.mine);
  const unseen = v.alerts.filter((a) => !a.seen).length;

  return (
    <section className="space-y-5" aria-labelledby="competitors-title">
      <SectionTitle title={<span id="competitors-title">Competitors</span>}>
        Up to {v.max} competitors you approve, read once a day from 07:00 UK: Amazon&apos;s featured offer (Buy Box), lowest offers, reference prices, Best Sellers Rank, title and main image, and from Keepa (when its key is set) rating, reviews, coupons, deals and monthly sold. Anything not given shows —. Read-only: nothing is sent to Amazon and WS changes no bids from these.
      </SectionTitle>

      <div className="panel overflow-x-auto p-4">
        <p className="font-medium">You and {tracked.length ? `${tracked.length} competitor${tracked.length === 1 ? "" : "s"}` : "no competitors yet"}</p>
        <table className="mt-2 w-full text-sm">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="py-1 font-normal">Product</th>
              <th scope="col" className="num font-normal">Price</th><th scope="col" className="font-normal">90 days</th>
              <th scope="col" className="num font-normal">Was price</th><th scope="col" className="num font-normal">BSR</th>
              <th scope="col" className="num font-normal">Rating</th><th scope="col" className="num font-normal">Reviews</th>
              <th scope="col" className="num font-normal">Offers</th><th scope="col" className="font-normal">Buy Box</th>
              <th scope="col" className="font-normal">In stock</th><th scope="col" className="font-normal">Coupon / deal</th>
              <th scope="col" className="num font-normal">Monthly sold</th>
              <th scope="col" className="font-normal"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {v.rows.map((r) => {
              const s = r.snap;
              return (
                <tr key={r.asin} className={`border-t align-top ${r.mine ? "bg-muted/30" : ""}`}>
                  <td className="max-w-72 py-1">
                    <span className="font-medium">{r.mine ? "You" : r.asin}</span>{r.mine && <span className="ml-1 text-xs text-muted-foreground">{r.asin}</span>}
                    <span className="block truncate text-xs text-muted-foreground" title={s?.title ?? undefined}>{dash(s?.title)}{s?.brand ? ` · ${s.brand}` : ""}</span>
                    {s?.pricingSource === "item_offers_v0" && <span className="block text-xs text-warn-ink">Price from the v0 offers fallback (no Was price)</span>}
                  </td>
                  <td className="num">{dash(s?.price, gbp)}</td>
                  <td>{r.spark.length > 1 ? <Sparkline values={r.spark.map((p) => p.price)} label={`${r.mine ? "Your" : r.asin} price, last 90 days: ${gbp(r.spark[0].price)} to ${gbp(r.spark[r.spark.length - 1].price)}`} /> : <span className="text-muted-foreground">—</span>}</td>
                  <td className="num">{dash(s?.wasPrice, gbp)}</td>
                  <td className="num" title={s?.ranks.map((k) => `#${n0(k.rank)} in ${k.category}`).join("\n")}>{dash(s?.mainRank, (x) => `#${n0(x)}`)}</td>
                  <td className="num">{dash(s?.rating, (x) => x.toFixed(1))}</td>
                  <td className="num">{dash(s?.reviews, n0)}</td>
                  <td className="num">{s?.offers == null ? "—" : `${s.offers}${s.offersCapped ? "+" : ""}`}</td>
                  <td>{s?.featuredPrice == null ? "—" : `${s.featuredFulfilment ?? ""} ${s.featuredSeller ? `(${s.featuredSeller.slice(0, 6)}…)` : ""}`}</td>
                  <td>{s?.inStock == null ? "—" : s.inStock ? "yes" : <StatusChip tone="bad">out</StatusChip>}</td>
                  <td>{s?.coupon == null && s?.deal == null ? "—" : [s?.coupon ? "coupon" : s?.coupon === false ? "no coupon" : null, s?.deal ? "deal" : null].filter(Boolean).join(", ")}</td>
                  <td className="num">{dash(s?.monthlySold, (x) => `${n0(x)}+`)}</td>
                  <td>{!r.mine && <Button size="sm" variant="ghost" aria-label={`Stop tracking ${r.asin}`} disabled={!!busy} onClick={() => act("remove", { competitor: r.asin }, `${r.asin} no longer tracked`)}><Trash2Icon /></Button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!v.rows.some((r) => r.snap) && <p className="mt-2 text-xs text-muted-foreground">No snapshot yet: the first is read at the next daily run (from 07:00 UK).</p>}
        <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); act("add", { competitor: add }, `${add.toUpperCase()} tracked from the next run`).then(() => setAdd("")); }}>
          <label htmlFor="add-competitor" className="text-sm">Add by ASIN</label>
          <Input id="add-competitor" className="h-8 w-40" placeholder="B0…" value={add} onChange={(e) => setAdd(e.target.value)} />
          <Button size="sm" type="submit" variant="secondary" disabled={!!busy || !add.trim() || tracked.length >= v.max}><PlusIcon /> Track</Button>
          {tracked.length >= v.max && <span className="text-xs text-muted-foreground">{v.max} tracked: remove one to add another.</span>}
        </form>
      </div>

      <CompetitorKeywords product={asin} competitors={tracked.map((r) => r.asin)} />

      <div className="panel space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">Suggested competitors</p>
          <Button size="sm" variant="secondary" className="ml-auto" disabled={!!busy} onClick={() => act("suggest", {}, "Suggestions refreshed")}><RefreshCwIcon /> Suggest</Button>
        </div>
        <p className="text-xs text-muted-foreground">From the ASINs your product-targeting campaigns target, and the ASINs Amazon&apos;s Top Search Terms show winning clicks on your top converting search terms. Nothing is tracked until you approve it. (Keepa&apos;s related products need its offers data, which costs many tokens, so they aren&apos;t used.)</p>
        {v.candidates.length === 0 ? <p className="text-sm text-muted-foreground">No suggestions waiting. Press Suggest to look again.</p> : (
          <ul className="divide-y rounded-md border">
            {v.candidates.map((c) => (
              <li key={c.asin} className="flex flex-wrap items-start gap-2 p-2 text-sm">
                <span className="min-w-0 flex-1">
                  <a className="link font-medium" href={`https://www.amazon.co.uk/dp/${c.asin}`} target="_blank" rel="noreferrer">{c.asin}</a>
                  <span className="ml-2 text-xs text-muted-foreground">{c.sources.map((s) => SOURCE_LABEL[s]).join(" · ")}</span>
                  <span className="block text-xs text-muted-foreground">{c.evidence.join("; ")}</span>
                </span>
                <Button size="sm" disabled={!!busy || tracked.length >= v.max} onClick={() => act("approve", { competitor: c.asin }, `${c.asin} tracked from the next run`)}><CheckIcon /> Approve</Button>
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => act("reject", { competitor: c.asin }, `${c.asin} won't be suggested again`)}><XIcon /> Not a competitor</Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel space-y-2 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">Changes, last 30 days</p>
          {unseen > 0 && <Button size="sm" variant="ghost" className="ml-auto" disabled={!!busy} onClick={() => act("seen", {}, "Marked read")}>Mark {unseen} read</Button>}
        </div>
        {v.alerts.length === 0 ? <p className="text-sm text-muted-foreground">No changes yet.</p> : (
          <ul className="space-y-1 text-sm">
            {v.alerts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">{dayOf(a.day)}</span>
                <span className="font-medium">{a.competitor}</span>
                <span>{a.label}:</span>
                <span className="text-muted-foreground">{a.before ?? "—"} → <span className="text-foreground">{a.after ?? "—"}</span>{a.detail ? ` (${a.detail})` : ""}</span>
                {!a.seen && <StatusChip tone="info">new</StatusChip>}
                {a.opportunity && <Link className="link text-xs" href={`/products/${asin}?tab=ads`} title="WS only suggests: check your bids and budgets yourself">Opportunity: open Ads</Link>}
              </li>
            ))}
          </ul>
        )}
        <form className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm" onSubmit={(e) => { e.preventDefault(); act("settings", { settings: { priceChangePct: Number(pct) } }, "Saved").then(() => setPct(null)); }}>
          <label htmlFor="price-pct">Price change alert at</label>
          <Input id="price-pct" type="number" min={1} max={50} step="any" className="num h-8 w-20" value={pct ?? String(v.settings.priceChangePct)} onChange={(e) => setPct(e.target.value)} />
          <span>% · BSR {v.settings.bsrMovePct}% over 7 days · reviews +{v.settings.reviewJump} in 7 days · rating ±{v.settings.ratingChange}</span>
          {pct != null && <Button size="sm" type="submit" variant="secondary" disabled={!!busy}>Save</Button>}
        </form>
      </div>

      {v.run && (
        <p className="text-xs text-muted-foreground">
          Last run {dayOf(v.run.day)}: {v.run.finishedAt ? "finished" : `${v.run.pending} ASINs still to read`} · {v.run.done} read · {v.run.summaryCalls} getCompetitiveSummary call{v.run.summaryCalls === 1 ? "" : "s"}
          {v.run.fallbackCalls ? ` · v0 getItemOffers fallback used ${v.run.fallbackCalls}× (${v.run.fallbackAsins.join(", ")})` : " · no fallback"} · {v.run.catalogCalls} catalog call{v.run.catalogCalls === 1 ? "" : "s"}
          {" · "}Keepa {v.keepaAvailable ? `${v.run.keepaTokens} tokens` : "not set"}
          {v.keepaTokensByDay.length > 1 && ` (by day: ${v.keepaTokensByDay.slice(0, 7).map((k) => `${dayOf(k.day)} ${k.tokens}`).join(", ")})`}
          {v.run.errors.length > 0 && ` · ${v.run.errors.length} note${v.run.errors.length === 1 ? "" : "s"}: ${v.run.errors.slice(-2).join("; ")}`}
        </p>
      )}
    </section>
  );
}
