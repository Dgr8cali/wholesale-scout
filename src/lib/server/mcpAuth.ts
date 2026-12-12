import "server-only";
/**
 * OAuth 2.1 for the MCP server (/mcp), per the MCP authorization spec: protected-resource and authorization-server
 * metadata, dynamic client registration (public clients, PKCE S256 only), a consent page behind the WS sign-in,
 * short-lived access tokens and rotating refresh tokens. Only an address in AUTH_ALLOWED_EMAILS can approve, and a
 * token stops working the moment that address leaves the list. Codes and tokens are stored as SHA-256 hashes.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isAllowed, sha256 } from "./auth";
import { db, must } from "./db";

export const SCOPES = ["ws.read", "ws.write"] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_TEXT: Record<Scope, string> = {
  "ws.read": "Read your products, profit, ads dashboard, proposals, change log, keywords, reviews, listing watch, dayparting and settings",
  "ws.write": "Make changes: apply, approve or dismiss proposals, undo changes, edit bids, budgets and states in Amazon Ads (preview first), and change rule modes, auto-apply and targets",
};
export const ACCESS_SECONDS = 60 * 60;
export const REFRESH_DAYS = 30;
export const CODE_SECONDS = 300;
const DAY = 86_400_000;

/** Where WS lives: the issuer, and the MCP endpoint (the protected resource). */
export const issuer = () => (process.env.MCP_ISSUER ?? "https://ws.dgr8cali.co.uk").replace(/\/$/, "");
export const resourceUrl = () => `${issuer()}/mcp`;
export const resourceMetadataUrl = () => `${issuer()}/.well-known/oauth-protected-resource`;

export function protectedResourceMetadata() {
  return {
    resource: resourceUrl(),
    authorization_servers: [issuer()],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Wholesale Scout",
  };
}

