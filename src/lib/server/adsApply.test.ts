import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { ADS_HOST, forgetAccessTokens, LWA_TOKEN_URL } from "../adsapi/client";
import { applyProposals, applySettings, saveApplySettings, undoChange } from "./adsApply";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: true })), appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
const REFRESH = "Atzr|REFRESH-SECRET-TOKEN", ACCESS = "ACCESS-TOKEN-XYZ";
const ASIN = "B0TEST0001";
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });

interface Call { method: string; path: string; headers: Record<string, string>; body: Record<string, unknown> | null }
type Handler = (c: Call, n: number) => Response | undefined;

/**
 * A mocked Amazon Ads API: the token endpoint, the v3 list endpoints (from `account`), and writes
 * that succeed item by item unless a handler answers first.
 */
function amazon(over: { token?: () => Response; write?: Handler; list?: Handler } = {}) {
  const account = {
    keywords: new Map<string, Record<string, unknown>>([
      ["K1", { keywordId: "K1", bid: 0.5, state: "ENABLED" }],
      ["K2", { keywordId: "K2", bid: 0.3, state: "PAUSED" }],
    ]),
    campaigns: new Map<string, Record<string, unknown>>([
      ["C1", { campaignId: "C1", state: "ENABLED", budget: { budget: 10, budgetType: "DAILY" }, dynamicBidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [] } }],
      ["C2", { campaignId: "C2", state: "ENABLED", budget: { budget: 5, budgetType: "DAILY" }, dynamicBidding: { strategy: "AUTO_FOR_SALES", placementBidding: [] } }],
    ]),
    targets: new Map<string, Record<string, unknown>>(),
  };
  const calls: Call[] = [];
  let created = 0;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === LWA_TOKEN_URL) return over.token?.() ?? json({ access_token: ACCESS, expires_in: 3600 });
    if (!url.startsWith(ADS_HOST)) throw new Error(`unexpected ${method} ${url}`);
    const path = url.slice(ADS_HOST.length);
    const call: Call = { method, path, headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === "string" ? JSON.parse(init.body) : null };
    calls.push(call);
    const n = calls.filter((c) => c.method === method && c.path === path).length - 1;
    const list = path.match(/^\/sp\/(keywords|campaigns|targets)\/list$/);
    if (list) {
      const r = over.list?.(call, n);
      if (r) return r;
      const kind = list[1] as "keywords" | "campaigns" | "targets";
      const ids = (Object.values(call.body ?? {})[0] as { include: string[] }).include;
      const key = kind === "targets" ? "targetingClauses" : kind;
      return json({ [key]: ids.map((id) => account[kind].get(id)).filter(Boolean) });
    }
    const r = over.write?.(call, n);
    if (r) return r;
    const key = Object.keys(call.body ?? {})[0];
    const items = (call.body?.[key] as Record<string, unknown>[]) ?? [];
    if (path.endsWith("/delete")) return json({ [key.replace(/IdFilter$/, "s")]: { success: [{ index: 0 }], error: [] } }, 207);
    const idKey = path.includes("Target") ? "targetId" : path.includes("campaigns") ? "campaignId" : "keywordId";
    return json({ [key]: { success: items.map((it, index) => ({ index, [idKey]: it[idKey] ?? `NEW${++created}` })), error: [] } }, 207);
  }) as unknown as typeof fetch;
  return { f, calls, writes: () => calls.filter((c) => !c.path.endsWith("/list")), account };
}

let db: FakeDb;
const noSleep = vi.fn(async () => {});

