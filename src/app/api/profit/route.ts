import { ukDate } from "@/lib/adsapi/reports";
import { parseRange } from "@/lib/dateRange";
import { handle } from "@/lib/server/http";
import { profitPage } from "@/lib/server/profit";

/** The Profit page: tiles, the picked range (?range=30d or ?from=&to=; default the last 30 days) per product, weekly rows, orders, account costs, reconciliation, the pull's progress. */
export const GET = handle(async (req: Request) => {
  const now = new Date();
  const range = parseRange(new URL(req.url).searchParams, ukDate(now));
  if ("error" in range) return Response.json({ error: range.error }, { status: 400 });
  return Response.json(await profitPage(now, range));
});
