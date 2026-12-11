import { handle } from "@/lib/server/http";
import { profitPage } from "@/lib/server/profit";

/** The Profit page: tiles, weekly rows, orders, account costs, reconciliation, the pull's progress. */
export const GET = handle(async () => Response.json(await profitPage()));
