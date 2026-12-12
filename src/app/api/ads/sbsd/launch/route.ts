import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { assets, brands, cleanInput, createSbSd, previewSbSd, sbsdLaunches } from "@/lib/server/adsSbSdLaunch";

export const maxDuration = 300;

/** The SB/SD launches, newest first; with ?brands=1 also the brands (Brand Registry, read at Amazon) and the uploaded assets. */
export const GET = handle(async (req: NextRequest) => {
  const withBrands = req.nextUrl.searchParams.get("brands") === "1";
  const [launches, b, a] = await Promise.all([sbsdLaunches(), withBrands ? brands() : null, withBrands ? assets() : null]);
  return Response.json({ launches, ...(b ? { brands: b.brands, brandsError: b.error } : {}), ...(a ? { assets: a } : {}) });
});

/**
 * { action: "preview" | "launch", input: SB or SD input, paused?: boolean (default true), noCap?: boolean }
 * preview: the tree, the creative and every bid checked, the budget against the cap; nothing sent.
 * launch: checked again, then created at Amazon (paused unless paused: false).
 */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; input?: unknown; paused?: boolean; noCap?: boolean };
  if (b.action !== "preview" && b.action !== "launch") return Response.json({ error: "Unknown action" }, { status: 400 });
  try {
    const input = cleanInput(b.input);
    const choice = { paused: b.paused !== false, noCap: b.noCap === true };
    return Response.json(b.action === "preview" ? await previewSbSd(input, choice) : await createSbSd(input, choice));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
