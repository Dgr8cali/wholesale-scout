import { describe, expect, it } from "vitest";
import { caseText, dating, DEFAULT_REIMB_SETTINGS, isTrid, mergeReimbSettings, needsTrid, PORTAL_URL, reconcile, runChecks, type CheckInputs, type ClaimRow } from "./checks";
import type { LedgerRow, ReimbRow, ReturnRow } from "./parse";

let n = 0;
const L = (p: Partial<LedgerRow>): LedgerRow => ({
  rowKey: `l${n++}`, date: "2025-01-10", at: null, fnsku: "X001", asin: "B0A", msku: "SKU-A", eventType: "Adjustments", referenceId: null,
  quantity: 0, fc: "LBA4", disposition: "SELLABLE", reason: null, reconciled: null, unreconciled: null, country: "GB", ...p,
});
const R = (p: Partial<ReimbRow>): ReimbRow => ({
  rowKey: `r${n++}`, approvalDate: "2025-02-01T10:00:00.000Z", reimbursementId: `R${n}`, caseId: null, orderId: null, reason: "Lost_Warehouse",
  sku: "SKU-A", fnsku: "X001", asin: "B0A", condition: null, currency: "GBP", amountPerUnit: 9, amountTotal: 9, qtyCash: 1, qtyInventory: 0, qtyTotal: 1,
  originalReimbursementId: null, originalReimbursementType: null, ...p,
});
const RET = (p: Partial<ReturnRow>): ReturnRow => ({
  rowKey: `t${n++}`, returnDate: "2025-01-20T10:00:00.000Z", orderId: "203-1", sku: "SKU-A", asin: "B0A", fnsku: "X001", quantity: 1,
  fc: "LBA4", disposition: "SELLABLE", reason: "UNWANTED_ITEM", status: null, lpn: null, ...p,
});
const base = (p: Partial<CheckInputs> = {}): CheckInputs => ({
  now: new Date("2025-03-01T12:00:00Z"), settings: DEFAULT_REIMB_SETTINGS, ledger: [], reimbursements: [], returns: [], refunds: [],
  sales: [{ sku: "SKU-A", postedAt: "2024-12-01T00:00:00Z", quantity: 4, principal: 40, fbaFee: -12 }], inbound: null, ...p,
});
const lost = (date: string, units: number) => L({ date, quantity: -units, reason: "M", referenceId: `REF-${date}` });
const of = (x: CheckInputs, type: string) => runChecks(x).filter((c) => c.type === type);

describe("settings and deadline maths", () => {
  it("merges with bounds; a window never ends before its wait", () => {
    expect(mergeReimbSettings(null)).toEqual(DEFAULT_REIMB_SETTINGS);
    const s = mergeReimbSettings({ lostWaitDays: "40", lostWindowDays: 20, refundWaitDays: -5, feeChangePct: 7.5, returnWindowDays: 9999 });
    expect(s.lostWaitDays).toBe(40);
    expect(s.lostWindowDays).toBe(40);
    expect(s.refundWaitDays).toBe(DEFAULT_REIMB_SETTINGS.refundWaitDays);
    expect(s.feeChangePct).toBe(7.5);
    expect(s.returnWindowDays).toBe(DEFAULT_REIMB_SETTINGS.returnWindowDays);
  });
  it("claim from = event + wait; deadline = event + window; waiting, claim, expired, settled", () => {
    const now = new Date("2025-03-01T12:00:00Z");
    expect(dating("2025-01-10", 30, 60, 1, now)).toEqual({ claimFrom: "2025-02-09", deadline: "2025-03-11", state: "claim" });
    expect(dating("2025-02-15", 30, 60, 1, now).state).toBe("waiting");
    expect(dating("2024-12-01", 30, 60, 1, now).state).toBe("expired");
    expect(dating("2024-12-31", 0, 60, 1, now)).toMatchObject({ deadline: "2025-03-01", state: "claim" }); // the deadline day itself
    expect(dating("2025-01-10", 30, 60, 0, now).state).toBe("settled");
    expect(dating("2025-01-10", 0, null, 1, now).deadline).toBeNull();
  });
  it("follows the settings: a longer window turns an expired claim back into a claim", () => {
    const x = base({ ledger: [lost("2024-12-01", 1)] });
    expect(of(x, "lost_damaged")[0].state).toBe("expired");
    expect(of({ ...x, settings: mergeReimbSettings({ lostWindowDays: 120 }) }, "lost_damaged")[0]).toMatchObject({ state: "claim", deadline: "2025-03-31" });
  });
});