const proposal = (id: string, changes: unknown[], extra: Record<string, unknown> = {}) => ({ id, rule: "bid_up", entity_key: id, asin: ASIN, status: "approved", changes, entity: {}, reason: "r", confidence: "high", ...extra });

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  noSleep.mockClear();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken(REFRESH), profile_id: "4001794308679428", profile_name: "UK", profile_country: "UK", needs_reconnect: false, reconnect_reason: null }];
  db.tables.ads_settings = [{ key: "applyEnabled", value: 1 }];
  db.tables.ads_products = [{ asin: ASIN, title: "Pill organiser", apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: null }];
  db.tables.ads_campaigns = [
    { id: "u1", campaign_id: "C1", name: "Exact", budget: 10, state: "enabled", bidding_strategy: "Dynamic bids - down only", asin: ASIN, archived: false },
    { id: "u2", campaign_id: "C2", name: "Auto", budget: 5, state: "enabled", bidding_strategy: null, asin: ASIN, archived: false },
  ];
  db.tables.ads_keywords = [
    { keyword_id: "K1", campaign: "u1", ad_group_id: "G1", keyword_text: "pill box", match_type: "Exact", bid: 0.5, state: "enabled" },
    { keyword_id: "K2", campaign: "u1", ad_group_id: "G1", keyword_text: "pill organiser", match_type: "Exact", bid: 0.3, state: "paused" },
  ];
  for (const t of ["ads_ad_groups", "ads_product_targets", "ads_placements", "ads_negative_keywords", "ads_change_log"]) db.tables[t] = [];
  db.tables.ads_proposals = [
    proposal("p-bid", [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }]),
    proposal("p-harvest", [
      { kind: "create_keyword", campaignId: "C1", adGroupId: "G1", text: "pill case", matchType: "Exact", bid: 0.45 },
      { kind: "create_negative", campaignId: "C2", adGroupId: "G2", text: "pill case", matchType: "Negative exact" },
    ], { rule: "harvest", status: "open" }),
    proposal("p-enable", [{ kind: "keyword_state", campaignId: "C1", adGroupId: "G1", keywordId: "K2", state: "enabled", bid: 0.35 }], { rule: "harvest" }),
    proposal("p-budget", [{ kind: "campaign_budget", campaignId: "C1", dailyBudget: 12 }], { rule: "budget" }),
  ];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

const log = () => db.tables.ads_change_log;
const prop = (id: string) => db.tables.ads_proposals.find((p) => p.id === id)!;

describe("the kill switch", () => {
  it("is off by default, and while off nothing is sent, read or logged", async () => {
    db.tables.ads_settings = [];
    expect((await applySettings()).enabled).toBe(false);
    const a = amazon();
    const run = await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    expect(run.results).toEqual([expect.objectContaining({ proposalId: "p-bid", status: "blocked", message: expect.stringMatching(/switched off/) })]);
    expect(a.calls).toEqual([]);
    expect(log()).toEqual([]);
    expect(prop("p-bid").status).toBe("approved");
  });
});

