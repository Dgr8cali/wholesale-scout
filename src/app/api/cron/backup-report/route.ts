import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { bearerIs } from "@/lib/server/secrets";
import { recordBackupRun } from "@/lib/server/backups";

/**
 * Step 8.0: the server's backup scripts (infra/backup) report each run here, with the cron secret.
 * Body: { kind: r2 | local | restore_test, status: ok | warning | failed, startedAt, finishedAt, message?, snapshot?, bytesAdded?, totalBytes?, durationS?, detail? }.
 */
export const POST = handle(async (req: NextRequest) => {
  if (!bearerIs(req.headers.get("authorization"), process.env.CRON_SECRET)) return Response.json({ error: "Unauthorised" }, { status: 401 });
  const body = await req.json().catch(() => null);
  try {
    return Response.json(await recordBackupRun(body));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
});
