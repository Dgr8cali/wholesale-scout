import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { reviewOverview, setOrdersApi, setReviewsEnabled, type OrdersApiMode } from "@/lib/server/reviewRequests";

/** Request a Review: the switch, the last run and the counts. */
export const GET = handle(async () => Response.json(await reviewOverview()));

/** { enabled }: "Send review requests automatically"; { ordersApi }: v0, side_by_side or v2026 (the Orders API migration). */
export const PUT = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { enabled?: unknown; ordersApi?: unknown };
  if (typeof b.ordersApi === "string") {
    try { return Response.json(await setOrdersApi(b.ordersApi as OrdersApiMode)); } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
  }
  if (typeof b.enabled !== "boolean") return Response.json({ error: "enabled: true or false" }, { status: 400 });
  return Response.json(await setReviewsEnabled(b.enabled));
});
