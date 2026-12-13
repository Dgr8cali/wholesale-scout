/**
 * The FBA reimbursement finder's checks: each finds units Amazon may owe you for, nets what was
 * found, returned or already reimbursed, and dates the claim from your settings (Amazon's waiting
 * periods and claim windows are never hardcoded: they're Settings → Amazon → Reimbursements). Pure:
 * the server reads the rows and stores the result.
 *
 * Read-only by design: a "Possible claim" is evidence for a case you file yourself in Seller Central.
 */
import type { LedgerRow, ReimbRow, ReturnRow } from "./parse";

export const CLAIM_TYPES = ["lost_damaged", "refund_not_returned", "return_damage", "inbound_shortfall", "fee_change"] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];
export const CLAIM_LABEL: Record<ClaimType, string> = {
  lost_damaged: "Lost or damaged in a warehouse",
  refund_not_returned: "Refunded, not returned",
  return_damage: "Return marked damaged (review)",
  inbound_shortfall: "Inbound shortfall",
  fee_change: "FBA fee changed (flag)",
};
/** review: shown "For review", not counted as owed (Amazon usually rules it ineligible; check its portal). */
export const CLAIM_STATUSES = ["open", "review", "filed", "reimbursed", "dismissed"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** Amazon's current FBA inventory reimbursement policy (UK). Check it: the windows below are yours to keep in step. */
export const POLICY_URL = "https://sellercentral.amazon.co.uk/help/hub/reference/external/G200213130";
/**
 * Amazon's Inventory Defect and Reimbursement portal: its verdict on each unit (reconciled, eligible or not)
 * and the transaction item ID (TRID) a warehouse lost/damaged case needs. No SP-API report or endpoint
 * exposes it, so every claim links here.
 */
export const PORTAL_URL = "https://sellercentral.amazon.co.uk/inventory-reimbursement/overview";
/** Types whose case form asks for a TRID. */
export const TRID_TYPES: readonly ClaimType[] = ["lost_damaged", "return_damage"];
/** A TRID as the portal shows it: digits (14 in the examples seen). */
export const isTrid = (s: string) => /^\d{10,20}$/.test(s.trim());

/**
 * Waiting periods (days after the event before a claim makes sense: Amazon reconciles or reimburses
 * many on its own) and claim windows (days after the event until the deadline). The defaults follow Amazon UK's
 * policy as checked on 13 Dec 2026 (docs/AMAZON_RULES.md: reimb.customer-return, reimb.lost-damaged).
 */
export interface ReimbSettings {
  lostWaitDays: number; lostWindowDays: number;
  refundWaitDays: number; refundWindowDays: number;
  returnWaitDays: number; returnWindowDays: number;
  inboundWaitDays: number; inboundWindowDays: number;
  /** Fee check: a per-unit FBA fee rise of more than this % (and 5p) between months is flagged. */
  feeChangePct: number;
  /** Fee check: months with fewer units sold than this aren't compared. */
  feeMinUnits: number;
}
export const DEFAULT_REIMB_SETTINGS: ReimbSettings = {
  // Lost or damaged in Amazon's warehouse: claim within 60 days of the reported loss. @amazon-rule reimb.lost-damaged
  lostWaitDays: 30, lostWindowDays: 60,
  // Customer returns (refunded or replaced, not returned; or returned damaged): claim 45 to 105 days after the refund
  // or replacement. @amazon-rule reimb.customer-return
  refundWaitDays: 45, refundWindowDays: 105,
  returnWaitDays: 45, returnWindowDays: 105,
  inboundWaitDays: 15, inboundWindowDays: 75,
  feeChangePct: 5, feeMinUnits: 3,
};
export const SETTING_LABEL: Record<keyof ReimbSettings, string> = {
  lostWaitDays: "Lost or damaged: wait (days)", lostWindowDays: "Lost or damaged: claim window (days)",
  refundWaitDays: "Refunded, not returned: wait (days)", refundWindowDays: "Refunded, not returned: claim window (days)",
  returnWaitDays: "Damaged return: wait (days)", returnWindowDays: "Damaged return: claim window (days)",
  inboundWaitDays: "Inbound shortfall: wait after the last receipt (days)", inboundWindowDays: "Inbound shortfall: claim window after the last receipt (days)",
  feeChangePct: "Fee check: rise flagged over (%)", feeMinUnits: "Fee check: units a month to compare",
};

export function mergeReimbSettings(x: unknown): ReimbSettings {
  const s = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_REIMB_SETTINGS };
  for (const k of Object.keys(DEFAULT_REIMB_SETTINGS) as (keyof ReimbSettings)[]) {
    const v = Number(s[k]);
    const max = k === "feeChangePct" ? 500 : k === "feeMinUnits" ? 1000 : 730;
    if (s[k] != null && s[k] !== "" && Number.isFinite(v) && v >= 0 && v <= max) out[k] = k === "feeChangePct" ? v : Math.round(v);
  }
  // A window ends after its wait.
  for (const [w, c] of [["lostWaitDays", "lostWindowDays"], ["refundWaitDays", "refundWindowDays"], ["returnWaitDays", "returnWindowDays"], ["inboundWaitDays", "inboundWindowDays"]] as const) {
    if (out[c] < out[w]) out[c] = out[w];
  }
  return out;
}