describe("1. lost or damaged in a warehouse", () => {
  it("flags lost units with evidence, valued at the average sale price, with unit cost from Stock", () => {
    const [c] = of(base({ ledger: [lost("2025-01-10", 2)], unitCost: { bySku: new Map([["SKU-A", 3.2]]), byAsin: new Map() } }), "lost_damaged");
    expect(c).toMatchObject({ units: 2, state: "claim", unitPrice: 10, value: 20, unitCost: 3.2, fnsku: "X001", sku: "SKU-A", asin: "B0A", deadline: "2025-03-11" });
    expect(c.evidence.facts).toContainEqual({ label: "Ledger reference ID (not the TRID)", value: "REF-2025-01-10" });
    expect(c.evidence.facts).toContainEqual({ label: "Fulfilment centre", value: "LBA4" });
  });
  it("damaged codes count; positive adjustments and other codes don't", () => {
    const x = base({ ledger: [L({ quantity: -1, reason: "E" }), L({ quantity: -1, reason: "6", date: "2025-01-11" }), L({ quantity: 3, reason: "P" }), L({ quantity: -1, reason: "D" })] });
    expect(of(x, "lost_damaged").map((c) => c.units)).toEqual([1, 1]);
  });
  it("netting: units found later settle it", () => {
    const [c] = of(base({ ledger: [lost("2025-01-10", 2), L({ date: "2025-01-15", quantity: 2, reason: "F" })] }), "lost_damaged");
    expect(c).toMatchObject({ units: 0, state: "settled", netted: { found: 2 } });
  });
  it("netting: found units before the loss don't count", () => {
    const [c] = of(base({ ledger: [L({ date: "2025-01-05", quantity: 2, reason: "F" }), lost("2025-01-10", 2)] }), "lost_damaged");
    expect(c.units).toBe(2);
  });
  it("netting: already reimbursed", () => {
    const [c] = of(base({ ledger: [lost("2025-01-10", 1)], reimbursements: [R({ reimbursementId: "555", approvalDate: "2025-01-30T00:00:00Z" })] }), "lost_damaged");
    expect(c).toMatchObject({ units: 0, state: "settled", netted: { reimbursed: 1, reimbursementIds: ["555"] } });
  });
  it("netting: a partial reimbursement leaves the rest; oldest loss first", () => {
    const x = base({
      ledger: [lost("2025-01-10", 3), lost("2025-01-20", 2), L({ date: "2025-01-25", quantity: 1, reason: "F" })],
      reimbursements: [R({ qtyTotal: 2, approvalDate: "2025-02-10T00:00:00Z" })],
    });
    const cs = of(x, "lost_damaged").sort((a, b) => a.eventDate.localeCompare(b.eventDate));
    // found 1 → the 10th (3→2), reimbursed 2 → the 10th (2→0); the 20th keeps 2
    expect(cs.map((c) => [c.eventDate, c.units])).toEqual([["2025-01-10", 0], ["2025-01-20", 2]]);
  });
  it("netting: a reversed reimbursement gives its units back; other reasons and FNSKUs don't net", () => {
    const x = base({
      ledger: [lost("2025-01-10", 1)],
      reimbursements: [R({ qtyTotal: 1 }), R({ qtyTotal: -1, approvalDate: "2025-02-05T00:00:00Z", reason: "Reimbursement_Reversal_Lost_Warehouse" }), R({ fnsku: "X999" }), R({ reason: "CustomerReturn" })],
    });
    expect(of(x, "lost_damaged")[0].units).toBe(1);
  });
});

