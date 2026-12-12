import type { NextRequest } from "next/server";
import { LOOKBACKS } from "@/lib/ads/daypart";
import { handle } from "@/lib/server/http";
import { daypartHeatmap } from "@/lib/server/daypart";

/** ?asin= (a product's campaigns) or ?campaign= (one), &days=14|30|60: hour of day × day of week. */
export const GET = handle(async (req: NextRequest) => {
  const p = req.nextUrl.searchParams;
  const days = Number(p.get("days") ?? 30);
  if (!(LOOKBACKS as readonly number[]).includes(days)) return Response.json({ error: "days must be 14, 30 or 60" }, { status: 400 });
  const asin = p.get("asin"), campaignId = p.get("campaign");
  if (asin && !/^[A-Z0-9]{10}$/.test(asin)) return Response.json({ error: "That isn't an ASIN" }, { status: 400 });
  if (campaignId && !/^\d{1,30}$/.test(campaignId)) return Response.json({ error: "That isn't a campaign ID" }, { status: 400 });
  return Response.json(await daypartHeatmap({ asin, campaignId, days }));
});
