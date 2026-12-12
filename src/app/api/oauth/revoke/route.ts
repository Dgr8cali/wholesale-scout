import { revokeToken } from "@/lib/server/mcpAuth";
import { formOf, json, preflight } from "@/lib/server/mcpHttp";
import { clientIp, overLimit } from "@/lib/server/rateLimit";

/** RFC 7009: revoke an access or refresh token (and its grant). Always 200, whatever the token. */
export async function POST(req: Request) {
  const r = overLimit(`oauth-revoke:${clientIp(req.headers)}`, 30);
  if (r.over) return json({ error: "rate_limited" }, 429, { "Retry-After": String(r.retryAfterS) });
  await revokeToken((await formOf(req)).token);
  return json({});
}
export const OPTIONS = preflight;
