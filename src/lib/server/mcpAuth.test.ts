import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import {
  authorizationServerMetadata, checkAuthorize, connectedApps, decideAuthorize, OAuthError, pkceChallenge, protectedResourceMetadata,
  redirectAllowed, registerClient, revokeClient, revokeToken, tokenRequest, verifyAccessToken,
} from "./mcpAuth";

const OWNER = "owner@example.com";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
let db: FakeDb;

beforeEach(() => {
  process.env.AUTH_ALLOWED_EMAILS = OWNER;
  process.env.MCP_ISSUER = "https://ws.example";
  db = new FakeDb();
  __setDbForTests(db);
  for (const t of ["mcp_clients", "mcp_codes", "mcp_tokens", "mcp_audit"]) db.tables[t] = [];
});
afterEach(() => { delete process.env.AUTH_ALLOWED_EMAILS; delete process.env.MCP_ISSUER; });

const verifier = () => randomBytes(32).toString("base64url");
const authReq = (clientId: string, v: string, extra: Record<string, string> = {}) => ({
  response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkceChallenge(v), code_challenge_method: "S256",
  scope: "ws.read ws.write", state: "st-123", resource: "https://ws.example/mcp", ...extra,
});
const codeOf = (url: string) => new URL(url).searchParams.get("code")!;

/** Register, approve and exchange: a client with its first tokens. */
async function connect(scope = "ws.read ws.write", now = Date.now()) {
  const c = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], token_endpoint_auth_method: "none" });
  const v = verifier();
  const { redirect } = await decideAuthorize(authReq(c.client_id, v, { scope }), OWNER, true, now);
  const t = await tokenRequest({ grant_type: "authorization_code", code: codeOf(redirect), code_verifier: v, redirect_uri: REDIRECT, client_id: c.client_id, resource: "https://ws.example/mcp" }, now);
  return { client: c, tokens: t };
}

describe("metadata", () => {
  it("points the resource at the authorization server, with PKCE S256 and public clients", () => {
    expect(protectedResourceMetadata()).toMatchObject({ resource: "https://ws.example/mcp", authorization_servers: ["https://ws.example"], scopes_supported: ["ws.read", "ws.write"] });
    expect(authorizationServerMetadata()).toMatchObject({
      issuer: "https://ws.example", authorization_endpoint: "https://ws.example/oauth/authorize", token_endpoint: "https://ws.example/api/oauth/token",
      registration_endpoint: "https://ws.example/api/oauth/register", revocation_endpoint: "https://ws.example/api/oauth/revoke",
      code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], grant_types_supported: ["authorization_code", "refresh_token"],
    });
  });
});

describe("registration", () => {
  it("registers a public client and returns its id", async () => {
    const c = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT] });
    expect(c.client_id).toMatch(/^wsc_/);
    expect(c.token_endpoint_auth_method).toBe("none");
    expect(db.tables.mcp_clients).toHaveLength(1);
  });
  it("refuses a non-https redirect (localhost is fine) and odd grant types", async () => {
    await expect(registerClient({ redirect_uris: ["http://evil.example/cb"] })).rejects.toThrow(OAuthError);
    await expect(registerClient({ redirect_uris: [] })).rejects.toThrow(/redirect_uris/);
    await expect(registerClient({ redirect_uris: [REDIRECT], grant_types: ["client_credentials"] })).rejects.toThrow(/grant_types/);
    expect(redirectAllowed("http://localhost:6274/oauth/callback")).toBe(true);
    expect(redirectAllowed("https://a.example/cb#frag")).toBe(false);
  });
});

