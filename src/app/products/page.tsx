"use client";

import { FileUpIcon, PackageIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { GoalBadge } from "@/components/ads/GoalBits";
import { ArchivedCampaigns, UnassignedSection, type CampaignRow, type Dash } from "@/components/products/ProductAds";
import { ProductThumb } from "@/components/ProductThumb";
import { EmptyState, ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { ChipToggle } from "@/components/ui/chip-toggle";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { PageHeader } from "@/components/ui/page-header";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ALERT_TITLE } from "@/lib/listingWatch/kinds";
import type { MyProductRow } from "@/lib/server/myProducts";
import { api, when } from "@/lib/ui/client";
import { cn } from "@/lib/utils";

interface Data {
  rows: MyProductRow[]; run: { lastFinishedAt: string | null; lastError: string | null };
  profitFrom: string; profitTo: string; profitKnown: boolean; unassigned: CampaignRow[]; archived: Dash["archived"]; imports: number;
}
type TypeFilter = "all" | "own_brand" | "wholesale";

const gbp = (n: number | null | undefined) => (n == null ? "—" : `${n < 0 ? "−" : ""}£${Math.abs(n).toFixed(2)}`);
const pct = (n: number | null | undefined) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);
const WEEKDAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Days of cover: red under 3, amber under 10, plain to 21, green above (as on the product page). */
function coverTone(d: number | null): Tone { return d == null ? "neutral" : d < 3 ? "bad" : d < 10 ? "warn" : d <= 21 ? "neutral" : "good"; }
const coverText = (d: number | null) => (d == null ? "no sales" : d >= 9999 ? "no sales" : `${d < 10 ? d.toFixed(1) : Math.round(d)} d`);

const COLS: DataColumn<MyProductRow>[] = [
  {
    id: "product", header: "Product", mobile: "title", sortValue: (r) => r.title ?? r.asin,
    cell: (r) => (
      <Link className="flex max-w-80 items-center gap-2" href={`/products/${r.asin}`}>
        <ProductThumb url={r.image} asin={r.asin} title={r.title} brand={null} size={36} />
        <span className="min-w-0">
          <span className="link line-clamp-2">{r.title ?? r.asin}</span>
          <span className="num text-xs text-muted-foreground">{r.asin}{r.type ? ` · ${r.type === "own_brand" ? "own brand" : "wholesale"}` : ""}</span>
        </span>
      </Link>
    ),
  },
  { id: "goal", header: "Goal", sortValue: (r) => r.goal, cell: (r) => <GoalBadge goal={r.goal} /> },
  {
    id: "stock", header: "Stock · cover", numeric: true, mobile: 1, sortValue: (r) => r.stock?.daysOfCover ?? (r.stock ? 99999 : null),
    cell: (r) => !r.stock ? <span className="text-muted-foreground">—</span> : (
      <span className="inline-flex flex-col items-end leading-tight" title={`${r.stock.fbaSellable} sellable at FBA${r.stock.inbound ? `, ${r.stock.inbound} inbound` : ""}; ${r.stock.perDay.toFixed(2)} a day over 30 days`}>
        <span className="num">{r.stock.total}</span>
        <StatusChip tone={coverTone(r.stock.daysOfCover)} icon={false} className="mt-0.5">{coverText(r.stock.daysOfCover)}</StatusChip>
      </span>
    ),
  },
  {
    id: "bb", header: "Buy Box · offers", mobile: 2, sortValue: (r) => r.buyBox?.owner ?? null,
    cell: (r) => !r.buyBox || r.buyBox.owner == null ? <span className="text-muted-foreground">—</span> : (
      <span className="text-xs">
        {r.buyBox.owner === "me" ? <StatusChip tone="good">You</StatusChip> : r.buyBox.owner === "none" ? <StatusChip tone="bad">None</StatusChip> : <StatusChip tone="warn">Other</StatusChip>}
        {r.offers != null && <span className="num ml-1 text-muted-foreground">{r.offers} offer{r.offers === 1 ? "" : "s"}</span>}
      </span>
    ),
  },
  {
    id: "acos", header: "ACoS", numeric: true, mobile: 3, sortValue: (r) => r.ads?.acos ?? null,
    cell: (r) => !r.ads ? <span className="text-xs text-muted-foreground">{r.launching ? "launching" : "no ads"}</span> : (
      <span className="inline-flex flex-col items-end leading-tight" title={`Target ${pct(r.ads.targetAcos)}, break-even ${pct(r.ads.breakEvenAcos)}; ${gbp(r.ads.spend)} spent for ${gbp(r.ads.sales)} of sales`}>
        <span className={cn("num", r.ads.acos == null ? "" : r.ads.acos <= r.ads.targetAcos ? "text-success" : r.ads.breakEvenAcos != null && r.ads.acos > r.ads.breakEvenAcos ? "text-danger" : "text-warn-ink")}>{pct(r.ads.acos)}</span>
        <span className="text-xs text-muted-foreground">target {pct(r.ads.targetAcos)}</span>
      </span>
    ),
  },
  {
    id: "profit", header: "Profit 30 d", numeric: true, sortValue: (r) => r.profit30?.profit ?? null,
    cell: (r) => !r.profit30 ? <span className="text-muted-foreground">—</span> : (
      <span className="inline-flex flex-col items-end leading-tight" title={r.profit30.missingCostUnits ? `${r.profit30.missingCostUnits} unit(s) with no landed cost: their cost is left out` : undefined}>
        <span className={cn("num", r.profit30.profit < 0 ? "text-danger" : r.profit30.profit > 0 ? "text-success" : "")}>{gbp(r.profit30.profit)}{r.profit30.missingCostUnits ? "*" : ""}</span>
        <span className="text-xs text-muted-foreground">{r.profit30.units} sold</span>
      </span>
    ),
  },
  {
    id: "alerts", header: "Open alerts", sortValue: (r) => r.openAlerts,
    cell: (r) => r.openAlerts ? <span className="text-xs" title={r.alertKinds.map((k) => ALERT_TITLE[k]).join(", ")}><StatusChip tone="bad">{r.openAlerts}</StatusChip> {[...new Set(r.alertKinds.map((k) => ALERT_TITLE[k]))].slice(0, 2).join(", ")}</span>
      : r.needsAttention ? <span className="text-xs text-warn-ink">{r.reasons.join(", ")}</span> : <span className="text-xs text-muted-foreground">none</span>,
  },
  {
    id: "auto", header: "Auto-apply", sortValue: (r) => (r.autoApply ? 1 : 0),
    cell: (r) => !r.ads ? <span className="text-muted-foreground">—</span> : r.autoApply
      ? <StatusChip tone="info" title="The scheduled Auto run may apply this product's high-confidence proposals">On{r.autoApplyDays?.length ? ` · ${r.autoApplyDays.map((d) => WEEKDAY[d] ?? d).join(", ")}` : ""}</StatusChip>
      : <span className="text-xs text-muted-foreground">off</span>,
  },
];

