import type { NextRequest } from "next/server";
import { reprocessImport } from "@/lib/server/adsHourly";
import { handle } from "@/lib/server/http";
import { redact } from "@/lib/server/secrets";

export const maxDuration = 60;

/** { importId }: Reprocess a skipped or failed emailed report: the email is read again by its id and retried. */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { importId?: unknown };
  if (typeof b.importId !== "string") return Response.json({ error: "Which import?" }, { status: 400 });
  try {
    return Response.json(await reprocessImport(b.importId));
  } catch (e) {
    return Response.json({ error: redact((e as Error).message) }, { status: 400 });
  }
});
