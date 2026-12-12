import { registerClient } from "@/lib/server/mcpAuth";
import { json, oauthError, preflight } from "@/lib/server/mcpHttp";
import { clientIp, overLimit } from "@/lib/server/rateLimit";

/** RFC 7591 dynamic client registration (public clients). 10 an hour per address. */
export async function POST(req: Request) {
  const r = overLimit(`oauth-register:${clientIp(req.headers)}`, 10, Date.now(), 60 * 60_000);
  if (r.over) return json({ error: "rate_limited", error_description: "Too many registrations from this address" }, 429, { "Retry-After": String(r.retryAfterS) });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "invalid_client_metadata", error_description: "A JSON body is required" }, 400);
  try { return json(await registerClient(body), 201); } catch (e) { return oauthError(e); }
}
export const OPTIONS = preflight;
