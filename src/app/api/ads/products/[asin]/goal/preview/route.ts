import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { goalPreview } from "@/lib/server/adsRules";
import { isGoal } from "@/lib/ads/goals";

type Ctx = { params: Promise<{ asin: string }> };

/** { goal }: what the change would do (old vs new). Nothing saved, nothing sent. */
export const POST = handle(async (req: NextRequest, ctx: Ctx) => {
  const asin = (await ctx.params).asin.toUpperCase();
  const b = (await req.json().catch(() => ({}))) as { goal?: unknown };
  if (!isGoal(b.goal)) return Response.json({ error: "goal: custom, launch, grow, profit, defend or clear_stock" }, { status: 400 });
  try {
    return Response.json(await goalPreview(asin, b.goal));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
