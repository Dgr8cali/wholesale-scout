import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { daypartOverview, refreshSchedules, revertAllDayparting, saveDaypartSettings, setProductDaypart } from "@/lib/server/daypart";

export const maxDuration = 60;
const ASIN = /^[A-Z0-9]{10}$/;

/** Dayparting: settings, per-product switches, proposed schedules, bids moved now, recent changes. */
export const GET = handle(async () => Response.json(await daypartOverview()));

/**
 * { action: "settings", apply?, cutPct?, boostPct?, lookbackDays?, minClicks?, acosFactor?, maxOrders? }
 * { action: "product", asin, on }: the product's Dayparting switch (off by default)
 * { action: "revert" }: every moved bid back to its base now, and dayparting set to Propose
 * { action: "recompute" }: the proposed schedules from the hourly data now
 */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    if (b.action === "settings") {
      const { action: _a, ...rest } = b; void _a;
      return Response.json({ settings: await saveDaypartSettings(rest) });
    }
    if (b.action === "product") {
      if (typeof b.asin !== "string" || !ASIN.test(b.asin) || typeof b.on !== "boolean") return Response.json({ error: "Needs an ASIN and on: true or false" }, { status: 400 });
      await setProductDaypart(b.asin, b.on);
      return Response.json({ ok: true });
    }
    if (b.action === "revert") return Response.json(await revertAllDayparting());
    if (b.action === "recompute") return Response.json({ campaigns: await refreshSchedules() });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
  return Response.json({ error: "Unknown action" }, { status: 400 });
});
