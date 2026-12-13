"use client";

import { CalendarClockIcon, ClipboardListIcon, PencilIcon, ShoppingCartIcon, TruckIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kpi } from "@/components/ui/kpi";
import { PageHeader } from "@/components/ui/page-header";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { CONFIDENCE_LABEL, NOW_STATUSES, STATUS_LABEL, STATUS_RANK, type Confidence, type RestockStatus } from "@/lib/stock/restock";
import type { RestockPlan, RestockRow, RestockSupplier } from "@/lib/server/restock";
import type { StockSettings } from "@/lib/server/stock";
import { api, gbp } from "@/lib/ui/client";

const TONE: Record<RestockStatus, Tone> = {
  out: "bad", send_now: "bad", reorder_now: "bad", send_soon: "warn", reorder_soon: "warn", overstock: "info", ok: "good", no_sales: "neutral",
};
const CONF_TONE: Record<Confidence, Tone> = { high: "good", medium: "warn", low: "bad" };
const FROM = { item: "this product", supplier: "the supplier", default: "Settings → Stock" } as const;
const crumbs = [{ label: "Stock", href: "/stock/levels" }, { label: "Restock and purchases" }, { label: "Plan" }];
const d1 = (n: number | null | undefined) => (n == null ? "—" : n >= 10 ? String(Math.round(n)) : n.toFixed(1));
const cov = (n: number | null) => (n == null ? "—" : n >= 999 ? "999+" : String(Math.round(n)));
const shortDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/**
 * Stock → Restock and purchases → Plan: per SKU, when to send stock from home to FBA and when to
 * reorder from the supplier, from demand without the days FBA was sold out. Read-only towards Amazon:
 * WS never creates a shipment; "Mark sent to FBA" and "Add to purchase" only write WS's own records.
 */
