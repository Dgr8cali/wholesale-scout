import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { reviewOverview, setReviewsEnabled } from "@/lib/server/reviewRequests";

/** Request a Review: the switch, the last run and the counts. */
export const GET = handle(async () => Response.json(await reviewOverview()));

/** { enabled }: "Send review requests automatically". */
export const PUT = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { enabled?: unknown };
  if (typeof b.enabled !== "boolean") return Response.json({ error: "enabled: true or false" }, { status: 400 });
  return Response.json(await setReviewsEnabled(b.enabled));
});
