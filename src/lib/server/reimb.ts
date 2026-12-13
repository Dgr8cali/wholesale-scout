import "server-only";
/**
 * The FBA reimbursement finder (step 7.2): read-only. WS pulls Amazon's inventory ledger,
 * reimbursements and customer returns (SP-API reports), and inbound shipments (Fulfillment Inbound
 * v2024-03-20) when the app is allowed them, stores the raw rows deduplicated on Amazon's IDs, and
 * recomputes the possible claims (lib/reimb/checks). You file a case yourself in Seller Central and
 * mark it Filed; WS marks it Reimbursed when a matching reimbursement appears. Nothing is ever sent
 * to Amazon but report requests and reads.
 *
 * advanceReimbursements on each watchdog tick (every 5 minutes): the first pass backfills 18 months, then a
 * daily pass from 05:45 UK re-reads the recent weeks. Three createReport calls a tick at most (the
 * watchdog ticks every 5 minutes; Amazon allows about one a minute, shared with the other report pulls).
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import { CLAIM_LABEL, CLAIM_TYPES, caseText, isTrid, mergeReimbSettings, needsTrid, reconcile, runChecks, type Candidate, type ClaimRow, type ClaimStatus, type ClaimType, type Evidence, type InboundShipment, type ReimbSettings } from "../reimb/checks";
import { parseLedger, parseReimbursements, parseReturns, type LedgerRow, type ReimbRow, type ReturnRow } from "../reimb/parse";
import { getSpApi, isSpTokenRejected, SpApiError, type SpApiClient } from "../spapi/client";
import { chunks, db, must, selectAll } from "./db";
import { appUrl, escapeHtml } from "./email";
import { notify } from "./notify";

const DAY = 86_400_000;
/** @amazon-rule reports.retention */
export const BACKFILL_DAYS = 548; // 18 months
/** The daily pass starts from 05:45 UK. */
export const DAILY_AT = 5 * 60 + 45;
/** The weekly email (Monday) waits until 08:00 UK, after the daily pass. */
export const WEEKLY_AT = 8 * 60;
const LEASE_MS = 5 * 60_000;
/** createReport calls a tick (the watchdog ticks every 5 minutes). */
export const REQUESTS_PER_TICK = 3;
/** After Amazon throttles a report request (429), no new request for this long (polling carries on). */
export const THROTTLE_BACKOFF_MS = 30 * 60_000;
/** A report Amazon hasn't finished in this long is given up (the next pass asks again). */
const REPORT_TIMEOUT_MS = 3 * 3_600_000;
const iso = (d: Date) => d.toISOString();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);
const dayStart = (t: number) => new Date(Math.floor(t / DAY) * DAY);

