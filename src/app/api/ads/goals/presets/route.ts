import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { goalPresets, saveGoalPresets } from "@/lib/server/adsGoals";
import { DEFAULT_PRESETS } from "@/lib/ads/goals";

/** The goal presets (Advertising → Automation → Ad settings → Goals), with the built-in defaults. */
export const GET = handle(async () => Response.json({ presets: await goalPresets(), defaults: DEFAULT_PRESETS }));

/** { presets } (partial): saved over the current ones; bad values fall back to the defaults. */
export const PUT = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { presets?: unknown; reset?: boolean };
  if (b.reset) return Response.json({ presets: await saveGoalPresets(DEFAULT_PRESETS) });
  return Response.json({ presets: await saveGoalPresets(b.presets ?? {}) });
});
