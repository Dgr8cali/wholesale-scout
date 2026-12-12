"use client";

import { ChipToggle } from "@/components/ui/chip-toggle";
import { AD_TYPE_LABEL, AD_TYPES, type AdType, type ShareBasis, type TypeSplit } from "@/lib/ads/adType";
import { cn } from "@/lib/utils";

export type AdTypeFilterValue = AdType | "all";
export const isAdTypeFilter = (v: string | null): v is AdTypeFilterValue => v === "all" || v === "SP" || v === "SB" || v === "SD";

const gbp = (v: number | null | undefined) => (v == null ? "—" : `${v < 0 ? "−" : ""}£${Math.abs(v).toFixed(2)}`);
const pct = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);

/** All, SP, SB, SD: chips with each type's campaign count; a type the account doesn't run isn't offered. */
export function AdTypeFilter({ value, onChange, counts, className }: { value: AdTypeFilterValue; onChange: (v: AdTypeFilterValue) => void; counts?: Partial<Record<AdType, number>>; className?: string }) {
  const offered = AD_TYPES.filter((t) => t === "SP" || (counts?.[t] ?? 0) > 0 || value === t);
  if (offered.length < 2 && value === "all") return null;
  return (
    <div role="group" aria-label="Ad type" className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <ChipToggle pressed={value === "all"} onPressedChange={() => onChange("all")}>All ad types</ChipToggle>
      {offered.map((t) => (
        <ChipToggle key={t} pressed={value === t} onPressedChange={() => onChange(value === t ? "all" : t)} title={AD_TYPE_LABEL[t]}>
          {t}{counts?.[t] != null && <span className="num text-muted-foreground">{counts[t]}</span>}
        </ChipToggle>
      ))}
    </div>
  );
}

/** A small "SB" / "SD" tag beside a campaign's name (SP, the usual, has none). */
export function AdTypeTag({ type }: { type?: string | null }) {
  if (!type || type === "SP") return null;
  return <span className="ml-1.5 rounded border border-border px-1 text-xs font-medium text-muted-foreground" title={AD_TYPE_LABEL[type as AdType]}>{type}</span>;
}

const BASIS: Record<ShareBasis, string> = { single: "all of it", sales: "by its share of the campaign's attributed sales", equal: "split equally (no attributed sales yet)" };

/**
 * A product's spend, sales and ACoS by ad type, and how shared SB campaigns were split. Shown when the
 * product has SB or SD spend, or when `always` (the Profit page).
 */
export function AdTypeSplit({ split, shared = [], always }: { split?: Record<AdType, TypeSplit>; shared?: { name: string; share: number; basis: ShareBasis }[]; always?: boolean }) {
  if (!split) return null;
  const rows = AD_TYPES.filter((t) => t === "SP" || split[t].cost > 0 || split[t].sales > 0);
  if (!always && rows.length < 2 && !shared.length) return null;
  return (
    <div className="space-y-1.5">
      <table className="w-full max-w-lg text-sm">
        <caption className="sr-only">Spend, sales and ACoS by ad type</caption>
        <thead><tr className="text-meta text-muted-foreground"><th className="py-1 text-left font-medium">Ad type</th><th className="py-1 text-right font-medium">Spend</th><th className="py-1 text-right font-medium">Sales</th><th className="py-1 text-right font-medium">ACoS</th></tr></thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t} className="border-t border-border/60">
              <th scope="row" className="py-1 text-left font-normal">{AD_TYPE_LABEL[t]}</th>
              <td className="num py-1 text-right">{gbp(split[t].cost)}</td>
              <td className="num py-1 text-right">{gbp(split[t].sales)}</td>
              <td className="num py-1 text-right">{pct(split[t].acos)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {shared.length > 0 && (
        <ul className="text-meta text-muted-foreground">
          {shared.map((s) => <li key={s.name}>{s.name}: <span className="num">{pct(s.share)}</span> of its spend and sales, {BASIS[s.basis]}.</li>)}
        </ul>
      )}
    </div>
  );
}
