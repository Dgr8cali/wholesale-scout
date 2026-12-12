import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { archiveSbSd, checkModeration, enableSbSd, retrySbSd, sbsdLaunchView } from "@/lib/server/adsSbSdLaunch";

export const maxDuration = 300;

export const GET = handle(async (_req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  try {
    return Response.json({ launch: await sbsdLaunchView(id) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 404 });
  }
});

/**
 * { action: "retry" | "enable" | "archive" | "moderation", noCap?: boolean, archive?: boolean }
 * retry: a failed launch again (never a duplicate); enable: the paused campaigns switched on (cap checked again);
 * archive: its campaigns archived at Amazon (archive must be ticked); moderation: the SB ad's status read from Amazon.
 */
export const POST = handle(async (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { action?: string; noCap?: boolean; archive?: boolean };
  try {
    switch (b.action) {
      case "retry": return Response.json(await retrySbSd(id, { noCap: b.noCap === true }));
      case "enable": return Response.json(await enableSbSd(id, { noCap: b.noCap === true }));
      case "archive": return Response.json(await archiveSbSd(id, { archive: b.archive === true }));
      case "moderation": return Response.json(await checkModeration(id));
      default: return Response.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
