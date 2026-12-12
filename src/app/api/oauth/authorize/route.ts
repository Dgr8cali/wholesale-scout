import type { NextRequest } from "next/server";
import { currentSession } from "@/lib/server/authRoutes";
import { decideAuthorize, issuer, OAuthError, type AuthorizeRequest } from "@/lib/server/mcpAuth";

/**
 * The consent page's answer (signed in: the proxy checked the session). { approve, ...the authorize request's
 * parameters } → { redirect } for the browser. Only an allowed account can approve.
 */
export async function POST(req: NextRequest) {
  // JSON only (a cross-site form can't send it without a preflight), and the session cookie is SameSite=Lax.
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return Response.json({ error: "JSON only" }, { status: 415 });
  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin && origin !== new URL(issuer()).origin) return Response.json({ error: "Wrong origin" }, { status: 403 });
  const b = (await req.json().catch(() => ({}))) as AuthorizeRequest & { approve?: boolean };
  const session = await currentSession(req);
  try {
    return Response.json(await decideAuthorize(b, session?.email ?? null, b.approve === true));
  } catch (e) {
    if (e instanceof OAuthError) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