/* ===================== inputs ===================== */

export interface InboundShipment {
  shipmentId: string;
  /** FBA15… : the ID the ledger's Receipts carry as their reference. */
  confirmationId: string | null;
  /** The v2024 plan; null for a shipment read from Fulfillment Inbound v0. */
  planId: string | null; name: string | null; status: string | null;
  /** v2024: received comes from the ledger's receipts. v0: from Amazon's QuantityReceived per SKU. */
  source?: "v2024" | "v0";
  /** quantity: units shipped; received: v0's QuantityReceived. */
  items: { fnsku: string | null; msku: string | null; asin: string | null; quantity: number; received?: number }[];
}
export interface RefundLine { orderId: string; sku: string | null; postedAt: string; quantity: number }
export interface SaleLine { sku: string | null; postedAt: string; quantity: number; principal: number; fbaFee: number }

export interface CheckInputs {
  now: Date;
  settings: ReimbSettings;
  ledger: LedgerRow[];
  reimbursements: ReimbRow[];
  returns: ReturnRow[];
  refunds: RefundLine[];
  sales: SaleLine[];
  /** Null: the inbound check can't run (the API isn't available to the app). */
  inbound: InboundShipment[] | null;
  /** Unit cost from Stock, by SKU or else ASIN. */
  unitCost?: { bySku: Map<string, number>; byAsin: Map<string, number> };
  /** Your size and weight as set in WS (the product's Ads settings), by SKU or ASIN: the fee check's context. */
  dims?: Map<string, string>;
}

export interface Evidence {
  summary: string;
  /** Labelled IDs and dates: reference IDs, orders, shipments, reimbursements, FCs. */
  facts: { label: string; value: string }[];
}

export interface Candidate {
  key: string; type: ClaimType; asin: string | null; fnsku: string | null; sku: string | null;
  /** Units still owed after netting (0: settled). */
  units: number;
  eventDate: string; claimFrom: string; deadline: string | null;
  /** claim: open to file now; waiting: in the waiting period; expired: past the deadline; settled: nothing left. */
  state: "claim" | "waiting" | "expired" | "settled";
  netted: { found: number; returned: number; reimbursed: number; reimbursementIds: string[] };
  unitPrice: number | null; unitCost: number | null;
  /** Units × your average sale price (the fee check: the extra fee × units). */
  value: number;
  evidence: Evidence;
  /** Set: shown "For review" (not counted as owed), with why. */
  review?: string;
}

/* ===================== helpers ===================== */

