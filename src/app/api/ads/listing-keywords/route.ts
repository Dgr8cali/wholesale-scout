import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { addListingKeywords, listingKeywords, listingText, removeListingKeyword } from "@/lib/server/keywordFinder";

const ASIN = /^[A-Z0-9]{10}$/;

/** ?asin=: the product's listing keywords; &format=txt downloads them as text, one a line. */
export const GET = handle(async (req: NextRequest) => {
  const asin = req.nextUrl.searchParams.get("asin") ?? "";
  if (!ASIN.test(asin)) return Response.json({ error: "That isn't an ASIN" }, { status: 400 });
  const rows = await listingKeywords(asin);
  if (req.nextUrl.searchParams.get("format") === "txt") {
    return new Response(listingText(rows), { headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": `attachment; filename="listing-keywords-${asin}.txt"` } });
  }
  return Response.json({ asin, keywords: rows });
});

/** { action: "add", asin, keywords } or { action: "remove", asin, norm }. The Amazon listing isn't touched. */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; asin?: string; keywords?: unknown; norm?: unknown };
  if (typeof b.asin !== "string" || !ASIN.test(b.asin)) return Response.json({ error: "That isn't an ASIN" }, { status: 400 });
  if (b.action === "remove" && typeof b.norm === "string" && b.norm.length <= 200) { await removeListingKeyword(b.asin, b.norm); return Response.json({ ok: true }); }
  if (b.action === "add" && Array.isArray(b.keywords) && b.keywords.length <= 500 && b.keywords.every((x) => typeof x === "string" && x.length <= 200)) {
    return Response.json(await addListingKeywords(b.asin, (b.keywords as string[]).filter((x) => x.trim()), "added by you"));
  }
  return Response.json({ error: "Unknown action" }, { status: 400 });
});