describe("2. refunded but not returned", () => {
  const refunds = [{ orderId: "203-1", sku: "SKU-A", postedAt: "2025-01-05T10:00:00Z", quantity: 1 }];
  const fba = [L({ eventType: "Shipments", quantity: -1 })];
  it("flags a refund with no return and no reimbursement once the wait is over", () => {
    const [c] = of(base({ refunds, ledger: fba }), "refund_not_returned");
    expect(c).toMatchObject({ units: 1, state: "claim", claimFrom: "2025-02-19", deadline: "2025-04-20", value: 10 });
    expect(c.evidence.facts).toContainEqual({ label: "Order ID", value: "203-1" });
  });
  it("waits during the waiting period", () => {
    expect(of(base({ refunds: [{ ...refunds[0], postedAt: "2025-02-10T00:00:00Z" }], ledger: fba }), "refund_not_returned")[0].state).toBe("waiting");
  });
  it("netting: returned (the returns report or the ledger)", () => {
    expect(of(base({ refunds, ledger: fba, returns: [RET({})] }), "refund_not_returned")[0].state).toBe("settled");
    expect(of(base({ refunds, ledger: [...fba, L({ eventType: "CustomerReturns", referenceId: "203-1", quantity: 1 })] }), "refund_not_returned")[0].state).toBe("settled");
  });
  it("netting: reimbursed for the order; partial when 2 refunded and 1 reimbursed", () => {
    expect(of(base({ refunds, ledger: fba, reimbursements: [R({ orderId: "203-1", reason: "CustomerReturn" })] }), "refund_not_returned")[0]).toMatchObject({ state: "settled", netted: { reimbursed: 1 } });
    const two = [{ ...refunds[0], quantity: 2 }];
    expect(of(base({ refunds: two, ledger: fba, reimbursements: [R({ orderId: "203-1", reason: "CustomerReturn" })] }), "refund_not_returned")[0].units).toBe(1);
  });
  it("skips SKUs Amazon doesn't fulfil (merchant-fulfilled)", () => {
    expect(of(base({ refunds: [{ ...refunds[0], sku: "MFN-1" }], ledger: fba }), "refund_not_returned")).toHaveLength(0);
  });
});