const DAY = 86_400_000;
const ukToday = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
export const addDaysTo = (date: string, n: number) => new Date(Date.parse(`${date.slice(0, 10)}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const r2 = (n: number) => Math.round(n * 100) / 100;
const up = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();
const typeKey = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** Ledger adjustment reason codes (Amazon's inventory adjustment codes). */
export const LOST_CODES = ["M", "5"];
export const DAMAGED_CODES = ["E", "6", "7", "Q"];
export const FOUND_CODES = ["F"];
/** Reimbursement reasons by check. */
const isWarehouseReason = (r: string | null) => /(lost|damaged)[_ :-]*warehouse|warehouse[_ :-]*(lost|damaged)/i.test(r ?? "");
const isInboundReason = (r: string | null) => /inbound/i.test(r ?? "");
/** Returns the warehouse or carrier damaged rather than the customer. */
export const AMAZON_SIDE_DISPOSITIONS = ["CARRIER_DAMAGED", "DISTRIBUTOR_DAMAGED"];
export const AMAZON_SIDE_REASONS = ["DAMAGED_BY_FC", "DAMAGED_BY_CARRIER"];

/** The dates and state of a claim from its event date and its wait and window. */
export function dating(eventDate: string, wait: number, window: number | null, units: number, now: Date): Pick<Candidate, "claimFrom" | "deadline" | "state"> {
  const claimFrom = addDaysTo(eventDate, wait);
  const deadline = window == null ? null : addDaysTo(eventDate, window);
  const today = ukToday(now);
  const state = units <= 0 ? "settled" : today < claimFrom ? "waiting" : deadline && today > deadline ? "expired" : "claim";
  return { claimFrom, deadline, state };
}

/** Each SKU's average sale price (principal ÷ units over every sale read), with the SKU → ASIN and FNSKU maps. */
function catalogue(x: CheckInputs) {
  const price = new Map<string, { sum: number; units: number }>();
  for (const s of x.sales) {
    if (!s.sku || s.quantity <= 0) continue;
    const p = price.get(s.sku) ?? { sum: 0, units: 0 };
    p.sum += s.principal; p.units += s.quantity;
    price.set(s.sku, p);
  }
  const asinOf = new Map<string, string>(), fnskuOfSku = new Map<string, string>(), skuOfFnsku = new Map<string, string>(), asinOfFnsku = new Map<string, string>();
  for (const l of x.ledger) {
    if (l.msku && l.asin) asinOf.set(l.msku, l.asin);
    if (l.msku) { fnskuOfSku.set(l.msku, l.fnsku); skuOfFnsku.set(l.fnsku, l.msku); }
    if (l.asin) asinOfFnsku.set(l.fnsku, l.asin);
  }
  for (const r of [...x.returns, ...x.reimbursements]) {
    if (r.sku && r.asin && !asinOf.has(r.sku)) asinOf.set(r.sku, r.asin);
    if (r.sku && r.fnsku) { if (!fnskuOfSku.has(r.sku)) fnskuOfSku.set(r.sku, r.fnsku); if (!skuOfFnsku.has(r.fnsku)) skuOfFnsku.set(r.fnsku, r.sku); }
    if (r.fnsku && r.asin && !asinOfFnsku.has(r.fnsku)) asinOfFnsku.set(r.fnsku, r.asin);
  }
  const priceByAsin = new Map<string, { sum: number; units: number }>();
  for (const [sku, p] of price) {
    const a = asinOf.get(sku);
    if (!a) continue;
    const q = priceByAsin.get(a) ?? { sum: 0, units: 0 };
    q.sum += p.sum; q.units += p.units;
    priceByAsin.set(a, q);
  }
  const unitPrice = (sku: string | null, asin: string | null) => {
    const p = (sku && price.get(sku)) || (asin && priceByAsin.get(asin)) || null;
    return p && p.units > 0 && p.sum > 0 ? r2(p.sum / p.units) : null;
  };
  const unitCost = (sku: string | null, asin: string | null) => (sku != null ? x.unitCost?.bySku.get(sku) : undefined) ?? (asin != null ? x.unitCost?.byAsin.get(asin) : undefined) ?? null;
  return { asinOf, fnskuOfSku, skuOfFnsku, asinOfFnsku, unitPrice, unitCost };
}

/* ===================== the checks ===================== */

/**
 * 1. Lost or damaged in a warehouse: the ledger's lost and damaged adjustments per FNSKU, less the
 * units found later and the warehouse reimbursements approved on or after the loss (oldest loss first;
 * a reversed reimbursement gives its units back).
 */
function lostDamaged(x: CheckInputs, cat: ReturnType<typeof catalogue>): Candidate[] {
  type Loss = { fnsku: string; date: string; kind: "lost" | "damaged"; units: number; found: number; reimbursed: number; reimbIds: string[]; refs: Set<string>; fcs: Set<string>; codes: Set<string> };
  const byFnsku = new Map<string, Loss[]>();
  const found = new Map<string, { date: string; units: number }[]>();
  for (const l of x.ledger) {
    if (typeKey(l.eventType) !== "adjustments") continue;
    const code = up(l.reason);
    if (l.quantity < 0 && (LOST_CODES.includes(code) || DAMAGED_CODES.includes(code))) {
      const kind = LOST_CODES.includes(code) ? "lost" : "damaged";
      const list = byFnsku.get(l.fnsku) ?? [];
      let g = list.find((z) => z.date === l.date && z.kind === kind);
      if (!g) list.push((g = { fnsku: l.fnsku, date: l.date, kind, units: 0, found: 0, reimbursed: 0, reimbIds: [], refs: new Set(), fcs: new Set(), codes: new Set() }));
      g.units += -l.quantity;
      if (l.referenceId) g.refs.add(l.referenceId);
      if (l.fc) g.fcs.add(l.fc);
      g.codes.add(code);
      byFnsku.set(l.fnsku, list);
    } else if (l.quantity > 0 && FOUND_CODES.includes(code)) {
      found.set(l.fnsku, [...(found.get(l.fnsku) ?? []), { date: l.date, units: l.quantity }]);
    }
  }
  const out: Candidate[] = [];
  for (const [fnsku, losses] of byFnsku) {
    losses.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
    const open = (l: Loss) => l.units - l.found - l.reimbursed;
    // Found units net the oldest earlier loss first.
    for (const f of (found.get(fnsku) ?? []).sort((a, b) => a.date.localeCompare(b.date))) {
      let left = f.units;
      for (const l of losses) { if (left <= 0) break; if (l.date > f.date) continue; const t = Math.min(left, open(l)); if (t > 0) { l.found += t; left -= t; } }
    }
    // Warehouse reimbursements, in approval order; a reversal (negative) takes back from the latest.
    const reimbs = x.reimbursements.filter((r) => r.fnsku === fnsku && isWarehouseReason(r.reason)).sort((a, b) => a.approvalDate.localeCompare(b.approvalDate));
    for (const r of reimbs) {
      const d = r.approvalDate.slice(0, 10);
      if (r.qtyTotal > 0) {
        let left = r.qtyTotal;
        for (const l of losses) {
          if (left <= 0) break;
          if (l.date > d) continue;
          const t = Math.min(left, open(l));
          if (t > 0) { l.reimbursed += t; left -= t; if (!l.reimbIds.includes(r.reimbursementId)) l.reimbIds.push(r.reimbursementId); }
        }
      } else if (r.qtyTotal < 0) {
        let back = -r.qtyTotal;
        for (const l of [...losses].reverse()) { if (back <= 0) break; const t = Math.min(back, l.reimbursed); if (t > 0) { l.reimbursed -= t; back -= t; } }
      }
    }
    for (const l of losses) {
      const units = Math.max(0, open(l));
      const sku = cat.skuOfFnsku.get(fnsku) ?? null, asin = cat.asinOfFnsku.get(fnsku) ?? (sku ? cat.asinOf.get(sku) ?? null : null);
      const price = cat.unitPrice(sku, asin);
      const parts = [`${l.units} unit${l.units === 1 ? "" : "s"} recorded ${l.kind} (code ${[...l.codes].join(", ")}) on ${l.date}`];
      if (l.found) parts.push(`${l.found} found later`);
      if (l.reimbursed) parts.push(`${l.reimbursed} reimbursed (${l.reimbIds.join(", ")})`);
      out.push({
        key: `lost_damaged:${fnsku}:${l.date}:${l.kind}`, type: "lost_damaged", asin, fnsku, sku, units,
        ...dating(l.date, x.settings.lostWaitDays, x.settings.lostWindowDays, units, x.now),
        eventDate: l.date, netted: { found: l.found, returned: 0, reimbursed: l.reimbursed, reimbursementIds: l.reimbIds },
        unitPrice: price, unitCost: cat.unitCost(sku, asin), value: r2(units * (price ?? 0)),
        evidence: {
          summary: `${parts.join("; ")}. ${units} still unaccounted for.`,
          facts: [
            { label: "Ledger date", value: l.date },
            ...(l.fcs.size ? [{ label: "Fulfilment centre", value: [...l.fcs].join(", ") }] : []),
            // The ledger's Reference ID isn't the portal's TRID (the 14 Nov 2026 unit: 20020787920698 in the ledger, 20020787920701 in the portal).
            ...(l.refs.size ? [{ label: "Ledger reference ID (not the TRID)", value: [...l.refs].join(", ") }] : []),
            ...(l.reimbIds.length ? [{ label: "Reimbursement ID", value: l.reimbIds.join(", ") }] : []),
          ],
        },
      });
    }
  }
  return out;
}

/**
 * 2. Refunded but not returned: a refunded order line (Finances) with no return received (the returns
 * report, or the ledger's customer returns for the order) and no reimbursement for the order, once
 * the waiting period is over. FBA SKUs only (SKUs Amazon's ledger or returns know).
 */
function refundNotReturned(x: CheckInputs, cat: ReturnType<typeof catalogue>): Candidate[] {
  const fba = new Set<string>([...x.ledger.map((l) => l.msku), ...x.returns.map((r) => r.sku), ...x.reimbursements.map((r) => r.sku)].filter((s): s is string => !!s));
  const groups = new Map<string, { orderId: string; sku: string; units: number; first: string }>();
  for (const r of x.refunds) {
    if (!r.sku || !fba.has(r.sku) || !r.orderId) continue;
    const k = `${r.orderId}|${r.sku}`;
    const g = groups.get(k) ?? { orderId: r.orderId, sku: r.sku, units: 0, first: r.postedAt };
    g.units += Math.abs(r.quantity) || 1;
    if (r.postedAt < g.first) g.first = r.postedAt;
    groups.set(k, g);
  }
  const out: Candidate[] = [];
  for (const g of groups.values()) {
    const fnsku = cat.fnskuOfSku.get(g.sku) ?? null;
    const sameItem = (sku: string | null, fn: string | null) => sku === g.sku || (fnsku != null && fn === fnsku);
    const fromReport = x.returns.filter((r) => r.orderId === g.orderId && sameItem(r.sku, r.fnsku)).reduce((a, r) => a + r.quantity, 0);
    const fromLedger = x.ledger.filter((l) => typeKey(l.eventType) === "customerreturns" && l.referenceId === g.orderId && sameItem(l.msku, l.fnsku) && l.quantity > 0).reduce((a, l) => a + l.quantity, 0);
    const returned = Math.max(fromReport, fromLedger);
    const reimbs = x.reimbursements.filter((r) => r.orderId === g.orderId && sameItem(r.sku, r.fnsku));
    const reimbursed = Math.max(0, reimbs.reduce((a, r) => a + r.qtyTotal, 0));
    const units = Math.max(0, g.units - Math.min(g.units, returned) - reimbursed);
    const date = g.first.slice(0, 10);
    const asin = cat.asinOf.get(g.sku) ?? null;
    const price = cat.unitPrice(g.sku, asin);
    out.push({
      key: `refund_not_returned:${g.orderId}:${g.sku}`, type: "refund_not_returned", asin, fnsku, sku: g.sku, units,
      ...dating(date, x.settings.refundWaitDays, x.settings.refundWindowDays, units, x.now),
      eventDate: date, netted: { found: 0, returned: Math.min(g.units, returned), reimbursed, reimbursementIds: [...new Set(reimbs.map((r) => r.reimbursementId))] },
      unitPrice: price, unitCost: cat.unitCost(g.sku, asin), value: r2(units * (price ?? 0)),
      evidence: {
        summary: `Order ${g.orderId}: ${g.units} unit${g.units === 1 ? "" : "s"} refunded on ${date}; ${returned} returned to Amazon; ${reimbursed} reimbursed. ${units} not returned and not reimbursed.`,
        facts: [
          { label: "Order ID", value: g.orderId }, { label: "Refund date", value: date },
          ...(reimbs.length ? [{ label: "Reimbursement ID", value: [...new Set(reimbs.map((r) => r.reimbursementId))].join(", ") }] : []),
        ],
      },
    });
  }
  return out;
}

/**
 * 3. Returned but not restocked correctly, for your review: returns marked damaged where the
 * disposition or reason points at Amazon's side (carrier or warehouse damage), not the customer.
 * A reimbursement for the order, or a status saying reimbursed, settles it.
 */
function returnDamage(x: CheckInputs, cat: ReturnType<typeof catalogue>): Candidate[] {
  const out: Candidate[] = [];
  for (const r of x.returns) {
    const disp = up(r.disposition), reason = up(r.reason);
    const customer = disp === "CUSTOMER_DAMAGED";
    const amazonSide = AMAZON_SIDE_DISPOSITIONS.includes(disp) || (customer && AMAZON_SIDE_REASONS.includes(reason));
    if (!amazonSide) continue;
    const reimbs = x.reimbursements.filter((z) => r.orderId && z.orderId === r.orderId && (z.sku === r.sku || (r.fnsku != null && z.fnsku === r.fnsku)));
    const statusReimbursed = /reimburs/i.test(r.status ?? "");
    const reimbursed = statusReimbursed ? r.quantity : Math.max(0, reimbs.reduce((a, z) => a + z.qtyTotal, 0));
    const units = Math.max(0, r.quantity - reimbursed);
    const sku = r.sku ?? (r.fnsku ? cat.skuOfFnsku.get(r.fnsku) ?? null : null);
    // Amazon counts a customer-return claim from the refund (or replacement): the order's first refund for the
    // item when it's in the data, else the return date.
    const refundedAt = x.refunds.filter((z) => r.orderId && z.orderId === r.orderId && (!sku || z.sku === sku)).map((z) => z.postedAt).sort()[0];
    const date = (refundedAt ?? r.returnDate).slice(0, 10);
    const asin = r.asin ?? (sku ? cat.asinOf.get(sku) ?? null : null);
    const price = cat.unitPrice(sku, asin);
    out.push({
      key: `return_damage:${r.rowKey}`, type: "return_damage", asin, fnsku: r.fnsku, sku, units,
      ...dating(date, x.settings.returnWaitDays, x.settings.returnWindowDays, units, x.now),
      eventDate: date, netted: { found: 0, returned: 0, reimbursed, reimbursementIds: [...new Set(reimbs.map((z) => z.reimbursementId))] },
      unitPrice: price, unitCost: cat.unitCost(sku, asin), value: r2(units * (price ?? 0)),
      evidence: {
        summary: customer
          ? `Return of order ${r.orderId ?? "?"} on ${date}: disposition ${disp}, reason ${reason || "?"}${r.status ? `, status ${r.status}` : ""}. For review: the reason names the warehouse or carrier, but a customer-damaged disposition is usually reconciled by Amazon as ineligible. Check the unit in Amazon's portal before filing.`
          : `Return of order ${r.orderId ?? "?"} on ${date}: disposition ${disp || "?"}, reason ${reason || "?"}${r.status ? `, status ${r.status}` : ""}. The disposition records carrier or warehouse damage, not the customer.`,
        facts: [
          ...(r.orderId ? [{ label: "Order ID", value: r.orderId }] : []), { label: "Return date", value: date },
          ...(r.lpn ? [{ label: "License plate number", value: r.lpn }] : []), ...(r.fc ? [{ label: "Fulfilment centre", value: r.fc }] : []),
        ],
      },
      ...(customer ? { review: "Customer-damaged disposition: Amazon usually rules it ineligible. Check the unit in its portal" } : {}),
    });
  }
  return out;
}

