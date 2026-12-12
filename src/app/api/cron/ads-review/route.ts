import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { bearerIs } from "@/lib/server/secrets";
import { scheduledReview } from "@/lib/server/adsAi";

export const maxDuration = 300;

const authorised = (req: NextRequest) => bearerIs(req.headers.get("authorization"), process.env.CRON_SECRET);

/**
 * The monthly Ads review (the server's crontab, the 1st at 06:00): reviews last month,
 * only when Advertising → Automation → Ad settings has the schedule on (it's off by default). Otherwise it does nothing.
 */
export const GET = handle(async (req: NextRequest) => {
  if (!authorised(req)) return Response.json({ error: "Unauthorised" }, { status: 401 });
  return Response.json(await scheduledReview());
});
