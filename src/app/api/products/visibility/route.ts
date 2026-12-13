import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { markVisibilitySeen, setPin, visibilityView } from "@/lib/server/visibility";

const asinOf = (v: unknown) => {
  const a = String(v ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error("The ASIN is 10 letters and digits");
  return a;
};

/** ?asin=P: the product's search visibility (Brand Analytics Search Query Performance, 13 weeks). */
export const GET = handle(async (req: NextRequest) => {
  try {
    return Response.json(await visibilityView(asinOf(req.nextUrl.searchParams.get("asin"))));
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
});

/** Nothing goes to Amazon: pin or unpin a term ({ asin, term, on }), or mark the product's alerts seen ({ asin, action: "seen" }). */
export const POST = handle(async (req: NextRequest) => {
  try {
    const b = (await req.json().catch(() => ({}))) as { asin?: unknown; term?: unknown; on?: unknown; action?: string };
    const asin = asinOf(b.asin);
    if (b.action === "seen") { await markVisibilitySeen(asin); return Response.json({ ok: true }); }
    await setPin(asin, String(b.term ?? ""), b.on !== false);
    return Response.json({ ok: true });
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
});