describe("3. returned but not restocked correctly (review)", () => {
  it("lists carrier or warehouse damage, not customer damage", () => {
    const x = base({
      returns: [
        RET({ disposition: "CARRIER_DAMAGED", reason: "UNWANTED_ITEM", lpn: "L1" }),
        RET({ disposition: "CUSTOMER_DAMAGED", reason: "DAMAGED_BY_FC", orderId: "203-2" }),
        RET({ disposition: "CUSTOMER_DAMAGED", reason: "UNWANTED_ITEM", orderId: "203-3" }),
        RET({ disposition: "SELLABLE", orderId: "203-4" }),
      ],
    });
    const cs = of(x, "return_damage");
    expect(cs.map((c) => c.evidence.facts.find((f) => f.label === "Order ID")?.value).sort()).toEqual(["203-1", "203-2"]);
    expect(cs.find((c) => c.evidence.facts.some((f) => f.value === "L1"))).toBeTruthy();
  });
  it("customer-damaged (even with reason DAMAGED_BY_FC) is For review, Amazon's usual verdict; carrier damage is a claim", () => {
    const cs = of(base({ returns: [RET({ disposition: "CUSTOMER_DAMAGED", reason: "DAMAGED_BY_FC", orderId: "203-2", lpn: "LPNWE476713372" }), RET({ disposition: "CARRIER_DAMAGED", orderId: "203-5" })] }), "return_damage");
    const cust = cs.find((c) => c.evidence.facts.some((f) => f.value === "203-2"))!;
    expect(cust.review).toMatch(/usually rules it ineligible/);
    expect(cust.evidence.summary).toMatch(/For review.*ineligible.*portal/);
    expect(cs.find((c) => c.evidence.facts.some((f) => f.value === "203-5"))!.review).toBeUndefined();
  });
  it("UK customer-return window: 45 to 105 days after the refund (else the return date); lost/damaged 60 days (Step 7.6)", () => {
    expect(DEFAULT_REIMB_SETTINGS).toMatchObject({ returnWaitDays: 45, returnWindowDays: 105, refundWaitDays: 45, refundWindowDays: 105, lostWindowDays: 60 });
    const at = (d: string, refunds: CheckInputs["refunds"] = []) => of(base({ now: new Date(`${d}T12:00:00Z`), refunds, returns: [RET({ disposition: "CARRIER_DAMAGED", returnDate: "2025-02-20T10:00:00.000Z" })] }), "return_damage")[0];
    expect(at("2025-04-05")).toMatchObject({ state: "waiting", claimFrom: "2025-04-06", deadline: "2025-06-05" });
    expect(at("2025-04-06").state).toBe("claim");
    expect(at("2025-06-06").state).toBe("expired");
    // Counted from the refund when it's in the data.
    const refund = [{ orderId: "203-1", sku: "SKU-A", quantity: 1, postedAt: "2025-02-15T09:00:00Z" }] as unknown as CheckInputs["refunds"];
    expect(at("2025-04-05", refund)).toMatchObject({ eventDate: "2025-02-15", claimFrom: "2025-04-01", deadline: "2025-05-31" });
  });
  it("netting: a reimbursement for the order, or a reimbursed status, settles it", () => {
    expect(of(base({ returns: [RET({ disposition: "CARRIER_DAMAGED" })], reimbursements: [R({ orderId: "203-1", reason: "CustomerReturn" })] }), "return_damage")[0].state).toBe("settled");
    expect(of(base({ returns: [RET({ disposition: "CARRIER_DAMAGED", status: "Reimbursed" })] }), "return_damage")[0].state).toBe("settled");
  });
});

describe("4. inbound shortfall", () => {
  const ship = { shipmentId: "sh-1", confirmationId: "FBA15ABC", planId: "wf-1", name: "Jan", status: "CLOSED", items: [{ fnsku: "X001", msku: "SKU-A", asin: "B0A", quantity: 10 }] };
  const rec = (q: number, date = "2025-01-08") => L({ eventType: "Receipts", referenceId: "FBA15ABC", quantity: q, date });
  it("flags received < shipped on a closed shipment, dated from the last receipt", () => {
    const [c] = of(base({ inbound: [ship], ledger: [rec(6, "2025-01-05"), rec(2, "2025-01-08")] }), "inbound_shortfall");
    expect(c).toMatchObject({ units: 2, eventDate: "2025-01-08", claimFrom: "2025-01-23", deadline: "2025-03-24", state: "claim" });
    expect(c.evidence.facts).toContainEqual({ label: "Shipment ID", value: "FBA15ABC" });
  });
  it("skips open shipments, ones fully received, and ones with no receipts yet", () => {
    expect(of(base({ inbound: [{ ...ship, status: "RECEIVING" }], ledger: [rec(6)] }), "inbound_shortfall")).toHaveLength(0);
    expect(of(base({ inbound: [ship], ledger: [rec(10)] }), "inbound_shortfall")).toHaveLength(0);
    expect(of(base({ inbound: [ship] }), "inbound_shortfall")).toHaveLength(0);
  });
  it("netting: inbound reimbursements, partial", () => {
    const [c] = of(base({ inbound: [ship], ledger: [rec(6)], reimbursements: [R({ reason: "Lost_Inbound", qtyTotal: 3 })] }), "inbound_shortfall");
    expect(c).toMatchObject({ units: 1, netted: { reimbursed: 3 } });
  });
  it("doesn't run when the inbound API isn't available", () => {
    expect(of(base({ inbound: null, ledger: [rec(6)] }), "inbound_shortfall")).toHaveLength(0);
  });
});