/**
 * 4. Inbound shortfall: a closed shipment whose units received are fewer than shipped, less inbound
 * reimbursements for the FNSKU (oldest first; the reimbursements report has no shipment ID, so they're
 * matched by FNSKU). Received: v2024 shipments, the ledger's Receipts with the shipment's ID; v0
 * shipments, Amazon's QuantityReceived per SKU. Dated from the last receipt in the ledger (a shipment
 * with none can't be dated and is left out).
 */
function inboundShortfall(x: CheckInputs, cat: ReturnType<typeof catalogue>): Candidate[] {
  if (!x.inbound) return [];
  type Short = { s: InboundShipment; ref: string; fnsku: string; shipped: number; received: number; last: string; reimbursed: number; ids: string[] };
  const shorts: Short[] = [];
  for (const s of x.inbound) {
    if (up(s.status) !== "CLOSED") continue;
    const refs = [s.confirmationId, s.shipmentId].filter((r): r is string => !!r);
    const receipts = x.ledger.filter((l) => typeKey(l.eventType) === "receipts" && l.referenceId != null && refs.includes(l.referenceId));
    if (!receipts.length) continue;
    const last = receipts.map((l) => l.date).sort().at(-1)!;
    const shipped = new Map<string, number>();
    for (const i of s.items) {
      const fn = i.fnsku ?? (i.msku ? cat.fnskuOfSku.get(i.msku) ?? null : null);
      if (fn) shipped.set(fn, (shipped.get(fn) ?? 0) + i.quantity);
    }
    // v0 gives what Amazon received per SKU; v2024 doesn't, so its receipts come from the ledger.
    const v0Received = new Map<string, number>();
    if (s.source === "v0") for (const i of s.items) {
      const fn = i.fnsku ?? (i.msku ? cat.fnskuOfSku.get(i.msku) ?? null : null);
      if (fn) v0Received.set(fn, (v0Received.get(fn) ?? 0) + (i.received ?? 0));
    }
    for (const [fnsku, n] of shipped) {
      const received = s.source === "v0" ? v0Received.get(fnsku) ?? 0 : receipts.filter((l) => l.fnsku === fnsku).reduce((a, l) => a + l.quantity, 0);
      if (received < n) shorts.push({ s, ref: s.confirmationId ?? s.shipmentId, fnsku, shipped: n, received, last, reimbursed: 0, ids: [] });
    }
  }
  shorts.sort((a, b) => a.last.localeCompare(b.last));
  for (const fnsku of new Set(shorts.map((z) => z.fnsku))) {
    const mine = shorts.filter((z) => z.fnsku === fnsku);
    for (const r of x.reimbursements.filter((z) => z.fnsku === fnsku && isInboundReason(z.reason)).sort((a, b) => a.approvalDate.localeCompare(b.approvalDate))) {
      let left = r.qtyTotal;
      for (const z of mine) {
        if (left <= 0) break;
        const t = Math.min(left, z.shipped - z.received - z.reimbursed);
        if (t > 0) { z.reimbursed += t; left -= t; if (!z.ids.includes(r.reimbursementId)) z.ids.push(r.reimbursementId); }
      }
    }
  }
  return shorts.map((z) => {
    const units = Math.max(0, z.shipped - z.received - z.reimbursed);
    const sku = cat.skuOfFnsku.get(z.fnsku) ?? z.s.items.find((i) => i.fnsku === z.fnsku)?.msku ?? null;
    const asin = cat.asinOfFnsku.get(z.fnsku) ?? z.s.items.find((i) => i.fnsku === z.fnsku)?.asin ?? null;
    const price = cat.unitPrice(sku, asin);
    return {
      key: `inbound_shortfall:${z.ref}:${z.fnsku}`, type: "inbound_shortfall" as const, asin, fnsku: z.fnsku, sku, units,
      ...dating(z.last, x.settings.inboundWaitDays, x.settings.inboundWindowDays, units, x.now),
      eventDate: z.last, netted: { found: 0, returned: 0, reimbursed: z.reimbursed, reimbursementIds: z.ids },
      unitPrice: price, unitCost: cat.unitCost(sku, asin), value: r2(units * (price ?? 0)),
      evidence: {
        summary: `Shipment ${z.ref}${z.s.name ? ` (${z.s.name})` : ""}: ${z.shipped} shipped, ${z.received} received (last receipt ${z.last})${z.reimbursed ? `, ${z.reimbursed} reimbursed (matched by FNSKU)` : ""}. ${units} short.`,
        facts: [
          { label: "Shipment ID", value: z.ref },
          ...(z.s.planId ? [{ label: "Inbound plan", value: z.s.planId }] : []),
          { label: "Source", value: z.s.source === "v0" ? "Fulfillment Inbound v0: QuantityShipped vs QuantityReceived" : "Inbound plan items vs the ledger's receipts" },
          { label: "Last receipt", value: z.last },
          { label: "Reimbursements", value: "Matched by FNSKU: Amazon's reimbursements report has no shipment ID" },
          ...(z.ids.length ? [{ label: "Reimbursement ID", value: z.ids.join(", ") }] : []),
        ],
      },
    };
  });
}

