import { beforeEach, describe, expect, it } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { stockForAsins } from "./stock";
import { coverChipTone } from "../stock/cover";

const A = "B0TEST0001", B = "B0TEST0002", C = "B0NOSTOCK1";
const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
let db: FakeDb;

beforeEach(() => {
  db = new FakeDb();
  __setDbForTests(db);
  const t = db.tables;
  t.stock_settings = []; t.stock_listings = []; t.suppliers = [];
  t.stock_items = [
    { id: "i1", sku: "SKU-A", name: "Pill box", asin: A, status: "active", archived_at: null },
    { id: "i2", sku: "SKU-A2", name: "Pill box (bundle)", asin: A, status: "active", archived_at: null },
    { id: "i3", sku: "SKU-OLD", name: "Archived", asin: A, status: "active", archived_at: "2026-01-01T00:00:00Z" },
  ];
  t.stock_movements = [
    { id: "m1", item_id: "i1", bucket: "home", quantity: 40, kind: "receive", date: day(20), sale_id: null },
    { id: "m2", item_id: "i1", bucket: "home", quantity: -4, kind: "sale", date: day(2), sale_id: "s1" },
    { id: "m3", item_id: "i2", bucket: "home", quantity: 6, kind: "receive", date: day(5), sale_id: null },
    { id: "m4", item_id: "i3", bucket: "home", quantity: 100, kind: "receive", date: day(50), sale_id: null },
  ];
  t.stock_sales = [{ id: "s1", item_id: "i1", date: day(2), quantity: 4 }];
  // Two SKUs on one ASIN: summed.
  t.amazon_inventory = [
    { sku: "SKU-A", asin: A, fulfillable: 50, reserved: 5, inbound: 20, updated_at: "2026-12-14T06:00:00Z" },
    { sku: "SKU-A-FBM", asin: A, fulfillable: 10, reserved: 0, inbound: 0, updated_at: "2026-12-14T06:30:00Z" },
    { sku: "SKU-B", asin: B, fulfillable: 0, reserved: 0, inbound: 0, updated_at: "2026-12-14T06:00:00Z" },
  ];
  t.amazon_sales = [
    { asin: A, day: day(3), channel: "Amazon", units: 30 },
    { asin: A, day: day(10), channel: "Amazon", units: 26 },
    { asin: A, day: day(5), channel: "Merchant", units: 6 }, // self-ship: total rate, not FBA's
    { asin: A, day: day(45), channel: "Amazon", units: 999 }, // older than 30 days
  ];
});

describe("stock per ASIN (MCP product tools)", () => {
  it("FBA sellable, reserved and inbound summed over SKUs; home from Stock's ledger (archived left out); total and days of cover", async () => {
    const s = (await stockForAsins([A, B, C])).get(A)!;
    expect(s).toMatchObject({ fbaSellable: 60, fbaReserved: 5, fbaInbound: 20, home: 42, tiktokFbt: 0, total: 127, inStock: true, fbaSyncedAt: "2026-12-14T06:30:00Z" });
    // Amazon's 62 units over 30 days once (not once per item), plus 4 home sales.
    expect(s.perDay).toBe(2.2);
    expect(s.daysOfCover).toBe(57.7); // total cover: 127 ÷ 2.2
    // FBA cover: 60 sellable ÷ the faster FBA rate: 56 in the last 14 days (4 a day) beats 56/30.
    expect(s.fbaPerDay).toBe(4);
    expect(s.fbaDaysOfCover).toBe(15);
  });

  it("nothing anywhere: zero stock, 0 days; no sales: cover unknown; nothing written", async () => {
    const m = await stockForAsins([B, C]);
    expect(m.get(B)).toMatchObject({ total: 0, daysOfCover: 0, inStock: false });
    expect(m.get(C)).toMatchObject({ total: 0, fbaSyncedAt: null, inStock: false });
    db.tables.amazon_inventory[2].inbound = 12;
    expect((await stockForAsins([B])).get(B)).toMatchObject({ total: 12, daysOfCover: null });
    expect(db.tables.stock_movements).toHaveLength(4);
    expect(await stockForAsins([])).toEqual(new Map());
  });
});

describe("one days of cover for every page", () => {
  it("the product page's figures (Ads' stockByAsin) are All products' (stockForAsins): same stock, rate and days", async () => {
    const { stockByAsin } = await import("./adsOps");
    db.tables.amazon_sync = [{ id: 1, finished_at: new Date().toISOString() }];
    const all = (await stockForAsins([A])).get(A)!;
    const page = (await stockByAsin([A]))[A];
    expect(page).toMatchObject({ total: all.total, unitsPerDay: all.perDay, daysOfCover: all.daysOfCover, fulfillable: 60, reserved: 5, inbound: 20, home: 42 });
    expect(page.source).toBe("Amazon orders and Stock's sales, last 30 days");
    // An ASIN with neither FBA rows nor a Stock item isn't listed; stock and no sales is "no end".
    expect(await stockByAsin([C])).toEqual({});
    db.tables.amazon_sales = [];
    db.tables.stock_sales = [];
    db.tables.stock_movements = db.tables.stock_movements.filter((m) => m.kind !== "sale");
    expect((await stockByAsin([A]))[A].daysOfCover).toBe(9999);
  });

  it("the cover chip reads the stock guard's thresholds as saved in Automation → Rules: changing them changes the chip", async () => {
    const { stockByAsin } = await import("./adsOps");
    const { saveRule } = await import("./adsRules");
    db.tables.amazon_sync = [{ id: 1, finished_at: new Date().toISOString() }];
    db.tables.ads_rules = [];
    // 60 sellable at 4 a day: 15 days at FBA. Defaults (slow under 10): no warning.
    const before = (await stockByAsin([A]))[A];
    expect(before.fbaDaysOfCover).toBe(15);
    expect(before.guard).toEqual({ pauseDays: 3, slowDays: 10 });
    expect(coverChipTone(before.daysOfCover, before.fbaDaysOfCover, before.guard)).toBe("good");
    // Slow down under 20 days: amber. Pause under 16: red.
    await saveRule("stock_guard", { thresholds: { slowDays: 20 } as never });
    const slow = (await stockByAsin([A]))[A];
    expect(slow.guard).toEqual({ pauseDays: 3, slowDays: 20 });
    expect(coverChipTone(slow.daysOfCover, slow.fbaDaysOfCover, slow.guard)).toBe("warn");
    await saveRule("stock_guard", { thresholds: { pauseDays: 16 } as never });
    const paused = (await stockByAsin([A]))[A];
    expect(coverChipTone(paused.daysOfCover, paused.fbaDaysOfCover, paused.guard)).toBe("bad");
    // All products gets the same thresholds.
    const { guardThresholds } = await import("./adsOps");
    expect(await guardThresholds()).toEqual({ pauseDays: 16, slowDays: 20 });
  });
});
