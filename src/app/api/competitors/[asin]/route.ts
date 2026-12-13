import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import {
  addCompetitor, approveCandidate, competitorsView, markAlertsSeen, rejectCandidate, removeCompetitor, saveCompetitorSettings, suggestCompetitors,
} from "@/lib/server/competitors";

type Ctx = { params: Promise<{ asin: string }> };
const asinOf = async (ctx: Ctx) => {
  const a = (await ctx.params).asin.toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error("An ASIN is 10 letters and digits");
  return a;
};

/** The Competitors tab for one product: you and the tracked competitors, suggestions, alerts, the last run. */
export const GET = handle(async (_req: NextRequest, ctx: Ctx) => {
  try { return Response.json(await competitorsView(await asinOf(ctx))); } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
});

/**
 * WS only (nothing goes to Amazon): suggest, approve / reject a suggestion, add / remove by ASIN, mark alerts seen,
 * alert thresholds.
 */
export const POST = handle(async (req: NextRequest, ctx: Ctx) => {
  try {
    const asin = await asinOf(ctx);
    const b = (await req.json().catch(() => ({}))) as { action?: string; competitor?: unknown; settings?: Record<string, unknown> };
    const comp = typeof b.competitor === "string" ? b.competitor.trim().toUpperCase() : "";
    switch (b.action) {
      case "suggest": await suggestCompetitors(asin); return Response.json(await competitorsView(asin));
      case "approve": return Response.json(await approveCandidate(asin, comp));
      case "reject": return Response.json(await rejectCandidate(asin, comp));
      case "add": return Response.json(await addCompetitor(asin, comp));
      case "remove": return Response.json(await removeCompetitor(asin, comp));
      case "seen": return Response.json(await markAlertsSeen(asin));
      case "settings": await saveCompetitorSettings((b.settings ?? {}) as never); return Response.json(await competitorsView(asin));
      default: throw new Error("Unknown action");
    }
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
