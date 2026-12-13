import { beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { SpApiError, type SpApiClient } from "../spapi/client";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })) }));
vi.mock("./email", () => ({ appUrl: () => "https://ws.test", escapeHtml: (s: string) => s }));

import { notify } from "./notify";
import { advanceReimbursements, claimCaseText, dismissClaim, fileClaim, passWindows, recomputeClaims, reimbFacts, reimbOverview, reopenClaim, saveReimbSettings, setClaimTrid } from "./reimb";

const tsv = (rows: string[][]) => rows.map((r) => r.join("\t")).join("\n");
const LEDGER = tsv([
  ["Date", "FNSKU", "ASIN", "MSKU", "Event Type", "Reference ID", "Quantity", "Fulfillment Center", "Disposition", "Reason", "Country"],
  ["2026-10-20", "X001", "B0A", "SKU-A", "Adjustments", "R1", "-2", "LBA4", "SELLABLE", "M", "GB"],
  ["2026-10-21", "X001", "B0A", "SKU-A", "Shipments", "203-9", "-1", "LBA4", "SELLABLE", "", "GB"],
  ["2026-11-02", "X001", "B0A", "SKU-A", "Receipts", "FBA15ABC", "8", "LBA4", "SELLABLE", "", "GB"],
]);
const REIMB = (caseId = "C-1") => tsv([
  ["approval-date", "reimbursement-id", "case-id", "amazon-order-id", "reason", "sku", "fnsku", "asin", "condition", "currency-unit", "amount-per-unit", "amount-total", "quantity-reimbursed-cash", "quantity-reimbursed-inventory", "quantity-reimbursed-total"],
  ["2026-11-20T10:00:00+00:00", "900", caseId, "", "Lost_Warehouse", "SKU-B", "X002", "B0B", "NewItem", "GBP", "6", "6", "1", "0", "1"],
]);
const RETURNS = tsv([["return-date", "order-id", "sku", "asin", "fnsku", "quantity", "fulfillment-center-id", "detailed-disposition", "reason", "status", "license-plate-number"]]);

const NOW = new Date("2026-12-15T06:00:00Z");
let db: FakeDb;
let reportText: Record<string, string>;

function fakeSp(over: Partial<Record<keyof SpApiClient, unknown>> = {}) {
  let n = 0;
  const types = new Map<string, string>();
  const sp = {
    createReport: vi.fn(async (type: string) => { const id = `rep${++n}`; types.set(id, type); return id; }),
    getReport: vi.fn(async (id: string) => ({ status: "DONE", documentId: `doc:${types.get(id)}` })),
    reportText: vi.fn(async (doc: string) => reportText[doc.slice(4)] ?? ""),
    inboundPlans: vi.fn(async () => ({ plans: [{ planId: "wf1", name: "Jan", status: "SHIPPED", createdAt: "2026-10-25T00:00:00Z", updatedAt: "2026-11-05T00:00:00Z" }], nextToken: null })),
    inboundPlanShipments: vi.fn(async () => ["sh1"]),
    inboundShipment: vi.fn(async () => ({ shipmentId: "sh1", confirmationId: "FBA15ABC", name: "Jan", status: "CLOSED" })),
    inboundShipmentItems: vi.fn(async () => [{ asin: "B0A", fnsku: "X001", msku: "SKU-A", quantity: 10 }]),
    inboundV0Shipments: vi.fn(async () => ({ shipments: [], nextToken: null })),
    inboundV0Items: vi.fn(async () => []),
    ...over,
  };
  return sp as unknown as SpApiClient & typeof sp;
}

/** Ticks a minute apart until the pass finishes (in memory: the fake database and a fake SP-API). */
async function runPass(sp: SpApiClient, from = NOW) {
  let t = from.getTime(), last;
  for (let i = 0; i < 200; i++) {
    last = await advanceReimbursements({ now: new Date(t), sp });
    if (last.state === "finished") return { last, at: new Date(t) };
    t += 60_000;
  }
  throw new Error(`never finished: ${JSON.stringify(last)}`);
}