describe("authorize", () => {
  it("checks the client, the redirect URI, PKCE, the scopes and the resource", async () => {
    const c = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT] });
    const v = verifier();
    const ok = await checkAuthorize(authReq(c.client_id, v));
    expect(ok).toMatchObject({ ok: true, client: { name: "Claude", redirectHost: "claude.ai" }, scopes: ["ws.read", "ws.write"] });
    // An unregistered redirect never gets a redirect.
    expect(await checkAuthorize(authReq(c.client_id, v, { redirect_uri: "https://evil.example/cb" }))).toMatchObject({ ok: false, redirect: null });
    expect(await checkAuthorize({ ...authReq(c.client_id, v), code_challenge: null })).toMatchObject({ ok: false, error: "invalid_request" });
    expect(await checkAuthorize(authReq(c.client_id, v, { code_challenge_method: "plain" }))).toMatchObject({ ok: false, error: "invalid_request" });
    expect(await checkAuthorize(authReq(c.client_id, v, { scope: "ws.admin" }))).toMatchObject({ ok: false, error: "invalid_scope" });
    expect(await checkAuthorize(authReq(c.client_id, v, { resource: "https://other.example/mcp" }))).toMatchObject({ ok: false, error: "invalid_target" });
    expect(await checkAuthorize(authReq("wsc_unknown", v))).toMatchObject({ ok: false, error: "invalid_client", redirect: null });
  });

  it("refuses an account that isn't allowed, and issues no code", async () => {
    const c = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT] });
    await expect(decideAuthorize(authReq(c.client_id, verifier()), "someone@else.com", true)).rejects.toThrow(/Only the Wholesale Scout account/);
    await expect(decideAuthorize(authReq(c.client_id, verifier()), null, true)).rejects.toThrow(OAuthError);
    expect(db.tables.mcp_codes).toHaveLength(0);
  });

  it("declined: back to the app with access_denied and the state", async () => {
    const c = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT] });
    const { redirect } = await decideAuthorize(authReq(c.client_id, verifier()), OWNER, false);
    const u = new URL(redirect);
    expect(u.searchParams.get("error")).toBe("access_denied");
    expect(u.searchParams.get("state")).toBe("st-123");
    expect(db.tables.mcp_codes).toHaveLength(0);
  });

  it("approved: a code (stored as a hash only) and the state, and the client shows as connected", async () => {
    const c = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT] });
    const { redirect } = await decideAuthorize(authReq(c.client_id, verifier()), OWNER, true);
    const u = new URL(redirect);
    expect(u.origin + u.pathname).toBe(REDIRECT);
    expect(u.searchParams.get("state")).toBe("st-123");
    expect(u.searchParams.get("iss")).toBe("https://ws.example");
    const code = codeOf(redirect);
    expect(JSON.stringify(db.tables.mcp_codes)).not.toContain(code);
    expect(db.tables.mcp_codes[0].code_hash).toBe(createHash("sha256").update(code).digest("hex"));
    expect(db.tables.mcp_clients[0].approved_at).toBeTruthy();
  });
});

