import { handle } from "@/lib/server/http";
import { reviewOverview, runReviewRequestsNow } from "@/lib/server/reviewRequests";

export const maxDuration = 120;

/** Run the job once now (only while the switch is on); the watchdog finishes what's left. */
export const POST = handle(async () => {
  const tick = await runReviewRequestsNow();
  return Response.json({ tick, overview: await reviewOverview() });
});
