"use client";

import { ChevronRightIcon, ExternalLinkIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { TextButton } from "@/components/ui/text-button";
import { ALERT_TITLE, storefront, type Offer } from "@/lib/listingWatch/watch";
import type { ListingAlert, ListingWatch, SellerHistory } from "@/lib/server/listingWatch";
import { api, when } from "@/lib/ui/client";
import { cn } from "@/lib/utils";

const gbp = (n: number | null | undefined) => (n == null ? "—" : `${n < 0 ? "−" : ""}£${Math.abs(n).toFixed(2)}`);
const shareTxt = (s: { share: number | null }) => (s.share == null ? "—" : `${Math.round(s.share * 100)}%`);

/** Wholesale: the price to match and the profit a unit there. Read-only: nothing is repriced. */
export function MatchLine({ e }: { e: NonNullable<ListingWatch["economics"]> }) {
  if (e.matchPrice == null) return <p className="text-sm text-muted-foreground">You have the Buy Box (or there&apos;s nobody else to match): no price to match.{e.profitAtMine != null ? ` Profit a unit at your price: ${gbp(e.profitAtMine)}.` : ""}</p>;
  return (
    <p className="text-sm">
      To match the {e.matchOf === "buy box" ? "Buy Box" : "lowest other offer"}: <b className="num">{gbp(e.matchPrice)}</b> landed
      {e.profitAtMatch != null
        ? <> → profit <b className={cn("num", e.profitAtMatch < 0 ? "text-danger" : "text-success")}>{gbp(e.profitAtMatch)}</b> a unit{e.profitAtMine != null ? <> (at your {gbp(e.myPrice)}: <span className="num">{gbp(e.profitAtMine)}</span>)</> : null}.</>
        : <span className="text-muted-foreground"> (profit needs {e.needs.join(" and ")}).</span>}
      {e.fees && <span className="text-xs text-muted-foreground"> Fees from your last {e.fees.units} units sold: referral {(e.fees.referralRate * 100).toFixed(1)}%, FBA {gbp(e.fees.fbaPerUnit)} a unit; landed {gbp(e.landed)}. Not repriced: you decide.</span>}
    </p>
  );
}
const TONE: Record<string, Tone> = { hijacker: "bad", buybox_lost: "bad", undercut: "warn", no_buy_box: "warn", hijacker_gone: "good", buybox_regained: "good" };

/** Seller names for the panel (Keepa, cached on the server); unknown ones show "Seller name unknown". */
const SellerNames = createContext<Record<string, string | null>>({});

function Seller({ id }: { id: string }) {
  const name = useContext(SellerNames)[id] ?? null;
  return (
    <span className="inline-flex flex-col">
      <a className="link inline-flex items-center gap-1" href={storefront(id)} target="_blank" rel="noreferrer">{name ?? "Seller name unknown"}<ExternalLinkIcon className="size-3" aria-hidden /><span className="sr-only">(storefront, opens in a new tab)</span></a>
      <span className="num text-xs text-muted-foreground">{id}</span>
    </span>
  );
}

const OFFER_COLS: DataColumn<Offer>[] = [
  { id: "seller", header: "Seller", mobile: "title", cell: (o) => (o.me ? <b>You</b> : <Seller id={o.sellerId} />) },
  { id: "how", header: "Fulfilment", mobile: 1, cell: (o) => (o.fba ? "FBA" : "FBM") },
  { id: "price", header: "Landed price", numeric: true, mobile: 2, cell: (o) => gbp(o.landed) },
  { id: "bb", header: "Buy Box", mobile: 3, cell: (o) => (o.buyBox ? <StatusChip tone={o.me ? "good" : "warn"}>Has it</StatusChip> : "") },
];
const HISTORY_COLS: DataColumn<SellerHistory>[] = [
  { id: "seller", header: "Seller", mobile: "title", cell: (s) => <Seller id={s.sellerId} /> },
  { id: "seen", header: "First seen", mobile: 1, cell: (s) => when(s.firstSeen) },
  { id: "gone", header: "Gone", mobile: 2, cell: (s) => (s.present ? <StatusChip tone="info">On the listing</StatusChip> : when(s.goneAt)) },
  { id: "price", header: "Last price", numeric: true, mobile: 3, cell: (s) => `${gbp(s.price)}${s.fba == null ? "" : s.fba ? " FBA" : " FBM"}` },
];

/** Own brand or wholesale, and the wholesale undercut threshold, for one product. */
export function WatchSettingsForm({ asin, w, onSaved }: { asin: string; w?: ListingWatch | null; onSaved?: (w: ListingWatch) => void }) {
  const [loaded, setLoaded] = useState<ListingWatch | null>(null);
  useEffect(() => { if (!w) api<ListingWatch>(`/api/listing-watch?asin=${asin}`).then(setLoaded).catch(() => setLoaded(null)); }, [asin, w]);
  const cur = w ?? loaded;
  if (!cur) return <Skeleton className="h-16 rounded-lg" />;
  // Keyed on the saved values: the form starts again from them after a save.
  return <SettingsFields key={JSON.stringify(cur.settings)} asin={asin} cur={cur} onSaved={(r) => { setLoaded(r); onSaved?.(r); }} />;
}

function SettingsFields({ asin, cur, onSaved }: { asin: string; cur: ListingWatch; onSaved: (w: ListingWatch) => void }) {
  const s = cur.settings;
  const [type, setType] = useState<string>(s.typeSource === "set" ? s.type : "");
  const [pct, setPct] = useState(s.undercutSet ? String(s.undercutPct) : "");
  const [min, setMin] = useState(s.shareMinSet ? String(s.shareMinPct) : "");
  const [drop, setDrop] = useState(s.shareDropSet ? String(s.shareDropPts) : "");
  const [busy, setBusy] = useState(false);
  const changed = type !== (s.typeSource === "set" ? s.type : "") || pct !== (s.undercutSet ? String(s.undercutPct) : "")
    || min !== (s.shareMinSet ? String(s.shareMinPct) : "") || drop !== (s.shareDropSet ? String(s.shareDropPts) : "");
  const n = (v: string) => (v.trim() === "" ? null : Number(v));
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<ListingWatch>("/api/listing-watch", { method: "POST", json: { action: "save", asin, type: type || null, undercutPct: n(pct), shareMinPct: n(min), shareDropPts: n(drop) } });
      onSaved(r); toast.success("Saved");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const auto = s.typeSource === "set" ? null : `${s.type === "own_brand" ? "Own brand" : "Wholesale"}${s.typeSource === "default" ? "" : ` (${s.typeSource})`}`;
  return (
    <div className="grid items-end gap-3 rounded-lg bg-subtle p-3 sm:grid-cols-2 lg:grid-cols-[14rem_9rem_9rem_9rem_auto]">
      <label className="space-y-1">
        <span className="field-label">Product type</span>
        <NativeSelect className="w-full" value={type} onChange={(e) => setType(e.target.value)}>
          <NativeSelectOption value="">Automatic: {auto ?? (s.type === "own_brand" ? "Own brand" : "Wholesale")}</NativeSelectOption>
          <NativeSelectOption value="own_brand">Own brand</NativeSelectOption>
          <NativeSelectOption value="wholesale">Wholesale</NativeSelectOption>
        </NativeSelect>
      </label>
      <label className="space-y-1">
        <span className="field-label">Undercut alert (%)</span>
        <Input className="num" type="number" step="any" min={0} max={99} value={pct} placeholder={String(s.undercutPct)} onChange={(e) => setPct(e.target.value)} />
      </label>
      <label className="space-y-1">
        <span className="field-label">Share alert below (%)</span>
        <Input className="num" type="number" step="any" min={0} max={100} value={min} placeholder={String(s.shareMinPct)} onChange={(e) => setMin(e.target.value)} />
      </label>
      <label className="space-y-1">
        <span className="field-label">Share drop alert (points)</span>
        <Input className="num" type="number" step="any" min={1} max={100} value={drop} placeholder={String(s.shareDropPts)} onChange={(e) => setDrop(e.target.value)} />
      </label>
      <Button size="sm" variant="secondary" onClick={save} disabled={!changed || busy} loading={busy}>Save</Button>
      <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-5">Own brand: any other seller on the listing is a possible hijacker, and the Buy Box lost for 2 checks in a row is an alert. Wholesale (a shared listing where the Buy Box rotates): alerts when a competitor is more than the undercut % below your price (blank: 5%), when your Buy Box share over 24 hours is below the share % (blank: 30%), and when it&apos;s down more than the drop in points on the 7 days before (blank: 25). Automatic is own brand with a launch plan or Brand Analytics data (Brand Registry), else wholesale. No Buy Box at all is an alert for both.</p>
    </div>
  );
}

function AlertLine({ a, onDismiss, w }: { a: ListingAlert; onDismiss: (id: string) => void; w: ListingWatch }) {
  const open = !a.resolvedAt && !a.dismissedAt;
  return (
    <li className={cn("rounded-lg px-3 py-2 text-sm", open ? (TONE[a.kind] === "bad" ? "bg-danger-soft" : "bg-warn-soft") : "")}>
      <div className="flex flex-wrap items-start gap-2">
        <StatusChip tone={open ? TONE[a.kind] ?? "neutral" : a.kind.endsWith("_gone") || a.kind.endsWith("_regained") ? "good" : "neutral"}>{ALERT_TITLE[a.kind]}</StatusChip>
        <span className="min-w-0 flex-1 break-words">{a.detail}</span>
        <span className="text-xs text-muted-foreground">{when(a.createdAt)}{a.emailed ? " · emailed" : ""}{a.resolvedAt && a.resolvedAt !== a.createdAt ? ` · ended ${when(a.resolvedAt)}` : ""}</span>
        {open && <Button size="icon-sm" variant="ghost" aria-label="Dismiss this alert" onClick={() => onDismiss(a.id)}><XIcon /></Button>}
      </div>
      {open && a.kind === "hijacker" && (
        <div className="mt-2 text-xs">
          <p className="font-medium">What to do (the app never contacts sellers):</p>
          <ul className="ml-4 list-disc">
            <li>Test-buy one unit from <Seller id={a.sellerId!} /> to see what they ship.</li>
            <li>Report it in Brand Registry: <a className="link" href={w.brandRegistryUrl} target="_blank" rel="noreferrer">Report a violation</a>.</li>
            <li>Keep the evidence: screenshots of the offer and storefront, the order, photos of what arrives.</li>
          </ul>
        </div>
      )}
    </li>
  );
}

/** A product's Listing watch section: who's selling, the Buy Box, price vs lowest, its share, seller history, alerts. */
export function ListingWatchPanel({ asin, withSettings = false }: { asin: string; withSettings?: boolean }) {
  const [open, setOpen] = useState(true);
  const [w, setW] = useState<ListingWatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const load = useCallback(() => { api<ListingWatch>(`/api/listing-watch?asin=${asin}`).then((x) => { setW(x); setError(null); }).catch((e: Error) => setError(e.message)); }, [asin]);
  useEffect(() => { load(); }, [load]);
  const dismiss = async (id: string) => {
    try { await api("/api/listing-watch", { method: "POST", json: { action: "dismiss", id } }); load(); } catch (e) { toast.error((e as Error).message); }
  };
  const check = async () => {
    setBusy(true);
    try {
      const r = await api<{ check: { ok: boolean; alerts: number; error?: string }; watch: ListingWatch }>("/api/listing-watch", { method: "POST", json: { action: "check", asin } });
      setW(r.watch);
      if (r.check.ok) toast.success(r.check.alerts ? `Checked: ${r.check.alerts} new alert${r.check.alerts === 1 ? "" : "s"}` : "Checked: nothing new");
      else toast.error(r.check.error ?? "Couldn't check");
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const openAlerts = w?.alerts.filter((a) => !a.resolvedAt && !a.dismissedAt) ?? [];
  const l = w?.latest;
  const bbOwner = l?.offers.find((o) => o.buyBox);
  const shown = all ? w?.alerts ?? [] : (w?.alerts ?? []).slice(0, 8);

  return (
    <SellerNames.Provider value={w?.sellerNames ?? {}}>
    <div>
      <TextButton aria-expanded={open} className="text-meta font-medium" onClick={() => setOpen((v) => !v)}>
        <ChevronRightIcon className={cn("size-3.5 transition-transform", open && "rotate-90")} /> Listing watch
        {l && <span className="num ml-1 font-normal text-muted-foreground">{l.offerCount} offer{l.offerCount === 1 ? "" : "s"} · Buy Box {l.noBuyBox ? "none" : bbOwner?.me ? "yours" : bbOwner ? "someone else" : "—"}</span>}
        {!!openAlerts.length && <StatusChip tone="bad" className="ml-1">{openAlerts.length} alert{openAlerts.length === 1 ? "" : "s"}</StatusChip>}
      </TextButton>
      {open && (
        <div className="mt-2 space-y-3">
          {error ? <ErrorState title="Couldn't load the listing watch" message={error} onRetry={load} /> : !w ? <Skeleton className="h-32 rounded-xl" /> : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <StatusChip tone="neutral" icon={false}>{w.settings.type === "own_brand" ? "Own brand" : "Wholesale"}</StatusChip>
                <span className="text-muted-foreground">
                  {l ? `Last checked ${when(l.checkedAt)}.` : "Not checked yet."} {w.active ? "Checked every hour." : "Not in the hourly check: no FBA stock and no ads in the last 30 days."}
                  {w.run.reason ? ` Checks are off: ${w.run.reason}.` : w.run.lastError ? ` Last run: ${w.run.lastError}` : ""}
                </span>
                <InfoTip label="About the listing watch">
                  <p>Every hour the app reads the listing&apos;s New offers from Amazon (SP-API, read-only): each seller, FBA or FBM, landed price (item + shipping) and who has the Buy Box. Amazon lists at most 20 offers.</p>
                  <p>Alerts: another seller on an own-brand listing; the Buy Box lost for 2 checks in a row (and back); a competitor more than the undercut % below your price (wholesale); no Buy Box at all. Emails at most once per product and alert type every 6 hours (Settings → Notifications → Hijacker / Buy Box); everything is listed here.</p>
                </InfoTip>
                <Button size="sm" variant="ghost" onClick={check} disabled={busy || !w.run.configured} loading={busy}><RefreshCwIcon /> Check now</Button>
              </div>

              {l && (
                <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                  <div className="rounded-lg bg-subtle p-2"><div className="text-xs text-muted-foreground">Buy Box</div><div className="font-medium">{l.noBuyBox ? "None (suppressed)" : bbOwner ? (bbOwner.me ? "You" : <Seller id={bbOwner.sellerId} />) : "—"}</div><div className="num text-xs">{gbp(l.buyBoxPrice)}</div></div>
                  <div className="rounded-lg bg-subtle p-2"><div className="text-xs text-muted-foreground">Your price</div><div className="num font-medium">{l.myPrice == null ? "No offer" : gbp(l.myPrice)}</div></div>
                  <div className="rounded-lg bg-subtle p-2"><div className="text-xs text-muted-foreground">Lowest other</div><div className="num font-medium">{gbp(l.lowestOtherPrice)}</div>{l.myPrice != null && l.lowestOtherPrice != null && <div className="num text-xs">{l.lowestOtherPrice < l.myPrice ? `${(((l.myPrice - l.lowestOtherPrice) / l.myPrice) * 100).toFixed(1)}% below yours` : "not below yours"}</div>}</div>
                  <div className="rounded-lg bg-subtle p-2"><div className="text-xs text-muted-foreground">Your Buy Box share</div><div className="num font-medium">{shareTxt(w.share24)} 24 h · {shareTxt(w.share7)} 7 d</div><div className="text-xs">{w.share24.checks} / {w.share7.checks} checks with your offer</div></div>
                </div>
              )}

              {w.settings.type === "wholesale" && w.economics && <MatchLine e={w.economics} />}

              {!!w.alerts.length && (
                <ul className="space-y-1">
                  {shown.map((a) => <AlertLine key={a.id} a={a} w={w} onDismiss={dismiss} />)}
                  {w.alerts.length > 8 && <li><TextButton onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${w.alerts.length}`}</TextButton></li>}
                </ul>
              )}

              {l && <DataTable rows={l.offers} columns={OFFER_COLS} getRowId={(o) => `${o.sellerId}-${o.landed}`} caption="Sellers on the listing now" dense paged={false} empty={{ title: "No New offers on the listing." }} />}
              {!!w.sellers.length && (
                <div className="space-y-1">
                  <h3 className="section-label">Seller changes</h3>
                  <DataTable rows={w.sellers} columns={HISTORY_COLS} getRowId={(s) => `${s.sellerId}-${s.firstSeen}`} caption="Other sellers seen on the listing" dense paged={false} />
                </div>
              )}
              {withSettings && <WatchSettingsForm asin={asin} w={w} onSaved={setW} />}
            </>
          )}
        </div>
      )}
    </div>
    </SellerNames.Provider>
  );
}
