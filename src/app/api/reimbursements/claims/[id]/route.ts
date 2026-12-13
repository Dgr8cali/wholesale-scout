import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { claimCaseText, dismissClaim, fileClaim, reopenClaim } from "@/lib/server/reimb";

/** The case text to copy into Seller Central (WS never files a case). */
export const GET = handle(async (_req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  try { return Response.json({ text: await claimCaseText(id) }); }
  catch (e) { const s = (e as { status?: number }).status; if (s) return Response.json({ error: (e as Error).message }, { status: s }); throw e; }
});

/** { action: "file", caseId? } | { action: "dismiss", reason } | { action: "reopen" }: the claim's status in WS only. */
export const POST = handle(async (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const b = (await req.json().catch(() => ({}))) as { action?: string; caseId?: unknown; reason?: unknown };
  try {
    if (b.action === "file") return Response.json(await fileClaim(id, typeof b.caseId === "string" ? b.caseId : null));
    if (b.action === "dismiss") return Response.json(await dismissClaim(id, typeof b.reason === "string" ? b.reason : ""));
    if (b.action === "reopen") return Response.json(await reopenClaim(id));
    return Response.json({ error: "action must be file, dismiss or reopen" }, { status: 400 });
  } catch (e) {
    const s = (e as { status?: number }).status;
    if (s) return Response.json({ error: (e as Error).message }, { status: s });
    throw e;
  }
});
