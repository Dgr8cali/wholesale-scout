import "server-only";
/**
 * The duplicate-receipt guard (Step 7.3c): a receipt typed by hand that repeats a Tracker receipt (same
 * item, supplier and quantity within 14 days) is flagged on Records → Movements and Today. "Remove the
 * manual copy" records an adjustment pointing at it (cancels_id); deleting that adjustment undoes it.
 * WS only.
 */
import { BUCKET_LABEL, levelsByItem, type Bucket, type Movement } from "../stock/levels";
import { DUPLICATE_DAYS, findDuplicateReceipts, type ReceiptMove } from "../stock/receipts";
import { db, must, selectAll } from "./db";

export interface DuplicateReceipt {
  manualId: string; trackerId: string;
  itemId: string; name: string; sku: string; asin: string | null;
  supplier: string | null; quantity: number; bucket: Bucket;
  manualDate: string; trackerDate: string; trackerBucket: Bucket; purchaseId: string | null; daysApart: number;
}

type Row = ReceiptMove & { note: string | null };

/** Every manual receipt that looks like a copy of a Tracker receipt (read-only). */
export async function duplicateReceipts(): Promise<DuplicateReceipt[]> {
  const [moves, items, suppliers] = await Promise.all([
    selectAll<Row>("stock_movements", "id, item_id, bucket, quantity, kind, date, purchase_id, supplier_id, cancels_id, note", ["id"], (q) => q.in("kind", ["receipt", "adjustment"])),
    selectAll<{ id: string; name: string; sku: string; asin: string | null; archived_at: string | null }>("stock_items", "id, name, sku, asin, archived_at", ["id"]),
    selectAll<{ id: string; name: string }>("suppliers", "id, name", ["id"]),
  ]);
  const item = new Map(items.map((i) => [i.id, i]));
  const sup = new Map(suppliers.map((s) => [s.id, s.name]));
  return findDuplicateReceipts(moves.map((m) => ({ ...m, date: String(m.date).slice(0, 10), quantity: Number(m.quantity) })))
    .filter((p) => item.has(p.manual.item_id) && !item.get(p.manual.item_id)!.archived_at)
    .map((p) => {
      const it = item.get(p.manual.item_id)!;
      return {
        manualId: p.manual.id, trackerId: p.tracker.id, itemId: it.id, name: it.name, sku: it.sku, asin: it.asin,
        supplier: p.manual.supplier_id ? sup.get(p.manual.supplier_id) ?? null : null, quantity: p.manual.quantity, bucket: p.manual.bucket,
        manualDate: p.manual.date, trackerDate: p.tracker.date, trackerBucket: p.tracker.bucket, purchaseId: p.tracker.purchase_id, daysApart: p.daysApart,
      };
    });
}

/**
 * Remove the manual copy: an adjustment of −quantity in its bucket, reason "Duplicate receipt", pointing
 * at the manual receipt. Only while the pair is still flagged; never below 0. Undo: delete the adjustment.
 */
export async function removeManualCopy(manualId: string) {
  const dup = (await duplicateReceipts()).find((x) => x.manualId === manualId);
  if (!dup) throw new Error("That receipt isn't flagged as a possible duplicate (already removed, or no matching Tracker receipt)");
  const d = db();
  const moves = must(await d.from("stock_movements").select("item_id, bucket, quantity, kind, date").eq("item_id", dup.itemId), "movements") as Movement[];
  const level = levelsByItem(moves).get(dup.itemId)?.[dup.bucket] ?? 0;
  if (level < dup.quantity) throw new Error(`Only ${level} in ${BUCKET_LABEL[dup.bucket]}: removing ${dup.quantity} would take it below 0. Adjust it by hand.`);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  return must(await d.from("stock_movements").insert({
    item_id: dup.itemId, bucket: dup.bucket, quantity: -dup.quantity, kind: "adjustment", date: today, reason: "Duplicate receipt",
    note: `Removes the manual receipt of ${dup.quantity} on ${dup.manualDate}: the Tracker received the same ${dup.quantity}${dup.supplier ? ` from ${dup.supplier}` : ""} on ${dup.trackerDate}`,
    cancels_id: dup.manualId, sale_id: null, purchase_id: null, unit_cost: null,
  }).select("*").single(), "remove duplicate") as { id: string; quantity: number };
}

export { DUPLICATE_DAYS };
