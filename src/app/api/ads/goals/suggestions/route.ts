import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { goalSuggestions } from "@/lib/server/adsGoals";

/** Open goal suggestions (a launch plan reaching a new phase), ?asin= for one product. */
export const GET = handle(async (req: NextRequest) => {
  const asin = req.nextUrl.searchParams.get("asin")?.toUpperCase() || undefined;
  return Response.json({ suggestions: await goalSuggestions({ asin }) });
});
