import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { decideGoalSuggestion } from "@/lib/server/adsGoals";
import { refreshProposals } from "@/lib/server/adsRules";

type Ctx = { params: Promise<{ id: string }> };

/** { action: accept | dismiss }: accept sets the suggested goal (logged as manual); dismiss leaves it. */
export const POST = handle(async (req: NextRequest, ctx: Ctx) => {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { action?: string };
  if (b.action !== "accept" && b.action !== "dismiss") return Response.json({ error: "action: accept or dismiss" }, { status: 400 });
  try {
    const s = await decideGoalSuggestion(id, b.action);
    if (b.action === "accept") await refreshProposals().catch(() => undefined);
    return Response.json({ suggestion: s });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