export default function RestockPlanPage() {
  const router = useRouter();
  const [d, setD] = useState<RestockPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [sending, setSending] = useState<RestockRow | null>(null);
  const [editing, setEditing] = useState<RestockRow | null>(null);
  useEffect(() => { api<RestockPlan>("/api/stock/restock").then((p) => { setD(p); setError(null); }).catch((e: Error) => setError(e.message)); }, [nonce]);
  const reload = () => setNonce((n) => n + 1);

  if (error) return <div className="space-y-4"><PageHeader title="Restock plan" crumbs={crumbs} /><ErrorState title="Couldn't work out the restock plan" message={error} /></div>;
  if (!d) return <div className="space-y-4"><PageHeader title="Restock plan" crumbs={crumbs} /><TableSkeleton rows={6} columns={8} /></div>;

  /** "Add to purchase": a draft in Purchases; an Amazon-only SKU gets its stock item first (WS only). */
  async function addToPurchase(r: RestockRow) {
    const qty = r.plan.reorder?.qty ?? 0;
    let itemId = r.itemId;
    if (!itemId && r.asin) {
      try {
        itemId = (await api<{ item: { id: string } }>("/api/stock/restock", { method: "POST", json: { action: "item", asin: r.asin, name: r.name } })).item.id;
      } catch (e) { toast.error((e as Error).message); return; }
    }
    if (!itemId) return;
    router.push(`/stock/purchases?new=stock&item=${itemId}${qty ? `&qty=${qty}` : ""}${r.supplier ? `&supplier=${r.supplier.id}` : ""}`);
  }

  const S = d.settings;
  const rows = d.rows.filter((r) => r.plan.status !== "no_sales" || r.stock.fbaSellable + r.stock.fbaReserved + r.stock.fbaInbound + r.stock.home + r.stock.tiktokFbt > 0);
  const now = d.rows.filter((r) => NOW_STATUSES.includes(r.plan.status)).length;
  const soon = d.counts.send_soon + d.counts.reorder_soon;
  const cash = d.rows.reduce((s, r) => s + (r.plan.reorder?.cash ?? 0), 0);
  const atRisk = d.rows.reduce((s, r) => s + r.plan.atRisk, 0);
  const storageMonth = d.rows.reduce((s, r) => s + (r.plan.overstock?.storageMonth ?? 0), 0);

  const columns: DataColumn<RestockRow>[] = [
    {
      id: "item", header: "Product", mobile: "title", sortValue: (r) => r.name,
      cell: (r) => (
        <div className="min-w-0 max-w-72">
          {r.asin ? <Link href={`/products/${r.asin}`} className="line-clamp-2 font-medium hover:underline">{r.name}</Link> : <span className="font-medium">{r.name}</span>}
          <div className="num text-xs text-muted-foreground">{r.sku}{r.asin && r.asin !== r.sku ? ` · ${r.asin}` : ""}{r.itemId ? "" : " · no stock item"}</div>
          {r.supplier && <div className="text-xs text-muted-foreground">{r.supplier.name}</div>}
          {r.sharedAsin && <div className="text-xs text-warn-ink">Shares its ASIN: Amazon&apos;s stock and sales are on the first item</div>}
        </div>
      ),
    },
    {
      id: "status", header: "Status", mobile: 1, sortValue: (r) => STATUS_RANK[r.plan.status] * 1e9 - r.plan.atRisk,
      cell: (r) => (
        <div className="max-w-64 space-y-1">
          <StatusChip tone={TONE[r.plan.status]}>{STATUS_LABEL[r.plan.status]}</StatusChip>
          <p className="text-xs text-muted-foreground">{r.plan.why}</p>
        </div>
      ),
    },
    {
      id: "rate", header: "Units a day", numeric: true, sortValue: (r) => r.rate.perDay,
      cell: (r) => (
        <span className="block max-w-48" title={[r.rate.confidenceWhy, ...r.rate.windows.map((w) => `${w.days} days${r.rate.basis === "weighted" ? ` ×${w.weight}` : ""}: ${w.units} units over ${w.counted} days (${w.inStock} in stock${w.out ? `, ${w.out} sold out` : ""}${w.notLaunched ? `, ${w.notLaunched} before launch` : ""}${w.unknown ? `, ${w.unknown} unknown` : ""})`)].join("\n")}>
          {d1(r.rate.perDay)}
          <span className="block text-xs text-muted-foreground">FBA {d1(Math.max(r.rate.fba14, r.rate.fba30))}{r.rate.basis === "90-day" ? " · 90-day rate" : ""}</span>
          <span className="mt-0.5 block"><StatusChip tone={CONF_TONE[r.rate.confidence]}>{CONFIDENCE_LABEL[r.rate.confidence]} confidence</StatusChip></span>
          <span className="num block text-xs text-muted-foreground">in stock {r.rate.windows.map((w) => `${w.inStock}/${w.days}`).join(" · ")}</span>
          {r.rate.excludedDays > 0 && <span className="block text-xs text-warn-ink">{r.rate.excludedDays} sold-out day{r.rate.excludedDays === 1 ? "" : "s"} left out</span>}
          {r.rate.notLaunchedDays > 0 && <span className="block text-xs text-muted-foreground">{r.rate.notLaunchedDays} days before launch left out</span>}
          {r.rate.unknownDays > 0 && <span className="block text-xs text-muted-foreground">{r.rate.unknownDays} days with no ledger data</span>}
          {r.buyBox && <span className="block text-xs text-muted-foreground">Buy Box {Math.round(r.buyBox.share * 100)}% over {r.buyBox.days} in-stock days. Rate assumes similar Buy Box share</span>}
        </span>
      ),
    },
    {
      id: "stock", header: "Stock", numeric: true, mobile: 2, sortValue: (r) => r.plan.total,
      cell: (r) => (
        <span className="text-xs leading-5">
          <span className="block">FBA {r.stock.fbaSellable}{r.stock.fbaReserved ? ` + ${r.stock.fbaReserved} res.` : ""}</span>
          {r.stock.fbaInbound + r.pendingToFba > 0 && <span className="block">inbound {r.stock.fbaInbound + r.pendingToFba}{r.pendingToFba ? ` (${r.pendingToFba} marked sent)` : ""}</span>}
          <span className="block">home {r.stock.home}</span>
          {r.stock.tiktokFbt > 0 && <span className="block">TikTok {r.stock.tiktokFbt}</span>}
          {r.onOrder > 0 && <span className="block text-muted-foreground">on order {r.onOrder}</span>}
        </span>
      ),
    },
    {
      id: "cover", header: "Days of cover", numeric: true, sortValue: (r) => r.plan.totalCoverDays,
      cell: (r) => <span>{cov(r.plan.totalCoverDays)}<span className="block text-xs text-muted-foreground">FBA {cov(r.plan.fbaCoverDays)}</span></span>,
    },
    {
      id: "send", header: "Send to FBA", numeric: true, mobile: 3, sortValue: (r) => r.plan.send?.sendBy ?? "9999",
      cell: (r) => r.plan.send ? (
        <span>
          <span className="font-semibold">{r.plan.send.qty}</span>
          <span className="block text-xs text-muted-foreground">by {shortDate(r.plan.send.sendBy)}{r.plan.send.capped ? " · all home has" : ""}</span>
        </span>
      ) : "—",
    },
    {
      id: "reorder", header: "Reorder", numeric: true, sortValue: (r) => r.plan.reorder?.orderBy ?? "9999",
      cell: (r) => r.plan.reorder ? (
        <span>
          <span className="font-semibold">{r.plan.reorder.qty}</span>
          <span className="block text-xs text-muted-foreground">by {shortDate(r.plan.reorder.orderBy)}</span>
          <span className="block text-xs text-muted-foreground">{r.plan.reorder.cash != null ? gbp(r.plan.reorder.cash) : "no unit cost"}</span>
          {r.plan.reorder.fullQty != null && <span className="block text-xs text-warn-ink" title={r.plan.reorder.cappedWhy ?? undefined}>Full plan: {r.plan.reorder.fullQty} units</span>}
        </span>
      ) : r.plan.overstock ? (
        <span className="text-xs">
          <span className="block">Overstock</span>
          {r.plan.overstock.storageMonth != null && <span className="block text-muted-foreground">≈{gbp(r.plan.overstock.storageMonth)}/month storage</span>}
          {r.asin && <Link className="link block" href={`/products/${r.asin}`}>Clear stock goal →</Link>}
        </span>
      ) : "—",
    },
    {
      id: "risk", header: "£ at risk", numeric: true, sortValue: (r) => r.plan.atRisk,
      cell: (r) => (
        <span title={r.margin ? `${Math.round(r.plan.daysAtRisk)} days out × ${d1(r.rate.perDay)} a day × ${gbp(r.margin.perUnit)} margin a unit (price ${gbp(r.margin.price)} − Amazon fees ${gbp(r.margin.fees)} − landed ${gbp(r.margin.landed)}, before ads, over ${r.margin.units} units sold in 90 days)` : "No sales with a landed cost in the last 90 days: no margin to go on"}>
          {r.plan.atRisk > 0 ? gbp(r.plan.atRisk) : "—"}
          <span className="block text-xs text-muted-foreground">{r.margin ? `margin ${gbp(r.margin.perUnit)}/unit` : "no margin"}</span>
        </span>
      ),
    },
    {
      id: "lead", header: "Lead times", sortValue: (r) => r.lead.supplierDays + r.lead.transitDays,
      cell: (r) => (
        <span className="text-xs leading-5 text-muted-foreground" title={`Supplier ${r.lead.supplierDays} d (${FROM[r.lead.from.supplierDays]}) · to home ${r.lead.transitDays} d (${FROM[r.lead.from.transitDays]}) · home to FBA ${r.lead.fbaTransitDays} d (${FROM[r.lead.from.fbaTransitDays]}) · check-in ${r.lead.checkinDays} d (${FROM[r.lead.from.checkinDays]})`}>
          <span className="num block">{r.lead.supplierDays}+{r.lead.transitDays} d to home</span>
          <span className="num block">{r.lead.fbaTransitDays}+{r.lead.checkinDays} d to FBA</span>
          {(r.casePack || r.moq) && <span className="num block">{r.casePack ? `case ${r.casePack}` : ""}{r.casePack && r.moq ? " · " : ""}{r.moq ? `MOQ ${r.moq}` : ""}</span>}
        </span>
      ),
    },
    {
      id: "action", header: "", className: "text-right", pinEnd: true,
      cell: (r) => (
        <div className="flex flex-col items-end gap-1">
          {r.plan.reorder && <Button size="sm" variant={NOW_STATUSES.includes(r.plan.status) ? "secondary" : "ghost"} onClick={() => addToPurchase(r)}><ShoppingCartIcon /> Add to purchase</Button>}
          {r.plan.reorder && r.supplier?.wholesale && r.asin && <Button size="sm" variant="ghost" asChild><Link href={`/plan?asin=${r.asin}&qty=${r.plan.reorder.qty}&supplier=${r.supplier.id}`}><ClipboardListIcon /> Order planner</Link></Button>}
          {r.itemId && r.stock.home > 0 && <Button size="sm" variant={r.plan.status === "send_now" ? "secondary" : "ghost"} onClick={() => setSending(r)}><TruckIcon /> Mark sent to FBA</Button>}
          {r.itemId && <Button size="sm" variant="ghost" onClick={() => setEditing(r)}><PencilIcon /> Lead times</Button>}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Restock plan"
        crumbs={crumbs}
        subtitle={`${now} to act on now · ${soon} soon · ${d.counts.overstock} overstock · worked out ${new Date(d.generatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`}
        info={<>
          <p><b>Units a day</b>: the last 14 days ×0.5, 30 days ×0.3 and 90 days ×0.2, all channels, leaving out the days FBA had nothing to sell and the days before its first stock at FBA (from Amazon&apos;s inventory ledger{d.ledgerTo ? `, to ${shortDate(d.ledgerTo)}` : ""}; a day with no ledger data counts, as unknown). With under 14 in-stock days in the last 30, the 90-day rate is used. <b>Confidence</b> is low under 21 in-stock days in 90, medium on the 90-day rate or under 7 in-stock days in 14, else high. FBA&apos;s own rate is the faster of its 14 and 30 days. Wholesale rows show your Buy Box share over the in-stock days.</p>
          <p><b>Send to FBA</b> when FBA cover (counting inbound and what you marked sent) is under home → FBA + check-in + {S.restockSafetyDays} safety days, and there&apos;s stock at home: enough for {S.restockTargetDays} days at FBA, in whole cases, up to what&apos;s at home. <b>Reorder</b> when total cover (counting what&apos;s on order) is under the full lead time + {S.restockSafetyDays} days: enough for {S.restockTargetDays} days after it arrives, rounded up to the case pack and MOQ. A first order, one never reordered, or one on a low-confidence rate covers {S.cautiousReorderDays} days instead (<b>Full plan</b> shows the uncapped quantity). <b>Soon</b>: due within 7 days. <b>Overstock</b>: over 180 days of cover.</p>
          <p><b>£ at risk</b>: the days likely without stock if nothing is done × units a day × the contribution margin a unit before ads (sale price − Amazon fees − landed cost, last 90 days): a stock-out loses the organic sales too. Nothing here goes to Amazon: create the shipment in Seller Central, then mark it sent.</p>
        </>}
      />
      {d.noLeadSuppliers.length > 0 && <SupplierLeadBanner suppliers={d.noLeadSuppliers} settings={S} onSaved={reload} />}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="To act on now" value={String(now)} hint="send now, reorder now or out of stock" icon={<CalendarClockIcon />} />
        <Kpi label="Cash for reorders" value={gbp(cash, 0)} hint="landed cost of every reorder suggested" />
        <Kpi label="£ at risk" value={gbp(atRisk, 0)} hint="profit lost to days out of stock" />
        <Kpi label="Overstock storage" value={gbp(storageMonth)} hint={d.storage.note} />
      </div>
      <DataTable
        rows={rows}
        columns={columns}
        getRowId={(r) => r.key}
        storageKey="stock.plan"
        caption="Restock plan"
        initialSort={{ id: "status" }}
        empty={{ icon: <CalendarClockIcon />, title: "Nothing to plan", description: "No product has stock or sales yet. Import stock items, or wait for Amazon's orders to sync.", action: <Button asChild variant="secondary"><Link href="/stock/import">Import</Link></Button> }}
      />
      <p className="text-xs text-muted-foreground">
        Safety stock {S.restockSafetyDays} days, target cover {S.restockTargetDays} days, default lead times in <Link className="link" href="/settings?tab=stock">Settings → Stock</Link>.
        {d.rows.length > rows.length && ` ${d.rows.length - rows.length} product${d.rows.length - rows.length === 1 ? "" : "s"} with no stock and no sales not shown.`}
      </p>
      {sending && <SentDialog row={sending} onClose={() => setSending(null)} onDone={() => { setSending(null); reload(); }} />}
      {editing && <LeadDialog row={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); reload(); }} />}
    </div>
  );
}

