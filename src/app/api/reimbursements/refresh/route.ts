import { handle } from "@/lib/server/http";
import { startReimbPassNow } from "@/lib/server/reimb";

/** Start a pull now (the daily re-read, or the backfill when it hasn't run). Report requests only: read-only at Amazon. */
export const POST = handle(async () => Response.json(await startReimbPassNow()));