/**
 * 5. Fee check (a flag, not a claim): a SKU's FBA fee per unit rising between months (Finances) by more
 * than the setting, though your listed size and weight haven't changed. Amazon's own fee changes
 * (usually once a year) do this too; Fee Preview in Seller Central shows the size Amazon measured.
 */
function feeChange(x: CheckInputs, cat: ReturnType<typeof catalogue>): Candidate[] {
  const bySku = new Map<string, Map<string, { fee: number; units: number }>>();
  for (const s of x.sales) {
    if (!s.sku || s.quantity <= 0 || !s.fbaFee) continue;
    const m = bySku.get(s.sku) ?? new Map();
    const k = s.postedAt.slice(0, 7);
    const v = m.get(k) ?? { fee: 0, units: 0 };
    v.fee += Math.abs(s.fbaFee); v.units += s.quantity;
    m.set(k, v);
    bySku.set(s.sku, m);
  }
  const out: Candidate[] = [];
  for (const [sku, months] of bySku) {
    const list = [...months.entries()].filter(([, v]) => v.units >= Math.max(1, x.settings.feeMinUnits)).sort(([a], [b]) => a.localeCompare(b)).map(([m, v]) => ({ m, per: v.fee / v.units, units: v.units }));
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      const diff = b.per - a.per;
      if (diff < 0.05 || diff / a.per * 100 <= x.settings.feeChangePct) continue;
      // Units at the new fee: this month and the following ones until it changes again.
      let units = b.units;
      for (let j = i + 1; j < list.length && Math.abs(list[j].per - b.per) / b.per * 100 <= x.settings.feeChangePct; j++) units += list[j].units;
      const asin = cat.asinOf.get(sku) ?? null;
      const date = `${b.m}-01`;
      const dims = x.dims?.get(sku) ?? (asin ? x.dims?.get(asin) : undefined);
      out.push({
        key: `fee_change:${sku}:${b.m}`, type: "fee_change", asin, fnsku: cat.fnskuOfSku.get(sku) ?? null, sku, units,
        claimFrom: date, deadline: null, state: "claim",
        eventDate: date, netted: { found: 0, returned: 0, reimbursed: 0, reimbursementIds: [] },
        unitPrice: r2(diff), unitCost: cat.unitCost(sku, asin), value: r2(diff * units),
        evidence: {
          summary: `FBA fee per unit £${a.per.toFixed(2)} in ${a.m}, £${b.per.toFixed(2)} in ${b.m} (+£${diff.toFixed(2)}, ${Math.round(diff / a.per * 100)}%), on ${units} unit${units === 1 ? "" : "s"} since.${dims ? ` Your size and weight in WS: ${dims}.` : ""} Check Fee Preview in Seller Central for the size Amazon measured; Amazon's yearly fee changes raise it too.`,
          facts: [{ label: "Before", value: `${a.m}: £${a.per.toFixed(2)} a unit` }, { label: "After", value: `${b.m}: £${b.per.toFixed(2)} a unit` }],
        },
      });
    }
  }
  return out;
}

