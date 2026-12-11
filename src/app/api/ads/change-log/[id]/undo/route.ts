import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { undoChange } from "@/lib/server/adsApply";

export const maxDuration = 60;

/** Undo one applied change: its old value back through the same call, logged as its own row. */
export const POST = handle(async (_req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  return Response.json(await undoChange(id));
});
