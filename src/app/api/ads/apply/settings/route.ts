import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { applySettings, saveApplySettings } from "@/lib/server/adsApply";

export const GET = handle(async () => Response.json(await applySettings()));

/** Any of: enabled, autoEnabled, floor, ceiling, maxMovePct, maxChanges, products: [{ asin, floor, ceiling, budgetCap }] ("" or null clears). */
export const PUT = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    return Response.json(await saveApplySettings({
      ...(b.enabled !== undefined ? { enabled: b.enabled === true } : {}),
      ...(b.autoEnabled !== undefined ? { autoEnabled: b.autoEnabled === true } : {}),
      ...(b.floor !== undefined ? { floor: b.floor as number } : {}),
      ...(b.ceiling !== undefined ? { ceiling: b.ceiling as number } : {}),
      ...(b.maxMovePct !== undefined ? { maxMovePct: b.maxMovePct as number } : {}),
      ...(b.maxChanges !== undefined ? { maxChanges: b.maxChanges as number } : {}),
      ...(Array.isArray(b.products) ? { products: (b.products as { asin: string }[]).filter((p) => p && typeof p.asin === "string") } : {}),
    }));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