export function authorizationServerMetadata() {
  const i = issuer();
  return {
    issuer: i,
    authorization_endpoint: `${i}/oauth/authorize`,
    token_endpoint: `${i}/api/oauth/token`,
    registration_endpoint: `${i}/api/oauth/register`,
    revocation_endpoint: `${i}/api/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...SCOPES],
  };
}

/** An OAuth error, as the token and registration endpoints answer it. */
export class OAuthError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
  body() { return { error: this.code, error_description: this.message }; }
}

const b64url = (b: Buffer) => b.toString("base64url");
const random = (prefix: string) => prefix + b64url(randomBytes(32));
const iso = (ms: number) => new Date(ms).toISOString();
export const pkceChallenge = (verifier: string) => b64url(createHash("sha256").update(verifier).digest());

/** https anywhere, or http on this machine only (the MCP Inspector, a local client). No fragments. */
export function redirectAllowed(uri: string): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

export function parseScopes(scope: string | null | undefined): Scope[] | null {
  if (!scope?.trim()) return [...SCOPES];
  const list = [...new Set(scope.trim().split(/\s+/))];
  return list.every((s) => (SCOPES as readonly string[]).includes(s)) ? (list as Scope[]) : null;
}

/* ===================== clients ===================== */

export interface McpClient { client_id: string; client_name: string; redirect_uris: string[]; created_at: string; approved_at: string | null; last_used_at: string | null; revoked_at: string | null }
const CLIENT_COLS = "client_id, client_name, redirect_uris, created_at, approved_at, last_used_at, revoked_at";

/** RFC 7591: a public client (no secret); its redirect URIs are the only ones a code can go to. */
export async function registerClient(meta: unknown) {
  const m = (meta ?? {}) as Record<string, unknown>;
  const uris = m.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === "string" && u.length <= 2000)) throw new OAuthError("invalid_redirect_uri", "redirect_uris: one to ten URIs");
  const bad = (uris as string[]).find((u) => !redirectAllowed(u));
  if (bad) throw new OAuthError("invalid_redirect_uri", `Not allowed: ${bad.slice(0, 200)} (https, or http on localhost)`);
  const grants = Array.isArray(m.grant_types) ? (m.grant_types as unknown[]) : ["authorization_code"];
  if (!grants.includes("authorization_code") || grants.some((g) => g !== "authorization_code" && g !== "refresh_token")) throw new OAuthError("invalid_client_metadata", "grant_types: authorization_code (and refresh_token)");
  const responses = Array.isArray(m.response_types) ? (m.response_types as unknown[]) : ["code"];
  if (responses.some((r) => r !== "code")) throw new OAuthError("invalid_client_metadata", "response_types: code");
  const name = (typeof m.client_name === "string" && m.client_name.trim() ? m.client_name.trim() : "MCP client").replace(/[\u0000-\u001f]/g, "").slice(0, 100);
  const clientId = `wsc_${b64url(randomBytes(18))}`;
  const row = must(await db().from("mcp_clients").insert({ client_id: clientId, client_name: name, redirect_uris: uris }).select(CLIENT_COLS).single(), "register client") as McpClient;
  return {
    client_id: row.client_id, client_name: row.client_name, redirect_uris: row.redirect_uris,
    client_id_issued_at: Math.floor(Date.parse(row.created_at ?? new Date().toISOString()) / 1000),
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
  };
}

async function clientOf(clientId: string | null | undefined): Promise<McpClient | null> {
  if (!clientId) return null;
  return must(await db().from("mcp_clients").select(CLIENT_COLS).eq("client_id", clientId).maybeSingle(), "client") as McpClient | null;
}

/* ===================== authorize (the consent page) ===================== */

export interface AuthorizeRequest {
  response_type?: string | null; client_id?: string | null; redirect_uri?: string | null; code_challenge?: string | null;
  code_challenge_method?: string | null; scope?: string | null; state?: string | null; resource?: string | null;
}
/** What the consent page shows, or why it can't go on. `redirect`: the error can go back to the client. */
export type AuthorizeCheck =
  | { ok: true; client: { id: string; name: string; redirectHost: string }; scopes: Scope[]; redirectUri: string; state: string | null; resource: string | null }
  | { ok: false; error: string; message: string; redirect: string | null };

const withParams = (uri: string, p: Record<string, string | null | undefined>) => {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(p)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
};

export async function checkAuthorize(q: AuthorizeRequest): Promise<AuthorizeCheck> {
  const client = await clientOf(q.client_id);
  if (!client || client.revoked_at) return { ok: false, error: "invalid_client", message: client ? "This app was disconnected: add it again in Claude to reconnect." : "Unknown app: it has to register first.", redirect: null };
  // An unregistered redirect URI never gets a redirect, even an error one.
  if (!q.redirect_uri || !client.redirect_uris.includes(q.redirect_uri)) return { ok: false, error: "invalid_request", message: "The redirect address isn't one this app registered.", redirect: null };
  const fail = (error: string, message: string): AuthorizeCheck => ({ ok: false, error, message, redirect: withParams(q.redirect_uri!, { error, error_description: message, state: q.state, iss: issuer() }) });
  if (q.response_type !== "code") return fail("unsupported_response_type", "response_type must be code");
  if (!q.code_challenge || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) return fail("invalid_request", "PKCE is required (code_challenge)");
  if (q.code_challenge_method !== "S256") return fail("invalid_request", "code_challenge_method must be S256");
  const scopes = parseScopes(q.scope);
  if (!scopes) return fail("invalid_scope", `Scopes: ${SCOPES.join(", ")}`);
  if (q.resource && q.resource.replace(/\/$/, "") !== resourceUrl()) return fail("invalid_target", `resource must be ${resourceUrl()}`);
  return { ok: true, client: { id: client.client_id, name: client.client_name, redirectHost: new URL(q.redirect_uri).host }, scopes, redirectUri: q.redirect_uri, state: q.state ?? null, resource: q.resource ?? null };
}

/**
 * The owner's answer on the consent page (signed in: `email` is the session's). Approve: a one-time code, five minutes.
 * Returns where to send the browser.
 */
export async function decideAuthorize(q: AuthorizeRequest, email: string | null, approve: boolean, now = Date.now()): Promise<{ redirect: string }> {
  if (!isAllowed(email)) throw new OAuthError("access_denied", "Only the Wholesale Scout account can connect apps", 403);
  const c = await checkAuthorize(q);
  if (!c.ok) {
    if (c.redirect) return { redirect: c.redirect };
    throw new OAuthError(c.error, c.message);
  }
  if (!approve) return { redirect: withParams(c.redirectUri, { error: "access_denied", error_description: "The request was declined", state: c.state, iss: issuer() }) };
  const code = random("wsa_");
  must(await db().from("mcp_codes").insert({
    code_hash: sha256(code), client_id: c.client.id, redirect_uri: c.redirectUri, code_challenge: q.code_challenge, scopes: c.scopes,
    resource: c.resource, email: email!.toLowerCase(), expires_at: iso(now + CODE_SECONDS * 1000),
  }), "authorization code");
  must(await db().from("mcp_clients").update({ approved_at: iso(now) }).eq("client_id", c.client.id).is("approved_at", null), "approve client");
  return { redirect: withParams(c.redirectUri, { code, state: c.state, iss: issuer() }) };
}

/* ===================== tokens ===================== */

interface TokenRow { id: string; token_hash: string; kind: "access" | "refresh"; client_id: string; grant_id: string; scopes: string[]; resource: string | null; email: string; expires_at: string; used_at: string | null; revoked_at: string | null }

async function issueTokens(clientId: string, grantId: string, scopes: string[], resource: string | null, email: string, now: number) {
  const access = random("wsm_"), refresh = random("wsr_");
  must(await db().from("mcp_tokens").insert([
    { token_hash: sha256(access), kind: "access", client_id: clientId, grant_id: grantId, scopes, resource, email, expires_at: iso(now + ACCESS_SECONDS * 1000) },
    { token_hash: sha256(refresh), kind: "refresh", client_id: clientId, grant_id: grantId, scopes, resource, email, expires_at: iso(now + REFRESH_DAYS * DAY) },
  ]), "issue tokens");
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: scopes.join(" ") };
}

const revokeGrant = async (grantId: string, now: number) =>
  must(await db().from("mcp_tokens").update({ revoked_at: iso(now) }).eq("grant_id", grantId).is("revoked_at", null), "revoke grant");

/** The token endpoint: authorization_code (with the PKCE verifier) or refresh_token (rotated: each works once). */
export async function tokenRequest(p: Record<string, string | undefined>, now = Date.now()) {
  if (p.grant_type === "authorization_code") {
    if (!p.code || !p.code_verifier || !p.redirect_uri || !p.client_id) throw new OAuthError("invalid_request", "code, code_verifier, redirect_uri and client_id are required");
    const row = must(await db().from("mcp_codes").select("*").eq("code_hash", sha256(p.code)).maybeSingle(), "code") as
      { client_id: string; redirect_uri: string; code_challenge: string; scopes: string[]; resource: string | null; email: string; expires_at: string; used_at: string | null } | null;
    if (!row || row.used_at || Date.parse(row.expires_at) <= now) throw new OAuthError("invalid_grant", "The code is unknown, used or expired");
    must(await db().from("mcp_codes").update({ used_at: iso(now) }).eq("code_hash", sha256(p.code)), "use code");
    if (row.client_id !== p.client_id) throw new OAuthError("invalid_grant", "The code was issued to another client");
    if (row.redirect_uri !== p.redirect_uri) throw new OAuthError("invalid_grant", "redirect_uri doesn't match");
    if (pkceChallenge(p.code_verifier) !== row.code_challenge) throw new OAuthError("invalid_grant", "PKCE verification failed");
    if (p.resource && p.resource.replace(/\/$/, "") !== resourceUrl()) throw new OAuthError("invalid_target", `resource must be ${resourceUrl()}`);
    const client = await clientOf(row.client_id);
    if (!client || client.revoked_at) throw new OAuthError("invalid_client", "This app was disconnected", 401);
    if (!isAllowed(row.email)) throw new OAuthError("invalid_grant", "That account can no longer use Wholesale Scout");
    return issueTokens(row.client_id, randomUUID(), row.scopes, row.resource ?? (p.resource ? resourceUrl() : null), row.email, now);
  }
  if (p.grant_type === "refresh_token") {
    if (!p.refresh_token || !p.client_id) throw new OAuthError("invalid_request", "refresh_token and client_id are required");
    const row = must(await db().from("mcp_tokens").select("*").eq("token_hash", sha256(p.refresh_token)).eq("kind", "refresh").maybeSingle(), "refresh token") as TokenRow | null;
    if (!row || row.revoked_at || Date.parse(row.expires_at) <= now) throw new OAuthError("invalid_grant", "The refresh token is unknown, revoked or expired");
    if (row.client_id !== p.client_id) throw new OAuthError("invalid_grant", "The refresh token was issued to another client");
    // A refresh token works once: a second use means it leaked, so the whole grant goes.
    if (row.used_at) { await revokeGrant(row.grant_id, now); throw new OAuthError("invalid_grant", "The refresh token was already used: the connection was revoked, connect again"); }
    const client = await clientOf(row.client_id);
    if (!client || client.revoked_at) throw new OAuthError("invalid_client", "This app was disconnected", 401);
    if (!isAllowed(row.email)) throw new OAuthError("invalid_grant", "That account can no longer use Wholesale Scout");
    let scopes = row.scopes;
    if (p.scope) {
      const asked = parseScopes(p.scope);
      if (!asked || asked.some((s) => !row.scopes.includes(s))) throw new OAuthError("invalid_scope", "Only the scopes already granted");
      scopes = asked;
    }
    must(await db().from("mcp_tokens").update({ used_at: iso(now) }).eq("id", row.id), "use refresh token");
    // The old access token goes with the old refresh token.
    must(await db().from("mcp_tokens").update({ revoked_at: iso(now) }).eq("grant_id", row.grant_id).eq("kind", "access").is("revoked_at", null), "rotate");
    return issueTokens(row.client_id, row.grant_id, scopes, row.resource, row.email, now);
  }
  throw new OAuthError("unsupported_grant_type", "grant_type: authorization_code or refresh_token");
}

/** RFC 7009: revoke an access or refresh token (and the rest of its grant). Unknown tokens are fine. */
export async function revokeToken(token: string | undefined, now = Date.now()) {
  if (!token) return;
  const row = must(await db().from("mcp_tokens").select("grant_id").eq("token_hash", sha256(token)).maybeSingle(), "token") as { grant_id: string } | null;
  if (row) await revokeGrant(row.grant_id, now);
}

export interface McpAuth { token: string; clientId: string; clientName: string; scopes: string[]; expiresAt: number; email: string }

/** The /mcp bearer token: a live access token for a live client, whose account is still allowed. Else null. */
export async function verifyAccessToken(token: string | null | undefined, now = Date.now()): Promise<McpAuth | null> {
  if (!token || !token.startsWith("wsm_")) return null;
  const row = must(await db().from("mcp_tokens").select("*").eq("token_hash", sha256(token)).eq("kind", "access").maybeSingle(), "access token") as TokenRow | null;
  if (!row || row.revoked_at || Date.parse(row.expires_at) <= now || !isAllowed(row.email)) return null;
  if (row.resource && row.resource !== resourceUrl()) return null;
  const client = await clientOf(row.client_id);
  if (!client || client.revoked_at) return null;
  if (!client.last_used_at || now - Date.parse(client.last_used_at) > 60_000) await db().from("mcp_clients").update({ last_used_at: iso(now) }).eq("client_id", client.client_id);
  return { token, clientId: client.client_id, clientName: client.client_name, scopes: row.scopes, expiresAt: Math.floor(Date.parse(row.expires_at) / 1000), email: row.email };
}

/* ===================== Settings → Connected apps ===================== */

export interface ConnectedApp { clientId: string; name: string; redirectHost: string; connectedAt: string; lastUsedAt: string | null; scopes: string[]; calls: number }

export async function connectedApps(now = Date.now()): Promise<ConnectedApp[]> {
  const clients = (must(await db().from("mcp_clients").select(CLIENT_COLS).is("revoked_at", null).order("created_at", { ascending: false }), "clients") as McpClient[]).filter((c) => c.approved_at);
  if (!clients.length) return [];
  const ids = clients.map((c) => c.client_id);
  const live = must(await db().from("mcp_tokens").select("client_id, scopes, expires_at").in("client_id", ids).eq("kind", "refresh").is("revoked_at", null).is("used_at", null), "tokens") as { client_id: string; scopes: string[]; expires_at: string }[];
  const calls = must(await db().from("mcp_audit").select("client_id").in("client_id", ids).gte("at", iso(now - 30 * DAY)), "calls") as { client_id: string }[];
  return clients.map((c) => ({
    clientId: c.client_id, name: c.client_name, redirectHost: (() => { try { return new URL(c.redirect_uris[0]).host; } catch { return ""; } })(),
    connectedAt: c.approved_at!, lastUsedAt: c.last_used_at,
    scopes: [...new Set(live.filter((t) => t.client_id === c.client_id && Date.parse(t.expires_at) > now).flatMap((t) => t.scopes))],
    calls: calls.filter((x) => x.client_id === c.client_id).length,
  }));
}

/** Disconnect an app: every token it holds stops working at once, and it has to register again. */
export async function revokeClient(clientId: string, now = Date.now()) {
  must(await db().from("mcp_clients").update({ revoked_at: iso(now) }).eq("client_id", clientId), "revoke app");
  must(await db().from("mcp_tokens").update({ revoked_at: iso(now) }).eq("client_id", clientId).is("revoked_at", null), "revoke tokens");
}