describe("5. fee check (flag)", () => {
  const sale = (m: string, units: number, fee: number) => ({ sku: "SKU-A", postedAt: `${m}-15T00:00:00Z`, quantity: units, principal: units * 10, fbaFee: -fee * units });
  it("flags a rise over the setting, valued as the difference × units since, no deadline", () => {
    const x = base({ sales: [sale("2024-11", 5, 3), sale("2024-12", 4, 3.5), sale("2025-01", 6, 3.5)], dims: new Map([["SKU-A", "20 × 10 × 5 cm, 300 g"]]) });
    const [c] = of(x, "fee_change");
    expect(c).toMatchObject({ units: 10, unitPrice: 0.5, value: 5, deadline: null, state: "claim", eventDate: "2024-12-01" });
    expect(c.evidence.summary).toMatch(/20 × 10 × 5 cm/);
  });
  it("ignores small changes, decreases and months with too few units", () => {
    expect(of(base({ sales: [sale("2024-11", 5, 3), sale("2024-12", 5, 3.1)] }), "fee_change")).toHaveLength(0);
    expect(of(base({ sales: [sale("2024-11", 5, 3.5), sale("2024-12", 5, 3)] }), "fee_change")).toHaveLength(0);
    expect(of(base({ sales: [sale("2024-11", 5, 3), sale("2024-12", 2, 4)] }), "fee_change")).toHaveLength(0);
  });
});

describe("sorting", () => {
  it("by value, then deadline", () => {
    const x = base({
      sales: [{ sku: "SKU-A", postedAt: "2024-12-01T00:00:00Z", quantity: 1, principal: 10, fbaFee: 0 }, { sku: "SKU-B", postedAt: "2024-12-01T00:00:00Z", quantity: 1, principal: 50, fbaFee: 0 }],
      ledger: [lost("2025-01-10", 1), lost("2025-01-20", 1), L({ fnsku: "X002", msku: "SKU-B", asin: "B0B", quantity: -1, reason: "M", date: "2025-01-15" })],
    });
    expect(runChecks(x).map((c) => [c.fnsku, c.eventDate])).toEqual([["X002", "2025-01-15"], ["X001", "2025-01-10"], ["X001", "2025-01-20"]]);
  });
});

