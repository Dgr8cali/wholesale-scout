import { handle } from "@/lib/server/http";
import { duplicateReceipts, removeManualCopy } from "@/lib/server/stockDuplicates";

/** Manual receipts that look like copies of Tracker receipts (same item, supplier and quantity within 14 days). Read-only. */
export const GET = handle(async () => Response.json({ duplicates: await duplicateReceipts() }));

/** { manualId }: remove the manual copy (an adjustment with reason "Duplicate receipt"; delete it to undo). WS only. */
export const POST = handle(async (req: Request) => {
  const b = (await req.json().catch(() => ({}))) as { manualId?: unknown };
  try {
    if (typeof b.manualId !== "string") throw new Error("Which receipt?");
    const adjustment = await removeManualCopy(b.manualId);
    return Response.json({ adjustment, undo: `/api/stock/movements/${adjustment.id}`, message: "Manual copy removed" });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
