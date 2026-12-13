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
  /** "Already corrected": the item's negative adjustments since the manual receipt that fix nothing else yet, newest first. */
  corrections: Correction[];
  /** Prefilled: one of them for the same quantity, dated in the last 60 days or within 60 days of the receipt. */
  suggestedCorrectionId: string | null;
}

export interface Correction { id: string; date: string; quantity: number; bucket: Bucket; reason: string | null; note: string | null }

/** How far a correcting adjustment is looked for to prefill "Already corrected" (days). */
export const CORRECTION_DAYS = 60;

type Row = ReceiptMove & { note: string | null; reason?: string | null };
const DAY_MS = 86_400_000;
const dayGap = (a: string, b: string) => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / DAY_MS;

/** Every manual receipt that looks like a copy of a Tracker receipt (read-only). */
export async function duplicateReceipts(): Promise<DuplicateReceipt[]> {
  const [moves, items, suppliers] = await Promise.all([
    selectAll<Row>("stock_movements", "id, item_id, bucket, quantity, kind, date, purchase_id, supplier_id, cancels_id, note, reason", ["id"], (q) => q.in("kind", ["receipt", "adjustment"])),
    selectAll<{ id: string; name: string; sku: string; asin: string | null; archived_at: string | null }>("stock_items", "id, name, sku, asin, archived_at", ["id"]),
    selectAll<{ id: string; name: string }>("suppliers", "id, name", ["id"]),
  ]);
  const item = new Map(items.map((i) => [i.id, i]));
  const sup = new Map(suppliers.map((s) => [s.id, s.name]));
  const clean = moves.map((m) => ({ ...m, date: String(m.date).slice(0, 10), quantity: Number(m.quantity) }));
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const correctionsFor = (itemId: string, since: string, quantity: number) => {
    const list = clean.filter((m) => m.kind === "adjustment" && m.item_id === itemId && m.quantity < 0 && !m.cancels_id && m.date >= since)
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((m): Correction => ({ id: m.id, date: m.date, quantity: m.quantity, bucket: m.bucket, reason: m.reason ?? null, note: m.note }));
    const near = (c: Correction) => dayGap(c.date, today) <= CORRECTION_DAYS || dayGap(c.date, since) <= CORRECTION_DAYS;
    return { list, suggested: list.find((c) => c.quantity === -quantity && near(c))?.id ?? null };
  };
  return findDuplicateReceipts(clean)
    .filter((p) => item.has(p.manual.item_id) && !item.get(p.manual.item_id)!.archived_at)
    .map((p) => {
      const it = item.get(p.manual.item_id)!;
      const c = correctionsFor(it.id, p.manual.date, p.manual.quantity);
      return {
        corrections: c.list, suggestedCorrectionId: c.suggested,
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

/**
 * "Already corrected": the stock was fixed by hand with an adjustment, so link that adjustment to the
 * manual receipt (its cancels_id) and the flag clears on Movements and Today. Nothing moves; it's audited.
 * Undo: unlinkCorrection.
 */
export async function linkCorrection(manualId: string, adjustmentId: string) {
  const dup = (await duplicateReceipts()).find((x) => x.manualId === manualId);
  if (!dup) throw new Error("That receipt isn't flagged as a possible duplicate (already removed or corrected)");
  const d = db();
  const adj = must(await d.from("stock_movements").select("id, item_id, kind, quantity, date, cancels_id").eq("id", adjustmentId).maybeSingle(), "adjustment") as { id: string; item_id: string; kind: string; quantity: number; date: string; cancels_id: string | null } | null;
  if (!adj) throw new Error("That adjustment wasn't found");
  if (adj.item_id !== dup.itemId) throw new Error("That adjustment is for another item");
  if (adj.kind !== "adjustment" || Number(adj.quantity) >= 0) throw new Error("Pick an adjustment that took stock out");
  if (adj.cancels_id) throw new Error("That adjustment already corrects another receipt");
  must(await d.from("stock_movements").update({ cancels_id: manualId }).eq("id", adjustmentId), "link correction");
  must(await d.from("stock_audit").insert({
    entity: "movement", entity_id: adjustmentId, action: "edit", actor: "you",
    summary: `Linked the adjustment of ${adj.quantity} on ${String(adj.date).slice(0, 10)} as the correction of the duplicate receipt of ${dup.quantity} × ${dup.sku} on ${dup.manualDate}`,
    before: { cancels_id: null }, after: { cancels_id: manualId },
  }), "audit");
  return { adjustmentId, manualId };
}

/** Undo "Already corrected": the adjustment no longer stands for the receipt, so the flag comes back. */
export async function unlinkCorrection(adjustmentId: string) {
  const d = db();
  const adj = must(await d.from("stock_movements").select("id, cancels_id").eq("id", adjustmentId).maybeSingle(), "adjustment") as { id: string; cancels_id: string | null } | null;
  if (!adj?.cancels_id) throw new Error("That adjustment isn't linked to a receipt");
  must(await d.from("stock_movements").update({ cancels_id: null }).eq("id", adjustmentId), "unlink correction");
  must(await d.from("stock_audit").insert({ entity: "movement", entity_id: adjustmentId, action: "edit", actor: "you", summary: "Unlinked the adjustment from the duplicate receipt it corrected", before: { cancels_id: adj.cancels_id }, after: { cancels_id: null } }), "audit");
  return { adjustmentId };
}
