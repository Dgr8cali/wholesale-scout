import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { keywordsByText } from "@/lib/server/adsEdit";

/** ?asin=&text=: the product's keywords with this text (any match type), to edit from the Keywords page. */
export const GET = handle(async (req: NextRequest) => {
  const asin = req.nextUrl.searchParams.get("asin") ?? "", text = (req.nextUrl.searchParams.get("text") ?? "").trim();
  if (!/^[A-Z0-9]{10}$/.test(asin) || !text || text.length > 200) return Response.json({ error: "Needs an ASIN and a keyword" }, { status: 400 });
  return Response.json({ keywords: await keywordsByText(asin, text) });
});
