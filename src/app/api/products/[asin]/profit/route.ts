import { ukDate } from "@/lib/adsapi/reports";
import { parseRange } from "@/lib/dateRange";
import { handle } from "@/lib/server/http";
import { productProfit } from "@/lib/server/myProducts";

/** One product's profit over a range (?range=30d or ?from=&to=; default the last 30 days): the figures All products shows for it. Read-only. */
export const GET = handle(async (req: Request, ctx: { params: Promise<{ asin: string }> }) => {
  const asin = (await ctx.params).asin.toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) return Response.json({ error: "Not an ASIN" }, { status: 400 });
  const now = new Date();
  const range = parseRange(new URL(req.url).searchParams, ukDate(now));
  if ("error" in range) return Response.json({ error: range.error }, { status: 400 });
  return Response.json(await productProfit(asin, range, now));
});