/** Mark sent to FBA: a home → FBA stock movement in WS. Amazon isn't told. */
function SentDialog({ row, onClose, onDone }: { row: RestockRow; onClose: () => void; onDone: () => void }) {
  const [qty, setQty] = useState(String(Math.min(row.plan.send?.qty ?? row.stock.home, row.stock.home)));
  const [busy, setBusy] = useState(false);
  const n = Number(qty);
  const problem = !Number.isInteger(n) || n < 1 ? "A whole number, at least 1" : n > row.stock.home ? `Only ${row.stock.home} at home` : null;
  async function save() {
    setBusy(true);
    try {
      await api("/api/stock/restock", { method: "POST", json: { action: "sent", itemId: row.itemId, quantity: n } });
      toast.success(`${n} unit${n === 1 ? "" : "s"} moved from home to FBA (inbound) in Stock`);
      onDone();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!problem) save(); }}>
          <DialogHeader>
            <DialogTitle>Mark sent to FBA: {row.name.slice(0, 60)}</DialogTitle>
            <DialogDescription>Records a stock movement in WS, home → FBA, counted as inbound until Amazon&apos;s inventory shows it. Nothing is sent to Amazon: create the shipment in Seller Central.</DialogDescription>
          </DialogHeader>
          <label className="grid gap-1.5">
            <span className="field-label">Units sent</span>
            <Input className="num max-w-40" type="number" min={1} max={row.stock.home} value={qty} autoFocus aria-invalid={!!problem} onChange={(e) => setQty(e.target.value)} />
            <span className={problem ? "text-xs text-danger" : "text-xs text-muted-foreground"}>{problem ?? `${row.stock.home} at home${row.plan.send ? ` · the plan suggests ${row.plan.send.qty}` : ""}`}</span>
          </label>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!!problem} loading={busy}>Mark sent</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const LEAD_FIELDS = [
  ["lead_time_days", "Supplier lead time (days)", "supplierDays"],
  ["transit_days", "Supplier to home (days)", "transitDays"],
  ["fba_transit_days", "Home to FBA (days)", "fbaTransitDays"],
  ["fba_checkin_days", "FBA check-in (days)", "checkinDays"],
] as const;

