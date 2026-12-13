"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { PRESET_LABEL, RANGE_PRESETS, presetRange, rangeDates, ukToday, type DateRange, type RangePreset } from "@/lib/dateRange";

/** The default range: the last 30 days. */
export const defaultRange = (): DateRange => presetRange("30d", ukToday());

/**
 * The date range for money figures (All products and the product page): a preset, or Custom with
 * from and to dates (applied once both are valid). The dates in use are shown beside it.
 */
export function DateRangePicker({ value, onChange, label = "Date range" }: { value: DateRange; onChange: (r: DateRange) => void; label?: string }) {
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const pick = (p: RangePreset) => {
    if (p === "custom") { setFrom(value.from); setTo(value.to); onChange({ preset: "custom", from: value.from, to: value.to }); return; }
    onChange(presetRange(p, ukToday()));
  };
  const apply = (f: string, t: string) => { if (f && t && f <= t) onChange({ preset: "custom", from: f, to: t }); };
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="space-y-1"><span className="field-label">{label}</span>
        <NativeSelect value={value.preset} onChange={(e) => pick(e.target.value as RangePreset)} aria-label={label}>
          {RANGE_PRESETS.map((p) => <NativeSelectOption key={p} value={p}>{PRESET_LABEL[p]}</NativeSelectOption>)}
        </NativeSelect>
      </label>
      {value.preset === "custom" ? (
        <>
          <label className="space-y-1"><span className="field-label">From</span>
            <Input type="date" className="w-auto" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); apply(e.target.value, to); }} />
          </label>
          <label className="space-y-1"><span className="field-label">To</span>
            <Input type="date" className="w-auto" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); apply(from, e.target.value); }} />
          </label>
        </>
      ) : <span className="num pb-2 text-sm text-muted-foreground">{rangeDates(value)}</span>}
    </div>
  );
}
