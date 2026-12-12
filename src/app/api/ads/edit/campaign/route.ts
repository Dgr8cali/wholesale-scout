import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { campaignDetail } from "@/lib/server/adsEdit";

/** ?id=<Amazon campaign ID or WS's campaign ID>: the campaign with its ad groups, keywords, targets and negatives. */
export const GET = handle(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!/^[0-9a-zA-Z-]{1,40}$/.test(id)) return Response.json({ error: "Needs a campaign ID" }, { status: 400 });
  try { return Response.json(await campaignDetail(id)); } catch (e) { return Response.json({ error: (e as Error).message }, { status: 404 }); }
});