describe("a run", () => {
  it("applies a bid change: re-reads it, PUTs it scoped to the UK profile, logs it, marks the proposal applied", async () => {
    const a = amazon();
    const run = await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    expect(run.results[0]).toMatchObject({ status: "applied", items: [{ status: "applied", error: null }] });
    expect(a.calls[0]).toMatchObject({ method: "POST", path: "/sp/keywords/list", body: { keywordIdFilter: { include: ["K1"] } } });
    const put = a.writes()[0];
    expect(put).toMatchObject({ method: "PUT", path: "/sp/keywords", body: { keywords: [{ keywordId: "K1", bid: 0.55 }] } });
    expect(put.headers["Amazon-Advertising-API-Scope"]).toBe("4001794308679428");
    expect(put.headers["Content-Type"]).toBe("application/vnd.spKeyword.v3+json");
    expect(log()).toEqual([expect.objectContaining({ proposal_id: "p-bid", product_asin: ASIN, rule: "bid_up", entity_type: "keywords", entity_id: "K1", field: "bid", old_value: "0.5", new_value: "0.55", api_status: "applied", api_error: null, source: "approved" })]);
    expect(prop("p-bid")).toMatchObject({ status: "applied" });
    expect(Date.parse(prop("p-bid").hold_until as string)).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    expect(db.tables.ads_keywords.find((k) => k.keyword_id === "K1")!.bid).toBe(0.55); // the import follows Amazon
    expect(run.emailed).toBe(true);
  });

  it("harvest: the keyword first (with Amazon's new ID logged), then the negative", async () => {
    const a = amazon();
    const run = await applyProposals(["p-harvest"], { f: a.f, sleep: noSleep });
    expect(run.results[0].status).toBe("applied");
    expect(a.writes().map((c) => `${c.method} ${c.path}`)).toEqual(["POST /sp/keywords", "POST /sp/negativeKeywords"]);
    expect(a.writes()[0].body).toEqual({ keywords: [{ campaignId: "C1", adGroupId: "G1", keywordText: "pill case", matchType: "EXACT", bid: 0.45, state: "ENABLED" }] });
    expect(a.writes()[1].body).toEqual({ negativeKeywords: [{ campaignId: "C2", adGroupId: "G2", keywordText: "pill case", matchType: "NEGATIVE_EXACT", state: "ENABLED" }] });
    expect(log().map((r) => [r.entity_type, r.field, r.entity_id, r.api_status])).toEqual([["keywords", "create", "NEW1", "applied"], ["negativeKeywords", "create", "NEW2", "applied"]]);
  });

  it("partial multi-status: each item's own result, Amazon's message kept, the failed proposal's negative not sent", async () => {
    const a = amazon({
      write: (c) => c.method === "POST" && c.path === "/sp/keywords"
        ? json({ keywords: { success: [], error: [{ index: 0, errors: [{ errorType: "duplicateValueError", errorValue: { duplicateValueError: { message: "Keyword pill case already exists" } } }] }] } }, 207)
        : undefined,
    });
    const run = await applyProposals(["p-bid", "p-harvest"], { f: a.f, sleep: noSleep });
    expect(run.results.find((r) => r.proposalId === "p-bid")!.status).toBe("applied");
    const h = run.results.find((r) => r.proposalId === "p-harvest")!;
    expect(h).toMatchObject({ status: "error", message: "Keyword pill case already exists" });
    expect(h.items.map((i) => i.status)).toEqual(["error", "not sent"]);
    expect(a.writes().some((c) => c.path === "/sp/negativeKeywords")).toBe(false);
    expect(log().find((r) => r.proposal_id === "p-harvest")).toMatchObject({ api_status: "error", api_error: "Keyword pill case already exists" });
    expect(prop("p-harvest").status).toBe("approved"); // pressing Apply approved it; it isn't applied
    expect(prop("p-bid").status).toBe("applied");
  });

  it("429: waits for Retry-After and tries again", async () => {
    const a = amazon({ write: (_c, n) => (n === 0 ? json({ code: "TOO_MANY_REQUESTS", message: "Too many requests" }, 429, { "retry-after": "2" }) : undefined) });
    const run = await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    expect(run.results[0].status).toBe("applied");
    expect(noSleep).toHaveBeenCalledWith(2000);
    expect(a.writes()).toHaveLength(2);
  });

  it("5xx: retried, then each item is an error with Amazon's message once the tries run out", async () => {
    const a = amazon({ write: () => json({ code: "INTERNAL_ERROR", message: "Service unavailable" }, 503) });
    const run = await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    expect(a.writes()).toHaveLength(3);
    expect(run.results[0]).toMatchObject({ status: "error", message: "Amazon 503: Service unavailable" });
    expect(log()[0]).toMatchObject({ api_status: "error", api_error: "Amazon 503: Service unavailable" });
  });

  it("a 400 is not retried", async () => {
    const a = amazon({ write: () => json({ code: "BAD_REQUEST", message: "Invalid bid" }, 400) });
    await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    expect(a.writes()).toHaveLength(1);
    expect(noSleep).not.toHaveBeenCalled();
  });

  it("stale: a live value that differs from the one proposed is skipped and nothing is sent", async () => {
    const a = amazon();
    a.account.keywords.set("K1", { keywordId: "K1", bid: 0.42, state: "ENABLED" });
    const run = await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    expect(run.results[0]).toMatchObject({ status: "stale", message: expect.stringMatching(/£0\.42 at Amazon, £0\.50 when proposed/) });
    expect(a.writes()).toEqual([]);
    expect(log()).toEqual([]);
    expect(prop("p-bid").status).toBe("approved");
  });

  it("limits: the bid ceiling and move limit cap a bid; no budget cap blocks a budget change", async () => {
    db.tables.ads_proposals.push(proposal("p-big", [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 1.2 }]));
    db.tables.ads_proposals = db.tables.ads_proposals.filter((p) => p.id !== "p-bid");
    const a = amazon();
    const run = await applyProposals(["p-big", "p-budget"], { f: a.f, sleep: noSleep });
    const big = run.results.find((r) => r.proposalId === "p-big")!;
    expect(big.status).toBe("applied");
    expect(big.items[0].note).toMatch(/£0\.62 \(25% move limit\) instead of £1\.20/);
    expect(a.writes()[0].body).toEqual({ keywords: [{ keywordId: "K1", bid: 0.62 }] });
    expect(run.results.find((r) => r.proposalId === "p-budget")).toMatchObject({ status: "blocked", message: expect.stringMatching(/daily budget cap/) });
    expect(a.writes().some((c) => c.path === "/sp/campaigns")).toBe(false);
  });

  it("limits: with a cap, a rise over it is blocked and changes past the per-run limit wait", async () => {
    await saveApplySettings({ maxChanges: 1, products: [{ asin: ASIN, budgetCap: 16 }] });
    const a = amazon();
    const run = await applyProposals(["p-budget", "p-bid", "p-enable"], { f: a.f, sleep: noSleep });
    expect(run.results.map((r) => [r.proposalId, r.status])).toEqual([["p-budget", "blocked"], ["p-bid", "applied"], ["p-enable", "waiting"]]);
    expect(run.results[0].message).toMatch(/£17\.00 a day, over its £16\.00 cap/);
  });

  it("re-enabling a paused exact keyword sends state and bid in one item", async () => {
    const a = amazon();
    await applyProposals(["p-enable"], { f: a.f, sleep: noSleep });
    expect(a.writes()[0].body).toEqual({ keywords: [{ keywordId: "K2", state: "ENABLED", bid: 0.35 }] });
    expect(log().map((r) => [r.field, r.old_value, r.new_value])).toEqual([["state", "paused", "enabled"], ["bid", "0.3", "0.35"]]);
  });

  it("an expired token: asks for a reconnect, sends nothing, and says why", async () => {
    const a = amazon({ token: () => json({ error: "invalid_grant", error_description: "The refresh token is invalid" }, 400) });
    const run = await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    expect(run.results[0]).toMatchObject({ status: "error", message: expect.stringMatching(/reconnect Amazon Ads/) });
    expect(a.calls).toEqual([]);
    expect(db.tables.ads_connection[0].needs_reconnect).toBe(true);
    expect(JSON.stringify(run)).not.toContain(REFRESH);
  });

  it("a token Amazon rejects mid-run (401) stops the run and asks for a reconnect", async () => {
    const a = amazon({ write: () => json({ code: "UNAUTHORIZED", message: "Not authorized" }, 401) });
    const run = await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    expect(run.results[0].status).toBe("error");
    expect(db.tables.ads_connection[0].needs_reconnect).toBe(true);
  });

  it("a retry doesn't send again what an earlier run applied", async () => {
    let fail = true;
    const a = amazon({ write: (c) => (fail && c.path === "/sp/negativeKeywords" ? json({ negativeKeywords: { success: [], error: [{ index: 0, errors: [{ message: "Try later" }] }] } }, 207) : undefined) });
    await applyProposals(["p-harvest"], { f: a.f, sleep: noSleep });
    expect(prop("p-harvest").status).toBe("approved");
    fail = false;
    const run = await applyProposals(["p-harvest"], { f: a.f, sleep: noSleep });
    expect(run.results[0].status).toBe("applied");
    expect(a.writes().filter((c) => c.path === "/sp/keywords")).toHaveLength(1);
    expect(prop("p-harvest").status).toBe("applied");
  });
});

