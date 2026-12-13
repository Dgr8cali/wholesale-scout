/**
 * A date range for money figures (All products and the product page): a preset or custom UK dates,
 * from and to inclusive. Pure: the picker, the API routes and their tests share it.
 */
export const RANGE_PRESETS = ["7d", "30d", "90d", "this_month", "last_month", "custom"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];
export interface DateRange { preset: RangePreset; from: string; to: string }

export const DEFAULT_PRESET = "30d" as const;
export const PRESET_LABEL: Record<RangePreset, string> = {
  "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", this_month: "This month", last_month: "Last month", custom: "Custom",
};
/** Longest custom range: Profit reads 18 months of Amazon's financial events. */
export const MAX_RANGE_DAYS = 548;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;
const add = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const valid = (d: string) => ISO.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;

/** Today in the UK, as YYYY-MM-DD. */
export const ukToday = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "Europe/London" });

/** A preset's dates: "Last 30 days" is today and the 29 days before it. */
export function presetRange(preset: Exclude<RangePreset, "custom">, today: string): DateRange {
  const month = today.slice(0, 7);
  switch (preset) {
    case "7d": return { preset, from: add(today, -6), to: today };
    case "30d": return { preset, from: add(today, -29), to: today };
    case "90d": return { preset, from: add(today, -89), to: today };
    case "this_month": return { preset, from: `${month}-01`, to: today };
    case "last_month": {
      const end = add(`${month}-01`, -1);
      return { preset, from: `${end.slice(0, 7)}-01`, to: end };
    }
  }
}

/** ?range=30d, or ?from=&to= (custom). Nothing given: the last 30 days. */
export function parseRange(q: URLSearchParams, today: string): DateRange | { error: string } {
  const p = q.get("range");
  const from = q.get("from"), to = q.get("to");
  if (from || to) {
    if (!from || !to || !valid(from) || !valid(to)) return { error: "from and to must both be dates (YYYY-MM-DD)" };
    if (from > to) return { error: "from is after to" };
    if ((Date.parse(to) - Date.parse(from)) / DAY + 1 > MAX_RANGE_DAYS) return { error: `A range can be at most ${MAX_RANGE_DAYS} days` };
    return { preset: "custom", from, to };
  }
  if (p && p !== "custom" && (RANGE_PRESETS as readonly string[]).includes(p)) return presetRange(p as Exclude<RangePreset, "custom">, today);
  if (p) return { error: `Unknown range "${p}"` };
  return presetRange(DEFAULT_PRESET, today);
}

/** The query string for a range: a preset by name (it moves with the day), custom by its dates. */
export const rangeQuery = (r: DateRange) => (r.preset === "custom" ? `from=${r.from}&to=${r.to}` : `range=${r.preset}`);

const short = (d: string, year: boolean) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
/** "last 30 days", "this month", or "1 Nov – 13 Dec 2026": the label every money figure carries. */
export function rangeLabel(r: DateRange): string {
  if (r.preset !== "custom") return PRESET_LABEL[r.preset].toLowerCase();
  return r.from === r.to ? short(r.from, true) : `${short(r.from, r.from.slice(0, 4) !== r.to.slice(0, 4))} – ${short(r.to, true)}`;
}
/** The dates themselves, for a tile's sub-line: "14 Nov – 13 Dec 2026". */
export const rangeDates = (r: Pick<DateRange, "from" | "to">) => (r.from === r.to ? short(r.from, true) : `${short(r.from, r.from.slice(0, 4) !== r.to.slice(0, 4))} – ${short(r.to, true)}`);
