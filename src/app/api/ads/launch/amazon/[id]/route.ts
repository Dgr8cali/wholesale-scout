import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { archiveLaunch, enableLaunch, launchView, retryLaunch } from "@/lib/server/adsLaunch";

export const maxDuration = 300;

/** One launch with its items. */
export const GET = handle(async (_req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  try {
    return Response.json({ launch: await launchView(id) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 404 });
  }
});

/**
 * { action: "retry" | "enable" | "archive", noCap?: boolean, archive?: boolean }
 * retry: a failed launch again (never a duplicate); enable: a paused launch switched on (its plan starts today);
 * archive: every campaign it created archived at Amazon (permanent: archive must be ticked).
 */
export const POST = handle(async (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { action?: string; noCap?: boolean; archive?: boolean };
  try {
    switch (b.action) {
      case "retry": return Response.json(await retryLaunch(id, { noCap: b.noCap === true }));
      case "enable": return Response.json(await enableLaunch(id, { noCap: b.noCap === true }));
      case "archive": return Response.json(await archiveLaunch(id, { archive: b.archive === true }));
      default: return Response.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
