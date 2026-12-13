import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { advanceImpressionShare, marketShareView, proposeUnderExposed } from "@/lib/server/marketShare";

const asinOf = (v: unknown) => {
  const a = String(v ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error("The ASIN is 10 letters and digits");
  return a;
};

/** ?asin=P: the product's market share (paid share from Ads API v1, total share from Brand Analytics, 13 weeks). */
export const GET = handle(async (req: NextRequest) => {
  try {
    return Response.json(await marketShareView(asinOf(req.nextUrl.searchParams.get("asin"))));
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
});

/**
 * Nothing changes on Amazon here.
 * { asin, term, action: "propose" }: an Under-exposed winner's bid becomes an open proposal (Propose mode: you approve and apply it on Proposals).
 * { action: "pull" }: check the pending impression share report now, or ask for the next week due (a report request: read-only).
 */
export const POST = handle(async (req: NextRequest) => {
  try {
    const b = (await req.json().catch(() => ({}))) as { asin?: unknown; term?: unknown; action?: string };
    if (b.action === "pull") return Response.json(await advanceImpressionShare({ force: true }));
    if (b.action === "propose") return Response.json(await proposeUnderExposed(asinOf(b.asin), String(b.term ?? "")));
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
});