beforeEach(() => {
  db = new FakeDb();
  __setDbForTests(db);
  vi.mocked(notify).mockClear();
  reportText = { GET_LEDGER_DETAIL_VIEW_DATA: LEDGER, GET_FBA_REIMBURSEMENTS_DATA: REIMB(), GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA: RETURNS };
  db.tables.fin_order_lines = [
    { id: "f1", kind: "sale", order_id: "203-1", posted_at: "2026-09-01T10:00:00Z", sku: "SKU-A", quantity: 4, principal: 48, fba_fee: -12 },
    { id: "f2", kind: "refund", order_id: "203-2", posted_at: "2026-10-01T10:00:00Z", sku: "SKU-A", quantity: 1, principal: -12, fba_fee: 0 },
  ];
  db.tables.stock_items = [{ id: "s1", sku: "SKU-A", asin: "B0A", unit_cost: 3.5 }];
});

describe("the report windows", () => {
  it("backfill: 18 months, the ledger a month at a time, the others a quarter; newest first", () => {
    const w = passWindows("backfill", NOW);
    const by = (k: string) => w.filter((x) => x.kind === k);
    expect(by("ledger").length).toBe(18);
    expect(by("reimbursements").length).toBe(6);
    expect(by("returns").length).toBe(6);
    expect(w[0].end.getTime()).toBeGreaterThan(w.at(-1)!.end.getTime());
    // Contiguous, no gaps or overlaps
    const l = by("ledger");
    for (let i = 1; i < l.length; i++) expect(l[i].end.getTime()).toBe(l[i - 1].start.getTime());
    expect(Math.round((NOW.getTime() - l.at(-1)!.start.getTime()) / 86_400_000)).toBe(548);
  });
  it("daily: the ledger's last 14 days, the others' last 60", () => {
    const w = passWindows("daily", NOW);
    expect(w.map((x) => [x.kind, Math.round((NOW.getTime() - x.start.getTime()) / 86_400_000)])).toEqual([["ledger", 14], ["reimbursements", 60], ["returns", 60]]);
  });
});