/** My products: every Amazon product of mine in one table, each opening its own page. */
export default function AllProductsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<TypeFilter>("all");
  const [attention, setAttention] = useState(false);
  const load = useCallback(() => api<Data>("/api/my-products").then((d) => { setData(d); setError(null); }).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const rows = useMemo(() => (data?.rows ?? []).filter((r) => (type === "all" || r.type === type) && (!attention || r.needsAttention || r.openAlerts > 0)), [data, type, attention]);
  const needing = data?.rows.filter((r) => r.needsAttention || r.openAlerts > 0).length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="All products"
        crumbs={[{ label: "My products", href: "/products" }, { label: "All products" }]}
        subtitle="Every Amazon product of yours: stock and cover, the Buy Box, ACoS, the last 30 days' profit, its goal, open alerts and auto-apply. Open one for everything about it."
        info={<>
          <p>Listed: anything with FBA stock, ads or sales in the last 30 days, every product with ad campaigns, and products with a launch plan. Offers are read every hour; the listing (title, bullets, image, status, issues) once a day.</p>
          <p><b>ACoS</b> is over every imported or pulled day, green at or under the target, amber up to break-even, red past it. <b>Profit 30 d</b> is from Amazon&apos;s settlements, after fees, landed cost and ad spend (* some units have no landed cost). See <Link className="link" href="/help/pages/my-products">All products</Link>.</p>
        </>}
        actions={<Button variant="secondary" asChild><Link href="/ads/launch?tab=imports&import=1"><FileUpIcon /> Import ads data</Link></Button>}
      />
      {error ? <ErrorState title="Couldn't load your products" message={error} onRetry={load} /> : !data ? <TableSkeleton rows={8} columns={8} /> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={type} onValueChange={(v) => v && setType(v as TypeFilter)} aria-label="Product type">
              <ToggleGroupItem value="all" className="px-3 text-xs">All</ToggleGroupItem>
              <ToggleGroupItem value="own_brand" className="px-3 text-xs">Own brand</ToggleGroupItem>
              <ToggleGroupItem value="wholesale" className="px-3 text-xs">Wholesale</ToggleGroupItem>
            </ToggleGroup>
            <ChipToggle pressed={attention} onPressedChange={setAttention}>Needs attention ({needing})</ChipToggle>
            <span className="text-xs text-muted-foreground">Offers last checked {when(data.run.lastFinishedAt)}{data.run.lastError ? ` · ${data.run.lastError}` : ""}</span>
          </div>
          {data.rows.length ? (
            <DataTable rows={rows} columns={COLS} getRowId={(r) => r.asin} caption="My products" storageKey="my-products" initialSort={{ id: "alerts", desc: true }}
              empty={{ title: "Nothing matches", description: "Change the filters to see more products." }} />
          ) : (
            <EmptyState icon={<PackageIcon />} title="No products yet" action={<Button variant="secondary" asChild><Link href="/ads/launch?tab=imports&import=1"><FileUpIcon /> Import ads data</Link></Button>}>
              A product shows here once it has FBA stock, sales or ads in the last 30 days, or a launch plan.
            </EmptyState>
          )}
          <UnassignedSection campaigns={data.unassigned} onSaved={load} />
          <ArchivedCampaigns archived={data.archived} onSaved={load} />
        </>
      )}
    </div>
  );
}
