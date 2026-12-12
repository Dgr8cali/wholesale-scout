"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { EmptyState, ErrorState } from "@/components/States";
import { ChipToggle } from "@/components/ui/chip-toggle";
import { DataTable, type DataColumn } from "@/components/ui/data-table";
import { PageHeader } from "@/components/ui/page-header";
import { TableSkeleton } from "@/components/ui/skeletons";
import { StatusChip } from "@/components/ui/status-chip";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ALERT_TITLE } from "@/lib/listingWatch/kinds";
import { GoalBadge } from "@/components/ads/GoalBits";
import type { ListingRow } from "@/lib/server/listingWatch";
import { api, when } from "@/lib/ui/client";
import { cn } from "@/lib/utils";

const gbp = (n: number | null | undefined) => (n == null ? "—" : `${n < 0 ? "−" : ""}£${Math.abs(n).toFixed(2)}`);
const share = (s: { share: number | null; checks: number }) => (s.share == null ? "—" : `${Math.round(s.share * 100)}%`);
type TypeFilter = "all" | "own_brand" | "wholesale";

const COLS: DataColumn<ListingRow>[] = [
  {
    id: "product", header: "Product", mobile: "title", sortValue: (r) => r.title ?? r.asin,
    cell: (r) => (
      <Link className="link block max-w-72" href={`/ads/dashboard?asin=${r.asin}`}>
        <span className="line-clamp-2">{r.title ?? r.asin}</span>
        <span className="num text-xs text-muted-foreground">{r.asin}</span>
      </Link>
    ),
  },
  { id: "goal", header: "Goal", sortValue: (r) => r.goal ?? "custom", cell: (r) => <GoalBadge goal={r.goal} /> },
  { id: "type", header: "Type", sortValue: (r) => r.type, cell: (r) => <StatusChip tone="neutral" icon={false}>{r.type === "own_brand" ? "Own brand" : "Wholesale"}</StatusChip> },
  { id: "mine", header: "My price", numeric: true, mobile: 1, sortValue: (r) => r.myPrice, cell: (r) => (r.myPrice == null ? <span className="text-muted-foreground">no offer</span> : gbp(r.myPrice)) },
  { id: "lowest", header: "Lowest other", numeric: true, sortValue: (r) => r.lowestPrice, cell: (r) => <span className={cn(r.myPrice != null && r.lowestPrice != null && r.lowestPrice < r.myPrice && "text-warn-ink")}>{gbp(r.lowestPrice)}</span> },
  {
    id: "bb", header: "Buy Box now", mobile: 2, sortValue: (r) => r.buyBox.owner,
    cell: (r) => r.buyBox.owner == null ? "—" : r.buyBox.owner === "me" ? <StatusChip tone="good">You</StatusChip>
      : r.buyBox.owner === "none" ? <StatusChip tone="bad">None</StatusChip>
      : <span className="text-xs"><StatusChip tone="warn">Other</StatusChip> <span className="num">{gbp(r.buyBox.price)}</span>{r.buyBox.sellerId && <span className="block text-muted-foreground" title={r.buyBox.sellerId}>{r.buyBox.sellerName ?? "Seller name unknown"}</span>}</span>,
  },
  { id: "s24", header: "Share 24 h", numeric: true, mobile: 3, sortValue: (r) => r.share24.share, cell: (r) => <span title={`${r.share24.checks} checks with your offer`}>{share(r.share24)}</span> },
  { id: "s7", header: "Share 7 d", numeric: true, sortValue: (r) => r.share7.share, cell: (r) => <span title={`${r.share7.checks} checks with your offer`}>{share(r.share7)}</span> },
  {
    id: "match", header: "Match price → profit", numeric: true, sortValue: (r) => r.economics?.profitAtMatch,
    cell: (r) => !r.economics || r.economics.matchPrice == null ? <span className="text-muted-foreground">—</span>
      : <span className="num">{gbp(r.economics.matchPrice)} → <span className={cn(r.economics.profitAtMatch != null && (r.economics.profitAtMatch < 0 ? "text-danger" : "text-success"))}>{r.economics.profitAtMatch == null ? "?" : gbp(r.economics.profitAtMatch)}</span></span>,
  },
  { id: "offers", header: "Offers", numeric: true, sortValue: (r) => r.offers, cell: (r) => r.offers ?? "—" },
  { id: "stock", header: "FBA stock", numeric: true, sortValue: (r) => r.fbaStock, cell: (r) => r.fbaStock },
  { id: "checked", header: "Last check", sortValue: (r) => r.lastCheck, cell: (r) => <span className="text-xs">{when(r.lastCheck)}</span> },
  {
    id: "alerts", header: "Open alerts", sortValue: (r) => r.openAlerts,
    cell: (r) => r.openAlerts ? <span className="text-xs" title={r.alertKinds.map((k) => ALERT_TITLE[k]).join(", ")}><StatusChip tone="bad">{r.openAlerts}</StatusChip> {[...new Set(r.alertKinds.map((k) => ALERT_TITLE[k]))].slice(0, 2).join(", ")}</span>
      : r.needsAttention ? <span className="text-xs text-warn-ink">{r.reasons.join(", ")}</span> : <span className="text-xs text-muted-foreground">none</span>,
  },
];

/** Ads → Listings: every watched ASIN, own brand and wholesale, with its Buy Box and alerts. */
export default function ListingsPage() {
  const [data, setData] = useState<{ rows: ListingRow[]; run: { lastFinishedAt: string | null; lastError: string | null } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<TypeFilter>("all");
  const [attention, setAttention] = useState(false);
  useEffect(() => { api<{ rows: ListingRow[]; run: { lastFinishedAt: string | null; lastError: string | null } }>("/api/listing-watch").then(setData).catch((e: Error) => setError(e.message)); }, []);
  const rows = useMemo(() => (data?.rows ?? []).filter((r) => (type === "all" || r.type === type) && (!attention || r.needsAttention)), [data, type, attention]);
  const needing = data?.rows.filter((r) => r.needsAttention).length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Listings"
        crumbs={[{ label: "Ads", href: "/ads/dashboard" }, { label: "Listings" }]}
        subtitle="Every listing the app watches: your price against the lowest, who has the Buy Box, your share of it, and open alerts. Read-only: nothing is repriced or edited."
        info={<>
          <p>Watched: anything with FBA stock, ads in the last 30 days, or sales in the last 30 days. Offers are read every hour; the listing itself (title, bullets, image, status, issues) once a day.</p>
          <p><b>Share</b>: of the checks where you had an offer, how many you had the Buy Box in. <b>Match price → profit</b> (wholesale): the landed price of the current Buy Box (or the lowest other offer when nobody has it) and your profit a unit at that price, from the fees on your own recent sales and your landed cost. See <Link className="link" href="/help/howto/listing-watch">Listing watch</Link>.</p>
        </>}
      />
      {error ? <ErrorState title="Couldn't load the listings" message={error} /> : !data ? <TableSkeleton rows={6} columns={8} /> : (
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
            <DataTable rows={rows} columns={COLS} getRowId={(r) => r.asin} caption="Watched listings" storageKey="ads-listings" initialSort={{ id: "alerts", desc: true }}
              empty={{ title: "Nothing matches", description: "Change the filters to see more listings." }} />
          ) : <EmptyState title="No listings watched yet">A listing is watched once it has FBA stock, ads or sales in the last 30 days.</EmptyState>}
        </>
      )}
    </div>
  );
}
