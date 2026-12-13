import { describe, expect, it } from "vitest";
import { cover, coverChipTone, coverDays, coverPair, coverStock, fbaCoverTone } from "./cover";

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

describe("cover: total and FBA", () => {
  const parts = { fbaSellable: 85, fbaReserved: 0, fbaInbound: 0, home: 900, tiktokFbt: 0 };
  it("total counts every stock at the 30-day rate; FBA counts FBA sellable at the faster of 14 and 30 days", () => {
    const c = cover(parts, { perDay: 41 / 30, fba14: 25 / 14, fba30: 41 / 30 });
    expect(c.totalCoverDays).toBe(720.7);
    expect(c.fbaCoverDays).toBe(47.6);
    expect(c.fbaPerDay).toBe(1.79);
    // A slower recent fortnight doesn't stretch FBA cover: the 30-day rate wins.
    expect(cover(parts, { perDay: 1, fba14: 0.5, fba30: 1 }).fbaCoverDays).toBe(85);
    expect(cover({ ...parts, fbaSellable: 0 }, { perDay: 1, fba14: 1, fba30: 1 }).fbaCoverDays).toBe(0);
    expect(cover(parts, { perDay: 0, fba14: 0, fba30: 0 })).toMatchObject({ totalCoverDays: null, fbaCoverDays: null });
  });
  it("coverPair", () => {
    expect(coverPair(720.7, 47.6)).toBe("721 d total · 48 d at FBA");
    expect(coverPair(null, null)).toBe("∞ total · ∞ at FBA");
  });
});

describe("cover chip tone", () => {
  it("FBA cover against the guard's thresholds as given, else total cover", () => {
    expect(fbaCoverTone(8)).toBe("warn");
    expect(fbaCoverTone(8, { pauseDays: 3, slowDays: 7 })).toBeNull();
    expect(fbaCoverTone(8, { pauseDays: 9, slowDays: 14 })).toBe("bad");
    expect(fbaCoverTone(9999)).toBeNull();
    expect(coverChipTone(721, 47)).toBe("good");
    expect(coverChipTone(721, 47, { pauseDays: 3, slowDays: 60 })).toBe("warn");
    expect(coverChipTone(5, null)).toBe("warn");
  });
});
