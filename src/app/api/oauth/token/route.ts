import { tokenRequest } from "@/lib/server/mcpAuth";
import { formOf, json, oauthError, preflight } from "@/lib/server/mcpHttp";
import { clientIp, overLimit } from "@/lib/server/rateLimit";

/** The token endpoint: authorization_code (PKCE) and refresh_token. 30 a minute per address. */
export async function POST(req: Request) {
  const r = overLimit(`oauth-token:${clientIp(req.headers)}`, 30);
  if (r.over) return json({ error: "rate_limited" }, 429, { "Retry-After": String(r.retryAfterS) });
  try { return json(await tokenRequest(await formOf(req))); } catch (e) { return oauthError(e); }
}
export const OPTIONS = preflight;
