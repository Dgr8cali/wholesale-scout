import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { goalHistory, goalSuggestions, productGoals, setProductGoal } from "@/lib/server/adsGoals";
import { refreshProposals } from "@/lib/server/adsRules";
import { isGoal } from "@/lib/ads/goals";

type Ctx = { params: Promise<{ asin: string }> };

/** The product's goal, its history and open suggestions. */
export const GET = handle(async (_req: NextRequest, ctx: Ctx) => {
  const asin = (await ctx.params).asin.toUpperCase();
  const g = (await productGoals([asin])).get(asin);
  return Response.json({ asin, goal: g?.goal ?? "custom", brand: g?.brand ?? null, setAt: g?.setAt ?? null, history: await goalHistory(asin), suggestions: await goalSuggestions({ asin }) });
});

/**
 * { goal, brand? }: sets the goal (WS only: nothing is sent to Amazon), logged in the change log as
 * manual; the proposals are then refreshed under it.
 */
export const PUT = handle(async (req: NextRequest, ctx: Ctx) => {
  const asin = (await ctx.params).asin.toUpperCase();
  const b = (await req.json().catch(() => ({}))) as { goal?: unknown; brand?: unknown };
  if (!isGoal(b.goal)) return Response.json({ error: "goal: custom, launch, grow, profit, defend or clear_stock" }, { status: 400 });
  try {
    const r = await setProductGoal(asin, b.goal, { source: "manual", ...(typeof b.brand === "string" || b.brand === null ? { brand: b.brand as string | null } : {}) });
    const refreshed = r.changed ? await refreshProposals().then(() => true, () => false) : false;
    return Response.json({ ...r, refreshed });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
