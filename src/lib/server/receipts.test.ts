import { beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

const m = vi.hoisted(() => ({ profitResult: vi.fn() }));
vi.mock("./profit", () => ({ profitResult: m.profitResult }));
vi.mock("../spapi/client", () => ({ getSpApi: () => null }));
vi.mock("../keepa/client", () => ({ getKeepa: () => null }));

import { stockByAsin } from "./adsOps";
import { restockPlan } from "./restock";
import { receiveDefault, receivePurchase, stockAsins, stockForAsins, stockLevels } from "./stock";
import { duplicateReceipts, linkCorrection, removeManualCopy, unlinkCorrection } from "./stockDuplicates";
import { deleteMovement } from "./stockEdit";

const BIO = "B00IC4XC6K", HARNESS = "B0H9ZH3RV5";
const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
let db: FakeDb;

beforeEach(() => {
  m.profitResult.mockRejectedValue(new Error("no settlements"));
  db = new FakeDb();
  __setDbForTests(db);
  const t = db.tables;
  for (const k of ["stock_settings", "stock_listings", "stock_sales", "stock_audit", "amazon_sales", "ads_products", "reimb_ledger", "fin_account_events", "restock_state", "products", "amazon_sync", "ads_settings"]) t[k] = [];
  t.suppliers = [
    { id: "ash", name: "Allstarhealth", kind: "wholesaler", source_type: "upload", receive_into: null, delivery_days: 5 },
    { id: "sds", name: "Shanghai Done-Sure", kind: "manufacturer", source_type: null, receive_into: null, delivery_days: 20 },
    { id: "own", name: "Home supplier", kind: "wholesaler", source_type: null, receive_into: "home", delivery_days: 3 },
  ];
  t.stock_items = [
    { id: "bio", sku: "BIOTENE-3PK", name: "Biotene Mouth Spray 3 Pack", asin: BIO, status: "active", archived_at: null, supplier_id: "ash", unit_cost: 4 },
    // Linked by SKU only: no ASIN on the item.
    { id: "har", sku: "PET-CAR-HARNESS", name: "Dog Car Harness", asin: null, status: "active", archived_at: null, supplier_id: "sds", unit_cost: 2 },
  ];
  t.stock_movements = [
    { id: "h1", item_id: "har", bucket: "home", quantity: 130, kind: "receipt", date: day(60), sale_id: null, purchase_id: null, supplier_id: "sds" },
    { id: "h2", item_id: "har", bucket: "tiktok_fbt", quantity: 60, kind: "transfer_in", date: day(50), sale_id: null, purchase_id: null, supplier_id: null },
  ];
  t.amazon_inventory = [
    { sku: "BIOTENE-3PK", asin: BIO, fulfillable: 12, reserved: 0, inbound: 0, updated_at: "2026-12-13T06:00:00Z" },
    { sku: "pet-car-harness", asin: HARNESS, fulfillable: 19, reserved: 0, inbound: 0, updated_at: "2026-12-13T06:00:00Z" },
  ];
  t.purchases = [
    { id: "p1", asin: BIO, units: 30, landed_gbp: 4, stock_item_id: "bio", supplier_id: "ash", supplier_name: "Allstarhealth", ordered_on: day(5), status: "ordered", order_id: "AL-1", order_url: null, tracking_carrier: null, tracking_number: null, currency: null, fx_rate: null, unit_cost_ccy: null, product_id: null },
    { id: "p2", asin: HARNESS, units: 10, landed_gbp: 2, stock_item_id: "har", supplier_id: "sds", supplier_name: "Shanghai Done-Sure", ordered_on: day(5), status: "ordered", order_id: null, order_url: null, tracking_carrier: null, tracking_number: null, currency: null, fx_rate: null, unit_cost_ccy: null, product_id: null },
  ];
});

describe("(a) where a Tracker receipt arrives", () => {
  it("defaults to Amazon FBA for a wholesaler, home otherwise, or the supplier's own setting", async () => {
    expect(await receiveDefault("p1")).toEqual({ bucket: "fba", supplier: "Allstarhealth", set: false });
    expect(await receiveDefault("p2")).toEqual({ bucket: "home", supplier: "Shanghai Done-Sure", set: false });
    db.tables.purchases[1].supplier_id = "own";
    expect(await receiveDefault("p2")).toMatchObject({ bucket: "home", set: true });
  });

  it("into FBA: an FBA inbound receipt that SP-API's count overrides (no double count), and the plan counts it as on its way", async () => {
    await receivePurchase("p1", "fba", day(1));
    const r = db.tables.stock_movements.find((x) => x.purchase_id === "p1")!;
    expect(r).toMatchObject({ bucket: "fba", kind: "receipt", quantity: 30, note: expect.stringMatching(/FBA inbound/) });
    // SP-API says 12 at FBA: the level is 12, not 12 + 30.
    const bio = (await stockLevels()).items.find((i) => i.item.id === "bio")!;
    expect(bio.levels.fba).toBe(12);
    expect((await stockForAsins([BIO])).get(BIO)!.total).toBe(12);
    const row = (await restockPlan(new Date())).rows.find((x) => x.sku === "BIOTENE-3PK")!;
    expect(row.pendingToFba).toBe(30);
    // Receiving it again changes nothing.
    expect((await receivePurchase("p1", "fba")).created).toBe(false);
  });

  it("TikTok FBT is allowed too", async () => {
    await receivePurchase("p2", "tiktok_fbt");
    expect(db.tables.stock_movements.find((x) => x.purchase_id === "p2")).toMatchObject({ bucket: "tiktok_fbt", quantity: 10 });
  });
});

describe("(b) the duplicate guard", () => {
  beforeEach(() => {
    db.tables.stock_movements.push(
      { id: "man", item_id: "bio", bucket: "home", quantity: 30, kind: "receipt", date: day(10), sale_id: null, purchase_id: null, supplier_id: "ash", cancels_id: null },
      { id: "trk", item_id: "bio", bucket: "home", quantity: 30, kind: "receipt", date: day(10), sale_id: null, purchase_id: "p1", supplier_id: "ash", cancels_id: null },
    );
  });

  it("flags the pair; removing the manual copy is an adjustment with a reason; deleting it undoes", async () => {
    const dups = await duplicateReceipts();
    expect(dups).toEqual([expect.objectContaining({ manualId: "man", trackerId: "trk", name: "Biotene Mouth Spray 3 Pack", supplier: "Allstarhealth", quantity: 30, bucket: "home" })]);
    const adj = await removeManualCopy("man");
    expect(db.tables.stock_movements.find((x) => x.id === adj.id)).toMatchObject({ kind: "adjustment", quantity: -30, bucket: "home", reason: "Duplicate receipt", cancels_id: "man" });
    expect(await duplicateReceipts()).toEqual([]);
    expect((await stockLevels()).items.find((i) => i.item.id === "bio")!.levels.home).toBe(30);
    await expect(removeManualCopy("man")).rejects.toThrow(/isn't flagged/);
    await deleteMovement(adj.id);
    expect((await duplicateReceipts()).map((d) => d.manualId)).toEqual(["man"]);
    expect((await stockLevels()).items.find((i) => i.item.id === "bio")!.levels.home).toBe(60);
  });

  it("Already corrected: prefills the same-quantity adjustment, links it, clears the flag; Undo brings it back", async () => {
    db.tables.stock_movements.push(
      { id: "fix", item_id: "bio", bucket: "home", quantity: -30, kind: "adjustment", date: day(1), reason: "Stock count", sale_id: null, purchase_id: null, supplier_id: null, cancels_id: null },
      { id: "other", item_id: "bio", bucket: "home", quantity: -5, kind: "adjustment", date: day(3), reason: "Damaged", sale_id: null, purchase_id: null, supplier_id: null, cancels_id: null },
      { id: "plus", item_id: "bio", bucket: "home", quantity: 4, kind: "adjustment", date: day(2), reason: "Found", sale_id: null, purchase_id: null, supplier_id: null, cancels_id: null },
    );
    const [dup] = await duplicateReceipts();
    expect(dup.corrections.map((c) => c.id)).toEqual(["fix", "other"]); // newest first; stock-in adjustments left out
    expect(dup.suggestedCorrectionId).toBe("fix");
    const before = (await stockLevels()).items.find((i) => i.item.id === "bio")!.levels.home;
    await linkCorrection("man", "fix");
    expect(db.tables.stock_movements.find((m) => m.id === "fix")).toMatchObject({ cancels_id: "man", quantity: -30 });
    expect(await duplicateReceipts()).toEqual([]);
    expect((await stockLevels()).items.find((i) => i.item.id === "bio")!.levels.home).toBe(before); // nothing moved
    expect(db.tables.stock_audit.at(-1)!.summary).toMatch(/Linked the adjustment of -30/);
    await unlinkCorrection("fix");
    expect((await duplicateReceipts()).map((d) => d.manualId)).toEqual(["man"]);
  });

  it("Already corrected refuses another item's adjustment, a stock-in one, or one already linked", async () => {
    db.tables.stock_movements.push(
      { id: "har-adj", item_id: "har", bucket: "home", quantity: -30, kind: "adjustment", date: day(1), sale_id: null, purchase_id: null, supplier_id: null, cancels_id: null },
      { id: "plus", item_id: "bio", bucket: "home", quantity: 30, kind: "adjustment", date: day(1), sale_id: null, purchase_id: null, supplier_id: null, cancels_id: null },
      { id: "used", item_id: "bio", bucket: "home", quantity: -30, kind: "adjustment", date: day(1), sale_id: null, purchase_id: null, supplier_id: null, cancels_id: "elsewhere" },
    );
    await expect(linkCorrection("man", "har-adj")).rejects.toThrow(/another item/);
    await expect(linkCorrection("man", "plus")).rejects.toThrow(/took stock out/);
    await expect(linkCorrection("man", "used")).rejects.toThrow(/already corrects/);
  });

  it("an adjustment of another quantity isn't prefilled, and one older than 60 days from both today and the receipt isn't either", async () => {
    db.tables.stock_movements.push({ id: "big", item_id: "bio", bucket: "home", quantity: -60, kind: "adjustment", date: day(1), sale_id: null, purchase_id: null, supplier_id: null, cancels_id: null });
    expect((await duplicateReceipts())[0]).toMatchObject({ suggestedCorrectionId: null, corrections: [expect.objectContaining({ id: "big" })] });
  });

  it("never takes the bucket below 0", async () => {
    db.tables.stock_movements.push({ id: "out", item_id: "bio", bucket: "home", quantity: -45, kind: "sale", date: day(2), sale_id: null, purchase_id: null, supplier_id: null });
    await expect(removeManualCopy("man")).rejects.toThrow(/below 0/);
  });
});

describe("(d) stock matched by ASIN or by SKU", () => {
  it("an item with no ASIN takes SP-API's ASIN for its SKU: levels, stock per ASIN and the planner agree", async () => {
    const har = (await stockLevels()).items.find((i) => i.item.id === "har")!;
    expect(har).toMatchObject({ asin: HARNESS, asinFrom: "sku", levels: { home: 130, fba: 19, tiktok_fbt: 60 } });
    expect((await stockForAsins([HARNESS])).get(HARNESS)).toMatchObject({ home: 130, fbaSellable: 19, tiktokFbt: 60, total: 209, inStock: true });
    const row = (await restockPlan(new Date())).rows.filter((x) => x.asin === HARNESS);
    expect(row.map((x) => x.sku)).toEqual(["PET-CAR-HARNESS"]); // one row, not an extra Amazon-only one
  });

  it("the product page's stock covers every ASIN Stock knows, with or without ads data", async () => {
    expect((await stockAsins()).sort()).toEqual([BIO, HARNESS].sort());
    const s = await stockByAsin([HARNESS]);
    expect(s[HARNESS]).toMatchObject({ home: 130, fulfillable: 19, tiktok_fbt: 60, total: 209 });
  });
});
