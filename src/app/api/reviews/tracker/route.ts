import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { advanceReviewTracker, dismissReviewAlert, productReviews, reviewsGainedSinceRequests } from "@/lib/server/reviewTracker";

export const maxDuration = 120;
const ASIN = /^[A-Z0-9]{10}$/;

/** ?asin=: a product's Reviews section; without it: ratings gained since review requests started (Settings). */
export const GET = handle(async (req: NextRequest) => {
  const asin = req.nextUrl.searchParams.get("asin");
  if (asin != null) {
    if (!ASIN.test(asin)) return Response.json({ error: "That isn't an ASIN" }, { status: 400 });
    return Response.json(await productReviews(asin));
  }
  return Response.json(await reviewsGainedSinceRequests());
});

/** { action: "dismiss", id } hides an alert; { action: "run" } takes today's snapshot now (one batched Keepa call). */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; id?: string };
  if (b.action === "dismiss" && typeof b.id === "string" && /^[0-9a-f-]{36}$/i.test(b.id)) {
    await dismissReviewAlert(b.id);
    return Response.json({ ok: true });
  }
  if (b.action === "run") return Response.json(await advanceReviewTracker({ force: true }));
  return Response.json({ error: "Unknown action" }, { status: 400 });
});
