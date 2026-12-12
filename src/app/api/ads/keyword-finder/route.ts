import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { addListingKeywords, advanceKeywordFinder, finderAddExact, finderStatus, keywordFinder, refreshRecsNow } from "@/lib/server/keywordFinder";

export const maxDuration = 120;
const ASIN = /^[A-Z0-9]{10}$/;

/** ?asin=: one product's keyword finder; without it: the products and where the Brand Analytics pulls stand. */
export const GET = handle(async (req: NextRequest) => {
  const asin = req.nextUrl.searchParams.get("asin");
  if (asin != null) {
    if (!ASIN.test(asin)) return Response.json({ error: "That isn't an ASIN" }, { status: 400 });
    const t = req.nextUrl.searchParams.get("adType");
    return Response.json(await keywordFinder(asin, new Date(), { adType: t === "SP" || t === "SB" || t === "SD" ? t : "all" }));
  }
  return Response.json(await finderStatus());
});

const keywordsOf = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length && v.length <= 500 && v.every((x) => typeof x === "string" && x.trim().length > 0 && x.length <= 200) ? (v as string[]) : null;

/**
 * { action: "exact", asin, keywords }: approved harvest proposals for Ads → Proposals (nothing is sent to Amazon).
 * { action: "listing", asin, keywords }: copy to the product's listing keywords (the Amazon listing isn't touched).
 * { action: "recs", asin }: ask Amazon Ads for the product's keyword recommendations now (read-only).
 * { action: "run" }: one tick of the weekly pulls now (checks the open reports, asks for one missing).
 */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; asin?: string; keywords?: unknown };
  if ((b.action === "exact" || b.action === "listing") && typeof b.asin === "string" && ASIN.test(b.asin)) {
    const kws = keywordsOf(b.keywords);
    if (!kws) return Response.json({ error: "Pick up to 500 keywords" }, { status: 400 });
    return Response.json(b.action === "exact" ? await finderAddExact(b.asin, kws) : await addListingKeywords(b.asin, kws));
  }
  if (b.action === "recs" && typeof b.asin === "string" && ASIN.test(b.asin)) return Response.json(await refreshRecsNow(b.asin));
  if (b.action === "run") return Response.json(await advanceKeywordFinder({ force: true }));
  return Response.json({ error: "Unknown action" }, { status: 400 });
});
