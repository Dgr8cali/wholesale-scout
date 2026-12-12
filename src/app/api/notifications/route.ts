import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { notifyOverview, saveNotifySettings, sendTestEmail } from "@/lib/server/notify";

export const maxDuration = 60;

/** Settings → Notifications: the mailer's state (no values), the switches and the send log. */
export const GET = handle(async () => Response.json(await notifyOverview()));

/** { action: "save", enabled?, digest? } or { action: "test" } (sends one email to ALERT_EMAIL_TO, now). */
export const POST = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as { action?: string; enabled?: Record<string, unknown>; digest?: unknown; instant?: Record<string, unknown> };
  if (b.action === "save") {
    if (b.enabled != null && (typeof b.enabled !== "object" || Array.isArray(b.enabled))) return Response.json({ error: "enabled: an object of true/false" }, { status: 400 });
    if (b.instant != null && (typeof b.instant !== "object" || Array.isArray(b.instant))) return Response.json({ error: "instant: an object of true/false" }, { status: 400 });
    await saveNotifySettings({ enabled: b.enabled, digest: b.digest, instant: b.instant });
    return Response.json(await notifyOverview());
  }
  if (b.action === "test") {
    const test = await sendTestEmail();
    return Response.json({ test, overview: await notifyOverview() });
  }
  return Response.json({ error: "Unknown action" }, { status: 400 });
});
