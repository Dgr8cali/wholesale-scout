import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ukDate } from "../adsapi/reports";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

const m = vi.hoisted(() => ({ notify: vi.fn(), getSpApi: vi.fn(), getKeepa: vi.fn(), profitResult: vi.fn() }));
vi.mock("./notify", () => ({ notify: m.notify }));
vi.mock("../spapi/client", () => ({ getSpApi: m.getSpApi }));
vi.mock("../keepa/client", () => ({ getKeepa: m.getKeepa }));
vi.mock("./profit", () => ({ profitResult: m.profitResult }));

import { advanceRestock, leadPatch, restockPlan } from "./restock";
import { markSentToFba } from "./stock";

const A = "B0FBA00001", B = "B0HOME0001", C = "B0OVER0001";
const NOW = new Date(`${ukDate(new Date())}T10:00:00Z`); // after 08:00 UK all year
const day = (ago: number) => ukDate(new Date(NOW.getTime() - ago * 86_400_000));
let db: FakeDb;

beforeEach(() => {
  vi.clearAllMocks();
  m.profitResult.mockRejectedValue(new Error("no settlements"));
  m.notify.mockResolvedValue({ state: "sent" });
  db = new FakeDb();
  __setDbForTests(db);
  const t = db.tables;
  t.stock_settings = []; t.stock_listings = []; t.purchases = []; t.reimb_ledger = []; t.fin_account_events = []; t.ads_products = []; t.restock_state = [];
  t.suppliers = [{ id: "sup1", name: "Acme Wholesale", kind: "wholesaler", source_type: "upload", delivery_days: 10, case_pack: 12, moq: null, transit_days: null, fba_transit_days: null, fba_checkin_days: null }];
  t.stock_items = [
    { id: "i1", sku: "PILL", name: "Pill box", asin: A, status: "active", archived_at: null, supplier_id: "sup1", unit_cost: 1, lead_time_days: null },
    { id: "i2", sku: "BELT", name: "Seat belt", asin: B, status: "active", archived_at: null, supplier_id: null, unit_cost: 2, lead_time_days: 14 },
  ];
  t.stock_movements = [
    { id: "m1", item_id: "i1", bucket: "home", quantity: 200, kind: "receive", date: day(40), sale_id: null },
    { id: "m2", item_id: "i2", bucket: "home", quantity: 5, kind: "receive", date: day(40), sale_id: null },
  ];
  t.stock_sales = [];
  t.amazon_inventory = [
    { sku: "PILL", asin: A, fulfillable: 10, reserved: 0, inbound: 0 },
    { sku: "OVER", asin: C, fulfillable: 500, reserved: 0, inbound: 0 },
  ];
  t.amazon_sales = [];
  for (let i = 1; i <= 90; i++) {
    t.amazon_sales.push({ asin: A, day: day(i), channel: "Amazon", units: 2 });
    t.amazon_sales.push({ asin: B, day: day(i), channel: "Merchant", units: 1 });
    t.amazon_sales.push({ asin: C, day: day(i), channel: "Amazon", units: 1 });
  }
});

describe("restockPlan", () => {
  it("sends to FBA from home, reorders, flags overstock; urgency first; reads only", async () => {
    const before = JSON.stringify(db.tables);
    const p = await restockPlan(NOW);
    const by = new Map(p.rows.map((r) => [r.sku, r]));
    // 10 at FBA at 2 a day: 5 days' cover, under 3 + 7 + 14. 60 days' worth less 10, in whole cases of 12.
    expect(by.get("PILL")!.plan).toMatchObject({ status: "send_now", send: { qty: 120, capped: false } });
    expect(by.get("PILL")!.lead).toMatchObject({ supplierDays: 10, from: { supplierDays: "supplier", checkinDays: "default" } });
    // 5 at home at 1 a day, 14 days' lead + 14 safety: reorder enough for 14 + 60 days, £2 each.
    expect(by.get("BELT")!.plan).toMatchObject({ status: "reorder_now", reorder: { qty: 69, cash: 138 } });
    // Amazon-only SKU with no stock item: 500 days of cover.
    expect(by.get("OVER")).toMatchObject({ key: `asin:${C}`, itemId: null, plan: { status: "overstock" } });
    expect(p.rows.map((r) => r.plan.status)).toEqual(["send_now", "reorder_now", "overstock"]);
    expect(p.counts).toMatchObject({ send_now: 1, reorder_now: 1, overstock: 1, ok: 0 });
    expect(JSON.stringify(db.tables)).toBe(before);
    expect(m.getSpApi).not.toHaveBeenCalled();
  });

  it("units marked sent count as inbound; what's on order counts against a reorder", async () => {
    await markSentToFba({ itemId: "i1", quantity: 120, date: day(1) });
    db.tables.purchases.push({ id: "p1", stock_item_id: "i2", asin: B, units: 100, status: "ordered" });
    const by = new Map((await restockPlan(NOW)).rows.map((r) => [r.sku, r]));
    expect(by.get("PILL")).toMatchObject({ pendingToFba: 120, stock: { home: 80 } });
    expect(by.get("PILL")!.plan.send).toBeNull();
    expect(by.get("BELT")).toMatchObject({ onOrder: 100 });
    expect(by.get("BELT")!.plan.reorder).toBeNull();
  });
});