/** A product's lead times, case pack and MOQ, or (scope "supplier") its supplier's defaults. Blank: the supplier's, then Settings. */
function LeadDialog({ row, onClose, onDone }: { row: RestockRow; onClose: () => void; onDone: () => void }) {
  const [scope, setScope] = useState<"item" | "supplier">("item");
  const initial = (scope: "item" | "supplier"): Record<string, string> => ({
    ...Object.fromEntries(LEAD_FIELDS.map(([f, , k]) => [f, row.lead.from[k] === scope ? String(row.lead[k]) : ""])),
    case_pack: scope === "item" ? (row.packFrom.casePack === "item" ? String(row.casePack) : "") : row.supplier?.casePack != null ? String(row.supplier.casePack) : "",
    moq: scope === "item" ? (row.packFrom.moq === "item" ? String(row.moq) : "") : row.supplier?.moq != null ? String(row.supplier.moq) : "",
  });
  const [v, setV] = useState<Record<string, string>>(() => initial("item"));
  const [busy, setBusy] = useState(false);
  const pick = (s: "item" | "supplier") => { setScope(s); setV(initial(s)); };
  async function save() {
    setBusy(true);
    try {
      const fields = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim() === "" ? null : Number(x)]));
      await api("/api/stock/restock", { method: "POST", json: scope === "item" ? { action: "lead", itemId: row.itemId, fields } : { action: "supplier", supplierId: row.supplier!.id, fields } });
      toast.success(scope === "item" ? "Lead times saved" : `${row.supplier!.name}'s defaults saved`);
      onDone();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  const input = (k: string, label: string, placeholder: string) => (
    <label key={k} className="grid gap-1.5">
      <span className="field-label">{label}</span>
      <Input className="num" type="number" min={0} value={v[k] ?? ""} placeholder={placeholder} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </label>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <DialogHeader>
            <DialogTitle>{scope === "item" ? `Lead times: ${row.name.slice(0, 50)}` : `Supplier defaults: ${row.supplier?.name}`}</DialogTitle>
            <DialogDescription>
              {scope === "item" ? "Blank uses the supplier's, then Settings → Stock." : "For every product from this supplier with no lead time of its own. Blank uses Settings → Stock."}
            </DialogDescription>
          </DialogHeader>
          {row.supplier && (
            <div className="flex gap-2">
              <Button type="button" size="sm" variant={scope === "item" ? "secondary" : "ghost"} onClick={() => pick("item")}>This product</Button>
              <Button type="button" size="sm" variant={scope === "supplier" ? "secondary" : "ghost"} onClick={() => pick("supplier")}>{row.supplier.name}</Button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {LEAD_FIELDS.map(([f, label, k]) => input(f, label, `${row.lead[k]} (${FROM[row.lead.from[k]]})`))}
            {input("case_pack", "Case pack (units)", row.casePack ? String(row.casePack) : "none")}
            {input("moq", "MOQ (units)", row.moq ? String(row.moq) : "none")}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={busy}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Suppliers in use with no lead time saved: each editable here (supplier lead time, supplier → home transit). */
function SupplierLeadBanner({ suppliers, settings, onSaved }: { suppliers: RestockSupplier[]; settings: StockSettings; onSaved: () => void }) {
  const [v, setV] = useState<Record<string, { lead: string; transit: string }>>(() => Object.fromEntries(suppliers.map((s) => [s.id, { lead: "", transit: s.transitDays != null ? String(s.transitDays) : "" }])));
  const [busy, setBusy] = useState<string | null>(null);
  async function save(s: RestockSupplier) {
    const x = v[s.id];
    setBusy(s.id);
    try {
      await api("/api/stock/restock", { method: "POST", json: { action: "supplier", supplierId: s.id, fields: { lead_time_days: x.lead.trim() === "" ? null : Number(x.lead), transit_days: x.transit.trim() === "" ? null : Number(x.transit) } } });
      toast.success(`${s.name}: lead time saved`);
      onSaved();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }
  return (
    <section className="panel space-y-3 border-warn/40 p-4" aria-label="Suppliers with no lead time">
      <div>
        <p className="font-medium">{suppliers.length} supplier{suppliers.length === 1 ? " has" : "s have"} no lead time saved</p>
        <p className="text-meta text-muted-foreground">Their products use the default: {settings.wholesaleLeadDays} days for wholesale, 14 for private label (Settings → Stock). Save each supplier&apos;s own times for better dates.</p>
      </div>
      <ul className="space-y-2">
        {suppliers.map((s) => (
          <li key={s.id}>
            <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); save(s); }}>
              <span className="min-w-40 text-sm font-medium">{s.name}<span className="block text-xs font-normal text-muted-foreground">{s.wholesale ? "wholesale" : "private label"}</span></span>
              <label className="grid gap-1"><span className="field-label">Lead time (days)</span><Input className="num w-28" type="number" min={0} max={365} value={v[s.id].lead} placeholder={String(s.wholesale ? settings.wholesaleLeadDays : 14)} onChange={(e) => setV({ ...v, [s.id]: { ...v[s.id], lead: e.target.value } })} /></label>
              <label className="grid gap-1"><span className="field-label">Supplier to home (days)</span><Input className="num w-28" type="number" min={0} max={365} value={v[s.id].transit} placeholder={String(settings.supplierTransitDays)} onChange={(e) => setV({ ...v, [s.id]: { ...v[s.id], transit: e.target.value } })} /></label>
              <Button type="submit" size="sm" variant="secondary" disabled={v[s.id].lead.trim() === ""} loading={busy === s.id}>Save</Button>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}
