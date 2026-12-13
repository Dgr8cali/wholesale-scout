import { ukDate } from "@/lib/adsapi/reports";
import { parseRange } from "@/lib/dateRange";
import { handle } from "@/lib/server/http";
import { myProducts } from "@/lib/server/myProducts";

export const maxDuration = 120;

/** All products: every Amazon product of mine with its listing, ads, stock, profit over the range (?range=30d or ?from=&to=; default the last 30 days) and alerts. Read-only. */
export const GET = handle(async (req: Request) => {
  const now = new Date();
  const range = parseRange(new URL(req.url).searchParams, ukDate(now));
  if ("error" in range) return Response.json({ error: range.error }, { status: 400 });
  return Response.json(await myProducts(now, range));
});
