import "server-only";
/** CORS and refusals for the MCP and OAuth endpoints: bearer tokens only (no cookies), so any origin may call them. */
import { OAuthError, resourceMetadataUrl } from "./mcpAuth";

export const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version, Retry-After",
  "Access-Control-Max-Age": "86400",
};

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store", ...extra } });

export const oauthError = (e: unknown) => {
  if (e instanceof OAuthError) return json(e.body(), e.status);
  throw e;
};

/** 401 for /mcp: where to find out how to get a token (RFC 9728). */
export function unauthorized(invalid: boolean) {
  const challenge = `Bearer resource_metadata="${resourceMetadataUrl()}", scope="ws.read ws.write"${invalid ? ', error="invalid_token", error_description="The access token is missing, expired or revoked"' : ""}`;
  return json({ error: invalid ? "invalid_token" : "unauthorized", error_description: "Connect Wholesale Scout first (OAuth)" }, 401, { "WWW-Authenticate": challenge });
}

/** The form or JSON body of an OAuth request, as strings. */
export async function formOf(req: Request): Promise<Record<string, string | undefined>> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(b).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  }
  const f = new URLSearchParams(await req.text().catch(() => ""));
  return Object.fromEntries(f.entries());
}
