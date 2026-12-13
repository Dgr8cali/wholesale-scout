import type { NextRequest } from "next/server";
import { ingestReceivedEmail } from "@/lib/server/adsHourly";
import { redact } from "@/lib/server/secrets";
import { verifySvix } from "@/lib/server/webhookSig";

export const maxDuration = 60;

/**
 * Resend's inbound webhook (event email.received): Amazon's scheduled hourly campaign report email arrives
 * here and its CSV is imported for dayparting. Open without signing in (proxy PUBLIC_PATHS); only a request
 * signed with RESEND_INBOUND_SECRET (Svix, whsec_…) is accepted. A 5xx makes Resend try again.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const body = await req.text();
  const ok = verifySvix(process.env.RESEND_INBOUND_SECRET, {
    id: req.headers.get("svix-id"), timestamp: req.headers.get("svix-timestamp"), signature: req.headers.get("svix-signature"),
  }, body);
  if (!ok) return Response.json({ error: "Bad signature" }, { status: 401 });
  let event: { type?: string; data?: { email_id?: string; from?: string; subject?: string; html?: string; text?: string } };
  try { event = JSON.parse(body); } catch { return Response.json({ error: "Not JSON" }, { status: 400 }); }
  if (event.type !== "email.received" || typeof event.data?.email_id !== "string") return Response.json({ ignored: true });
  try {
    // The body when the webhook carries it; otherwise it's read from Resend's API by id.
    const { from, subject, html, text } = event.data;
    const r = await ingestReceivedEmail(event.data.email_id, { email: { from, subject, html, text } });
    return Response.json(r);
  } catch (e) {
    const message = redact(e instanceof Error ? e.message : String(e));
    console.error(`[hourly] inbound email: ${message}`);
    return Response.json({ error: message }, { status: 502 });
  }
}
