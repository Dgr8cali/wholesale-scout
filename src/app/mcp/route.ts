import type { NextRequest } from "next/server";
import { verifyAccessToken } from "@/lib/server/mcpAuth";
import { CORS, json, preflight, unauthorized } from "@/lib/server/mcpHttp";
import { serveMcp } from "@/lib/server/mcpServer";
import { sha256 } from "@/lib/server/auth";
import { clientIp, overLimit } from "@/lib/server/rateLimit";

/** Requests per minute per access token (and per address without a valid one). */
export const MCP_PER_MINUTE = 60;

/**
 * The MCP endpoint (Streamable HTTP, stateless, JSON responses), for Claude's custom connector. Open in the proxy:
 * the bearer token is checked here (OAuth, src/lib/server/mcpAuth.ts), then 60 requests a minute per token.
 */
async function handler(req: NextRequest) {
  const ip = clientIp(req.headers);
  const auth = req.headers.get("authorization") ?? "";
  const token = /^Bearer\s+(\S+)$/i.exec(auth)?.[1] ?? null;
  let who;
  try { who = await verifyAccessToken(token); } catch { return json({ error: "temporarily_unavailable", error_description: "Couldn't check the token: try again in a moment" }, 503); }
  if (!who) {
    const r = overLimit(`mcp-anon:${ip}`, MCP_PER_MINUTE);
    if (r.over) return json({ error: "rate_limited" }, 429, { "Retry-After": String(r.retryAfterS) });
    return unauthorized(!!token);
  }
  const r = overLimit(`mcp:${sha256(who.token)}`, MCP_PER_MINUTE);
  if (r.over) return json({ jsonrpc: "2.0", error: { code: -32000, message: `Rate limit: ${MCP_PER_MINUTE} requests a minute. Try again in ${r.retryAfterS}s.` }, id: null }, 429, { "Retry-After": String(r.retryAfterS) });
  const res = await serveMcp(req, who);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export const GET = handler;
export const POST = handler;
export const DELETE = handler;
export const OPTIONS = preflight;
