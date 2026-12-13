import { handle } from "@/lib/server/http";
import { linkCorrection } from "@/lib/server/stockDuplicates";

/** { manualId, adjustmentId }: "Already corrected": link the adjustment that fixed it; the flag clears. WS only. */
export const POST = handle(async (req: Request) => {
  const b = (await req.json().catch(() => ({}))) as { manualId?: unknown; adjustmentId?: unknown };
  try {
    if (typeof b.manualId !== "string" || typeof b.adjustmentId !== "string") throw new Error("Which receipt and which adjustment?");
    const r = await linkCorrection(b.manualId, b.adjustmentId);
    return Response.json({ ...r, undo: `/api/stock/duplicates/link/${r.adjustmentId}`, message: "Marked as already corrected" });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