describe("undo", () => {
  it("sends the old value back through the same call, logs it as its own row and links the two", async () => {
    const a = amazon();
    await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    a.account.keywords.set("K1", { keywordId: "K1", bid: 0.55, state: "ENABLED" });
    const orig = log()[0];
    const u = await undoChange(orig.id as string, { f: a.f, sleep: noSleep });
    expect(u.status).toBe("applied");
    expect(a.writes().at(-1)).toMatchObject({ method: "PUT", path: "/sp/keywords", body: { keywords: [{ keywordId: "K1", bid: 0.5 }] } });
    const undo = log().find((r) => r.undo_of === orig.id)!;
    expect(undo).toMatchObject({ field: "bid", old_value: "0.55", new_value: "0.5", api_status: "applied" });
    expect(log().find((r) => r.id === orig.id)!.undone_by).toBe(undo.id);
    expect(db.tables.ads_keywords.find((k) => k.keyword_id === "K1")!.bid).toBe(0.5);
    expect((await undoChange(orig.id as string, { f: a.f, sleep: noSleep })).status).toBe("blocked"); // once only
  });

  it("is stale when Amazon's value has moved since", async () => {
    const a = amazon();
    await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    a.account.keywords.set("K1", { keywordId: "K1", bid: 0.7, state: "ENABLED" });
    const before = a.writes().length;
    const u = await undoChange(log()[0].id as string, { f: a.f, sleep: noSleep });
    expect(u.status).toBe("stale");
    expect(a.writes()).toHaveLength(before);
  });

  it("deletes a keyword it created", async () => {
    const a = amazon();
    await applyProposals(["p-harvest"], { f: a.f, sleep: noSleep });
    const created = log().find((r) => r.entity_type === "keywords")!;
    const u = await undoChange(created.id as string, { f: a.f, sleep: noSleep });
    expect(u.status).toBe("applied");
    expect(a.writes().at(-1)).toMatchObject({ method: "POST", path: "/sp/keywords/delete", body: { keywordIdFilter: { include: ["NEW1"] } } });
  });

  it("a failed undo of a created negative leaves the original undoable; the retry sends negativeKeywordIdFilter", async () => {
    let refuse = true;
    const a = amazon({
      write: (c) => c.path === "/sp/negativeKeywords/delete" && refuse
        ? json({ code: "400", details: "1 validation error detected: Value null at 'negativeKeywordIdFilter' failed to satisfy constraint: Member must not be null" }, 400)
        : undefined,
    });
    await applyProposals(["p-harvest"], { f: a.f, sleep: noSleep });
    const neg = log().find((r) => r.entity_type === "negativeKeywords")!;
    const first = await undoChange(neg.id as string, { f: a.f, sleep: noSleep });
    expect(first).toMatchObject({ status: "error", message: expect.stringMatching(/negativeKeywordIdFilter/) });
    expect(log().find((r) => r.id === neg.id)!.undone_by ?? null).toBeNull(); // still undoable
    expect(log().find((r) => r.undo_of === neg.id)).toMatchObject({ api_status: "error" });
    refuse = false;
    const again = await undoChange(neg.id as string, { f: a.f, sleep: noSleep });
    expect(again.status).toBe("applied");
    expect(a.writes().at(-1)).toMatchObject({ method: "POST", path: "/sp/negativeKeywords/delete", body: { negativeKeywordIdFilter: { include: [neg.entity_id] } } });
    expect(a.writes().at(-1)!.headers["Content-Type"]).toBe("application/vnd.spNegativeKeyword.v3+json");
    expect(log().find((r) => r.id === neg.id)!.undone_by).toBe(again.row!.id);
  });

  it("needs the kill switch on", async () => {
    const a = amazon();
    await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    await saveApplySettings({ enabled: false });
    const n = a.calls.length;
    expect((await undoChange(log()[0].id as string, { f: a.f, sleep: noSleep })).status).toBe("blocked");
    expect(a.calls).toHaveLength(n);
  });
});

