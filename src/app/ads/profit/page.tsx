"use client";

import { BanknoteIcon, CalendarIcon, DownloadIcon, PoundSterlingIcon, RefreshCwIcon, WalletIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { LinkTabs } from "@/components/ui/link-tabs";
import { Reimbursements } from "@/components/money/Reimbursements";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { SectionTitle } from "@/components/ui/info-tip";
import { AdTypeFilter, type AdTypeFilterValue } from "@/components/ads/AdTypeBits";
import { AD_TYPE_LABEL, AD_TYPES, type AdType, type ShareBasis, type TypeSplit } from "@/lib/ads/adType";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import type { AccountRow, OrderRow, PeriodRow, SettlementRow, WeekRow } from "@/lib/profit/calc";
import { api } from "@/lib/ui/client";
import { DateRangePicker, defaultRange } from "@/components/ui/date-range-picker";
import { rangeLabel, rangeQuery, type DateRange } from "@/lib/dateRange";

interface Totals { net: number; productProfit: number; accountCosts: number; sales: number; payouts: number; landedMissingUnits: number }
interface PickedRow { asin: string; title: string | null; units: number; sales: number; fees: number; refunds: number; adSpend: number; landed: number; profit: number; missingCostUnits: number }
interface Vat { vatRegistered: boolean; vatFrom: string; feesIncludeVat: boolean }
interface Data {
  tiles: { thisMonth: Totals; lastMonth: Totals; last30: Totals };
  picked: { range: DateRange; totals: Totals; products: PickedRow[] };
  weeks: WeekRow[]; orders: OrderRow[]; lossDays: { asin: string; date: string; adSpend: number }[]; account: AccountRow[];
  weekly: PeriodRow[]; monthly: PeriodRow[]; settlements: SettlementRow[];
  missingLanded: { sku: string | null; asin: string | null; units: number }[];
  range: { from: string | null; to: string | null };
  titles: Record<string, string | null>; vat: Vat; currencies: string[]; unparsed: string[];
  adTypes?: Record<string, { byType: Record<AdType, TypeSplit>; shared: { name: string; share: number; basis: ShareBasis }[] }>;
  sync: { configured: boolean; cursor: string | null; pass: string | null; backfill_from: string | null; backfilled_at: string | null; last_pass_finished_at: string | null; last_error: string | null; needs_reconnect: boolean; reconnect_reason: string | null };
}

const gbp = (v: number | null | undefined) => (v == null ? "—" : `${v < 0 ? "−" : ""}£${Math.abs(v).toFixed(2)}`);
const pct = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
const day = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const KIND: Record<string, string> = {
  subscription: "Subscription", storage: "FBA storage", long_term_storage: "Long-term storage", inbound: "Inbound / placement", removal: "Removal", disposal: "Disposal",
  reimbursement: "Reimbursement", adjustment: "Adjustment", ads: "Ad charge (counted from the Ads API)", coupon_deal: "Coupon / deal fee", fulfilment: "Fulfilment",
  reserve: "Reserve (balance held back)", balance: "Card top-up / transfer (not a cost)", other: "Other", unparsed: "Not counted", ads_unmapped: "Ad spend, unmapped campaigns",
};
/**
 * Per product, the last 30 days' ad spend, sales and ACoS by SP, SB and SD (all of it is in the profit above; the
 * filter only narrows this table). SB campaigns showing several products say how their spend was split.
 */
function AdTypesSection({ adTypes, titles }: { adTypes?: Data["adTypes"]; titles: Data["titles"] }) {
  const [type, setType] = useState<AdTypeFilterValue>("all");
  const products = Object.entries(adTypes ?? {}).sort((a, b) => AD_TYPES.reduce((x, t) => x + b[1].byType[t].cost, 0) - AD_TYPES.reduce((x, t) => x + a[1].byType[t].cost, 0));
  if (!products.length) return null;
  const counts = Object.fromEntries(AD_TYPES.map((t) => [t, products.filter(([, v]) => v.byType[t].cost > 0).length])) as Record<AdType, number>;
  const types = type === "all" ? AD_TYPES.filter((t) => t === "SP" || counts[t] > 0) : [type];
  return (
    <section className="space-y-3">
      <SectionTitle title="Ad spend by type, last 30 days">Every ad type&apos;s spend is in the profit above. A Sponsored Brands campaign showing several products has its spend split by each product&apos;s share of the campaign&apos;s attributed sales (Amazon&apos;s purchased-product report), or equally while it has none; each split is named under the product.</SectionTitle>
      <AdTypeFilter value={type} onChange={setType} counts={counts} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Ad spend, sales and ACoS by ad type per product, last 30 days</caption>
          <thead><tr className="text-meta text-muted-foreground"><th className="py-1 text-left font-medium">Product</th>{types.map((t) => <th key={t} className="py-1 text-right font-medium" title={AD_TYPE_LABEL[t]}>{t} spend · sales · ACoS</th>)}</tr></thead>
          <tbody>{products.filter(([, v]) => types.some((t) => v.byType[t].cost > 0 || v.byType[t].sales > 0)).map(([asin, v]) => (
            <tr key={asin} className="border-t border-border/60 align-top">
              <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                <span className="num">{asin}</span>{titles[asin] ? <span className="text-muted-foreground"> · {titles[asin]!.slice(0, 50)}</span> : null}
                {v.shared.map((x) => <div key={x.name} className="text-meta text-muted-foreground">{x.name}: {pct(x.share)}, {x.basis === "sales" ? "by attributed sales" : "split equally (no sales yet)"}</div>)}
              </th>
              {types.map((t) => <td key={t} className="num py-1.5 text-right">{gbp(v.byType[t].cost)} · {gbp(v.byType[t].sales)} · {pct(v.byType[t].acos)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

const Money = ({ v }: { v: number | null }) => <span className={v != null && v < 0 ? "text-danger" : undefined}>{gbp(v)}</span>;

function Tile({ icon: Icon, label, value, hint, bad }: { icon: LucideIcon; label: string; value: string; hint?: string; bad?: boolean }) {
  return (
    <div className="panel flex min-w-0 flex-col gap-1 p-3">
      <Icon aria-hidden className="size-4 text-primary-ink" />
      <span className="text-meta text-muted-foreground">{label}</span>
      <span className={`num text-xl font-semibold ${bad ? "text-danger" : ""}`}>{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

const TABS = [{ href: "/ads/profit", label: "Profit" }, { href: "/ads/profit?tab=reimbursements", label: "Reimbursements" }];
const ProfitTabs = ({ active }: { active: string }) => <LinkTabs items={TABS} active={active} label="Profit" />;

/** Money → Profit, with its Reimbursements tab (?tab=reimbursements). */
export default function ProfitPage() {
  return <Suspense fallback={<TableSkeleton rows={8} columns={8} />}><ProfitTabsPage /></Suspense>;
}

function ProfitTabsPage() {
  const tab = useSearchParams().get("tab");
  if (tab === "reimbursements") return (
    <div className="space-y-6">
      <PageHeader
        title="Reimbursements"
        crumbs={[{ label: "Money" }, { label: "Profit", href: "/ads/profit" }, { label: "Reimbursements" }]}
        subtitle="Possible FBA reimbursement claims from Amazon's own reports: lost or damaged stock, refunds not returned, damaged returns, inbound shortfalls and fee changes."
        info={<>
          <p>Read-only: WS reads the inventory ledger, reimbursements and customer returns reports (and inbound shipments when the app may), and never files a case. You copy the case text, file it in Seller Central, and mark it Filed.</p>
          <p>Each check nets what was found later, returned or already reimbursed. The £ estimate is units × your average sale price for the SKU; the unit cost comes from Stock.</p>
        </>}
      />
      <ProfitTabs active="/ads/profit?tab=reimbursements" />
      <Reimbursements />
    </div>
  );
  return <ProfitMain />;
}

/** Ads → Profit: profit per order, per product per week and for the account, from Amazon's financial events. */
function ProfitMain() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pick, setPick] = useState<WeekRow | null>(null);
  const [vat, setVat] = useState<Vat | null>(null);
  const [range, setRange] = useState<DateRange>(defaultRange);
  const [loadingRange, setLoadingRange] = useState(false);
  const load = useCallback(() => {
    return api<Data>(`/api/profit?${rangeQuery(range)}`).then((d) => { setData(d); setVat(d.vat); }).catch((e: Error) => setError(e.message)).finally(() => setLoadingRange(false));
  }, [range]);
  useEffect(() => { load(); }, [load]);

  const title = useCallback((asin: string | null, fallback: string) => (asin ? `${asin}${data?.titles[asin] ? ` · ${data.titles[asin]}` : ""}` : fallback), [data]);
  const drill = useMemo(() => {
    if (!pick || !data) return [];
    const end = new Date(`${pick.week}T12:00:00Z`); end.setUTCDate(end.getUTCDate() + 6);
    const last = end.toISOString().slice(0, 10);
    return data.orders.filter((o) => (o.asin ?? o.sku ?? "unknown") === pick.product && o.channel === pick.channel && o.date >= pick.week && o.date <= last);
  }, [pick, data]);

  if (error) return <ErrorState title="Couldn't load profit" message={error} />;
  if (!data || !vat) return <div className="space-y-6"><PageHeader title="Profit" crumbs={[{ label: "Money" }, { label: "Profit" }]} /><TableSkeleton rows={8} columns={8} /></div>;

  const refresh = async () => {
    setBusy("refresh");
    try {
      const r = await api<{ state: string; error?: string }>("/api/profit/refresh", { method: "POST" });
      if (r.error) toast.error(r.error); else toast.success(r.state === "finished" ? "Up to date" : r.state === "running" ? "Reading Amazon's financial events: it carries on in the background" : `Refresh: ${r.state}`);
      await load();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const saveVat = async () => {
    setBusy("vat");
    try { setVat(await api<Vat>("/api/profit/settings", { method: "PUT", json: vat })); toast.success("VAT setting saved"); await load(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const vatDirty = JSON.stringify(vat) !== JSON.stringify(data.vat);
  const s = data.sync, t = data.tiles;
  const missingHint = (x: Totals) => (x.landedMissingUnits ? `Leaves out the landed cost of ${x.landedMissingUnits} unit${x.landedMissingUnits === 1 ? "" : "s"}` : `Sales ${gbp(x.sales)}`);

  const weekCols: DataColumn<WeekRow>[] = [
    { id: "week", header: "Week of", sortValue: (r) => r.week, cell: (r) => <span className="num whitespace-nowrap">{day(r.week)}</span> },
    { id: "product", header: "Product", mobile: "title", className: "max-w-[16rem]", sortValue: (r) => r.product, cell: (r) => <span className="block truncate" title={title(r.asin, r.product)}>{title(r.asin, r.product)}</span> },
    { id: "units", header: "Units", numeric: true, sortValue: (r) => r.units, cell: (r) => r.units },
    { id: "sales", header: "Sales", numeric: true, mobile: 2, sortValue: (r) => r.sales, cell: (r) => gbp(r.sales) },
    { id: "fees", header: "Amazon fees", numeric: true, sortValue: (r) => r.fees, cell: (r) => gbp(r.fees + r.promotions) },
    { id: "refunds", header: "Refunds", numeric: true, sortValue: (r) => r.refunds - r.reimbursements, cell: (r) => <span title={r.reimbursements ? `Refunds ${gbp(r.refunds)}, reimbursed ${gbp(r.reimbursements)}` : undefined}>{gbp(r.refunds - r.reimbursements)}</span> },
    { id: "ad", header: "Ad spend", numeric: true, sortValue: (r) => r.adSpend, cell: (r) => gbp(r.adSpend) },
    { id: "landed", header: "Landed cost", numeric: true, sortValue: (r) => r.landed, cell: (r) => (r.landedMissingUnits ? <span className="text-warn-ink">missing ({r.landedMissingUnits})</span> : gbp(r.landed)) },
    { id: "profit", header: "Profit", numeric: true, mobile: 1, sortValue: (r) => r.profit, cell: (r) => (r.landedMissingUnits ? <span className="text-warn-ink" title={`${gbp(r.profit)} before the missing landed cost`}>Landed cost missing</span> : <b><Money v={r.profit} /></b>) },
    { id: "margin", header: "Margin", numeric: true, mobile: 3, sortValue: (r) => r.margin, cell: (r) => (r.landedMissingUnits ? "—" : <span className={r.margin != null && r.margin < 0 ? "text-danger" : undefined}>{pct(r.margin)}</span>) },
    { id: "ppu", header: "Profit / unit", numeric: true, sortValue: (r) => r.profitPerUnit, cell: (r) => (r.landedMissingUnits ? "—" : <Money v={r.profitPerUnit} />) },
    { id: "tacos", header: "TACoS", numeric: true, sortValue: (r) => r.tacos, cell: (r) => pct(r.tacos) },
    { id: "be", header: "Break-even ACoS", numeric: true, sortValue: (r) => r.breakEvenAcos, cell: (r) => (r.landedMissingUnits ? "—" : pct(r.breakEvenAcos)) },
  ];
  const pickedCols: DataColumn<PickedRow>[] = [
    { id: "product", header: "Product", mobile: "title", className: "max-w-[18rem]", sortValue: (r) => r.title ?? r.asin, cell: (r) => <Link className="link block truncate" href={`/products/${r.asin}`} title={title(r.asin, r.asin)}>{title(r.asin, r.asin)}</Link> },
    { id: "units", header: "Units", numeric: true, sortValue: (r) => r.units, cell: (r) => r.units },
    { id: "sales", header: "Sales", numeric: true, mobile: 2, sortValue: (r) => r.sales, cell: (r) => gbp(r.sales) },
    { id: "fees", header: "Amazon fees", numeric: true, sortValue: (r) => r.fees, cell: (r) => gbp(r.fees) },
    { id: "refunds", header: "Refunds", numeric: true, sortValue: (r) => r.refunds, cell: (r) => gbp(r.refunds) },
    { id: "ad", header: "Ad spend", numeric: true, sortValue: (r) => r.adSpend, cell: (r) => gbp(r.adSpend) },
    { id: "landed", header: "Landed cost", numeric: true, sortValue: (r) => r.landed, cell: (r) => (r.missingCostUnits ? <span className="text-warn-ink">missing ({r.missingCostUnits})</span> : gbp(r.landed)) },
    { id: "profit", header: "Profit", numeric: true, mobile: 1, sortValue: (r) => r.profit, cell: (r) => <b title={r.missingCostUnits ? `Leaves out the landed cost of ${r.missingCostUnits} unit${r.missingCostUnits === 1 ? "" : "s"}` : undefined}><Money v={r.profit} />{r.missingCostUnits ? "*" : ""}</b> },
  ];
  const orderCols: DataColumn<OrderRow>[] = [
    { id: "date", header: "Date", sortValue: (r) => r.date, cell: (r) => <span className="num whitespace-nowrap">{day(r.date)}</span> },
    { id: "order", header: "Order", mobile: "title", sortValue: (r) => r.orderId, cell: (r) => <span className="num">{r.orderId}{r.kind === "refund" && <StatusChip tone="warn" className="ml-1">Refund</StatusChip>}</span> },
    { id: "units", header: "Units", numeric: true, cell: (r) => r.units },
    { id: "sale", header: "Sale", numeric: true, mobile: 2, cell: (r) => gbp(r.sales + r.promotions) },
    { id: "fees", header: "Fees", numeric: true, cell: (r) => gbp(r.fees) },
    { id: "ad", header: "Ad cost", numeric: true, cell: (r) => gbp(r.adCost) },
    { id: "landed", header: "Landed cost", numeric: true, cell: (r) => (r.landed == null ? <span className="text-warn-ink">missing</span> : gbp(r.landed)) },
    { id: "profit", header: "Profit", numeric: true, mobile: 1, cell: (r) => (r.profit == null ? <span className="text-warn-ink">Landed cost missing</span> : <b><Money v={r.profit} /></b>) },
  ];
  const periodCols: DataColumn<PeriodRow>[] = [
    { id: "p", header: "Month", mobile: "title", sortValue: (r) => r.period, cell: (r) => monthName(r.period) },
    { id: "pp", header: "Product profit", numeric: true, cell: (r) => <Money v={r.productProfit} /> },
    { id: "ac", header: "Account costs", numeric: true, cell: (r) => gbp(r.accountCosts) },
    { id: "net", header: "Net profit", numeric: true, mobile: 1, cell: (r) => <b><Money v={r.net} /></b> },
    { id: "proc", header: "Proceeds", numeric: true, cell: (r) => gbp(r.proceeds) },
    { id: "ads", header: "Ad charges deducted", numeric: true, cell: (r) => gbp(r.adCharges) },
    { id: "tr", header: "Card top-ups / transfers", numeric: true, cell: (r) => gbp(r.transfers) },
    { id: "pay", header: "Payouts", numeric: true, mobile: 2, cell: (r) => gbp(r.payouts) },
    { id: "bal", header: "Unpaid balance change", numeric: true, cell: (r) => gbp(r.balanceChange) },
    { id: "unx", header: "Unexplained", numeric: true, mobile: 3, cell: (r) => (r.unexplained != null && Math.abs(r.unexplained) >= 0.01 ? <span className="text-warn-ink">{gbp(r.unexplained)}</span> : gbp(r.unexplained)) },
  ];
  const settlementCols: DataColumn<SettlementRow>[] = [
    { id: "p", header: "Settlement", mobile: "title", sortValue: (r) => r.start ?? "", cell: (r) => <span className="num whitespace-nowrap">{day(r.start)} – {r.end ? day(r.end) : "open"}</span> },
    { id: "beg", header: "Brought forward", numeric: true, cell: (r) => gbp(r.beginning) },
    { id: "ev", header: "Events", numeric: true, cell: (r) => gbp(r.events) },
    { id: "exp", header: "Expected", numeric: true, cell: (r) => gbp(r.expected) },
    { id: "amz", header: "Amazon's total", numeric: true, mobile: 1, cell: (r) => <>{gbp(r.amazonTotal)}{r.amazonTotal != null && !r.paid && r.end && <StatusChip tone="warn" className="ml-1">Not paid out</StatusChip>}</> },
    { id: "diff", header: "Difference", numeric: true, mobile: 2, cell: (r) => (r.difference != null && Math.abs(r.difference) >= 0.01 ? <span className="text-warn-ink">{gbp(r.difference)}</span> : gbp(r.difference)) },
  ];
  const amazonWeeks = data.weeks.filter((w) => w.channel === "amazon");
  const otherWeeks = data.weeks.filter((w) => w.channel === "other");
  const months = [...new Set(data.account.map((a) => a.month))];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Profit"
        crumbs={[{ label: "Money" }, { label: "Profit" }]}
        subtitle="Profit per order, per product per week and for the account, from Amazon's own financial events."
        info={<>
          <p>Read-only from Amazon (SP-API Finances). Sales, promotions and Amazon&apos;s fees come per order line; ad spend per product per day from the Ads data, shared over that day&apos;s orders; landed cost from the product&apos;s settings (its product page → Price, costs and target).</p>
          <p>Refunds count in the week they post, against the product. A returned unit is assumed unsellable, so its landed cost isn&apos;t given back. Account costs (subscription, storage, inbound, removal…) come off the products&apos; profit for net profit. Ad charges Amazon takes from the balance are listed but not counted again.</p>
        </>}
        actions={<>
          <Button variant="secondary" onClick={refresh} loading={busy === "refresh"} disabled={!s.configured}><RefreshCwIcon /> Refresh now</Button>
          <Button variant="ghost" asChild><a href="/api/profit/export?table=orders" download><DownloadIcon /> Orders CSV</a></Button>
          <Button variant="ghost" asChild><a href="/api/profit/export?table=weekly" download><DownloadIcon /> Weekly CSV</a></Button>
        </>}
      />
      <ProfitTabs active="/ads/profit" />

      <div role="status" className="space-y-1 text-sm text-muted-foreground">
        {!s.configured && <p className="text-danger">SP-API isn&apos;t set up on the server (SPAPI_*): nothing can be read.</p>}
        {s.needs_reconnect && <p className="text-danger">Amazon rejected the SP-API token: {s.reconnect_reason}. Fix it, then press Refresh now.</p>}
        {s.cursor && <p>Reading Amazon&apos;s financial events ({s.pass === "backfill" ? "the last 180 days" : "the last 14 days"}): up to {day(s.cursor)}. It carries on in the background.</p>}
        <p>Covers {data.range.from ? `${day(data.range.from)} to ${day(data.range.to)}` : "nothing yet"}{s.last_pass_finished_at ? ` · last read ${when(s.last_pass_finished_at)}` : ""}. The last 14 days are read again every morning (fees and refunds post late).</p>
        {s.last_error && !s.needs_reconnect && <p className="text-danger">Last error: {s.last_error}</p>}
      </div>

      <section aria-label="Totals" className="grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3">
        <Tile icon={PoundSterlingIcon} label="Net profit this month" value={gbp(t.thisMonth.net)} hint={missingHint(t.thisMonth)} bad={t.thisMonth.net < 0} />
        <Tile icon={CalendarIcon} label="Net profit last month" value={gbp(t.lastMonth.net)} hint={missingHint(t.lastMonth)} bad={t.lastMonth.net < 0} />
        <Tile icon={BanknoteIcon} label={`Net profit · ${rangeLabel(data.picked.range)}`} value={gbp(data.picked.totals.net)} hint={missingHint(data.picked.totals)} bad={data.picked.totals.net < 0} />
        <Tile icon={WalletIcon} label="Payouts this month" value={gbp(t.thisMonth.payouts)} hint="Paid to your bank by Amazon" />
      </section>

      {data.missingLanded.length > 0 && (
        <p role="alert" className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">
          Landed cost missing for {data.missingLanded.map((m) => `${m.asin ?? m.sku ?? "unknown"} (${m.units} unit${m.units === 1 ? "" : "s"})`).join(", ")}: their profit leaves the cost out and shows &ldquo;Landed cost missing&rdquo;. Set it on the product&apos;s page, from <Link className="link" href="/products">All products</Link> (Price, costs and target).
        </p>
      )}
      {data.unparsed.length > 0 && <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">Amazon events not counted (not recognised yet): {data.unparsed.join("; ")}.</p>}
      {data.currencies.some((c) => c !== "GBP") && <p className="text-sm text-warn-ink">Some amounts aren&apos;t in GBP ({data.currencies.join(", ")}): they&apos;re added as if they were.</p>}

      <section className="space-y-3">
        <SectionTitle title={`Per product · ${rangeLabel(data.picked.range)}`}>Amazon.co.uk orders over the range picked, after fees, refunds, ad spend and landed cost: the same figures as All products and the product page&apos;s Profit tab for the same range. The range also sets the third tile above.</SectionTitle>
        <DateRangePicker value={range} onChange={(r) => { setLoadingRange(true); setRange(r); }} label="Profit over" />
        <div aria-busy={loadingRange} className={loadingRange ? "opacity-60" : undefined}>
          <DataTable rows={data.picked.products} columns={pickedCols} getRowId={(r) => r.asin} caption={`Profit per product, ${rangeLabel(data.picked.range)}`}
            empty={{ title: "No Amazon.co.uk orders in this range" }} />
        </div>
      </section>

      <section className="space-y-3">
        <SectionTitle title="Per product per week">Amazon.co.uk orders. Click a row for its orders. Amazon fees include promotions; refunds are net of reimbursements. Break-even ACoS = profit before ads ÷ sales.</SectionTitle>
        <DataTable rows={amazonWeeks} columns={weekCols} getRowId={(r) => `${r.product}|${r.channel}|${r.week}`} storageKey="profit.weeks" caption="Profit per product per week" onRowClick={setPick}
          rowClassName={(r) => (pick && r.product === pick.product && r.week === pick.week && r.channel === pick.channel ? "bg-subtle" : undefined)}
          empty={{ icon: <PoundSterlingIcon />, title: "No orders read yet", description: s.configured ? "The first read of Amazon's financial events runs in the background." : "Set up SP-API first." }} />
        {pick && (
          <div className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">{title(pick.asin, pick.product)}, week of {day(pick.week)}</h3>
              <Button size="sm" variant="ghost" onClick={() => setPick(null)}>Close</Button>
            </div>
            <DataTable rows={drill} columns={orderCols} getRowId={(r) => `${r.orderId}|${r.kind}|${r.date}|${r.sku}`} caption="Orders" dense paged={false}
              empty={{ title: "No orders this week", description: "Only ad spend, refunds or reimbursements." }} />
          </div>
        )}
        {data.lossDays.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer">Days with ad spend and no orders ({data.lossDays.length}, {gbp(-data.lossDays.reduce((a, l) => a + l.adSpend, 0))})</summary>
            <ul className="mt-2 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">{data.lossDays.slice(0, 120).map((l) => <li key={`${l.asin}|${l.date}`}><span className="num">{day(l.date)}</span> · {l.asin}: <span className="text-danger">{gbp(-l.adSpend)}</span></li>)}</ul>
          </details>
        )}
      </section>

      <AdTypesSection adTypes={data.adTypes} titles={data.titles} />

      {otherWeeks.length > 0 && (
        <section className="space-y-3">
          <SectionTitle title="Other channels">Orders Amazon fulfilled for another channel (multi-channel fulfilment, e.g. TikTok), told apart by Amazon&apos;s marketplace name. No ad spend is shared to them.</SectionTitle>
          <DataTable rows={otherWeeks} columns={weekCols.filter((c) => !["ad", "tacos", "be"].includes(c.id))} getRowId={(r) => `${r.product}|${r.channel}|${r.week}`} caption="Other channels per week" onRowClick={setPick} />
        </section>
      )}

      <section className="space-y-3">
        <SectionTitle title="Account per month">Net profit = product profit − account costs. The rest checks the money: proceeds (orders, fees, account costs, reimbursements) + ad charges Amazon took from your balance + card top-ups or transfers − payouts to your bank − the change in what Amazon still holds = unexplained. Unexplained is blank where no settlement covers the month&apos;s start or end.</SectionTitle>
        <DataTable rows={data.monthly} columns={periodCols} getRowId={(r) => r.period} caption="Account per month" dense paged={false} empty={{ title: "Nothing yet" }} />
        <details className="text-sm">
          <summary className="cursor-pointer">Per week</summary>
          <div className="mt-2"><DataTable rows={data.weekly} columns={[{ ...periodCols[0], header: "Week of", cell: (r) => day(r.period) }, ...periodCols.slice(1)]} getRowId={(r) => r.period} caption="Account per week" dense paged={false} /></div>
        </details>
      </section>

      {!!data.settlements?.length && (
        <section className="space-y-3">
          <SectionTitle title="Settlements">Each settlement checked: the balance brought forward + the events in its period should equal Amazon&apos;s total. A negative total isn&apos;t paid out: it&apos;s carried into the next settlement or charged to your card.</SectionTitle>
          <DataTable rows={data.settlements} columns={settlementCols} getRowId={(r) => r.groupId} caption="Settlements" dense paged={false} />
        </section>
      )}

      <section className="space-y-3">
        <SectionTitle title="Account costs">Costs not tied to an order, per month. VAT as set below.</SectionTitle>
        {!months.length ? <p className="text-sm text-muted-foreground">None yet.</p> : months.map((m) => {
          const rows = data.account.filter((a) => a.month === m);
          const total = rows.filter((a) => a.counted).reduce((a, r) => a + r.amount, 0);
          return (
            <details key={m} className="text-sm" open={m === months[0]}>
              <summary className="cursor-pointer">{monthName(m)}: <Money v={Math.round(total * 100) / 100} /></summary>
              <table className="mt-2 w-full max-w-3xl text-sm">
                <caption className="sr-only">Account costs, {monthName(m)}</caption>
                <thead><tr className="text-left text-xs text-muted-foreground"><th scope="col" className="py-1 pr-3 font-medium">Date</th><th scope="col" className="py-1 pr-3 font-medium">Kind</th><th scope="col" className="py-1 pr-3 font-medium">Amazon&apos;s description</th><th scope="col" className="py-1 text-right font-medium">Amount</th></tr></thead>
                <tbody>{rows.map((a, i) => (
                  <tr key={i} className={`border-t ${a.counted ? "" : "text-muted-foreground"}`}>
                    <td className="num py-1 pr-3 whitespace-nowrap">{day(a.date)}</td><td className="py-1 pr-3">{KIND[a.kind] ?? a.kind}</td><td className="py-1 pr-3">{a.description}</td>
                    <td className="num py-1 text-right">{a.counted ? <Money v={a.amount} /> : <span title="Not counted in profit">({gbp(a.amount)})</span>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </details>
          );
        })}
      </section>

      <section className="space-y-3 border-t pt-4">
        <SectionTitle title="VAT">Not VAT registered: sales count in full, and Amazon&apos;s fees and ad spend count with their 20% VAT (it can&apos;t be reclaimed). Registered: sales and fees count without VAT. Before the date the opposite status applies.</SectionTitle>
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex items-center gap-2 text-sm"><Switch checked={vat.vatRegistered} onCheckedChange={(v) => setVat({ ...vat, vatRegistered: v })} /> VAT registered</label>
          <label className="block w-44 space-y-1.5"><span className="field-label">From</span><Input type="date" value={vat.vatFrom} onChange={(e) => setVat({ ...vat, vatFrom: e.target.value })} /></label>
          <label className="flex items-center gap-2 text-sm"><Switch checked={vat.feesIncludeVat} onCheckedChange={(v) => setVat({ ...vat, feesIncludeVat: v })} /> Amazon&apos;s fee amounts include VAT</label>
          <Button onClick={saveVat} disabled={!vatDirty} loading={busy === "vat"}>Save</Button>
        </div>
        <p className="text-xs text-muted-foreground">The fee amounts in Amazon&apos;s events are what it takes from your balance, so they&apos;re read as VAT included. If the monthly difference against payouts suggests otherwise, switch that off and 20% is added. The Ads API reports spend without VAT: 20% is added while not registered.</p>
      </section>
    </div>
  );
}