describe("Mark sent to FBA", () => {
  it("two WS movements, home out and FBA in, sharing a transfer; never more than home holds", async () => {
    await markSentToFba({ itemId: "i1", quantity: 24 });
    const mv = db.tables.stock_movements.filter((x) => x.kind === "transfer_out" || x.kind === "transfer_in");
    expect(mv).toHaveLength(2);
    expect(mv.find((x) => x.bucket === "home")).toMatchObject({ quantity: -24, kind: "transfer_out", note: "Sent to FBA (restock plan)" });
    expect(mv.find((x) => x.bucket === "fba")).toMatchObject({ quantity: 24, kind: "transfer_in" });
    expect(mv[0].transfer_id).toBe(mv[1].transfer_id);
    await expect(markSentToFba({ itemId: "i2", quantity: 6 })).rejects.toThrow();
    expect(m.getSpApi).not.toHaveBeenCalled();
  });
});

describe("the daily Restock email", () => {
  it("first run saves a baseline; then emails only SKUs that turned 'now', once a day", async () => {
    expect(await advanceRestock(new Date(`${ukDate(NOW)}T06:00:00Z`))).toBe("not yet");
    expect(await advanceRestock(NOW)).toBe("baseline saved");
    expect(m.notify).not.toHaveBeenCalled();
    expect(await advanceRestock(NOW)).toBe("done today");

    // Next day: nothing changed, no email.
    const next = new Date(NOW.getTime() + 86_400_000);
    expect(await advanceRestock(next)).toBe("nothing new");
    expect(m.notify).not.toHaveBeenCalled();

    // The day after: the overstocked SKU sold out at FBA.
    db.tables.amazon_inventory[1].fulfillable = 0;
    const later = new Date(NOW.getTime() + 2 * 86_400_000);
    expect(await advanceRestock(later)).toBe("sent");
    expect(m.notify).toHaveBeenCalledTimes(1);
    const [kind, msg, opts] = m.notify.mock.calls[0];
    expect(kind).toBe("restock");
    expect(msg.subject).toBe("Restock: 1 SKU to act on today");
    expect(msg.text).toContain(C);
    expect(msg.text).not.toContain("PILL");
    expect(opts).toMatchObject({ dedupeKey: `restock:${ukDate(later)}` });
  });
});

describe("no Amazon writes", () => {
  it("the planner, its route and its page never call Amazon", () => {
    for (const f of ["src/lib/server/restock.ts", "src/lib/stock/restock.ts", "src/app/api/stock/restock/route.ts", "src/app/stock/plan/page.tsx"]) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      expect(src, f).not.toMatch(/spapi|adsapi\/client|getSpApi|createInboundShipment|createShipment|fetch\(/i);
    }
  });

  it("lead times: whole days 0–365, case pack and MOQ at least 1, blank clears", () => {
    expect(leadPatch({ lead_time_days: "21", case_pack: "", moq: 6 })).toEqual({ lead_time_days: 21, case_pack: null, moq: 6 });
    expect(() => leadPatch({ fba_checkin_days: 400 })).toThrow();
    expect(() => leadPatch({ case_pack: 0 })).toThrow();
  });
});
