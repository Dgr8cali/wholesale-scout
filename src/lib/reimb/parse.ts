/**
 * The FBA reimbursement finder's reports, read into rows with a key each (Amazon's own IDs where it
 * has them), so reading a report again, or an overlapping window, never doubles a row. Pure: tested
 * on the layouts Amazon returns (tab-separated, a header row, values sometimes in double quotes).
 *
 * The customer's comments in the returns report are never read.
 */
import { createHash } from "node:crypto";

/** Header names compared without case, spaces, dashes or underscores ("approval-date" = "Approval Date"). */
const norm = (h: string) => h.replace(/^﻿/, "").replace(/^"|"$/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const cell = (s: string | undefined) => (s ?? "").trim().replace(/^"([^]*)"$/, "$1").replace(/""/g, "\"").trim();

/** Rows keyed by the normalised header. */
export function flatRows(text: string): Record<string, string>[] {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.trim().length);
  if (!lines.length) return [];
  const head = lines[0].split("\t").map(norm);
  return lines.slice(1).map((l) => {
    const cells = l.split("\t");
    return Object.fromEntries(head.map((h, i) => [h, cell(cells[i])]));
  });
}

const pick = (r: Record<string, string>, ...keys: string[]) => { for (const k of keys) if (r[k] != null && r[k] !== "") return r[k]; return ""; };
const int = (s: string) => { const n = Number(String(s).replace(/,/g, "")); return Number.isFinite(n) ? Math.round(n) : 0; };
const num = (s: string) => { if (s === "") return null; const n = Number(String(s).replace(/,/g, "")); return Number.isFinite(n) ? n : null; };
const orNull = (s: string) => (s === "" ? null : s);

/**
 * A report date as an ISO timestamp: ISO already, or a day as YYYY-MM-DD, DD/MM/YYYY or MM/DD/YYYY
 * (a day over 12 decides; otherwise the UK order, day first, as this is the UK marketplace).
 */
export function reportDate(s: string): string | null {
  const t = s.trim();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) {
    // "2025-01-15", "2025-01-15T10:00:00+00:00", "2025-01-15 10:00:00 UTC"
    const tz: Record<string, string> = { UTC: "Z", GMT: "Z", BST: "+01:00", PST: "-08:00", PDT: "-07:00" };
    const d = new Date(t.length === 10 ? `${t}T12:00:00Z` : t.replace(" ", "T").replace(/ ?\b(UTC|GMT|BST|PST|PDT)$/i, (_m, z: string) => tz[z.toUpperCase()]));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(t);
  if (m) {
    let [a, b] = [Number(m[1]), Number(m[2])];
    if (b > 12 && a <= 12) [a, b] = [b, a]; // MM/DD/YYYY
    const d = new Date(Date.UTC(Number(m[3]), b - 1, a, 12));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
const day = (iso: string) => iso.slice(0, 10);
const short = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 24);

/** Identical rows (no ID of their own) get #0, #1…: reading the same window again gives the same keys. */
function counted<T>(rows: T[], base: (r: T) => string): (T & { rowKey: string })[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const b = base(r);
    const n = seen.get(b) ?? 0;
    seen.set(b, n + 1);
    return { ...r, rowKey: `${short(b)}#${n}` };
  });
}

/* ===================== the inventory ledger ===================== */

export interface LedgerRow {
  rowKey: string; date: string; at: string | null; fnsku: string; asin: string | null; msku: string | null;
  /** Shipments, Receipts, CustomerReturns, Adjustments, WhseTransfers, VendorReturns… as Amazon writes it. */
  eventType: string; referenceId: string | null; quantity: number; fc: string | null; disposition: string | null;
  /** The adjustment's reason code (M lost, F found, E/6/7/Q damaged…). */
  reason: string | null; reconciled: number | null; unreconciled: number | null; country: string | null;
}

/** GET_LEDGER_DETAIL_VIEW_DATA. Rows without a date or FNSKU are skipped. */
export function parseLedger(text: string): LedgerRow[] {
  const out: Omit<LedgerRow, "rowKey">[] = [];
  for (const r of flatRows(text)) {
    const at = reportDate(pick(r, "dateandtime", "datetime"));
    const d = reportDate(pick(r, "date")) ?? at;
    const fnsku = pick(r, "fnsku");
    if (!d || !fnsku) continue;
    const rec = num(pick(r, "reconciledquantity")), unrec = num(pick(r, "unreconciledquantity"));
    out.push({
      date: day(d), at, fnsku, asin: orNull(pick(r, "asin")), msku: orNull(pick(r, "msku", "sku")),
      eventType: pick(r, "eventtype"), referenceId: orNull(pick(r, "referenceid")), quantity: int(pick(r, "quantity")),
      fc: orNull(pick(r, "fulfillmentcenter", "fulfilmentcentre", "fulfillmentcenterid")), disposition: orNull(pick(r, "disposition")),
      reason: orNull(pick(r, "reason")), reconciled: rec == null ? null : Math.round(rec), unreconciled: unrec == null ? null : Math.round(unrec), country: orNull(pick(r, "country")),
    });
  }
  return counted(out, (r) => [r.date, r.at ?? "", r.fnsku, r.msku ?? "", r.eventType, r.referenceId ?? "", r.quantity, r.fc ?? "", r.disposition ?? "", r.reason ?? "", r.country ?? ""].join("|"));
}

