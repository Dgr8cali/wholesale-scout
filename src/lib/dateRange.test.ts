import { describe, expect, it } from "vitest";
import { parseRange, presetRange, rangeLabel, rangeQuery } from "./dateRange";

const q = (s: string) => new URLSearchParams(s);

describe("date ranges for money figures", () => {
  it("presets from today (UK dates, inclusive)", () => {
    expect(presetRange("30d", "2026-12-13")).toEqual({ preset: "30d", from: "2026-11-14", to: "2026-12-13" });
    expect(presetRange("7d", "2026-12-13")).toMatchObject({ from: "2026-12-07" });
    expect(presetRange("this_month", "2026-12-13")).toMatchObject({ from: "2026-12-01", to: "2026-12-13" });
    expect(presetRange("last_month", "2026-03-05")).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    expect(presetRange("last_month", "2027-01-10")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });
  it("parses ?range= or ?from=&to=; nothing is the last 30 days; bad input is an error", () => {
    expect(parseRange(q(""), "2026-12-13")).toEqual(presetRange("30d", "2026-12-13"));
    expect(parseRange(q("range=90d"), "2026-12-13")).toMatchObject({ preset: "90d", from: "2026-09-15" });
    expect(parseRange(q("from=2026-11-01&to=2026-11-30"), "2026-12-13")).toEqual({ preset: "custom", from: "2026-11-01", to: "2026-11-30" });
    expect(parseRange(q("from=2026-11-30&to=2026-11-01"), "x")).toEqual({ error: "from is after to" });
    expect(parseRange(q("from=2026-02-30&to=2026-03-01"), "x")).toHaveProperty("error");
    expect(parseRange(q("from=2024-01-01&to=2026-12-01"), "x")).toHaveProperty("error");
    expect(parseRange(q("range=forever"), "x")).toHaveProperty("error");
  });
  it("labels and query strings", () => {
    expect(rangeLabel(presetRange("30d", "2026-12-13"))).toBe("last 30 days");
    expect(rangeLabel({ preset: "custom", from: "2026-11-01", to: "2026-11-30" })).toBe("1 Nov – 30 Nov 2026");
    expect(rangeLabel({ preset: "custom", from: "2025-12-20", to: "2026-01-05" })).toBe("20 Dec 2025 – 5 Jan 2026");
    expect(rangeQuery(presetRange("7d", "2026-12-13"))).toBe("range=7d");
    expect(rangeQuery({ preset: "custom", from: "2026-11-01", to: "2026-11-30" })).toBe("from=2026-11-01&to=2026-11-30");
  });
});
