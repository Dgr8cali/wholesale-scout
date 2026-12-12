import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { checkListingNow, dismissListingAlert, listingsOverview, listingWatch, saveWatchSettings } from "@/lib/server/listingWatch";

export const maxDuration = 120;
const ASIN = /^[A-Z0-9]{10}$/;

/** ?asin=: a product's Listing watch (sellers, Buy Box, history, alerts); without it: every watched ASIN (Ads → Listings). */
export const GET = handle(async (req: NextRequest) => {
  if (!req.nextUrl.searchParams.has("asin")) return Response.json(await listingsOverview());
  const asin = (req.nextUrl.searchParams.get("asin") ?? "").toUpperCase();
  if (!ASIN.test(asin)) return Response.json({ error: "That isn't an ASIN" }, { status: 400 });
  return Response.json(await listingWatch(asin));
});

/**
 * { action: "save", asin, type?: "own_brand" | "wholesale" | null, undercutPct?: number | null };
 * { action: "dismiss", id }; { action: "check", asin }: one read of its offers now (read-only).
 */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; asin?: string; id?: string; type?: unknown; undercutPct?: unknown; shareMinPct?: unknown; shareDropPts?: unknown };
  const asin = (b.asin ?? "").toUpperCase();
  if (b.action === "dismiss" && typeof b.id === "string" && /^[0-9a-f-]{36}$/i.test(b.id)) {
    await dismissListingAlert(b.id);
    return Response.json({ ok: true });
  }
  if (!ASIN.test(asin)) return Response.json({ error: "That isn't an ASIN" }, { status: 400 });
  if (b.action === "save") {
    try { await saveWatchSettings(asin, { type: b.type, undercutPct: b.undercutPct, shareMinPct: b.shareMinPct, shareDropPts: b.shareDropPts }); }
    catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
    return Response.json(await listingWatch(asin));
  }
  if (b.action === "check") {
    const check = await checkListingNow(asin);
    return Response.json({ check, watch: await listingWatch(asin) });
  }
  return Response.json({ error: "Unknown action" }, { status: 400 });
});
