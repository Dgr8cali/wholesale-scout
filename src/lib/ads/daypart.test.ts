import { describe, expect, it } from "vitest";
import {
  DAYPART_DEFAULTS, daypartBid, heatmap, MAX_CUT_HOURS, proposeSchedule, restoreDecision, validSettings, weekdayOf, windowAt, windowsOf, windowText,
  type HourRow,
} from "./daypart";

const DAY0 = "2026-11-01";
const addDays = (n: number) => { const d = new Date(`${DAY0}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** `days` days of one campaign: every hour gets `base`, with per-hour overrides. */
function data(days: number, per: (hour: number, day: number) => Partial<HourRow> = () => ({})): HourRow[] {
  const out: HourRow[] = [];
  for (let d = 0; d < days; d++) for (let h = 0; h < 24; h++) out.push({ campaign_id: "C1", date: addDays(d), hour: h, impressions: 20, clicks: 1, cost: 0.4, orders: 0, sales: 0, ...per(h, d) });
  return out;
}

describe("the heatmap", () => {
  it("hour × weekday sums over the last N days, with ACoS and conversion", () => {
    expect(weekdayOf("2026-12-14")).toBe(1); // a Monday
    expect(weekdayOf("2026-12-20")).toBe(7);
    const rows: HourRow[] = [
      { campaign_id: "C1", date: "2026-12-14", hour: 9, impressions: 10, clicks: 4, cost: 2, orders: 1, sales: 10 },
      { campaign_id: "C2", date: "2026-12-14", hour: 9, impressions: 5, clicks: 2, cost: 1, orders: 0, sales: 0 },
      { campaign_id: "C1", date: "2026-12-15", hour: 23, impressions: 3, clicks: 1, cost: 0.5, orders: 0, sales: 0 },
      { campaign_id: "C1", date: "2026-11-01", hour: 9, impressions: 99, clicks: 99, cost: 99, orders: 9, sales: 99 },
    ];
    const h = heatmap(rows, 14);
    expect(h.from).toBe("2026-12-02");
    expect(h.cells).toHaveLength(7 * 24);
    expect(h.cells.find((c) => c.weekday === 1 && c.hour === 9)).toMatchObject({ clicks: 6, cost: 3, orders: 1, sales: 10, acos: 0.3, cvr: 1 / 6, thin: false });
    expect(h.cells.find((c) => c.weekday === 2 && c.hour === 23)).toMatchObject({ acos: Infinity, thin: true });
    expect(h.totals.clicks).toBe(7);
    expect(h.warning).toMatch(/^Little data: 2 days and 7 clicks/);
  });
});

describe("the proposed schedule", () => {
  it("too little data: nothing proposed, and says why", () => {
    const p = proposeSchedule(data(10), 0.3, DAYPART_DEFAULTS);
    expect(p.hours).toEqual([]);
    expect(p.enoughData).toBe(false);
    expect(p.note).toMatch(/^Not enough data yet: 10 days and 240 clicks/);
  });

  it("cuts hours far over target with enough clicks and few orders; leaves thin or good hours alone; saving over 30 days", () => {
    // 30 days; hours 1–3 spend with no sales; 9–20 sell at 20% ACoS; others 1 click a day with sales.
    const rows = data(30, (h) => (h >= 1 && h <= 3 ? { clicks: 1, cost: 0.5 } : h >= 9 && h <= 20 ? { clicks: 2, cost: 0.8, orders: 1, sales: 4 } : { clicks: 0, cost: 0 }));
    const p = proposeSchedule(rows, 0.3, DAYPART_DEFAULTS);
    expect(p.enoughData).toBe(true);
    expect(p.hours.map((h) => [h.hour, h.pct])).toEqual([[1, -30], [2, -30], [3, -30]]);
    expect(p.hours[0].reason).toBe("no sales against a 30% target; 30 clicks, £15.00 spend, 0 orders");
    // 3 hours × £15 × 30%
    expect(p.saving30).toBe(13.5);
    expect(p.salesAtRisk30).toBe(0);
    expect(p.extraSpend30).toBe(0);
    expect(windowsOf(p.hours)).toEqual([{ start: 1, end: 4, pct: -30 }]);
  });

  it("raises hours that convert well only when raises are on", () => {
    const rows = data(30, (h) => (h === 20 ? { clicks: 3, cost: 0.9, orders: 1, sales: 9 } : h === 2 ? { clicks: 1, cost: 0.5 } : { clicks: 0, cost: 0 }));
    expect(proposeSchedule(rows, 0.3, DAYPART_DEFAULTS).hours.some((h) => h.pct > 0)).toBe(false);
    const p = proposeSchedule(rows, 0.3, { ...DAYPART_DEFAULTS, boostPct: 15 });
    expect(p.hours.find((h) => h.hour === 20)).toMatchObject({ pct: 15 });
    expect(p.extraSpend30).toBe(4.05); // £27 × 15%
  });

  it("a campaign poor in nearly every hour gets no schedule (its base bid is the problem)", () => {
    const p = proposeSchedule(data(30, () => ({ clicks: 1, cost: 0.5 })), 0.3, DAYPART_DEFAULTS);
    expect(p.hours).toEqual([]);
    expect(p.note).toMatch(new RegExp(`^Over target in 24 of 24 hours`));
    expect(MAX_CUT_HOURS).toBe(16);
  });
});

describe("windows and bids", () => {
  it("windows merge consecutive hours with the same change; the window at an hour", () => {
    const hours = [{ hour: 22, pct: -30, reason: "" }, { hour: 23, pct: -30, reason: "" }, { hour: 1, pct: -30, reason: "" }, { hour: 2, pct: 10, reason: "" }];
    expect(windowsOf(hours)).toEqual([{ start: 1, end: 2, pct: -30 }, { start: 2, end: 3, pct: 10 }, { start: 22, end: 24, pct: -30 }]);
    expect(windowAt(hours, 23)).toEqual({ start: 22, end: 24, pct: -30 });
    expect(windowAt(hours, 5)).toBeNull();
    expect(windowText({ start: 22, end: 24, pct: -30 })).toBe("22:00–00:00 −30%");
  });

  it("a cut stops at the floor, a raise at the ceiling; no bid of its own, or already at the limit, is left", () => {
    expect(daypartBid(0.5, -30, 0.2, 0.8)).toEqual({ bid: 0.35 });
    expect(daypartBid(0.25, -30, 0.2, 0.8)).toEqual({ bid: 0.2 });
    expect(daypartBid(0.2, -30, 0.2, 0.8)).toEqual({ skip: "already at or below the £0.20 floor" });
    expect(daypartBid(0.7, 20, 0.2, 0.8)).toEqual({ bid: 0.8 });
    expect(daypartBid(0.8, 20, 0.2, 0.8)).toEqual({ skip: "already at or above the £0.80 ceiling" });
    expect(daypartBid(null, -30, 0.2, 0.8)).toEqual({ skip: "no bid of its own (uses the ad group's default)" });
  });

  it("at a window's end: put back, already back, changed by hand (kept as the new base), or gone", () => {
    expect(restoreDecision(0.35, 0.35, 0.5)).toEqual({ kind: "restore" });
    expect(restoreDecision(0.5, 0.35, 0.5)).toEqual({ kind: "already" });
    expect(restoreDecision(0.62, 0.35, 0.5)).toEqual({ kind: "changed", bid: 0.62 });
    expect(restoreDecision(undefined, 0.35, 0.5)).toEqual({ kind: "gone" });
  });

  it("settings are checked: cut ≤ 50%, raise ≤ 20%, lookback 14/30/60", () => {
    expect(validSettings({ cutPct: 40, boostPct: 20, lookbackDays: 60 })).toMatchObject({ cutPct: 40, boostPct: 20, lookbackDays: 60, apply: false });
    expect(() => validSettings({ cutPct: 51 })).toThrow("The cut must be 1–50%");
    expect(() => validSettings({ boostPct: 25 })).toThrow("The raise must be 0–20% (0 = off)");
    expect(() => validSettings({ lookbackDays: 7 })).toThrow("The lookback must be 14, 30 or 60 days");
  });
});