describe("the pull", () => {
  it("backfills (three report requests a tick at most), stores rows once (re-read windows don't double them), pulls inbound, finds the claims", async () => {
    const sp = fakeSp();
    const first = await advanceReimbursements({ now: NOW, sp });
    expect(first.state).toBe("running");
    expect(sp.createReport).toHaveBeenCalledTimes(3);
    const { last } = await runPass(sp);
    expect(last.state).toBe("finished");
    expect(sp.createReport).toHaveBeenCalledTimes(30);
    // The same fixture came back for every window: stored once.
    expect(db.tables.reimb_ledger).toHaveLength(3);
    expect(db.tables.reimb_reimbursements).toHaveLength(1);
    expect(db.tables.reimb_inbound).toHaveLength(1);
    const s = db.tables.reimb_sync[0] as { backfilled_at: string; stats: { lastPass: Record<string, number>; stored: Record<string, number> } };
    expect(s.backfilled_at).toBeTruthy();
    expect(s.stats.lastPass).toMatchObject({ ledger: 54, reimbursements: 6, returns: 0, inbound: 1 });
    expect(s.stats.stored).toEqual({ ledger: 3, reimbursements: 1, returns: 0, inbound: 1 });

    const o = await reimbOverview(NOW);
    const types = o.claims.map((c) => [c.type, c.units, c.value, c.deadline]);
    expect(types).toEqual(expect.arrayContaining([
      ["lost_damaged", 2, 24, "2026-12-19"],
      ["refund_not_returned", 1, 12, "2027-01-14"],
      ["inbound_shortfall", 2, 24, "2027-01-16"],
    ]));
    expect(o.claims.find((c) => c.type === "lost_damaged")).toMatchObject({ unitCost: 3.5, daysLeft: 4, status: "open" });
    expect(o.totals).toMatchObject({ open: 3, openValue: 60, dueIn7: 1, reimbursed90: 6 });
    // Sorted by value, then deadline
    expect(o.claims.map((c) => c.type)).toEqual(["lost_damaged", "inbound_shortfall", "refund_not_returned"]);

    // Idle afterwards; the daily pass from 05:45 UK the next day only
    expect((await advanceReimbursements({ now: new Date("2026-12-15T09:00:00Z"), sp })).state).toBe("idle");
    expect((await advanceReimbursements({ now: new Date("2026-12-16T05:40:00Z"), sp })).state).toBe("idle");
    expect((await advanceReimbursements({ now: new Date("2026-12-16T05:46:00Z"), sp })).state).toBe("running");
    expect((db.tables.reimb_reports as { pass: string; status: string }[]).filter((r) => r.pass === "daily")).toHaveLength(3);
  });

  it("a report or API Amazon refuses (403) is recorded as unavailable and skipped; the rest still runs", async () => {
    const forbid = () => new SpApiError("SP-API createReport 403: Access to requested resource is denied.", 403);
    const sp = fakeSp({
      createReport: vi.fn(async (type: string) => { if (type === "GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA") throw forbid(); return `rep-${type}`; }),
      getReport: vi.fn(async (id: string) => ({ status: "DONE", documentId: `doc:${id.slice(4)}` })),
      inboundPlans: vi.fn(async () => { throw new SpApiError("SP-API inbound 403: Access to requested resource is denied.", 403); }),
    });
    await runPass(sp);
    const s = db.tables.reimb_sync[0] as { unavailable: Record<string, string> };
    expect(Object.keys(s.unavailable).sort()).toEqual(["inbound", "returns"]);
    expect(vi.mocked(sp.createReport).mock.calls.filter(([t]) => t === "GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA")).toHaveLength(1);
    const o = await reimbOverview(NOW);
    expect(o.claims.some((c) => c.type === "inbound_shortfall")).toBe(false);
    expect(o.claims.some((c) => c.type === "lost_damaged")).toBe(true);
  });

  it("a throttled request (429) backs off that report type 30 minutes with Amazon's message, no retry in the tick; the other types carry on", async () => {
    let throttled = true;
    const sp = fakeSp();
    const ok = vi.mocked(sp.createReport).getMockImplementation()!;
    vi.mocked(sp.createReport).mockImplementation(async (type: string, start: Date, end: Date, options?: Record<string, string>, call?: { failFast429?: boolean }) => {
      expect(call?.failFast429).toBe(true);
      if (throttled && type === "GET_LEDGER_DETAIL_VIEW_DATA") throw new SpApiError("SP-API createReport 429: You exceeded your quota for the requested resource.", 429);
      return ok(type, start, end, options, call);
    });
    const types = () => vi.mocked(sp.createReport).mock.calls.map(([t]) => t);
    await advanceReimbursements({ now: NOW, sp });
    // The ledger is refused once; reimbursements and returns go ahead in the same tick.
    expect(types()).toEqual(["GET_LEDGER_DETAIL_VIEW_DATA", "GET_FBA_REIMBURSEMENTS_DATA", "GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA"]);
    const s = db.tables.reimb_sync[0] as { last_error: string; stats: { throttled: Record<string, string> } };
    expect(s.last_error).toMatch(/throttled.*LEDGER.*exceeded your quota.*06:30 UTC/);
    expect(s.stats.throttled).toEqual({ ledger: "2026-12-15T06:30:00.000Z" });
    await advanceReimbursements({ now: new Date("2026-12-15T06:20:00Z"), sp });
    expect(types().filter((t) => t === "GET_LEDGER_DETAIL_VIEW_DATA")).toHaveLength(1);
    // Claims are worked out from what's in while the pass still waits on the ledger; inbound read once a pass.
    expect(db.tables.reimb_sync[0]).toMatchObject({ pass: "backfill", stats: { computedAt: "2026-12-15T06:20:00.000Z" } });
    expect(db.tables.reimb_inbound).toHaveLength(1);
    throttled = false;
    await advanceReimbursements({ now: new Date("2026-12-15T06:31:00Z"), sp });
    expect(types().filter((t) => t === "GET_LEDGER_DETAIL_VIEW_DATA").length).toBeGreaterThan(1);
    expect(db.tables.reimb_sync[0]).toMatchObject({ last_error: null });
    const { last } = await runPass(sp, new Date("2026-12-15T06:36:00Z"));
    expect(last.state).toBe("finished");
    expect(sp.inboundPlans).toHaveBeenCalledTimes(1);
    expect((await reimbOverview(NOW)).claims.some((c) => c.type === "lost_damaged")).toBe(true);
  });

  it("CANCELLED (no data) counts as 0 rows; a report Amazon never finishes is given up after 3 hours", async () => {
    const sp = fakeSp({ getReport: vi.fn(async () => ({ status: "IN_PROGRESS", documentId: null })) });
    await advanceReimbursements({ now: NOW, sp });
    await advanceReimbursements({ now: new Date(NOW.getTime() + 3.5 * 3_600_000), sp });
    expect((db.tables.reimb_reports as { status: string; error: string | null }[]).find((r) => r.status === "failed")?.error).toMatch(/3 hours/);
    vi.mocked(sp.getReport).mockResolvedValue({ status: "CANCELLED", documentId: null });
    await runPass(sp, new Date(NOW.getTime() + 4 * 3_600_000));
    expect((db.tables.reimb_reports as { status: string; rows: number }[]).filter((r) => r.status === "done").every((r) => r.rows === 0)).toBe(true);
  });
});

