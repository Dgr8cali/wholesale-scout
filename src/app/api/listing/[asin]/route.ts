import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import {
  cancelPush, checkDraft, checkPushStatus, draftListing, dismissTerm, listingOptimiser, previewPush, refreshListing, resolveIssue, restoreTerm, saveDraft, submitPush, undoPush, unresolveIssue,
} from "@/lib/server/listingOptimiser";
import type { ListingText } from "@/lib/listing/optimiser";

type Ctx = { params: Promise<{ asin: string }> };
const asinOf = async (ctx: Ctx) => {
  const a = (await ctx.params).asin.toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(a)) throw new Error("An ASIN is 10 letters and digits");
  return a;
};
const textOf = (v: unknown): ListingText => {
  const d = (v ?? {}) as { title?: unknown; bullets?: unknown; backend?: unknown; highlights?: unknown };
  return { title: String(d.title ?? ""), highlights: String(d.highlights ?? ""), bullets: Array.isArray(d.bullets) ? d.bullets.map(String) : [], backend: String(d.backend ?? "") };
};

/** The listing optimiser for one product: content, Amazon's limits, the audit, the draft, the changes sent. */
export const GET = handle(async (_req: NextRequest, ctx: Ctx) => {
  try {
    return Response.json(await listingOptimiser(await asinOf(ctx)));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});

/**
 * Actions. Read-only on Amazon: refresh, draft (Scout), save_draft, check_draft, preview (VALIDATION_PREVIEW),
 * status. Changes Amazon: submit (after a VALID preview) and the submit of an undo's preview. UI only.
 */
export const POST = handle(async (req: NextRequest, ctx: Ctx) => {
  try {
    const asin = await asinOf(ctx);
    const b = (await req.json().catch(() => ({}))) as { action?: string; draft?: unknown; changeId?: unknown; force?: unknown; code?: unknown; note?: unknown; term?: unknown; reason?: unknown };
    const code = typeof b.code === "string" ? b.code.slice(0, 20) : "";
    const id = typeof b.changeId === "string" ? b.changeId : "";
    switch (b.action) {
      case "refresh": return Response.json(await refreshListing(asin));
      case "draft": return Response.json(await draftListing(asin, { force: b.force === true }));
      case "save_draft": return Response.json(await saveDraft(asin, textOf(b.draft)));
      case "check_draft": return Response.json(await checkDraft(asin, textOf(b.draft)));
      case "preview": return Response.json(await previewPush(asin, textOf(b.draft), { source: "manual" }));
      case "submit": return Response.json(await submitPush(id));
      case "undo": return Response.json(await undoPush(id));
      case "cancel": return Response.json(await cancelPush(id));
      case "status": return Response.json(await checkPushStatus(id));
      // WS only (nothing goes to Amazon): an issue from an old rejected submission stops counting until Amazon reports it again.
      case "resolve_issue": return Response.json(await resolveIssue(asin, code, typeof b.note === "string" ? b.note : null));
      case "unresolve_issue": return Response.json(await unresolveIssue(asin, code));
      // WS only: a converting term that doesn't fit this product leaves coverage and Scout's drafts until restored.
      case "dismiss_term": return Response.json(await dismissTerm(asin, String(b.term ?? ""), String(b.reason ?? "")));
      case "restore_term": return Response.json(await restoreTerm(asin, String(b.term ?? "")));
      default: throw new Error("Unknown action");
    }
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