describe("tokens", () => {
  it("exchanges a code with the right PKCE verifier for an access and a refresh token, once", async () => {
    const c = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT] });
    const v = verifier();
    const code = codeOf((await decideAuthorize(authReq(c.client_id, v), OWNER, true)).redirect);
    await expect(tokenRequest({ grant_type: "authorization_code", code, code_verifier: verifier(), redirect_uri: REDIRECT, client_id: c.client_id })).rejects.toThrow(/PKCE/);
    // The failed try used the code up.
    await expect(tokenRequest({ grant_type: "authorization_code", code, code_verifier: v, redirect_uri: REDIRECT, client_id: c.client_id })).rejects.toThrow(/used or expired/);

    const code2 = codeOf((await decideAuthorize(authReq(c.client_id, v), OWNER, true)).redirect);
    const t = await tokenRequest({ grant_type: "authorization_code", code: code2, code_verifier: v, redirect_uri: REDIRECT, client_id: c.client_id });
    expect(t).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "ws.read ws.write" });
    expect(t.access_token).toMatch(/^wsm_/);
    expect(t.refresh_token).toMatch(/^wsr_/);
    expect(JSON.stringify(db.tables.mcp_tokens)).not.toContain(t.access_token);
    const auth = await verifyAccessToken(t.access_token);
    expect(auth).toMatchObject({ clientId: c.client_id, clientName: "Claude", scopes: ["ws.read", "ws.write"], email: OWNER });
  });

  it("refuses a code for another client, redirect URI, or after five minutes", async () => {
    const c = await registerClient({ client_name: "Claude", redirect_uris: [REDIRECT, "https://claude.ai/other"] });
    const v = verifier();
    const t0 = Date.now();
    const c1 = codeOf((await decideAuthorize(authReq(c.client_id, v), OWNER, true, t0)).redirect);
    await expect(tokenRequest({ grant_type: "authorization_code", code: c1, code_verifier: v, redirect_uri: REDIRECT, client_id: "wsc_other" }, t0)).rejects.toThrow(/another client/);
    const c2 = codeOf((await decideAuthorize(authReq(c.client_id, v), OWNER, true, t0)).redirect);
    await expect(tokenRequest({ grant_type: "authorization_code", code: c2, code_verifier: v, redirect_uri: "https://claude.ai/other", client_id: c.client_id }, t0)).rejects.toThrow(/redirect_uri/);
    const c3 = codeOf((await decideAuthorize(authReq(c.client_id, v), OWNER, true, t0)).redirect);
    await expect(tokenRequest({ grant_type: "authorization_code", code: c3, code_verifier: v, redirect_uri: REDIRECT, client_id: c.client_id }, t0 + 301_000)).rejects.toThrow(/expired/);
  });

  it("an access token lasts an hour", async () => {
    const t0 = Date.now();
    const { tokens } = await connect(undefined, t0);
    expect(await verifyAccessToken(tokens.access_token, t0 + 3_599_000)).not.toBeNull();
    expect(await verifyAccessToken(tokens.access_token, t0 + 3_601_000)).toBeNull();
    expect(await verifyAccessToken("wsm_made-up")).toBeNull();
    expect(await verifyAccessToken(tokens.refresh_token)).toBeNull();
  });

  it("refresh rotates both tokens; a refresh token reused revokes the whole grant", async () => {
    const { client, tokens } = await connect();
    const t2 = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
    expect(t2.access_token).not.toBe(tokens.access_token);
    expect(await verifyAccessToken(tokens.access_token)).toBeNull(); // the old access token went with it
    expect(await verifyAccessToken(t2.access_token)).not.toBeNull();
    // Narrowing the scope is fine; widening isn't.
    const t3 = await tokenRequest({ grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: client.client_id, scope: "ws.read" });
    expect(t3.scope).toBe("ws.read");
    await expect(tokenRequest({ grant_type: "refresh_token", refresh_token: t3.refresh_token, client_id: client.client_id, scope: "ws.read ws.write" })).rejects.toThrow(/already granted/);
    // Reuse of a spent refresh token: everything in the grant stops.
    await expect(tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id })).rejects.toThrow(/already used/);
    expect(await verifyAccessToken(t3.access_token)).toBeNull();
    await expect(tokenRequest({ grant_type: "refresh_token", refresh_token: t3.refresh_token, client_id: client.client_id })).rejects.toThrow(/revoked/);
  });

  it("refresh refused for another client and unknown grant types", async () => {
    const { tokens } = await connect();
    await expect(tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: "wsc_other" })).rejects.toThrow(/another client/);
    await expect(tokenRequest({ grant_type: "password" })).rejects.toThrow(/grant_type/);
  });

  it("revoke: the token and its grant stop; an unknown token is fine", async () => {
    const { client, tokens } = await connect();
    await revokeToken(tokens.refresh_token);
    expect(await verifyAccessToken(tokens.access_token)).toBeNull();
    await expect(tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id })).rejects.toThrow(/revoked/);
    await expect(revokeToken("wsr_nothing")).resolves.toBeUndefined();
  });

  it("an account taken off the allowlist loses access at once", async () => {
    const { client, tokens } = await connect();
    process.env.AUTH_ALLOWED_EMAILS = "new@example.com";
    expect(await verifyAccessToken(tokens.access_token)).toBeNull();
    await expect(tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id })).rejects.toThrow(/no longer/);
  });
});

describe("connected apps", () => {
  it("lists approved apps with scopes and last use; Revoke stops every token at once", async () => {
    await registerClient({ client_name: "Never approved", redirect_uris: [REDIRECT] });
    const { client, tokens } = await connect("ws.read");
    await verifyAccessToken(tokens.access_token);
    db.tables.mcp_audit.push({ id: "a1", client_id: client.client_id, tool: "list_products", ok: true, at: new Date().toISOString() });
    const apps = await connectedApps();
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({ clientId: client.client_id, name: "Claude", redirectHost: "claude.ai", scopes: ["ws.read"], calls: 1 });
    expect(apps[0].lastUsedAt).toBeTruthy();

    await revokeClient(client.client_id);
    expect(await verifyAccessToken(tokens.access_token)).toBeNull();
    await expect(tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id })).rejects.toThrow(/revoked/);
    expect(await connectedApps()).toEqual([]);
    expect(await checkAuthorize(authReq(client.client_id, verifier()))).toMatchObject({ ok: false, error: "invalid_client" });
  });
});