export const REPORT_KINDS = ["ledger", "reimbursements", "returns"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const REPORT: Record<ReportKind, { type: string; label: string; backfillWindowDays: number; dailyDays: number }> = {
  ledger: { type: "GET_LEDGER_DETAIL_VIEW_DATA", label: "Inventory ledger", backfillWindowDays: 31, dailyDays: 14 },
  reimbursements: { type: "GET_FBA_REIMBURSEMENTS_DATA", label: "Reimbursements", backfillWindowDays: 92, dailyDays: 60 },
  returns: { type: "GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA", label: "Customer returns", backfillWindowDays: 92, dailyDays: 60 },
};

export interface ReimbSync {
  backfilled_at: string | null; last_daily_on: string | null; pass: string | null; pass_started_at: string | null; last_pass_finished_at: string | null;
  last_error: string | null; unavailable: Record<string, string>; stats: ReimbStats; last_weekly_on: string | null; lease_until: string | null;
}
export interface ReimbStats {
  /** Rows read per source on the last finished pass, and stored in all. */
  lastPass?: Record<string, number>;
  stored?: Record<string, number>;
  claims?: { claims: number; waiting: number; expired: number; settled: number };
  computedAt?: string;
  /** Inbound shipments read at (once a pass) and how many. */
  inboundPulledAt?: string;
  inboundRows?: number;
  /** Fulfillment Inbound v0 read through to the end at (the shipments v2024 doesn't have), and how many it stored. */
  inboundV0At?: string;
  inboundV0Rows?: number;
  /** Amazon throttled a report kind's createReport (or Inbound v0, "inboundV0"): no new request of it before this time. */
  throttled?: Partial<Record<ReportKind | "inboundV0", string>>;
}
const EMPTY: ReimbSync = { backfilled_at: null, last_daily_on: null, pass: null, pass_started_at: null, last_pass_finished_at: null, last_error: null, unavailable: {}, stats: {}, last_weekly_on: null, lease_until: null };

async function state(): Promise<ReimbSync> {
  const r = must(await db().from("reimb_sync").select("*").eq("id", 1).maybeSingle(), "reimbursement sync") as ReimbSync | null;
  return { ...EMPTY, ...(r ?? {}), unavailable: r?.unavailable ?? {}, stats: r?.stats ?? {} };
}
async function patch(p: Partial<ReimbSync>) {
  must(await db().from("reimb_sync").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "reimbursement sync");
}

/* ===================== settings ===================== */

export async function reimbSettings(): Promise<ReimbSettings> {
  const r = await db().from("reimb_settings").select("settings").eq("id", 1).maybeSingle();
  return mergeReimbSettings(r.error ? null : (r.data as { settings?: unknown } | null)?.settings);
}
export async function saveReimbSettings(x: unknown): Promise<ReimbSettings> {
  const s = mergeReimbSettings({ ...(await reimbSettings()), ...(x && typeof x === "object" ? x : {}) });
  must(await db().from("reimb_settings").upsert({ id: 1, settings: s, updated_at: iso(new Date()) }, { onConflict: "id" }), "reimbursement settings");
  // The deadlines follow the settings straight away.
  await recomputeClaims().catch((e) => console.warn(`[reimb] recompute after settings: ${msg(e)}`));
  return s;
}

/* ===================== the report queue ===================== */

/** The report windows for a pass: the backfill in month (ledger) or quarter windows, the daily pass in one window each. */
export function passWindows(pass: "backfill" | "daily", now: Date): { kind: ReportKind; start: Date; end: Date }[] {
  const out: { kind: ReportKind; start: Date; end: Date }[] = [];
  const end = new Date(now.getTime() - 5 * 60_000);
  for (const kind of REPORT_KINDS) {
    const c = REPORT[kind];
    if (pass === "daily") { out.push({ kind, start: dayStart(now.getTime() - c.dailyDays * DAY), end }); continue; }
    // Newest first, so the recent (the claims still in their window) come in first.
    let to = end;
    const from = dayStart(now.getTime() - BACKFILL_DAYS * DAY);
    while (to > from) {
      const start = new Date(Math.max(from.getTime(), dayStart(to.getTime() - c.backfillWindowDays * DAY).getTime()));
      out.push({ kind, start, end: to });
      to = start;
    }
  }
  // Interleave the kinds so each source has data early.
  return out.sort((a, b) => b.end.getTime() - a.end.getTime() || REPORT_KINDS.indexOf(a.kind) - REPORT_KINDS.indexOf(b.kind));
}

interface ReportRow { id: string; kind: ReportKind; pass: string; window_start: string; window_end: string; status: string; report_id: string | null; requested_at: string | null; rows: number | null; error: string | null }

async function store(kind: ReportKind, text: string): Promise<number> {
  const d = db();
  if (kind === "ledger") {
    const rows = parseLedger(text).map((r) => ({ row_key: r.rowKey, date: r.date, at: r.at, fnsku: r.fnsku, asin: r.asin, msku: r.msku, event_type: r.eventType, reference_id: r.referenceId, quantity: r.quantity, fc: r.fc, disposition: r.disposition, reason: r.reason, reconciled: r.reconciled, unreconciled: r.unreconciled, country: r.country, pulled_at: iso(new Date()) }));
    for (const c of chunks(rows, 500)) must(await d.from("reimb_ledger").upsert(c, { onConflict: "row_key" }), "save ledger rows");
    return rows.length;
  }
  if (kind === "reimbursements") {
    const rows = parseReimbursements(text).map((r) => ({ row_key: r.rowKey, approval_date: r.approvalDate, reimbursement_id: r.reimbursementId, case_id: r.caseId, order_id: r.orderId, reason: r.reason, sku: r.sku, fnsku: r.fnsku, asin: r.asin, condition: r.condition, currency: r.currency, amount_per_unit: r.amountPerUnit, amount_total: r.amountTotal, qty_cash: r.qtyCash, qty_inventory: r.qtyInventory, qty_total: r.qtyTotal, original_reimbursement_id: r.originalReimbursementId, original_reimbursement_type: r.originalReimbursementType, pulled_at: iso(new Date()) }));
    for (const c of chunks(rows, 500)) must(await d.from("reimb_reimbursements").upsert(c, { onConflict: "row_key" }), "save reimbursements");
    return rows.length;
  }
  const rows = parseReturns(text).map((r) => ({ row_key: r.rowKey, return_date: r.returnDate, order_id: r.orderId, sku: r.sku, asin: r.asin, fnsku: r.fnsku, quantity: r.quantity, fc: r.fc, disposition: r.disposition, reason: r.reason, status: r.status, lpn: r.lpn, pulled_at: iso(new Date()) }));
  for (const c of chunks(rows, 500)) must(await d.from("reimb_returns").upsert(c, { onConflict: "row_key" }), "save returns");
  return rows.length;
}

/** Amazon refusing a report or API to this app (the role isn't granted): not a passing error. */
const isForbidden = (e: unknown) => e instanceof SpApiError && (e.status === 403 || (e.status === 400 && /not (allowed|authori[sz]ed)|access/i.test(e.message)));

/** Poll the requested reports, store the finished ones, and ask for the next queued one. */
async function stepQueue(sp: SpApiClient, s: ReimbSync, now: Date): Promise<{ requested: number; stored: number; open: number }> {
  const d = db();
  const open = must(await d.from("reimb_reports").select("*").in("status", ["queued", "requested"]).order("created_at"), "report queue") as ReportRow[];
  let stored = 0, requested = 0;
  for (const r of open.filter((x) => x.status === "requested" && x.report_id).slice(0, 6)) {
    if (r.requested_at && now.getTime() - Date.parse(r.requested_at) > REPORT_TIMEOUT_MS) {
      must(await d.from("reimb_reports").update({ status: "failed", error: "Amazon didn't finish the report in 3 hours", done_at: iso(now) }).eq("id", r.id), "report queue");
      continue;
    }
    const g = await sp.getReport(r.report_id!);
    if (g.status === "DONE" && g.documentId) {
      const rows = await store(r.kind, await sp.reportText(g.documentId));
      stored += rows;
      must(await d.from("reimb_reports").update({ status: "done", rows, done_at: iso(now), error: null }).eq("id", r.id), "report queue");
    } else if (g.status === "CANCELLED") {
      // Amazon cancels a report with no data in the window.
      must(await d.from("reimb_reports").update({ status: "done", rows: 0, done_at: iso(now) }).eq("id", r.id), "report queue");
    } else if (g.status === "FATAL") {
      must(await d.from("reimb_reports").update({ status: "failed", error: "Amazon couldn't generate the report (FATAL)", done_at: iso(now) }).eq("id", r.id), "report queue");
    }
  }
  // A few requests a tick: the watchdog runs every 5 minutes and Amazon allows about one a minute (burst 15), shared with the other report pulls.
  let tries = 0;
  // Amazon's quota can be per report type: a throttled kind waits, the others carry on.
  const waiting = (k: ReportKind) => { const t = s.stats.throttled?.[k]; return !!t && Date.parse(t) > now.getTime(); };
  for (const next of open.filter((x) => x.status === "queued")) {
    if (tries >= REQUESTS_PER_TICK) break;
    if (waiting(next.kind)) continue;
    if (s.unavailable[next.kind]) {
      must(await d.from("reimb_reports").update({ status: "failed", error: s.unavailable[next.kind], done_at: iso(now) }).eq("id", next.id), "report queue");
      continue;
    }
    tries++;
    try {
      const id = await sp.createReport(REPORT[next.kind].type, new Date(next.window_start), new Date(next.window_end), undefined, { failFast429: true });
      must(await d.from("reimb_reports").update({ status: "requested", report_id: id, requested_at: iso(now) }).eq("id", next.id), "report queue");
      requested++;
      if (s.stats.throttled?.[next.kind]) {
        const throttled = { ...s.stats.throttled };
        delete throttled[next.kind];
        s.stats = { ...s.stats, throttled };
        await patch({ stats: s.stats, ...(Object.keys(throttled).length ? {} : { last_error: null }) });
      }
    } catch (e) {
      if (isSpTokenRejected(e)) throw e;
      if (isForbidden(e)) {
        const why = `Amazon refused ${REPORT[next.kind].type}: ${msg(e).slice(0, 200)}`;
        await patch({ unavailable: { ...s.unavailable, [next.kind]: why } });
        s.unavailable[next.kind] = why;
        must(await d.from("reimb_reports").update({ status: "failed", error: why, done_at: iso(now) }).eq("id", next.id), "report queue");
      } else if (e instanceof SpApiError && e.status === 429) {
        // Throttled (Amazon's report quota is shared with the other report pulls): back off, then carry on.
        const until = new Date(now.getTime() + THROTTLE_BACKOFF_MS);
        s.stats = { ...s.stats, throttled: { ...s.stats.throttled, [next.kind]: iso(until) } };
        await patch({ stats: s.stats, last_error: `Amazon throttled the report request for ${REPORT[next.kind].type} (${msg(e).slice(0, 160)}); trying again after ${until.toISOString().slice(11, 16)} UTC` });
      } else {
        must(await d.from("reimb_reports").update({ status: "failed", error: msg(e), done_at: iso(now) }).eq("id", next.id), "report queue");
      }
    }
  }
  const left = must(await d.from("reimb_reports").select("id").in("status", ["queued", "requested"]).limit(1), "report queue") as unknown[];
  return { requested, stored, open: left.length };
}

/* ===================== inbound shipments ===================== */

export const INBOUND_V0_BACKOFF_MS = 30 * 60_000;

/**
 * Closed shipments (Fulfillment Inbound v0 getShipments, last updated in the last 18 months) that v2024
 * didn't give us, with QuantityShipped and QuantityReceived per SKU. A closed one already stored isn't
 * read again. complete: false when the time budget ran out (the rest next time). Throws a 403 or 429.
 */
export async function pullInboundV0(sp: SpApiClient, since: Date, now: Date, budgetMs = 30_000): Promise<{ n: number; complete: boolean }> {
  const t0 = Date.now();
  const known = must(await db().from("reimb_inbound").select("shipment_id, confirmation_id, status").limit(5000), "inbound") as { shipment_id: string; confirmation_id: string | null; status: string | null }[];
  // v2024's shipments carry the FBA15… confirmation ID that v0 calls the shipment ID.
  const have = new Set(known.filter((r) => r.status === "CLOSED").flatMap((r) => [r.shipment_id, r.confirmation_id].filter((x): x is string => !!x)));
  let token: string | null = null, n = 0;
  for (let page = 0; page < 40; page++) {
    const r = await sp.inboundV0Shipments({ statuses: ["CLOSED"], updatedAfter: since, updatedBefore: now, nextToken: token });
    for (const sh of r.shipments) {
      if (have.has(sh.shipmentId)) continue;
      if (Date.now() - t0 > budgetMs) return { n, complete: false };
      const items = await sp.inboundV0Items(sh.shipmentId);
      must(await db().from("reimb_inbound").upsert({ shipment_id: sh.shipmentId, confirmation_id: sh.shipmentId, plan_id: null, source: "v0", name: sh.name, status: sh.status, items: items.map((i) => ({ asin: null, ...i })), pulled_at: iso(new Date()) }, { onConflict: "shipment_id" }), "inbound");
      have.add(sh.shipmentId);
      n++;
    }
    token = r.nextToken;
    if (!token) break;
  }
  return { n, complete: true };
}

/** Shipments of plans updated in the last 18 months (Fulfillment Inbound v2024-03-20). Throws a 403 for the caller. */
export async function pullInbound(sp: SpApiClient, since: Date, budgetMs = 30_000): Promise<number> {
  const t0 = Date.now();
  const known = new Map((must(await db().from("reimb_inbound").select("shipment_id, status").limit(5000), "inbound") as { shipment_id: string; status: string | null }[]).map((r) => [r.shipment_id, r.status]));
  let token: string | null = null, n = 0;
  outer: for (let page = 0; page < 40; page++) {
    const r = await sp.inboundPlans(token);
    for (const p of r.plans) {
      if (p.updatedAt && Date.parse(p.updatedAt) < since.getTime()) break outer;
      if (p.status === "VOIDED" || p.status === "ERRORED") continue;
      for (const shipmentId of await sp.inboundPlanShipments(p.planId)) {
        // A closed shipment doesn't change: read it once.
        if (known.get(shipmentId) === "CLOSED") continue;
        const sh = await sp.inboundShipment(p.planId, shipmentId);
        const items = await sp.inboundShipmentItems(p.planId, shipmentId);
        must(await db().from("reimb_inbound").upsert({ shipment_id: sh.shipmentId, confirmation_id: sh.confirmationId, plan_id: p.planId, source: "v2024", name: sh.name ?? p.name, status: sh.status, plan_created_at: p.createdAt, plan_updated_at: p.updatedAt, items, pulled_at: iso(new Date()) }, { onConflict: "shipment_id" }), "inbound");
        n++;
        if (Date.now() - t0 > budgetMs) break outer;
      }
    }
    token = r.nextToken;
    if (!token) break;
  }
  return n;
}

/* ===================== the claims ===================== */

type LedgerDb = { row_key: string; date: string; at: string | null; fnsku: string; asin: string | null; msku: string | null; event_type: string; reference_id: string | null; quantity: number; fc: string | null; disposition: string | null; reason: string | null };
type ReimbDb = { row_key: string; approval_date: string; reimbursement_id: string; case_id: string | null; order_id: string | null; reason: string | null; sku: string | null; fnsku: string | null; asin: string | null; currency: string | null; amount_per_unit: number | null; amount_total: number | null; qty_cash: number | null; qty_inventory: number | null; qty_total: number | null; original_reimbursement_id: string | null; original_reimbursement_type: string | null };
type ReturnDb = { row_key: string; return_date: string; order_id: string | null; sku: string | null; asin: string | null; fnsku: string | null; quantity: number; fc: string | null; disposition: string | null; reason: string | null; status: string | null; lpn: string | null };

const toLedger = (r: LedgerDb): LedgerRow => ({ rowKey: r.row_key, date: String(r.date).slice(0, 10), at: r.at, fnsku: r.fnsku, asin: r.asin, msku: r.msku, eventType: r.event_type, referenceId: r.reference_id, quantity: r.quantity, fc: r.fc, disposition: r.disposition, reason: r.reason, reconciled: null, unreconciled: null, country: null });
const toReimb = (r: ReimbDb): ReimbRow => ({ rowKey: r.row_key, approvalDate: r.approval_date, reimbursementId: r.reimbursement_id, caseId: r.case_id, orderId: r.order_id, reason: r.reason, sku: r.sku, fnsku: r.fnsku, asin: r.asin, condition: null, currency: r.currency, amountPerUnit: r.amount_per_unit == null ? null : Number(r.amount_per_unit), amountTotal: r.amount_total == null ? null : Number(r.amount_total), qtyCash: r.qty_cash ?? 0, qtyInventory: r.qty_inventory ?? 0, qtyTotal: r.qty_total ?? 0, originalReimbursementId: r.original_reimbursement_id, originalReimbursementType: r.original_reimbursement_type });
const toReturn = (r: ReturnDb): ReturnRow => ({ rowKey: r.row_key, returnDate: r.return_date, orderId: r.order_id, sku: r.sku, asin: r.asin, fnsku: r.fnsku, quantity: r.quantity, fc: r.fc, disposition: r.disposition, reason: r.reason, status: r.status, lpn: r.lpn });

const dimsText = (dims: unknown, weight: number | null) => {
  const d = (dims && typeof dims === "object" ? dims : {}) as Record<string, unknown>;
  const l = [d.l, d.w, d.h].map(Number).filter((x) => Number.isFinite(x) && x > 0);
  const parts = [l.length === 3 ? `${l.join(" × ")} cm` : null, weight ? `${weight} g` : null].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
};

/** Read every source, run the checks and keep reimb_claims in step. */
export async function recomputeClaims(now = new Date()): Promise<{ counts: { claims: number; waiting: number; expired: number; settled: number }; written: number; removed: number }> {
  const [ledger, reimbs, returns, inboundRows, lines, stock, products, settings, existing, inboundAvailable] = await Promise.all([
    selectAll<LedgerDb>("reimb_ledger", "row_key, date, at, fnsku, asin, msku, event_type, reference_id, quantity, fc, disposition, reason", ["row_key"], (q) => q.in("event_type", ["Adjustments", "Receipts", "CustomerReturns"])),
    selectAll<ReimbDb>("reimb_reimbursements", "row_key, approval_date, reimbursement_id, case_id, order_id, reason, sku, fnsku, asin, currency, amount_per_unit, amount_total, qty_cash, qty_inventory, qty_total, original_reimbursement_id, original_reimbursement_type", ["row_key"]),
    selectAll<ReturnDb>("reimb_returns", "row_key, return_date, order_id, sku, asin, fnsku, quantity, fc, disposition, reason, status, lpn", ["row_key"]),
    selectAll<{ shipment_id: string; confirmation_id: string | null; plan_id: string | null; source: string | null; name: string | null; status: string | null; items: InboundShipment["items"] }>("reimb_inbound", "shipment_id, confirmation_id, plan_id, source, name, status, items", ["shipment_id"]),
    selectAll<{ kind: string; order_id: string | null; posted_at: string; sku: string | null; quantity: number | null; principal: number | null; fba_fee: number | null }>("fin_order_lines", "kind, order_id, posted_at, sku, quantity, principal, fba_fee", ["posted_at", "id"]).catch(() => []),
    selectAll<{ sku: string; asin: string | null; unit_cost: number | null }>("stock_items", "sku, asin, unit_cost", ["sku"]).catch(() => []),
    selectAll<{ asin: string; weight_g: number | null; dims: unknown }>("ads_products", "asin, weight_g, dims", ["asin"]).catch(() => []),
    reimbSettings(),
    selectAll<ClaimRow>("reimb_claims", "id, claim_key, status, case_id, filed_at, reimbursement_id", ["claim_key"]),
    // The check runs while either Inbound API is available to the app.
    state().then((s) => !s.unavailable.inbound || !s.unavailable.inboundV0).catch(() => false),
  ]);
  const bySku = new Map<string, number>(), byAsin = new Map<string, number>();
  for (const s of stock) if (s.unit_cost != null) { bySku.set(s.sku, Number(s.unit_cost)); if (s.asin && !byAsin.has(s.asin)) byAsin.set(s.asin, Number(s.unit_cost)); }
  const dims = new Map<string, string>();
  for (const p of products) { const t = dimsText(p.dims, p.weight_g); if (t) dims.set(p.asin, t); }
  const reimbRows = reimbs.map(toReimb);
  const candidates = runChecks({
    now, settings,
    ledger: ledger.map(toLedger), reimbursements: reimbRows, returns: returns.map(toReturn),
    refunds: lines.filter((l) => l.kind === "refund" && l.order_id).map((l) => ({ orderId: l.order_id!, sku: l.sku, postedAt: l.posted_at, quantity: Number(l.quantity ?? 0) })),
    sales: lines.filter((l) => l.kind === "sale").map((l) => ({ sku: l.sku, postedAt: l.posted_at, quantity: Number(l.quantity ?? 0), principal: Number(l.principal ?? 0), fbaFee: Number(l.fba_fee ?? 0) })),
    inbound: inboundAvailable ? inboundRows.map((r) => ({ shipmentId: r.shipment_id, confirmationId: r.confirmation_id, planId: r.plan_id, source: r.source === "v0" ? "v0" as const : "v2024" as const, name: r.name, status: r.status, items: Array.isArray(r.items) ? r.items : [] })) : null,
    unitCost: { bySku, byAsin }, dims,
  });
  const rec = reconcile(existing, candidates, reimbRows, now);
  const at = iso(now);
  const data = (c: Candidate) => ({
    claim_key: c.key, type: c.type, asin: c.asin, fnsku: c.fnsku, sku: c.sku, units: c.units, value: c.value, unit_price: c.unitPrice, unit_cost: c.unitCost,
    event_date: c.eventDate, claim_from: c.claimFrom, deadline: c.deadline, evidence: { ...c.evidence, netted: c.netted, state: c.state, review: c.review ?? null }, last_seen_at: at, updated_at: at,
  });
  const d = db();
  // New claims are written as Open; existing ones keep their status unless it changes below.
  const known = new Set(existing.map((e) => e.claim_key));
  const fresh = rec.upserts.filter((u) => !known.has(u.candidate.key)).map((u) => ({ ...data(u.candidate), status: u.candidate.review ? "review" : "open", status_reason: u.candidate.review ?? null }));
  const kept = rec.upserts.filter((u) => known.has(u.candidate.key)).map((u) => data(u.candidate));
  for (const c of chunks(fresh, 300)) must(await d.from("reimb_claims").upsert(c, { onConflict: "claim_key" }), "save claims");
  for (const c of chunks(kept, 300)) must(await d.from("reimb_claims").upsert(c, { onConflict: "claim_key" }), "save claims");
  for (const u of rec.upserts.filter((x) => x.status)) {
    must(await d.from("reimb_claims").update({
      status: u.status, status_reason: u.statusReason ?? null, updated_at: at,
      ...(u.status === "reimbursed" ? { reimbursement_id: u.reimbursementId ?? null, reimbursed_at: u.reimbursedAt ?? at } : {}),
      ...(u.status === "dismissed" ? { dismissed_at: at } : {}),
    }).eq("claim_key", u.candidate.key), "claim status");
  }
  for (const c of chunks(rec.deletes, 200)) if (c.length) must(await d.from("reimb_claims").delete().in("id", c).in("status", ["open", "review"]), "remove claims");
  return { counts: rec.counts, written: rec.upserts.length, removed: rec.deletes.length };
}

/* ===================== the tick ===================== */

export type ReimbTick = "not configured" | "busy" | "idle" | "running" | "finished" | "needs reconnect";
interface Opts { now?: Date; sp?: SpApiClient | null; force?: "backfill" | "daily" }

async function startPass(pass: "backfill" | "daily", now: Date) {
  const rows = passWindows(pass, now).map((w) => ({ kind: w.kind, pass, window_start: iso(w.start), window_end: iso(w.end), status: "queued" }));
  // A new pass replaces anything left queued from an earlier one.
  must(await db().from("reimb_reports").delete().eq("status", "queued"), "report queue");
  for (const c of chunks(rows, 200)) must(await db().from("reimb_reports").insert(c), "report queue");
  await patch({ pass, pass_started_at: iso(now), last_error: null });
}

/**
 * Inbound v0, unless it's unavailable or backing off after a 429: the shipments v2024 didn't give us.
 * Sets stats.inboundV0At once it has read through to the end; a 429 backs off 30 minutes (as the ledger).
 */
async function inboundV0(sp: SpApiClient, s: ReimbSync, now: Date): Promise<number> {
  const until = s.stats.throttled?.inboundV0;
  if (s.unavailable.inboundV0 || (until && Date.parse(until) > now.getTime())) return 0;
  try {
    const r = await pullInboundV0(sp, new Date(now.getTime() - BACKFILL_DAYS * DAY), now);
    const throttled = { ...s.stats.throttled };
    delete throttled.inboundV0;
    s.stats = { ...s.stats, throttled, ...(r.complete ? { inboundV0At: iso(now), inboundV0Rows: r.n } : {}) };
    return r.n;
  } catch (e) {
    if (isSpTokenRejected(e)) throw e;
    if (isForbidden(e)) { s.unavailable = { ...s.unavailable, inboundV0: `Fulfillment Inbound v0 isn't available to the app: ${msg(e).slice(0, 200)}` }; await patch({ unavailable: s.unavailable }); }
    else if (e instanceof SpApiError && e.status === 429) {
      const next = new Date(now.getTime() + INBOUND_V0_BACKOFF_MS);
      s.stats = { ...s.stats, throttled: { ...s.stats.throttled, inboundV0: iso(next) } };
      await patch({ last_error: `Amazon throttled Fulfillment Inbound v0 (${msg(e).slice(0, 160)}); trying again after ${next.toISOString().slice(11, 16)} UTC` });
    } else console.warn(`[reimb] inbound v0: ${msg(e)}`);
    return 0;
  }
}

/** Inbound shipments (once a pass: v2024, then v0 for the rest) then the checks: at the end of a pass, and while one runs whenever new rows came in. */
async function inboundAndClaims(sp: SpApiClient, s: ReimbSync, now: Date): Promise<{ inbound: number; counts: ReimbStats["claims"] }> {
  const unavailable = { ...s.unavailable };
  let inbound = 0;
  const pulledThisPass = !!s.stats.inboundPulledAt && !!s.pass_started_at && s.stats.inboundPulledAt >= s.pass_started_at;
  const v0ThisPass = !!s.stats.inboundV0At && (!s.pass_started_at || s.stats.inboundV0At >= s.pass_started_at);
  if (!unavailable.inbound && !pulledThisPass) {
    try { inbound = await pullInbound(sp, new Date(now.getTime() - BACKFILL_DAYS * DAY)); }
    catch (e) {
      if (isSpTokenRejected(e)) throw e;
      if (isForbidden(e)) unavailable.inbound = `Fulfillment Inbound v2024-03-20 isn't available to the app: ${msg(e).slice(0, 200)}`;
      else console.warn(`[reimb] inbound: ${msg(e)}`);
    }
  }
  if (unavailable.inbound !== s.unavailable.inbound) { await patch({ unavailable }); s.unavailable = { ...s.unavailable, inbound: unavailable.inbound }; }
  // v0 after v2024, so a shipment v2024 has is skipped.
  if (!v0ThisPass) inbound += await inboundV0(sp, s, now);
  const r = await recomputeClaims(now);
  s.stats = { ...s.stats, claims: r.counts, computedAt: iso(now), ...(pulledThisPass ? {} : { inboundPulledAt: iso(now), inboundRows: inbound }) };
  return { inbound: pulledThisPass ? s.stats.inboundRows ?? 0 : inbound, counts: r.counts };
}

/** Between passes: v0 read once if it hasn't been (or a throttled read finished), then the checks. */
async function catchUpInbound(sp: SpApiClient, s: ReimbSync, now: Date): Promise<boolean> {
  const until = s.stats.throttled?.inboundV0;
  if (s.stats.inboundV0At || s.unavailable.inboundV0 || (until && Date.parse(until) > now.getTime())) return false;
  const n = await inboundV0(sp, s, now);
  const r = await recomputeClaims(now);
  s.stats = { ...s.stats, claims: r.counts, computedAt: iso(now), stored: { ...s.stats.stored, inbound: ((s.stats.stored?.inbound ?? 0) + n) } };
  await patch({ stats: s.stats });
  return true;
}

async function finishPass(sp: SpApiClient, s: ReimbSync, now: Date) {
  const r = await inboundAndClaims(sp, s, now);
  const inbound = r.inbound;
  const passRows = must(await db().from("reimb_reports").select("kind, rows").eq("pass", s.pass ?? "").eq("status", "done").gte("done_at", s.pass_started_at ?? iso(new Date(0))), "report queue") as { kind: string; rows: number | null }[];
  const lastPass: Record<string, number> = { ledger: 0, reimbursements: 0, returns: 0, inbound };
  for (const x of passRows) lastPass[x.kind] = (lastPass[x.kind] ?? 0) + (x.rows ?? 0);
  const count = async (t: string) => { const c = await db().from(t).select("*", { count: "exact", head: true }); return c.count ?? 0; };
  const stored = { ledger: await count("reimb_ledger"), reimbursements: await count("reimb_reimbursements"), returns: await count("reimb_returns"), inbound: await count("reimb_inbound") };
  await patch({
    pass: null, last_pass_finished_at: iso(now), last_error: null, stats: { lastPass, stored, claims: r.counts, computedAt: iso(now), inboundPulledAt: s.stats.inboundPulledAt, inboundV0At: s.stats.inboundV0At, inboundV0Rows: s.stats.inboundV0Rows, ...(s.stats.throttled?.inboundV0 ? { throttled: { inboundV0: s.stats.throttled.inboundV0 } } : {}) },
    ...(s.pass === "backfill" ? { backfilled_at: iso(now), last_daily_on: ukDate(now) } : { last_daily_on: ukDate(now) }),
  });
  // Old queue rows: kept 30 days for the status panel.
  await db().from("reimb_reports").delete().lt("created_at", iso(new Date(now.getTime() - 30 * DAY))).in("status", ["done", "failed"]);
}

export async function advanceReimbursements(opts: Opts = {}): Promise<{ state: ReimbTick; requested?: number; stored?: number; error?: string; weekly?: string }> {
  const now = opts.now ?? new Date();
  const s0 = await state().catch(() => null);
  if (!s0) return { state: "not configured" }; // before the migration
  const sp = opts.sp === undefined ? getSpApi() : opts.sp;
  if (!sp) return { state: "not configured" };
  if (s0.lease_until && Date.parse(s0.lease_until) > now.getTime()) return { state: "busy" };
  await patch({ lease_until: iso(new Date(now.getTime() + LEASE_MS)) });
  try {
    let s = s0;
    if (!s.pass) {
      const pass = opts.force ?? (!s.backfilled_at ? "backfill" : ukMinutes(now) >= DAILY_AT && s.last_daily_on !== ukDate(now) ? "daily" : null);
      if (!pass) {
        await catchUpInbound(sp, s, now);
        return { state: "idle", weekly: await weekly(s, now) };
      }
      await startPass(pass, now);
      s = await state();
    }
    const q = await stepQueue(sp, s, now);
    if (q.open) {
      // Claims as soon as data is in (the oldest windows only refine the netting): when rows came in, or none computed this pass yet.
      const computedThisPass = !!s.stats.computedAt && !!s.pass_started_at && s.stats.computedAt >= s.pass_started_at;
      if (q.stored > 0 || !computedThisPass) {
        await inboundAndClaims(sp, s, now);
        await patch({ stats: s.stats });
      }
      return { state: "running", requested: q.requested, stored: q.stored };
    }
    await finishPass(sp, s, now);
    return { state: "finished", stored: q.stored };
  } catch (e) {
    await patch({ last_error: msg(e) }).catch(() => undefined);
    return { state: isSpTokenRejected(e) ? "needs reconnect" : "running", error: msg(e) };
  } finally {
    await patch({ lease_until: null }).catch(() => undefined);
  }
}

/** Start a pass now (Reimbursements → Refresh): the daily one, or the backfill when it hasn't run. */
export async function startReimbPassNow(now = new Date()): Promise<{ started: boolean; pass: string | null; reason?: string }> {
  const s = await state();
  if (s.pass) return { started: false, pass: s.pass, reason: "A pull is already running." };
  const pass = s.backfilled_at ? "daily" : "backfill";
  await startPass(pass, now);
  return { started: true, pass };
}

/* ===================== reading and actions ===================== */

export interface ClaimView {
  id: string; type: ClaimType; typeLabel: string; asin: string | null; fnsku: string | null; sku: string | null; units: number; value: number;
  unitPrice: number | null; unitCost: number | null; eventDate: string; claimFrom: string | null; deadline: string | null; daysLeft: number | null;
  evidence: Evidence & { state?: Candidate["state"]; netted?: Candidate["netted"]; review?: string | null }; status: ClaimStatus; statusReason: string | null; caseId: string | null;
  /** The portal's transaction item ID, entered by you (no API gives it); in the case text. */
  trid: string | null;
  /** The case form will want a TRID this claim doesn't have yet. */
  needsTrid: boolean;
  filedAt: string | null; reimbursedAt: string | null; reimbursementId: string | null; dismissedAt: string | null; updatedAt: string;
}
type ClaimDb = { id: string; type: ClaimType; asin: string | null; fnsku: string | null; sku: string | null; units: number; value: number; unit_price: number | null; unit_cost: number | null; event_date: string; claim_from: string | null; deadline: string | null; evidence: ClaimView["evidence"]; status: ClaimStatus; status_reason: string | null; case_id: string | null; trid: string | null; filed_at: string | null; reimbursed_at: string | null; reimbursement_id: string | null; dismissed_at: string | null; updated_at: string };

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const view = (r: ClaimDb, today: string): ClaimView => ({
  id: r.id, type: r.type, typeLabel: CLAIM_LABEL[r.type] ?? r.type, asin: r.asin, fnsku: r.fnsku, sku: r.sku, units: r.units, value: Number(r.value),
  unitPrice: r.unit_price == null ? null : Number(r.unit_price), unitCost: r.unit_cost == null ? null : Number(r.unit_cost),
  eventDate: String(r.event_date).slice(0, 10), claimFrom: r.claim_from ? String(r.claim_from).slice(0, 10) : null, deadline: r.deadline ? String(r.deadline).slice(0, 10) : null,
  daysLeft: r.deadline ? daysBetween(today, String(r.deadline).slice(0, 10)) : null,
  evidence: r.evidence ?? { summary: "", facts: [] }, status: r.status, statusReason: r.status_reason, caseId: r.case_id, trid: r.trid ?? null, needsTrid: needsTrid({ type: r.type, trid: r.trid }), filedAt: r.filed_at,
  reimbursedAt: r.reimbursed_at, reimbursementId: r.reimbursement_id, dismissedAt: r.dismissed_at, updatedAt: r.updated_at,
});
/** Value, then the nearest deadline. */
export const byValue = (a: ClaimView, b: ClaimView) => b.value - a.value || (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999");

export interface ReimbOverview {
  configured: boolean;
  sync: { pass: string | null; backfilledAt: string | null; lastFinishedAt: string | null; lastError: string | null; unavailable: Record<string, string>; stats: ReimbStats; queue: { queued: number; requested: number; failed: number } };
  /** review: "For review" claims, not in openValue. */
  totals: { open: number; openValue: number; review: number; reviewValue: number; filed: number; filedValue: number; reimbursed90: number; reimbursed90Count: number; dueIn7: number };
  byType: { type: ClaimType; label: string; open: number; value: number }[];
  claims: ClaimView[];
  settings: ReimbSettings;
}

export async function reimbOverview(now = new Date()): Promise<ReimbOverview> {
  const today = ukDate(now);
  const s = await state().catch(() => null);
  const settings = await reimbSettings().catch(() => mergeReimbSettings(null));
  if (!s) return { configured: false, sync: { pass: null, backfilledAt: null, lastFinishedAt: null, lastError: null, unavailable: {}, stats: {}, queue: { queued: 0, requested: 0, failed: 0 } }, totals: { open: 0, openValue: 0, review: 0, reviewValue: 0, filed: 0, filedValue: 0, reimbursed90: 0, reimbursed90Count: 0, dueIn7: 0 }, byType: [], claims: [], settings };
  const rows = await selectAll<ClaimDb>("reimb_claims", "*", ["claim_key"]);
  const claims = rows.map((r) => view(r, today)).sort(byValue);
  const since90 = iso(new Date(now.getTime() - 90 * DAY));
  const reimb90 = must(await db().from("reimb_reimbursements").select("amount_total, reimbursement_id").gte("approval_date", since90), "reimbursements") as { amount_total: number | null; reimbursement_id: string }[];
  const queue = must(await db().from("reimb_reports").select("status").gte("created_at", s.pass_started_at ?? iso(new Date(now.getTime() - DAY))), "report queue") as { status: string }[];
  const open = claims.filter((c) => c.status === "open"), filed = claims.filter((c) => c.status === "filed"), review = claims.filter((c) => c.status === "review");
  const sum = (xs: ClaimView[]) => Math.round(xs.reduce((a, c) => a + c.value, 0) * 100) / 100;
  return {
    configured: !!getSpApi(),
    sync: { pass: s.pass, backfilledAt: s.backfilled_at, lastFinishedAt: s.last_pass_finished_at, lastError: s.last_error, unavailable: s.unavailable, stats: s.stats, queue: { queued: queue.filter((q) => q.status === "queued").length, requested: queue.filter((q) => q.status === "requested").length, failed: queue.filter((q) => q.status === "failed").length } },
    totals: {
      open: open.length, openValue: sum(open), review: review.length, reviewValue: sum(review), filed: filed.length, filedValue: sum(filed),
      reimbursed90: Math.round(reimb90.reduce((a, r) => a + Number(r.amount_total ?? 0), 0) * 100) / 100, reimbursed90Count: new Set(reimb90.map((r) => r.reimbursement_id)).size,
      dueIn7: open.filter((c) => c.daysLeft != null && c.daysLeft >= 0 && c.daysLeft <= 7).length,
    },
    byType: CLAIM_TYPES.map((t) => ({ type: t, label: CLAIM_LABEL[t], open: open.filter((c) => c.type === t).length, value: sum(open.filter((c) => c.type === t)) })),
    claims, settings,
  };
}

async function claim(id: string): Promise<ClaimDb> {
  const r = must(await db().from("reimb_claims").select("*").eq("id", id).maybeSingle(), "claim") as ClaimDb | null;
  if (!r) throw Object.assign(new Error("No such claim."), { status: 404 });
  return r;
}
const bad = (m: string) => Object.assign(new Error(m), { status: 400 });

/** Mark a claim Filed (you filed the case in Seller Central), with its case ID if you have it. */
export async function fileClaim(id: string, caseId?: string | null, trid?: string | null): Promise<ClaimView> {
  const c = await claim(id);
  if (c.status === "reimbursed") throw bad("This claim is already reimbursed.");
  const cid = (caseId ?? "").trim().slice(0, 40) || null;
  if (cid && !/^[A-Za-z0-9-]+$/.test(cid)) throw bad("A case ID is letters, digits and dashes.");
  const t = (trid ?? "").trim() || null;
  if (t && !isTrid(t)) throw bad("A TRID is the transaction item ID from Amazon's portal: digits only.");
  must(await db().from("reimb_claims").update({ status: "filed", case_id: cid ?? c.case_id, trid: t ?? c.trid, filed_at: iso(new Date()), status_reason: null, dismissed_at: null, updated_at: iso(new Date()) }).eq("id", id), "claim");
  return view(await claim(id), ukDate(new Date()));
}

/** Dismiss a claim; the reason is required. It stays dismissed while the data still shows it. */
export async function dismissClaim(id: string, reason: string): Promise<ClaimView> {
  const why = (reason ?? "").trim().replace(/\s+/g, " ").slice(0, 300);
  if (why.length < 3) throw bad("Say why you're dismissing it.");
  const c = await claim(id);
  if (c.status === "reimbursed") throw bad("This claim is already reimbursed.");
  must(await db().from("reimb_claims").update({ status: "dismissed", status_reason: why, dismissed_at: iso(new Date()), updated_at: iso(new Date()) }).eq("id", id), "claim");
  return view(await claim(id), ukDate(new Date()));
}

/** The portal's transaction item ID for a claim (Amazon's case form asks for it on warehouse damage); empty clears it. */
export async function setClaimTrid(id: string, trid: string): Promise<ClaimView> {
  const t = (trid ?? "").trim();
  if (t && !isTrid(t)) throw bad("A TRID is the transaction item ID from Amazon's Inventory Defect and Reimbursement portal: digits only.");
  await claim(id);
  must(await db().from("reimb_claims").update({ trid: t || null, updated_at: iso(new Date()) }).eq("id", id), "claim");
  return view(await claim(id), ukDate(new Date()));
}

/** Back to Open, or For review when the checks put it there (a dismissal or a filing undone). */
export async function reopenClaim(id: string): Promise<ClaimView> {
  const c = await claim(id);
  if (c.status === "reimbursed") throw bad("This claim is already reimbursed.");
  const review = c.evidence?.review ?? null;
  must(await db().from("reimb_claims").update({ status: review ? "review" : "open", status_reason: review, dismissed_at: null, filed_at: null, updated_at: iso(new Date()) }).eq("id", id), "claim");
  return view(await claim(id), ukDate(new Date()));
}

/** The Seller Central case message for a claim (you file it yourself). */
export async function claimCaseText(id: string): Promise<{ text: string; needsTrid: boolean }> {
  const c = await claim(id);
  const input = { type: c.type, asin: c.asin, fnsku: c.fnsku, sku: c.sku, units: c.units, event_date: String(c.event_date).slice(0, 10), evidence: c.evidence, trid: c.trid };
  return { text: caseText(input), needsTrid: needsTrid(input) };
}

/** For Today: open claims, their value and the nearest deadline (cheap: open rows only). */
export async function reimbFacts(now = new Date()): Promise<{ open: number; value: number; dueIn7: number; nearest: string | null } | null> {
  const r = await db().from("reimb_claims").select("value, deadline").eq("status", "open");
  if (r.error) return null;
  const rows = (r.data ?? []) as { value: number; deadline: string | null }[];
  const today = ukDate(now);
  const due = rows.filter((x) => x.deadline && daysBetween(today, String(x.deadline).slice(0, 10)) <= 7 && daysBetween(today, String(x.deadline).slice(0, 10)) >= 0);
  const nearest = rows.map((x) => x.deadline && String(x.deadline).slice(0, 10)).filter((x): x is string => !!x && x >= today).sort()[0] ?? null;
  return { open: rows.length, value: Math.round(rows.reduce((a, x) => a + Number(x.value), 0) * 100) / 100, dueIn7: due.length, nearest };
}

/* ===================== the weekly email ===================== */

/** Monday from 08:00 UK, once a week, when there are open claims (the "Reimbursements" kind, off by default). */
async function weekly(s: ReimbSync, now: Date): Promise<string | undefined> {
  const today = ukDate(now);
  const monday = new Date(`${today}T12:00:00Z`).getUTCDay() === 1;
  if (!monday || ukMinutes(now) < WEEKLY_AT || s.last_weekly_on === today) return undefined;
  await patch({ last_weekly_on: today });
  const o = await reimbOverview(now);
  const open = o.claims.filter((c) => c.status === "open");
  if (!open.length) return "nothing open";
  const due = open.filter((c) => c.daysLeft != null && c.daysLeft <= 7);
  const top = open.slice(0, 10);
  const url = `${appUrl()}/ads/profit?tab=reimbursements`;
  const gbp = (n: number) => `£${n.toFixed(2)}`;
  const line = (c: ClaimView) => `${c.typeLabel}: ${c.asin ?? c.fnsku ?? c.sku ?? "?"}, ${c.units} unit${c.units === 1 ? "" : "s"}, ${gbp(c.value)}${c.deadline ? `, deadline ${c.deadline}` : ""}`;
  const r = await notify("reimbursements", {
    subject: `${open.length} possible reimbursement claim${open.length === 1 ? "" : "s"} (${gbp(o.totals.openValue)})`,
    text: [`${open.length} open, about ${gbp(o.totals.openValue)}.${due.length ? ` ${due.length} with a deadline in the next 7 days.` : ""}`, "", ...top.map(line), "", `File them yourself in Seller Central (Copy case text), then mark them Filed: ${url}`].join("\n"),
    html: `<p>${open.length} open, about ${gbp(o.totals.openValue)}.${due.length ? ` <strong>${due.length} with a deadline in the next 7 days.</strong>` : ""}</p><ul>${top.map((c) => `<li>${escapeHtml(line(c))}</li>`).join("")}</ul><p>File them yourself in Seller Central (Copy case text), then mark them Filed: <a href="${url}">Reimbursements</a></p>`,
  }, { dedupeKey: `reimb-weekly:${today}`, dedupeHours: 24 * 6, now });
  return r.state;
}
