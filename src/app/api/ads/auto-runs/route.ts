import { handle } from "@/lib/server/http";
import { autoRuns } from "@/lib/server/adsAuto";

/** The scheduled auto-apply runs, newest first, with the switches' state and whether email is set up. */
export const GET = handle(async () => Response.json(await autoRuns()));
