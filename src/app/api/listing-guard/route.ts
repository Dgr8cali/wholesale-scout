import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { guardNow, listingGuard } from "@/lib/server/listingGuard";

export const maxDuration = 60;
const ASIN = /^[A-Z0-9]{10}$/;

/** ?asin=: a product's Listing guard (title, bullets, main image, status, issues, changes). */
export const GET = handle(async (req: NextRequest) => {
  const asin = (req.nextUrl.searchParams.get("asin") ?? "").toUpperCase();
  if (!ASIN.test(asin)) return Response.json({ error: "That isn't an ASIN" }, { status: 400 });
  return Response.json(await listingGuard(asin));
});

/** { action: "check", asin }: read the listing and the catalog now (read-only). Alerts are dismissed through /api/listing-watch. */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; asin?: string };
  const asin = (b.asin ?? "").toUpperCase();
  if (b.action !== "check" || !ASIN.test(asin)) return Response.json({ error: "Unknown action" }, { status: 400 });
  const check = await guardNow(asin);
  return Response.json({ check, guard: await listingGuard(asin) });
});
