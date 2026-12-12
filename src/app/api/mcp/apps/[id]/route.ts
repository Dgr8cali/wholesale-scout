import type { NextRequest } from "next/server";
import { revokeClient } from "@/lib/server/mcpAuth";
import { handle } from "@/lib/server/http";

type Ctx = { params: Promise<{ id: string }> };

/** Revoke an app: its tokens stop working at once. */
export const DELETE = handle(async (_req: NextRequest, ctx: Ctx) => {
  await revokeClient((await ctx.params).id);
  return Response.json({ ok: true });
});
