import { handle } from "@/lib/server/http";
import { refreshProfitNow } from "@/lib/server/profit";

/** Re-read the last 14 days of financial events now (or carry on the backfill). Read-only at Amazon. */
export const POST = handle(async () => Response.json(await refreshProfitNow()));
