import { handle } from "@/lib/server/http";
import { refreshOwnListings } from "@/lib/server/listingOptimiser";

/** Read every own-brand listing from Amazon now (read-only) and audit it. */
export const POST = handle(async () => {
  try {
    return Response.json({ listings: await refreshOwnListings() });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
