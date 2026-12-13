import { describe, expect, it } from "vitest";
import { coverDays, coverStock } from "./cover";

describe("days of cover", () => {
  it("counts FBA sellable, reserved and inbound plus your own stock; a negative own balance counts as none", () => {
    expect(coverStock({ fbaSellable: 85, fbaReserved: 3, fbaInbound: 12, home: 900, tiktokFbt: 0 })).toBe(1000);
    expect(coverStock({ fbaSellable: 10, fbaReserved: 0, fbaInbound: 0, home: -4, tiktokFbt: -1 })).toBe(10);
  });
  it("stock ÷ units a day to one decimal; none: 0; no sales: null", () => {
    expect(coverDays(985, 41 / 30)).toBe(720.7);
    expect(coverDays(0, 2)).toBe(0);
    expect(coverDays(10, 0)).toBeNull();
  });
});
