/**
 * Stock receipts (Step 7.3c): where a supplier's goods arrive by default, and the duplicate guard
 * (a receipt typed by hand that repeats a Tracker receipt). Pure.
 */
import type { Bucket } from "./levels";

export interface SupplierKind { kind?: string | null; source_type?: string | null; receive_into?: string | null }

/** A wholesaler (its kind, or a price-list / Qogita supplier). */
export const isWholesaleSupplier = (s: SupplierKind | null | undefined) => !!s && (s.kind === "wholesaler" || s.source_type === "upload" || s.source_type === "qogita");

/** Where its receipts go unless the receipt says otherwise: as set, else Amazon FBA for a wholesaler, else home. */
export function defaultReceiveInto(s: SupplierKind | null | undefined): Bucket {
  const set = s?.receive_into;
  if (set === "home" || set === "fba" || set === "tiktok_fbt") return set;
  return isWholesaleSupplier(s) ? "fba" : "home";
}

export interface ReceiptMove {
  id: string; item_id: string; bucket: Bucket; quantity: number; kind: string; date: string;
  purchase_id: string | null; supplier_id: string | null; cancels_id?: string | null;
}

/** Within this many days of each other, the same item, supplier and quantity look like one delivery typed twice. */
export const DUPLICATE_DAYS = 14;

export interface DuplicatePair { manual: ReceiptMove; tracker: ReceiptMove; daysApart: number }

const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000;

/**
 * Manual receipts (no purchase) that match a Tracker receipt (from a purchase) on item, supplier and
 * quantity within 14 days. Each receipt is paired once, nearest date first; a manual receipt already
 * removed (an adjustment cancels it) isn't flagged again.
 */
export function findDuplicateReceipts(moves: ReceiptMove[]): DuplicatePair[] {
  const cancelled = new Set(moves.filter((m) => m.cancels_id).map((m) => m.cancels_id!));
  const receipts = moves.filter((m) => m.kind === "receipt" && m.quantity > 0);
  const manual = receipts.filter((m) => !m.purchase_id && !cancelled.has(m.id) && m.supplier_id);
  const tracker = receipts.filter((m) => m.purchase_id && m.supplier_id);
  const candidates = manual.flatMap((a) => tracker
    .filter((t) => t.item_id === a.item_id && t.supplier_id === a.supplier_id && t.quantity === a.quantity && days(a.date, t.date) <= DUPLICATE_DAYS)
    .map((t) => ({ manual: a, tracker: t, daysApart: days(a.date, t.date) })))
    .sort((x, y) => x.daysApart - y.daysApart || x.manual.date.localeCompare(y.manual.date));
  const usedM = new Set<string>(), usedT = new Set<string>();
  const out: DuplicatePair[] = [];
  for (const c of candidates) {
    if (usedM.has(c.manual.id) || usedT.has(c.tracker.id)) continue;
    usedM.add(c.manual.id); usedT.add(c.tracker.id);
    out.push(c);
  }
  return out.sort((x, y) => y.manual.date.localeCompare(x.manual.date));
}