describe("inbound v0 (the shipments v2024-03-20 doesn't return)", () => {
  const V0 = () => fakeSp({
    inboundV0Shipments: vi.fn(async () => ({ shipments: [{ shipmentId: "FBA15ABC", name: "Jan", status: "CLOSED" }, { shipmentId: "FBA15XYZ", name: "Aug", status: "CLOSED" }], nextToken: null })),
    inboundV0Items: vi.fn(async () => [{ fnsku: "X001", msku: "SKU-A", quantity: 12, received: 9 }]),
  });
  beforeEach(() => {
    reportText.GET_LEDGER_DETAIL_VIEW_DATA = `${LEDGER}\n${tsv([["2026-11-10", "X001", "B0A", "SKU-A", "Receipts", "FBA15XYZ", "9", "LBA4", "SELLABLE", "", "GB"]])}`;
    reportText.GET_FBA_REIMBURSEMENTS_DATA = `${REIMB()}\n${tsv([["2026-11-25T10:00:00+00:00", "950", "", "", "Lost_Inbound", "SKU-A", "X001", "B0A", "NewItem", "GBP", "12", "36", "3", "0", "3"]])}`;
  });

  it("QuantityShipped vs QuantityReceived per SKU for closed shipments v2024 lacks, netted against inbound reimbursements by FNSKU", async () => {
    const sp = V0();
    await runPass(sp);
    // FBA15ABC came from v2024 (its confirmation ID): v0 doesn't read it again.
    expect(sp.inboundV0Items).toHaveBeenCalledTimes(1);
    expect(sp.inboundV0Items).toHaveBeenCalledWith("FBA15XYZ");
    expect(db.tables.reimb_inbound.find((r) => r.shipment_id === "FBA15XYZ")).toMatchObject({ source: "v0", plan_id: null });
    const c = (await reimbOverview(NOW)).claims.find((x) => x.type === "inbound_shortfall" && x.evidence.summary.includes("FBA15XYZ"))!;
    // 12 shipped, 9 received; 3 reimbursed on X001 (no shipment ID): 2 to FBA15ABC's older shortfall, 1 to this one.
    expect(c).toMatchObject({ units: 2, fnsku: "X001", deadline: "2027-01-24" });
    expect(c.evidence.summary).toMatch(/12 shipped, 9 received.*1 reimbursed \(matched by FNSKU\)\. 2 short/);
    expect(c.evidence.facts).toContainEqual({ label: "Reimbursements", value: "Matched by FNSKU: Amazon's reimbursements report has no shipment ID" });
  });

  it("a 429 backs v0 off 30 minutes (as the ledger), then it reads through; between passes a v0 never read runs once", async () => {
    const sp = V0();
    vi.mocked(sp.inboundV0Shipments).mockRejectedValueOnce(new SpApiError("SP-API inboundV0 429: You exceeded your quota for the requested resource.", 429));
    await advanceReimbursements({ now: NOW, sp });
    const s = db.tables.reimb_sync[0] as { last_error: string; stats: { throttled: Record<string, string>; inboundV0At?: string } };
    expect(s.stats.throttled.inboundV0).toBe("2026-12-15T06:30:00.000Z");
    expect(s.last_error).toMatch(/throttled Fulfillment Inbound v0.*06:30 UTC/);
    expect(s.stats.inboundV0At).toBeUndefined();
    await runPass(sp, new Date("2026-12-15T06:31:00Z"));
    expect(db.tables.reimb_sync[0]).toMatchObject({ stats: { inboundV0Rows: 1 } });
    expect(db.tables.reimb_inbound.some((r) => r.shipment_id === "FBA15XYZ")).toBe(true);
  });

  it("after a pass that ran before v0 existed, the next idle tick reads v0 once", async () => {
    await runPass(fakeSp({ inboundV0Shipments: vi.fn(async () => { throw new SpApiError("SP-API inboundV0 429: slow down", 429); }) }));
    const sp = V0();
    expect((await advanceReimbursements({ now: new Date("2026-12-15T09:00:00Z"), sp })).state).toBe("idle");
    expect(sp.inboundV0Items).toHaveBeenCalledWith("FBA15XYZ");
    expect((await reimbOverview(NOW)).claims.some((x) => x.type === "inbound_shortfall" && x.evidence.summary.includes("FBA15XYZ"))).toBe(true);
    await advanceReimbursements({ now: new Date("2026-12-15T09:05:00Z"), sp });
    expect(sp.inboundV0Shipments).toHaveBeenCalledTimes(1);
  });
});