describe("reconcile: statuses", () => {
  const now = new Date("2025-03-01T12:00:00Z");
  const row = (key: string, p: Partial<ClaimRow> = {}): ClaimRow => ({ id: `id-${key}`, claim_key: key, status: "open", case_id: null, filed_at: null, reimbursement_id: null, ...p });
  const claim = runChecks(base({ ledger: [lost("2025-01-10", 1)] }))[0];
  const settledByReimb = runChecks(base({ ledger: [lost("2025-01-10", 1)], reimbursements: [R({ reimbursementId: "777" })] }))[0];
  const settledByFound = runChecks(base({ ledger: [lost("2025-01-10", 1), L({ date: "2025-01-12", quantity: 1, reason: "F" })] }))[0];
  const waiting = runChecks(base({ ledger: [lost("2025-02-20", 1)] }))[0];
  const expired = runChecks(base({ ledger: [lost("2024-11-01", 1)] }))[0];

  it("a new claim is written as open; waiting and expired ones are not", () => {
    const r = reconcile([], [claim, waiting, expired], [], now);
    expect(r.upserts.map((u) => u.candidate.key)).toEqual([claim.key]);
    expect(r.counts).toEqual({ claims: 1, waiting: 1, expired: 1, settled: 0 });
  });
  it("auto-marks Reimbursed when a matching reimbursement appears (filed or open)", () => {
    for (const status of ["filed", "open"] as const) {
      const r = reconcile([row(settledByReimb.key, { status })], [settledByReimb], [], now);
      expect(r.upserts[0]).toMatchObject({ status: "reimbursed", reimbursementId: "777" });
    }
  });
  it("auto-marks Reimbursed by the case ID you entered when filing", () => {
    const r = reconcile([row(claim.key, { status: "filed", case_id: "C-42" })], [claim], [R({ caseId: "C-42", reimbursementId: "888", fnsku: "OTHER" })], now);
    expect(r.upserts[0]).toMatchObject({ status: "reimbursed", reimbursementId: "888" });
  });
  it("settled without a reimbursement: an open claim is removed, a filed one dismissed with the reason", () => {
    expect(reconcile([row(settledByFound.key)], [settledByFound], [], now).deletes).toEqual([`id-${settledByFound.key}`]);
    const f = reconcile([row(settledByFound.key, { status: "filed" })], [settledByFound], [], now);
    expect(f.upserts[0]).toMatchObject({ status: "dismissed" });
    expect(f.upserts[0].statusReason).toMatch(/found or returned/);
  });
  it("open past the deadline is removed; filed, reimbursed and dismissed ones are kept as they are", () => {
    expect(reconcile([row(expired.key)], [expired], [], now).deletes).toHaveLength(1);
    for (const status of ["filed", "reimbursed", "dismissed"] as const) {
      const r = reconcile([row(expired.key, { status })], [expired], [], now);
      expect(r.deletes).toHaveLength(0);
      expect(r.upserts[0].status).toBeUndefined();
    }
  });
  it("a For review candidate is written as review, an open one moves to review, yours stay; review counts as unsent", () => {
    const rev = runChecks(base({ now: new Date("2025-03-10T12:00:00Z"), returns: [RET({ disposition: "CUSTOMER_DAMAGED", reason: "DAMAGED_BY_FC" })] })).find((c) => c.type === "return_damage")!;
    expect(rev.state).toBe("claim");
    expect(reconcile([row(rev.key)], [rev], [], now).upserts[0]).toMatchObject({ status: "review" });
    expect(reconcile([row(rev.key, { status: "review" })], [rev], [], now).upserts[0].status).toBeUndefined();
    expect(reconcile([row(rev.key, { status: "dismissed" })], [rev], [], now).upserts[0].status).toBeUndefined();
    expect(reconcile([row("gone", { status: "review" })], [], [], now).deletes).toEqual(["id-gone"]);
  });
  it("a dismissed claim stays dismissed while still a claim; one gone from the data is removed only when open", () => {
    expect(reconcile([row(claim.key, { status: "dismissed" })], [claim], [], now).upserts[0].status).toBeUndefined();
    const r = reconcile([row("gone-open"), row("gone-filed", { status: "filed" })], [], [], now);
    expect(r.deletes).toEqual(["id-gone-open"]);
  });
});

describe("caseText", () => {
  it("is short and factual, with the IDs", () => {
    const [c] = runChecks(base({ ledger: [lost("2025-01-10", 2)] }));
    const t = caseText({ type: c.type, asin: c.asin, fnsku: c.fnsku, sku: c.sku, units: c.units, event_date: c.eventDate, evidence: c.evidence });
    expect(t).toMatch(/^Hello,/);
    expect(t).toMatch(/ASIN B0A, FNSKU X001, SKU SKU-A/);
    expect(t).toMatch(/Ledger reference ID \(not the TRID\): REF-2025-01-10/);
    expect(t).toMatch(/reimburse the 2 units/);
    expect(t.length).toBeLessThan(1400);
  });
  it("includes the TRID when known; otherwise says to fetch it from the portal first", () => {
    const [c] = runChecks(base({ ledger: [lost("2025-01-10", 1)] }));
    const input = { type: c.type, asin: c.asin, fnsku: c.fnsku, sku: c.sku, units: c.units, event_date: c.eventDate, evidence: c.evidence };
    expect(needsTrid(input)).toBe(true);
    expect(caseText(input)).toContain(`Transaction item ID (TRID): [fetch it from the Inventory Defect and Reimbursement portal before filing: ${PORTAL_URL}]`);
    expect(caseText({ ...input, trid: "20020787920701" })).toMatch(/Transaction item ID \(TRID\): 20020787920701\n/);
    expect(needsTrid({ ...input, trid: "20020787920701" })).toBe(false);
    expect(needsTrid({ type: "inbound_shortfall", trid: null })).toBe(false);
    expect([isTrid("20020787920701"), isTrid("TRID-1"), isTrid("")]).toEqual([true, false, false]);
  });
});
