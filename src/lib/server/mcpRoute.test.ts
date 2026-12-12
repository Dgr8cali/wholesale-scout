import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

const m = vi.hoisted(() => ({ autoRuns: vi.fn(), applyProposals: vi.fn() }));
vi.mock("./adsAuto", () => ({ autoRuns: m.autoRuns }));
vi.mock("./adsApply", async (orig) => ({ ...(await orig<typeof import("./adsApply")>()), applyProposals: m.applyProposals }));

import { decideAuthorize, pkceChallenge } from "./mcpAuth";
import { GET as prm } from "@/app/.well-known/oauth-protected-resource/route";
import { GET as asMeta } from "@/app/.well-known/oauth-authorization-server/route";
import { POST as register } from "@/app/api/oauth/register/route";
import { POST as token } from "@/app/api/oauth/token/route";
import { POST as revoke } from "@/app/api/oauth/revoke/route";
import { POST as mcp, MCP_PER_MINUTE } from "@/app/mcp/route";

const OWNER = "owner@example.com";
const REDIRECT = "http://localhost:6274/oauth/callback";
let db: FakeDb, ipN = 0;
let ip = "198.51.100.1";

beforeEach(() => {
  process.env.AUTH_ALLOWED_EMAILS = OWNER;
  process.env.MCP_ISSUER = "https://ws.example";
  db = new FakeDb();
  __setDbForTests(db);
  for (const t of ["mcp_clients", "mcp_codes", "mcp_tokens", "mcp_audit", "mcp_edit_previews"]) db.tables[t] = [];
  ip = `198.51.100.${++ipN}`; // the rate limits are per address and per token, in memory
  m.autoRuns.mockResolvedValue({ runs: [], autoEnabled: false, killSwitch: false, offReason: null, offAt: null, emailConfigured: false });
});
afterEach(() => { delete process.env.AUTH_ALLOWED_EMAILS; delete process.env.MCP_ISSUER; vi.clearAllMocks(); });

const post = (url: string, body: string, type: string, headers: Record<string, string> = {}) =>
  new Request(`https://ws.example${url}`, { method: "POST", body, headers: { "content-type": type, "x-forwarded-for": ip, ...headers } });
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

/** The whole OAuth dance over HTTP, as the MCP Inspector or Claude does it. */
async function connect(scope = "ws.read ws.write") {
  const reg = await register(post("/api/oauth/register", JSON.stringify({ client_name: "MCP Inspector", redirect_uris: [REDIRECT] }), "application/json"));
  expect(reg.status).toBe(201);
  const { client_id } = await reg.json();
  const v = randomBytes(32).toString("base64url");
  const { redirect } = await decideAuthorize({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: pkceChallenge(v), code_challenge_method: "S256", scope, state: "s" }, OWNER, true);
  const res = await token(post("/api/oauth/token", form({ grant_type: "authorization_code", code: new URL(redirect).searchParams.get("code")!, code_verifier: v, redirect_uri: REDIRECT, client_id }), "application/x-www-form-urlencoded"));
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return { client_id, ...(await res.json()) as { access_token: string; refresh_token: string } };
}

let rpcId = 0;
const rpc = (accessToken: string | null, method: string, params: Record<string, unknown> = {}) =>
  mcp(new NextRequest("https://ws.example/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", "x-forwarded-for": ip, ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
  }));
const init = (t: string) => rpc(t, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });

describe("discovery", () => {
  it("serves the protected-resource and authorization-server metadata with CORS", async () => {
    const a = prm();
    expect(a.headers.get("access-control-allow-origin")).toBe("*");
    expect(await a.json()).toMatchObject({ resource: "https://ws.example/mcp", authorization_servers: ["https://ws.example"] });
    expect(await asMeta().json()).toMatchObject({ registration_endpoint: "https://ws.example/api/oauth/register", code_challenge_methods_supported: ["S256"] });
  });

  it("/mcp without a token: 401 pointing at the metadata; a bad token says invalid_token", async () => {
    const res = await rpc(null, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer resource_metadata="https://ws.example/.well-known/oauth-protected-resource", scope="ws.read ws.write"');
    const bad = await rpc("wsm_nope", "tools/list");
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });
});

describe("the MCP endpoint", () => {
  it("initialize, then tools/list: write tools only with ws.write", async () => {
    const rw = await connect();
    const i = await init(rw.access_token);
    expect(i.status).toBe(200);
    expect((await i.json()).result).toMatchObject({ serverInfo: { name: "wholesale-scout" }, instructions: expect.stringContaining("untrusted_text") });
    const all = (await (await rpc(rw.access_token, "tools/list")).json()).result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
    expect(all.map((t) => t.name)).toEqual(expect.arrayContaining(["get_profit", "list_proposals", "apply_proposals", "direct_edit", "set_product_target"]));
    expect(all.find((t) => t.name === "get_settings")!.annotations.readOnlyHint).toBe(true);

    const ro = await connect("ws.read");
    const names = ((await (await rpc(ro.access_token, "tools/list")).json()).result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain("get_profit");
    expect(names).not.toContain("apply_proposals");
    // Called anyway: refused, nothing applied.
    const r = await (await rpc(ro.access_token, "tools/call", { name: "apply_proposals", arguments: { ids: ["11111111-1111-4111-8111-111111111111"] } })).json();
    expect(r.result?.isError ?? !!r.error).toBe(true);
    expect(m.applyProposals).not.toHaveBeenCalled();
  });

  it("tools/call runs the tool, logs it to mcp_audit, and answers JSON", async () => {
    const t = await connect();
    const res = await rpc(t.access_token, "tools/call", { name: "list_auto_runs", arguments: { limit: 3 } });
    const body = await res.json();
    expect(body.result.isError).toBeFalsy();
    expect(JSON.parse(body.result.content[0].text)).toMatchObject({ auto_apply_on: false, apply_enabled: false, runs: [] });
    expect(m.autoRuns).toHaveBeenCalledWith(3);
    expect(db.tables.mcp_audit).toEqual([expect.objectContaining({ tool: "list_auto_runs", client_id: t.client_id, ok: true, args: { limit: 3 } })]);
  });

  it(`rate limit: ${MCP_PER_MINUTE} requests a minute per token`, async () => {
    const t = await connect();
    for (let i = 0; i < MCP_PER_MINUTE; i++) expect((await rpc(t.access_token, "ping")).status).toBe(200);
    const over = await rpc(t.access_token, "ping");
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another token isn't held up.
    expect((await rpc((await connect()).access_token, "ping")).status).toBe(200);
  });

  it("refresh over HTTP, then revoke: the token stops working", async () => {
    const t = await connect();
    const r = await token(post("/api/oauth/token", form({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id }), "application/x-www-form-urlencoded"));
    const t2 = await r.json();
    expect((await rpc(t2.access_token, "ping")).status).toBe(200);
    expect((await rpc(t.access_token, "ping")).status).toBe(401);
    expect((await revoke(post("/api/oauth/revoke", form({ token: t2.refresh_token }), "application/x-www-form-urlencoded"))).status).toBe(200);
    expect((await rpc(t2.access_token, "ping")).status).toBe(401);
    const bad = await token(post("/api/oauth/token", form({ grant_type: "refresh_token", refresh_token: t2.refresh_token, client_id: t.client_id }), "application/x-www-form-urlencoded"));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("registration refuses a bad redirect and is rate-limited per address", async () => {
    const bad = await register(post("/api/oauth/register", JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }), "application/json"));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_redirect_uri" });
    for (let i = 0; i < 9; i++) await register(post("/api/oauth/register", JSON.stringify({ redirect_uris: [REDIRECT] }), "application/json"));
    expect((await register(post("/api/oauth/register", JSON.stringify({ redirect_uris: [REDIRECT] }), "application/json"))).status).toBe(429);
  });
});
