import { handle } from "@/lib/server/http";
import { restockPlan, saveItemLeadTimes, saveSupplierDefaults } from "@/lib/server/restock";
import { ensureStockItemForAsin, markSentToFba } from "@/lib/server/stock";

export const maxDuration = 120;

/** The restock plan: every active SKU's demand, sends to FBA, reorders and overstock. Read-only. */
export const GET = handle(async () => Response.json(await restockPlan()));

const bad = (message: string) => Object.assign(new Error(message), { status: 400 });

/**
 * WS-only actions (nothing goes to Amazon): "sent" (Mark sent to FBA: a home → FBA stock movement),
 * "item" (make the stock item for an Amazon-only SKU, to buy it), "lead" (an item's lead times, case
 * pack and MOQ), "supplier" (a supplier's defaults).
 */
export const POST = handle(async (req: Request) => {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    switch (b.action) {
      case "sent":
        if (typeof b.itemId !== "string") throw bad("An item is needed");
        return Response.json({ movement: await markSentToFba({ itemId: b.itemId, quantity: Number(b.quantity), date: typeof b.date === "string" ? b.date : undefined }) });
      case "item": {
        const asin = String(b.asin ?? "").trim().toUpperCase();
        if (!/^[A-Z0-9]{10}$/.test(asin)) throw bad("An ASIN is 10 letters and digits");
        return Response.json({ item: await ensureStockItemForAsin(asin, { name: typeof b.name === "string" ? b.name : null }) });
      }
      case "lead":
        if (typeof b.itemId !== "string") throw bad("An item is needed");
        await saveItemLeadTimes(b.itemId, (b.fields ?? {}) as Record<string, unknown>);
        return Response.json({ ok: true });
      case "supplier":
        if (typeof b.supplierId !== "string") throw bad("A supplier is needed");
        await saveSupplierDefaults(b.supplierId, (b.fields ?? {}) as Record<string, unknown>);
        return Response.json({ ok: true });
      default:
        throw bad("Unknown action");
    }
  } catch (e) {
    const err = e as Error & { status?: number };
    return Response.json({ error: err.message }, { status: err.status ?? 400 });
  }
});