/* ===================== reimbursements ===================== */

export interface ReimbRow {
  rowKey: string; approvalDate: string; reimbursementId: string; caseId: string | null; orderId: string | null; reason: string | null;
  sku: string | null; fnsku: string | null; asin: string | null; condition: string | null; currency: string | null;
  amountPerUnit: number | null; amountTotal: number | null; qtyCash: number; qtyInventory: number; qtyTotal: number;
  originalReimbursementId: string | null; originalReimbursementType: string | null;
}

/** GET_FBA_REIMBURSEMENTS_DATA. Keyed by reimbursement-id with the SKU, order and reason (one ID can cover several lines). */
export function parseReimbursements(text: string): ReimbRow[] {
  const out: ReimbRow[] = [];
  for (const r of flatRows(text)) {
    const id = pick(r, "reimbursementid");
    const at = reportDate(pick(r, "approvaldate"));
    if (!id || !at) continue;
    const cash = int(pick(r, "quantityreimbursedcash")), inv = int(pick(r, "quantityreimbursedinventory"));
    const total = pick(r, "quantityreimbursedtotal") === "" ? cash + inv : int(pick(r, "quantityreimbursedtotal"));
    const row = {
      approvalDate: at, reimbursementId: id, caseId: orNull(pick(r, "caseid")), orderId: orNull(pick(r, "amazonorderid", "orderid")), reason: orNull(pick(r, "reason")),
      sku: orNull(pick(r, "sku", "msku")), fnsku: orNull(pick(r, "fnsku")), asin: orNull(pick(r, "asin")), condition: orNull(pick(r, "condition")), currency: orNull(pick(r, "currencyunit", "currency")),
      amountPerUnit: num(pick(r, "amountperunit")), amountTotal: num(pick(r, "amounttotal")), qtyCash: cash, qtyInventory: inv, qtyTotal: total,
      originalReimbursementId: orNull(pick(r, "originalreimbursementid")), originalReimbursementType: orNull(pick(r, "originalreimbursementtype")),
    };
    out.push({ ...row, rowKey: [id, row.sku ?? "", row.fnsku ?? "", row.orderId ?? "", row.reason ?? "", row.originalReimbursementId ?? ""].join("|") });
  }
  return out;
}

/* ===================== customer returns ===================== */

export interface ReturnRow {
  rowKey: string; returnDate: string; orderId: string | null; sku: string | null; asin: string | null; fnsku: string | null; quantity: number;
  fc: string | null; disposition: string | null; reason: string | null; status: string | null; lpn: string | null;
}

/**
 * GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA. Keyed by the license plate number (one per returned
 * unit) when there is one, so a later status overwrites the row; else by the order, FNSKU and date.
 * customer-comments is not read.
 */
export function parseReturns(text: string): ReturnRow[] {
  const withLpn: ReturnRow[] = [];
  const without: Omit<ReturnRow, "rowKey">[] = [];
  for (const r of flatRows(text)) {
    const at = reportDate(pick(r, "returndate"));
    if (!at) continue;
    const row = {
      returnDate: at, orderId: orNull(pick(r, "orderid", "amazonorderid")), sku: orNull(pick(r, "sku")), asin: orNull(pick(r, "asin")), fnsku: orNull(pick(r, "fnsku")),
      quantity: int(pick(r, "quantity")) || 1, fc: orNull(pick(r, "fulfillmentcenterid", "fulfillmentcenter")), disposition: orNull(pick(r, "detaileddisposition", "disposition")),
      reason: orNull(pick(r, "reason")), status: orNull(pick(r, "status")), lpn: orNull(pick(r, "licenseplatenumber", "lpn")),
    };
    if (row.lpn) withLpn.push({ ...row, rowKey: `lpn:${row.lpn}|${row.orderId ?? ""}|${row.fnsku ?? row.sku ?? ""}` });
    else without.push(row);
  }
  return [...withLpn, ...counted(without, (r) => ["ret", r.orderId ?? "", r.fnsku ?? r.sku ?? "", r.returnDate, r.disposition ?? "", r.reason ?? ""].join("|"))];
}
