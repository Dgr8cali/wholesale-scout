import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { profitCsv } from "@/lib/server/profit";

/** ?table=orders|weekly: the table as CSV, for the accountant. */
export const GET = handle(async (req: NextRequest) => {
  const table = req.nextUrl.searchParams.get("table") === "weekly" ? "weekly" : "orders";
  const body = await profitCsv(table);
  const date = new Date().toISOString().slice(0, 10);
  return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="profit-${table}-${date}.csv"` } });
});
