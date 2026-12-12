import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { applyEdits, previewEdits, recentEdits } from "@/lib/server/adsEdit";
import type { Confirm, EditInput } from "@/lib/ads/edit";

export const maxDuration = 60;
const ASIN = /^[A-Z0-9]{10}$/;

/** ?asin=: the product's latest direct edits (Recent edits). */
export const GET = handle(async (req: NextRequest) => {
  const asin = req.nextUrl.searchParams.get("asin") ?? "";
  if (!ASIN.test(asin)) return Response.json({ error: "Needs an ASIN" }, { status: 400 });
  return Response.json({ edits: await recentEdits(asin) });
});

/**
 * { action: "preview" | "apply", edits: EditInput[], confirm?: { archive?, bigMove?, noCap? } }
 * preview reads Amazon and checks every rule without sending; apply checks again and sends what passes.
 */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; edits?: EditInput[]; confirm?: Confirm };
  if (b.action !== "preview" && b.action !== "apply") return Response.json({ error: "Unknown action" }, { status: 400 });
  if (!Array.isArray(b.edits)) return Response.json({ error: "Needs edits" }, { status: 400 });
  const confirm: Confirm = { archive: b.confirm?.archive === true, bigMove: b.confirm?.bigMove === true, noCap: b.confirm?.noCap === true };
  try {
    return Response.json(await (b.action === "apply" ? applyEdits : previewEdits)(b.edits, confirm));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
