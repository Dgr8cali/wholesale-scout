import { describe, expect, it } from "vitest";
import { resolveItemAsin } from "./asin";
import { defaultReceiveInto, findDuplicateReceipts, type ReceiptMove } from "./receipts";

describe("where a supplier's goods arrive", () => {
  it("as set on the supplier; else Amazon FBA for a wholesaler (kind, price list or Qogita); else home", () => {
    expect(defaultReceiveInto({ kind: "wholesaler" })).toBe("fba");
    expect(defaultReceiveInto({ kind: null, source_type: "upload" })).toBe("fba");
    expect(defaultReceiveInto({ source_type: "qogita" })).toBe("fba");
    expect(defaultReceiveInto({ kind: "manufacturer" })).toBe("home");
    expect(defaultReceiveInto(null)).toBe("home");
    expect(defaultReceiveInto({ kind: "wholesaler", receive_into: "home" })).toBe("home");
    expect(defaultReceiveInto({ kind: "manufacturer", receive_into: "tiktok_fbt" })).toBe("tiktok_fbt");
    expect(defaultReceiveInto({ kind: "wholesaler", receive_into: "bogus" })).toBe("fba");
  });
});

const mv = (id: string, o: Partial<ReceiptMove>): ReceiptMove => ({ id, item_id: "bio", bucket: "home", quantity: 30, kind: "receipt", date: "2026-10-09", purchase_id: null, supplier_id: "ash", ...o });

describe("duplicate receipts", () => {
  it("a manual receipt matching a Tracker receipt on item, supplier and quantity within 14 days", () => {
    const pairs = findDuplicateReceipts([mv("man", {}), mv("trk", { purchase_id: "p1", bucket: "fba", date: "2026-10-09" })]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ manual: { id: "man" }, tracker: { id: "trk" }, daysApart: 0 });
  });

  it("not when the item, supplier or quantity differ, or more than 14 days apart, or no supplier", () => {
    const trk = mv("trk", { purchase_id: "p1" });
    expect(findDuplicateReceipts([mv("a", { item_id: "other" }), trk])).toEqual([]);
    expect(findDuplicateReceipts([mv("a", { supplier_id: "else" }), trk])).toEqual([]);
    expect(findDuplicateReceipts([mv("a", { quantity: 29 }), trk])).toEqual([]);
    expect(findDuplicateReceipts([mv("a", { date: "2026-10-24" }), trk])).toEqual([]);
    expect(findDuplicateReceipts([mv("a", { date: "2026-10-23" }), trk])).toHaveLength(1);
    expect(findDuplicateReceipts([mv("a", { supplier_id: null }), mv("t", { purchase_id: "p1", supplier_id: null })])).toEqual([]);
    // Two Tracker receipts are not a duplicate of each other.
    expect(findDuplicateReceipts([mv("t1", { purchase_id: "p1" }), mv("t2", { purchase_id: "p2" })])).toEqual([]);
  });

  it("each receipt is paired once (nearest first), and a removed manual copy isn't flagged again", () => {
    const moves = [mv("m1", { date: "2026-10-01" }), mv("m2", { date: "2026-10-09" }), mv("t1", { purchase_id: "p1", date: "2026-10-08" })];
    expect(findDuplicateReceipts(moves).map((p) => [p.manual.id, p.tracker.id])).toEqual([["m2", "t1"]]);
    const removed = [...moves, mv("adj", { kind: "adjustment", quantity: -30, cancels_id: "m2" })];
    expect(findDuplicateReceipts(removed).map((p) => [p.manual.id, p.tracker.id])).toEqual([["m1", "t1"]]);
  });
});

describe("the ASIN a stock item stands for", () => {
  const inv = [{ sku: "pet-car-harness", asin: "B0H9ZH3RV5" }, { sku: "X", asin: null }];
  it("its own ASIN first; else SP-API's for its SKU (without case); else none", () => {
    expect(resolveItemAsin({ asin: "B0OWN00001", sku: "PET-CAR-HARNESS" }, inv)).toEqual({ asin: "B0OWN00001", from: "item" });
    expect(resolveItemAsin({ asin: null, sku: "PET-CAR-HARNESS" }, inv)).toEqual({ asin: "B0H9ZH3RV5", from: "sku" });
    expect(resolveItemAsin({ asin: null, sku: "X" }, inv)).toEqual({ asin: null, from: null });
    expect(resolveItemAsin({ asin: null, sku: "NOPE" }, inv)).toEqual({ asin: null, from: null });
  });
});
