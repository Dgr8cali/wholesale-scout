import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { goalHistory, goalSuggestions, ownBrands, productGoals, setOwnBrand, setProductGoal } from "@/lib/server/adsGoals";
import { refreshProposals } from "@/lib/server/adsRules";
import { isGoal } from "@/lib/ads/goals";

type Ctx = { params: Promise<{ asin: string }> };

/** The product's goal, whether it's your own brand (Defend), its history and open suggestions. */
export const GET = handle(async (_req: NextRequest, ctx: Ctx) => {
  const asin = (await ctx.params).asin.toUpperCase();
  const g = (await productGoals([asin])).get(asin);
  const own = (await ownBrands([asin])).get(asin) ?? null;
  return Response.json({ asin, goal: g?.goal ?? "custom", brand: g?.brand ?? null, setAt: g?.setAt ?? null, ownBrand: own, history: await goalHistory(asin), suggestions: await goalSuggestions({ asin }) });
});

/** { ownBrand: true | false | null }: marks the product as your own brand or not (null: follow My brands). WS only. */
export const PATCH = handle(async (req: NextRequest, ctx: Ctx) => {
  const asin = (await ctx.params).asin.toUpperCase();
  const b = (await req.json().catch(() => ({}))) as { ownBrand?: unknown };
  if (!(b.ownBrand === true || b.ownBrand === false || b.ownBrand === null)) return Response.json({ error: "ownBrand: true, false or null" }, { status: 400 });
  return Response.json({ ownBrand: await setOwnBrand(asin, b.ownBrand) });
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