/** Every check's candidates (settled, waiting and expired ones too: the server keeps statuses in step). */
export function runChecks(x: CheckInputs): Candidate[] {
  const cat = catalogue(x);
  return [...lostDamaged(x, cat), ...refundNotReturned(x, cat), ...returnDamage(x, cat), ...inboundShortfall(x, cat), ...feeChange(x, cat)]
    .sort((a, b) => b.value - a.value || (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999"));
}

/* ===================== keeping statuses in step ===================== */

export interface ClaimRow {
  id: string; claim_key: string; status: ClaimStatus; case_id: string | null; filed_at: string | null; reimbursement_id: string | null;
}
export interface Reconciled {
  /** Rows to write (new ones open, or review when the candidate is for review), with any status change. */
  upserts: { candidate: Candidate; status?: ClaimStatus; statusReason?: string | null; reimbursementId?: string | null; reimbursedAt?: string | null }[];
  /** Open rows no longer a claim (found, returned, past the deadline, or no longer in the data). */
  deletes: string[];
  counts: { claims: number; waiting: number; expired: number; settled: number };
}

/**
 * New candidates become Open; a Filed (or Open) claim that a reimbursement settles becomes Reimbursed
 * (its case ID matched first, else the reimbursement that netted it); one settled without a
 * reimbursement (found or returned) is removed when Open, or Dismissed with the reason when Filed.
 * Open claims past their deadline are removed; Filed, Reimbursed and Dismissed ones are never removed.
 */
export function reconcile(existing: ClaimRow[], candidates: Candidate[], reimbursements: ReimbRow[], now: Date): Reconciled {
  const at = now.toISOString();
  const byKey = new Map(existing.map((e) => [e.claim_key, e]));
  const seen = new Set<string>();
  const out: Reconciled = { upserts: [], deletes: [], counts: { claims: 0, waiting: 0, expired: 0, settled: 0 } };
  const byCase = new Map(reimbursements.filter((r) => r.caseId).map((r) => [r.caseId!, r]));
  for (const c of candidates) {
    seen.add(c.key);
    const ex = byKey.get(c.key);
    out.counts[c.state === "claim" ? "claims" : c.state]++;
    const caseHit = ex?.status === "filed" && ex.case_id ? byCase.get(ex.case_id) : undefined;
    if (caseHit) { out.upserts.push({ candidate: c, status: "reimbursed", reimbursementId: caseHit.reimbursementId, reimbursedAt: at, statusReason: `Reimbursement ${caseHit.reimbursementId} for case ${ex!.case_id}` }); continue; }
    const unsent = (st: ClaimStatus | undefined) => st === "open" || st === "review";
    if (c.state === "settled") {
      if (!ex || (!unsent(ex.status) && ex.status !== "filed")) { if (ex) out.upserts.push({ candidate: c }); continue; }
      const rid = c.netted.reimbursementIds.at(-1);
      if (rid) out.upserts.push({ candidate: c, status: "reimbursed", reimbursementId: rid, reimbursedAt: at, statusReason: `Reimbursement ${rid}` });
      else if (unsent(ex.status)) out.deletes.push(ex.id);
      else out.upserts.push({ candidate: c, status: "dismissed", statusReason: "Settled without a reimbursement: the units were found or returned (automatic)" });
      continue;
    }
    if (c.state === "claim") {
      // An open claim the checks now put up for review moves to review (and back); yours (filed, dismissed…) stay.
      const want: ClaimStatus = c.review ? "review" : "open";
      out.upserts.push(ex && unsent(ex.status) && ex.status !== want ? { candidate: c, status: want, statusReason: c.review ?? null } : { candidate: c });
      continue;
    }
    // Waiting or past the deadline: kept only when it's already yours to track.
    if (!ex) continue;
    if (c.state === "expired" && unsent(ex.status)) out.deletes.push(ex.id);
    else out.upserts.push({ candidate: c });
  }
  for (const e of existing) {
    if (seen.has(e.claim_key)) continue;
    if (e.status === "filed" && e.case_id && byCase.get(e.case_id)) continue; // handled when it's seen; out of the data now: left as is
    if (e.status === "open" || e.status === "review") out.deletes.push(e.id);
  }
  return out;
}

/* ===================== the case text ===================== */

export interface CaseInput { type: ClaimType; asin: string | null; fnsku: string | null; sku: string | null; units: number; event_date: string; evidence: Evidence; trid?: string | null }

/** Whether the case form will want a TRID this claim doesn't have yet. */
export const needsTrid = (c: Pick<CaseInput, "type" | "trid">) => TRID_TYPES.includes(c.type) && !c.trid;

/** A short, factual Seller Central case message with the IDs (you file it yourself). */
export function caseText(c: CaseInput): string {
  const item = [c.asin && `ASIN ${c.asin}`, c.fnsku && `FNSKU ${c.fnsku}`, c.sku && `SKU ${c.sku}`].filter(Boolean).join(", ");
  const tridLine = TRID_TYPES.includes(c.type)
    ? [c.trid ? `- Transaction item ID (TRID): ${c.trid}` : `- Transaction item ID (TRID): [fetch it from the Inventory Defect and Reimbursement portal before filing: ${PORTAL_URL}]`]
    : [];
  const facts = [...tridLine, ...c.evidence.facts.map((f) => `- ${f.label}: ${f.value}`)].join("\n");
  const ask: Record<ClaimType, string> = {
    lost_damaged: `Please investigate and reimburse the ${c.units} unit${c.units === 1 ? "" : "s"} that the inventory ledger shows as lost or damaged in your fulfilment centre and that haven't been found or reimbursed.`,
    refund_not_returned: `The customer was refunded, but the inventory hasn't been returned to my FBA stock and no reimbursement has been issued. Please reimburse the ${c.units} unit${c.units === 1 ? "" : "s"}.`,
    return_damage: `The return's disposition indicates damage by the carrier or in your fulfilment centre rather than by the customer. Please review it and reimburse the ${c.units} unit${c.units === 1 ? "" : "s"} if so.`,
    inbound_shortfall: `This shipment is closed with fewer units received than shipped. Please investigate and reimburse the ${c.units} missing unit${c.units === 1 ? "" : "s"}.`,
    fee_change: `The FBA fulfilment fee per unit for this item rose although its dimensions and weight haven't changed on my side. Please check the item's measured dimensions and weight and refund any overcharged fees.`,
  };
  return [`Hello,`, ``, `${CLAIM_LABEL[c.type]}: ${item}.`, ``, c.evidence.summary, ``, facts, ``, ask[c.type], ``, `Thank you.`].join("\n").replace(/\n{3,}/g, "\n\n");
}
