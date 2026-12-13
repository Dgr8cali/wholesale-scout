import { handle } from "@/lib/server/http";
import { reimbOverview } from "@/lib/server/reimb";

/** Money → Profit → Reimbursements: totals, the possible claims (by value, then deadline), the pull's progress. Read-only. */
export const GET = handle(async () => Response.json(await reimbOverview()));
