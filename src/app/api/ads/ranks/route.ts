import { handle } from "@/lib/server/http";
import { RANK_RUN_CAP, rankHistory, rankTargets } from "@/lib/server/adsOps";

/** The products to rank-check with their tracked keywords (the extension's list), and the checks so far. */
export const GET = handle(async () => Response.json({ targets: await rankTargets(), history: await rankHistory(), cap: RANK_RUN_CAP }));

/** Rank checks were removed in Step 7.8 (the extension opened Amazon search pages): an old extension's run is refused. */
export const POST = handle(async () => Response.json({ error: "Rank checks were removed: WS never fetches Amazon search pages. Update the extension (0.10.0)." }, { status: 410 }));