describe("Amazon's verdict: For review and the TRID", () => {
  it("a customer-damaged return is For review (not in the £ open); Reopen puts it back to review", async () => {
    reportText.GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA = `${RETURNS}\n${tsv([["2026-11-27T23:24:30+00:00", "203-1111111-2222222", "SKU-A", "B0A", "X001", "1", "LBA4", "CUSTOMER_DAMAGED", "DAMAGED_BY_FC", "IMMEDIATE_DONATION", "LPNWE476713372"]])}`;
    await runPass(fakeSp());
    const o = await reimbOverview(NOW);
    const rev = o.claims.find((c) => c.type === "return_damage")!;
    expect(rev).toMatchObject({ status: "review", needsTrid: true });
    expect(rev.statusReason).toMatch(/ineligible/);
    expect(o.totals.review).toBe(1);
    expect(o.totals.openValue).toBe(o.claims.filter((c) => c.status === "open").reduce((a, c) => a + c.value, 0));
    await dismissClaim(rev.id, "Amazon: reconciled, ineligible");
    await reopenClaim(rev.id);
    expect((await reimbOverview(NOW)).claims.find((c) => c.id === rev.id)!.status).toBe("review");
  });

  it("the TRID you enter goes into the case text; a bad one is refused", async () => {
    await runPass(fakeSp());
    const lost = (await reimbOverview(NOW)).claims.find((c) => c.type === "lost_damaged")!;
    expect((await claimCaseText(lost.id))).toMatchObject({ needsTrid: true, text: expect.stringMatching(/TRID\): \[fetch it from the Inventory Defect and Reimbursement portal/) });
    await expect(setClaimTrid(lost.id, "TRID-12")).rejects.toMatchObject({ status: 400 });
    expect(await setClaimTrid(lost.id, "20020787920701")).toMatchObject({ trid: "20020787920701", needsTrid: false });
    expect((await claimCaseText(lost.id)).text).toContain("Transaction item ID (TRID): 20020787920701");
    expect(await fileClaim(lost.id, "C-9", "20020787920702")).toMatchObject({ status: "filed", trid: "20020787920702" });
  });
});

