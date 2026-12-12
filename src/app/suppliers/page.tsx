"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { PlOverview } from "@/components/pl/Overview";
import { SuppliersPanel } from "@/components/pl/Suppliers";
import { WholesaleSuppliers } from "@/components/suppliers/WholesaleSuppliers";
import { PageHeader } from "@/components/ui/page-header";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const TYPES = ["wholesale", "pl", "quotes"] as const;
type SupplierType = (typeof TYPES)[number];
const LABEL: Record<SupplierType, string> = { wholesale: "Wholesale", pl: "Private label", quotes: "Private-label quotes" };

export default function SuppliersPage() {
  return <Suspense><Suppliers /></Suspense>;
}

/**
 * Find products → Suppliers: every supplier on one page, by type (?type=): wholesale suppliers (the
 * supplier ledger: price lists, Qogita, Stock) and private-label suppliers (Alibaba leads from the
 * extension, scored per candidate; ?candidate= filters them) with the quotes they sent. Both data
 * sources stay as they are; this is one place to find them.
 */
function Suppliers() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const asked = params.get("type") as SupplierType | null;
  const type: SupplierType = asked && TYPES.includes(asked) ? asked : "wholesale";
  const candidate = params.get("candidate") ?? "";
  const setType = (t: SupplierType) => router.replace(t === "wholesale" ? path : `${path}?type=${t}`, { scroll: false });
  return (
    <div className="space-y-6">
      <PageHeader
        title="Suppliers"
        crumbs={[{ label: "Find products", href: "/runs" }, { label: "Suppliers" }]}
        subtitle={type === "wholesale" ? "Wholesale suppliers: terms, paperwork and how their products screen." : type === "pl" ? "Private-label suppliers: Alibaba listings from the extension, scored against each candidate's targets." : "Private-label quotes side by side, each turned into a landed cost per unit."}
        info={<>
          <p><b>Wholesale</b>: one record per supplier from your price lists, Qogita and Stock, with its MOV, paperwork and how its products screen on your default profile.</p>
          <p><b>Private label</b>: Supplier Scout&apos;s Alibaba listings you sent from the extension, each scored 0–100 against its candidate&apos;s Gate 6 target price, MOQ and unit, so you only message the top few. <b>Quotes</b>: each quote as a landed cost per unit and the cash a first order needs. See <Link className="link" href="/help/howto/pl-finding-suppliers">finding suppliers</Link> and <Link className="link" href="/help/howto/pl-quotes-and-landed-cost">quotes and landed cost</Link>.</p>
          <p>To look for new wholesale suppliers, use <Link className="link" href="/find-suppliers">Find suppliers</Link>.</p>
        </>}
      />
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground" id="supplier-type">Show</span>
        <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={type} onValueChange={(v) => v && setType(v as SupplierType)} aria-labelledby="supplier-type">
          {TYPES.map((t) => <ToggleGroupItem key={t} value={t} className="px-3 text-xs">{LABEL[t]}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>
      {type === "wholesale" ? <WholesaleSuppliers />
        : type === "pl" ? <SuppliersPanel key={candidate} showCandidate initialFilter={candidate} />
        : <PlOverview mode="quotes" />}
    </div>
  );
}
