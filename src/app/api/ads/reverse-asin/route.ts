import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { competitorRecs } from "@/lib/server/keywordFinder";
import {
  addOpportunityProposals, defenceAlertsFor, dismissOpportunity, keywordOpportunities, markDefenceSeen, reverseAsinView,
} from "@/lib/server/reverseAsin";

const asinOf = (v: unknown, what = "ASIN") => {
  const a = String(v ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error(`The ${what} is 10 letters and digits`);
  return a;
};

/**
 * Reverse ASIN (Brand Analytics Top Search Terms, stored weekly):
 * ?asin=X[&for=P] the terms X is in the top 3 for, compared with product P;
 * ?opportunities=P a product's opportunities and its defence alerts;
 * ?recs=X Amazon Ads' keyword suggestions stored for a competitor (only if Amazon accepts its ASIN).
 */
export const GET = handle(async (req: NextRequest) => {
  try {
    const q = req.nextUrl.searchParams;
    if (q.get("opportunities")) {
      const p = asinOf(q.get("opportunities"), "product");
      const [opps, defence] = await Promise.all([keywordOpportunities(p), defenceAlertsFor(p)]);
      return Response.json({ ...opps, defence });
    }
    if (q.get("recs")) return Response.json(await competitorRecs(asinOf(q.get("recs"))));
    return Response.json(await reverseAsinView(asinOf(q.get("asin")), q.get("for") ? asinOf(q.get("for"), "product") : null));
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
});

/**
 * Nothing goes to Amazon: propose (open keyword proposals, Propose mode, never applied automatically),
 * dismiss (not relevant, with a reason), seen (defence alerts), recs (ask Amazon Ads for a competitor's
 * keyword suggestions: read-only).
 */
export const POST = handle(async (req: NextRequest) => {
  try {
    const b = (await req.json().catch(() => ({}))) as { action?: string; product?: unknown; asin?: unknown; terms?: unknown; term?: unknown; reason?: unknown };
    switch (b.action) {
      case "propose": {
        const terms = Array.isArray(b.terms) ? b.terms.map(String).filter(Boolean) : [];
        if (!terms.length) throw new Error("Pick a term");
        return Response.json(await addOpportunityProposals(asinOf(b.product, "product"), terms));
      }
      case "dismiss": {
        const reason = String(b.reason ?? "").trim();
        if (!reason) throw new Error("Say why it isn't relevant");
        await dismissOpportunity(asinOf(b.product, "product"), String(b.term ?? ""), reason);
        return Response.json({ ok: true });
      }
      case "seen": await markDefenceSeen(asinOf(b.product, "product")); return Response.json({ ok: true });
      case "recs": return Response.json(await competitorRecs(asinOf(b.asin), { refresh: true }));
      default: throw new Error("Unknown action");
    }
  } catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
});
