import { describe, expect, it } from "vitest";
import { flatRows, parseLedger, parseReimbursements, parseReturns, reportDate } from "./parse";

const tsv = (rows: string[][]) => rows.map((r) => r.join("\t")).join("\n");

describe("reportDate", () => {
  it("reads ISO, day-first UK dates and US dates where the day is over 12", () => {
    expect(reportDate("2025-03-04")).toBe("2025-03-04T12:00:00.000Z");
    expect(reportDate("2025-03-04T10:00:00+00:00")).toBe("2025-03-04T10:00:00.000Z");
    expect(reportDate("2025-03-04 10:00:00 UTC")).toBe("2025-03-04T10:00:00.000Z");
    expect(reportDate("2025-07-04 10:00:00 BST")).toBe("2025-07-04T09:00:00.000Z");
    expect(reportDate("04/03/2025")!.slice(0, 10)).toBe("2025-03-04"); // UK: 4 March
    expect(reportDate("03/24/2025")!.slice(0, 10)).toBe("2025-03-24"); // US: the day is over 12
    expect(reportDate("")).toBeNull();
    expect(reportDate("not a date")).toBeNull();
  });
});

describe("flatRows", () => {
  it("normalises headers and strips quotes", () => {
    const rows = flatRows("\"Approval-Date\"\t\"amazon order id\"\r\n\"2025-01-01\"\t\"203-1\"\n\n");
    expect(rows).toEqual([{ approvaldate: "2025-01-01", amazonorderid: "203-1" }]);
  });
});

describe("parseLedger", () => {
  const text = tsv([
    ["Date", "FNSKU", "ASIN", "MSKU", "Title", "Event Type", "Reference ID", "Quantity", "Fulfillment Center", "Disposition", "Reason", "Country", "Reconciled Quantity", "Unreconciled Quantity", "Date and Time"],
    ["01/02/2025", "X001", "B0A", "SKU-A", "Thing", "Adjustments", "R1", "-2", "LBA4", "SELLABLE", "M", "GB", "0", "2", "2025-02-01T09:00:00Z"],
    ["01/02/2025", "X001", "B0A", "SKU-A", "Thing", "Adjustments", "R1", "-2", "LBA4", "SELLABLE", "M", "GB", "0", "2", "2025-02-01T09:00:00Z"],
    ["", "X001", "B0A", "SKU-A", "Thing", "Adjustments", "R2", "1", "LBA4", "SELLABLE", "F", "GB", "", "", ""],
  ]);
  it("reads rows (the title is never read), skips rows without a date, keys identical rows #0 and #1", () => {
    const rows = parseLedger(text);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ date: "2025-02-01", fnsku: "X001", asin: "B0A", msku: "SKU-A", eventType: "Adjustments", referenceId: "R1", quantity: -2, fc: "LBA4", reason: "M", reconciled: 0, unreconciled: 2 });
    expect(rows[0]).not.toHaveProperty("title");
    expect(rows[0].rowKey).toMatch(/#0$/);
    expect(rows[1].rowKey).toMatch(/#1$/);
    expect(rows[0].rowKey.split("#")[0]).toBe(rows[1].rowKey.split("#")[0]);
  });
  it("dedupe: reading the same report again gives the same keys", () => {
    expect(parseLedger(text).map((r) => r.rowKey)).toEqual(parseLedger(text).map((r) => r.rowKey));
  });
});

describe("parseReimbursements", () => {
  const text = tsv([
    ["approval-date", "reimbursement-id", "case-id", "amazon-order-id", "reason", "sku", "fnsku", "asin", "product-name", "condition", "currency-unit", "amount-per-unit", "amount-total", "quantity-reimbursed-cash", "quantity-reimbursed-inventory", "quantity-reimbursed-total", "original-reimbursement-id", "original-reimbursement-type"],
    ["2025-03-01T10:00:00+00:00", "111", "C9", "", "Lost_Warehouse", "SKU-A", "X001", "B0A", "Thing", "NewItem", "GBP", "9.50", "19.00", "2", "0", "2", "", ""],
    ["2025-03-01T10:00:00+00:00", "111", "C9", "", "Lost_Warehouse", "SKU-B", "X002", "B0B", "Thing", "NewItem", "GBP", "5", "5", "1", "0", "", "", ""],
  ]);
  it("keys by the reimbursement ID and the SKU; the total falls back to cash + inventory", () => {
    const rows = parseReimbursements(text);
    expect(rows.map((r) => r.rowKey)).toEqual(["111|SKU-A|X001||Lost_Warehouse|", "111|SKU-B|X002||Lost_Warehouse|"]);
    expect(rows[0]).toMatchObject({ caseId: "C9", orderId: null, amountTotal: 19, qtyTotal: 2 });
    expect(rows[1].qtyTotal).toBe(1);
    expect(rows[0]).not.toHaveProperty("productName");
  });
});

describe("parseReturns", () => {
  const text = tsv([
    ["return-date", "order-id", "sku", "asin", "fnsku", "product-name", "quantity", "fulfillment-center-id", "detailed-disposition", "reason", "status", "license-plate-number", "customer-comments"],
    ["2025-03-02T10:00:00+00:00", "203-1", "SKU-A", "B0A", "X001", "Thing", "1", "LBA4", "CARRIER_DAMAGED", "DAMAGED_BY_CARRIER", "Unit returned to inventory", "LPN1", "my name is Jo, 1 High St"],
    ["2025-03-02T10:00:00+00:00", "203-2", "SKU-A", "B0A", "X001", "Thing", "1", "LBA4", "SELLABLE", "UNWANTED_ITEM", "", "", "hello"],
  ]);
  it("keys by the license plate number, never reads the customer's comments", () => {
    const rows = parseReturns(text);
    expect(rows[0].rowKey).toBe("lpn:LPN1|203-1|X001");
    expect(rows[0]).toMatchObject({ disposition: "CARRIER_DAMAGED", reason: "DAMAGED_BY_CARRIER", quantity: 1, fc: "LBA4" });
    expect(rows[1].rowKey).toMatch(/#0$/);
    expect(JSON.stringify(rows)).not.toMatch(/High St|hello/);
  });
});