describe("the app's copy of the account follows each apply and undo", () => {
  it("created keyword and negative are inserted under Amazon's IDs; an undo archives the keyword and removes the negative", async () => {
    const a = amazon();
    await applyProposals(["p-harvest"], { f: a.f, sleep: noSleep });
    expect(db.tables.ads_keywords.find((k) => k.keyword_id === "NEW1")).toMatchObject({ campaign: "u1", ad_group_id: "G1", keyword_text: "pill case", match_type: "Exact", bid: 0.45, state: "enabled", source: "api" });
    expect(db.tables.ads_negative_keywords.find((k) => k.keyword_id === "NEW2")).toMatchObject({ campaign: "u2", ad_group_id: "G2", keyword_text: "pill case", match_type: "Negative exact", level: "ad group" });
    const kw = log().find((r) => r.entity_type === "keywords")!, neg = log().find((r) => r.entity_type === "negativeKeywords")!;
    await undoChange(neg.id as string, { f: a.f, sleep: noSleep });
    expect(db.tables.ads_negative_keywords.find((k) => k.keyword_id === "NEW2")).toBeUndefined();
    await undoChange(kw.id as string, { f: a.f, sleep: noSleep });
    expect(db.tables.ads_keywords.find((k) => k.keyword_id === "NEW1")!.state).toBe("archived");
  });

  it("an ASIN negative is kept with the negatives, under the target ID Amazon returned", async () => {
    db.tables.ads_proposals.push(proposal("p-asin", [{ kind: "create_negative", campaignId: "C2", adGroupId: "G2", text: "b0abcdefgh", matchType: "Negative exact" }], { rule: "negative" }));
    const a = amazon();
    await applyProposals(["p-asin"], { f: a.f, sleep: noSleep });
    expect(a.writes()[0]).toMatchObject({ path: "/sp/negativeTargets", body: { negativeTargetingClauses: [{ expression: [{ type: "ASIN_SAME_AS", value: "B0ABCDEFGH" }] }] } });
    expect(db.tables.ads_negative_keywords.find((k) => k.keyword_text === "B0ABCDEFGH")).toMatchObject({ keyword_id: "NEW1", campaign: "u2" });
  });

  it("re-enable, budget and placement are written back; the next proposal on the same keyword isn't stale", async () => {
    await saveApplySettings({ products: [{ asin: ASIN, budgetCap: 30 }] });
    db.tables.ads_placements = [{ campaign: "u1", placement: "Top", percentage: 0 }];
    db.tables.ads_proposals.push(proposal("p-place", [{ kind: "placement", campaignId: "C1", biddingStrategy: "Dynamic bids - down only", placement: "Placement Top", percentage: 20 }], { rule: "placement" }));
    const a = amazon();
    const run = await applyProposals(["p-enable", "p-budget", "p-place", "p-bid"], { f: a.f, sleep: noSleep });
    expect(run.results.map((r) => r.status)).toEqual(["applied", "applied", "applied", "applied"]);
    expect(db.tables.ads_keywords.find((k) => k.keyword_id === "K2")).toMatchObject({ state: "enabled", bid: 0.35 });
    expect(db.tables.ads_campaigns.find((c) => c.campaign_id === "C1")!.budget).toBe(12);
    expect(db.tables.ads_placements[0].percentage).toBe(20);
    // Amazon now has K1 at 0.55, and so does the app: a new proposal from 0.55 goes.
    a.account.keywords.set("K1", { keywordId: "K1", bid: 0.55, state: "ENABLED" });
    db.tables.ads_proposals.push(proposal("p-bid2", [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.6 }]));
    const next = await applyProposals(["p-bid2"], { f: a.f, sleep: noSleep });
    expect(next.results[0].status).toBe("applied");
  });

  it("an undo of a bid puts the old bid back here too", async () => {
    const a = amazon();
    await applyProposals(["p-bid"], { f: a.f, sleep: noSleep });
    a.account.keywords.set("K1", { keywordId: "K1", bid: 0.55, state: "ENABLED" });
    await undoChange(log()[0].id as string, { f: a.f, sleep: noSleep });
    expect(db.tables.ads_keywords.find((k) => k.keyword_id === "K1")!.bid).toBe(0.5);
  });
});

describe("settings", () => {
  it("validates limits, and a blank cap clears it", async () => {
    await expect(saveApplySettings({ floor: 0.9, ceiling: 0.5 })).rejects.toThrow(/floor can't be above/);
    await saveApplySettings({ products: [{ asin: ASIN, budgetCap: "20", floor: "0.25" }] });
    expect((await applySettings()).products[0]).toMatchObject({ budgetCap: 20, floor: 0.25, budgetNow: 15 });
    await saveApplySettings({ products: [{ asin: ASIN, budgetCap: "" }] });
    expect((await applySettings()).products[0].budgetCap).toBeNull();
  });
});
