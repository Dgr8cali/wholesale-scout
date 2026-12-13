import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { unlinkCorrection } from "@/lib/server/stockDuplicates";

/** Undo "Already corrected": unlink the adjustment (the flag comes back). */
export const DELETE = handle(async (_req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  try {
    return Response.json(await unlinkCorrection((await ctx.params).id));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
