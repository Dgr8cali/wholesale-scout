import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { applyProposals } from "@/lib/server/adsApply";

export const maxDuration = 300;

/** { ids }: apply these proposals through the Amazon Ads API now (only while the kill switch is on). */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { ids?: unknown };
  const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 500) : [];
  if (!ids.length) return Response.json({ error: "ids: the proposals to apply" }, { status: 400 });
  return Response.json(await applyProposals(ids));
});
