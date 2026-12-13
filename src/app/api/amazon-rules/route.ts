import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { advanceAmazonWatch, amazonRulesView, markChangesSeen } from "@/lib/server/amazonWatch";

/** Settings → Amazon → Rules we depend on: the register with its flags, the watch's sources and recent changes. */
export const GET = handle(async () => Response.json(await amazonRulesView()));

/**
 * { action: "seen", ids? }: mark changes read (all unseen when no ids); they leave Today.
 * { action: "check_now" }: run the Amazon changes check now (public pages and read-only Product Type Definitions).
 */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: unknown; ids?: unknown };
  if (b.action === "seen") {
    const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string") : null;
    return Response.json({ seen: await markChangesSeen(ids), view: await amazonRulesView() });
  }
  if (b.action === "check_now") return Response.json({ tick: await advanceAmazonWatch({ force: true }), view: await amazonRulesView() });
  return Response.json({ error: "action: seen or check_now" }, { status: 400 });
});
