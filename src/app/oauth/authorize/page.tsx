import type { Metadata } from "next";
import { cookies } from "next/headers";
import { Logo } from "@/components/Logo";
import { ConsentForm } from "@/components/settings/ConsentForm";
import { isAllowed, SESSION_COOKIE, sessionFor } from "@/lib/server/auth";
import { checkAuthorize, SCOPE_TEXT, type AuthorizeRequest } from "@/lib/server/mcpAuth";

export const metadata: Metadata = { title: "Connect an app · Wholesale Scout" };
export const dynamic = "force-dynamic";

const KEYS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "scope", "state", "resource"] as const;

/**
 * OAuth consent for the MCP server: an app (Claude's custom connector, the MCP Inspector) asks to use WS. Behind the
 * sign-in (the proxy sends you to /login first); only the allowed account can approve.
 */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = Object.fromEntries(KEYS.map((k) => [k, typeof sp[k] === "string" ? (sp[k] as string) : null])) as AuthorizeRequest;
  const session = (await sessionFor((await cookies()).get(SESSION_COOKIE)?.value))?.session ?? null;
  const check = await checkAuthorize(q);
  const allowed = isAllowed(session?.email);
  return (
    <div className="w-full max-w-md space-y-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <Logo size={44} />
        <h1 className="text-xl font-semibold">Connect an app to Wholesale Scout</h1>
      </div>
      <div className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs">
        {!check.ok ? (
          <div className="space-y-2" role="alert">
            <p className="text-sm font-medium">This request can&apos;t go ahead.</p>
            <p className="text-sm text-muted-foreground">{check.message}</p>
          </div>
        ) : !allowed ? (
          <p className="text-sm" role="alert">Only the Wholesale Scout account can connect apps. Sign in with it and try again.</p>
        ) : (
          <>
            <div className="space-y-1">
              <p className="text-sm"><span className="font-medium">{check.client.name}</span> wants to use Wholesale Scout as you.</p>
              <p className="text-xs text-muted-foreground">It goes back to <span className="num">{check.client.redirectHost}</span> afterwards. You can disconnect it any time in Settings → Security → Connected apps.</p>
            </div>
            <div className="space-y-2">
              <p className="field-label">It asks to</p>
              <ul className="space-y-2">
                {check.scopes.map((s) => (
                  <li key={s} className="rounded-lg border border-border p-3">
                    <p className="text-sm font-medium"><span className="num">{s}</span></p>
                    <p className="text-xs text-muted-foreground">{SCOPE_TEXT[s]}</p>
                  </li>
                ))}
              </ul>
              {check.scopes.includes("ws.write") && <p className="text-xs text-muted-foreground">Changes go through the same checks as the app: the kill switch, bid limits, budget caps and stale checks, each logged with Undo.</p>}
            </div>
            <ConsentForm request={q} />
          </>
        )}
      </div>
    </div>
  );
}