describe("claim status", () => {
  it("file (with a case ID) → WS marks it Reimbursed when a reimbursement with that case ID appears", async () => {
    await runPass(fakeSp());
    const lost = (await reimbOverview(NOW)).claims.find((c) => c.type === "lost_damaged")!;
    await fileClaim(lost.id, "C-77");
    // The next daily pass: Amazon's reimbursement for that case (on another FNSKU line, as Amazon sometimes books it).
    reportText.GET_FBA_REIMBURSEMENTS_DATA = REIMB("C-77");
    await runPass(fakeSp(), new Date("2026-12-16T05:46:00Z"));
    const after = (await reimbOverview(new Date("2026-12-16T06:30:00Z"))).claims.find((c) => c.id === lost.id)!;
    expect(after).toMatchObject({ status: "reimbursed", reimbursementId: "900" });
  });

  it("auto-marks Reimbursed when a reimbursement settles the units (no case ID)", async () => {
    await runPass(fakeSp());
    const lost = (await reimbOverview(NOW)).claims.find((c) => c.type === "lost_damaged")!;
    reportText.GET_FBA_REIMBURSEMENTS_DATA = tsv([
      ["approval-date", "reimbursement-id", "case-id", "reason", "sku", "fnsku", "asin", "quantity-reimbursed-cash", "quantity-reimbursed-inventory", "quantity-reimbursed-total", "amount-total"],
      ["2026-12-10T10:00:00+00:00", "901", "", "Lost_Warehouse", "SKU-A", "X001", "B0A", "2", "0", "2", "24"],
    ]);
    await runPass(fakeSp(), new Date("2026-12-16T05:46:00Z"));
    expect((await reimbOverview(new Date("2026-12-16T06:30:00Z"))).claims.find((c) => c.id === lost.id)).toMatchObject({ status: "reimbursed", reimbursementId: "901" });
  });

  it("dismiss needs a reason and stays dismissed; reopen; filing a reimbursed claim is refused", async () => {
    await runPass(fakeSp());
    const c = (await reimbOverview(NOW)).claims[0];
    await expect(dismissClaim(c.id, " ")).rejects.toThrow(/why/);
    await expect(fileClaim(c.id, "bad id!")).rejects.toThrow(/letters, digits/);
    expect((await dismissClaim(c.id, "Found it in the shed")).status).toBe("dismissed");
    await recomputeClaims(NOW);
    expect((await reimbOverview(NOW)).claims.find((x) => x.id === c.id)).toMatchObject({ status: "dismissed", statusReason: "Found it in the shed" });
    expect((await reopenClaim(c.id)).status).toBe("open");
    db.tables.reimb_claims.find((x) => x.id === c.id)!.status = "reimbursed";
    await expect(fileClaim(c.id)).rejects.toThrow(/already reimbursed/);
  });

  it("deadlines follow the settings straight away", async () => {
    await runPass(fakeSp());
    await saveReimbSettings({ lostWindowDays: 90 });
    expect((await reimbOverview(NOW)).claims.find((c) => c.type === "lost_damaged")!.deadline).toBe("2027-01-18");
  });
});

describe("Today and the weekly email", () => {
  it("facts for Today: open claims, their value, deadlines within 7 days", async () => {
    await runPass(fakeSp());
    expect(await reimbFacts(NOW)).toEqual({ open: 3, value: 60, dueIn7: 1, nearest: "2026-12-19" });
  });
  it("the weekly email: Monday from 08:00 UK, once, through the Reimbursements kind", async () => {
    const sp = fakeSp();
    await runPass(sp);
    await advanceReimbursements({ now: new Date("2026-12-15T09:00:00Z"), sp }); // a Tuesday
    expect(notify).not.toHaveBeenCalled();
    // Monday 21 Dec: the daily pass first (from 05:45), then idle ticks send it once after 08:00
    await runPass(sp, new Date("2026-12-21T05:50:00Z"));
    await advanceReimbursements({ now: new Date("2026-12-21T07:59:00Z"), sp });
    expect(notify).not.toHaveBeenCalled();
    await advanceReimbursements({ now: new Date("2026-12-21T08:01:00Z"), sp });
    await advanceReimbursements({ now: new Date("2026-12-21T08:02:00Z"), sp });
    expect(notify).toHaveBeenCalledTimes(1);
    const [kind, msg] = vi.mocked(notify).mock.calls[0];
    expect(kind).toBe("reimbursements");
    expect(msg.subject).toMatch(/possible reimbursement claim/);
    expect(msg.text).not.toMatch(/203-/);
  });
});
