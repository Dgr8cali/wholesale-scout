/** Rules (Apply now) and direct edits on Sponsored Brands and Display, against a mocked SB/SD Amazon. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { ADS_HOST, forgetAccessTokens, LWA_TOKEN_URL } from "../adsapi/client";
import type { EditInput } from "../ads/edit";
import { applyProposals, undoChange } from "./adsApply";
import { applyEdits } from "./adsEdit";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn(async () => ({ state: "off" })) }));
vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: true })), emailConfigured: () => false, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
const ASIN = "B0TEST0001";
const SBC = "500000000000000001", SBG = "500000000000000002", SBK = "500000000000000003";
const SDC = "600000000000000001", SDG = "600000000000000002", SDT = "600000000000000003";
const noSleep = async () => {};
let db: FakeDb;

const proposal = (id: string, rule: string, changes: unknown[]) => ({ id, rule, entity_key: id, asin: ASIN, status: "approved", changes, entity: {}, reason: "r", confidence: "high" });

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|REFRESH-SECRET-TOKEN"), profile_id: "4001794308679428", profile_name: "UK", profile_country: "UK", needs_reconnect: false, reconnect_reason: null }];
  db.tables.ads_settings = [{ key: "applyEnabled", value: 1 }];
  db.tables.ads_products = [{ asin: ASIN, title: "Pill organiser", apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: 30 }];
  db.tables.ads_campaigns = [
    { id: "ub", campaign_id: SBC, name: "SB brand", budget: 10, state: "enabled", asin: ASIN, archived: false, ad_type: "SB", type: "Sponsored Brands" },
    { id: "ud", campaign_id: SDC, name: "SD comp", budget: 5, state: "enabled", asin: ASIN, archived: false, ad_type: "SD", type: "Sponsored Display" },
  ];
  db.tables.ads_ad_groups = [{ ad_group_id: SBG, campaign: "ub", name: "g", default_bid: null, state: "enabled" }, { ad_group_id: SDG, campaign: "ud", name: "g", default_bid: 0.5, state: "enabled" }];
  db.tables.ads_keywords = [{ keyword_id: SBK, campaign: "ub", ad_group_id: SBG, keyword_text: "pill box", match_type: "Exact", bid: 0.5, state: "enabled" }];
  db.tables.ads_product_targets = [{ target_id: SDT, campaign: "ud", ad_group_id: SDG, expression: "asinSameAs=B0COMP0001", bid: 0.4, state: "enabled" }];
  for (const t of ["ads_placements", "ads_negative_keywords", "ads_change_log"]) db.tables[t] = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

interface Seen { method: string; path: string; raw: string }
/** SB v4 campaigns, SB v3 keywords and negatives, SD campaigns and targets: GET lists, PUT/POST arrays, int64 IDs as numbers. */
function amazon() {
  const store = {
    sbCampaigns: new Map<string, Record<string, unknown>>([[SBC, { campaignId: SBC, state: "ENABLED", budget: 10, budgetType: "DAILY" }]]),
    sbKeywords: new Map<string, Record<string, unknown>>([[SBK, { keywordId: SBK, campaignId: SBC, adGroupId: SBG, keywordText: "pill box", matchType: "exact", bid: 0.5, state: "enabled" }]]),
    sbNegativeKeywords: new Map<string, Record<string, unknown>>(),
    sdNegativeTargets: new Map<string, Record<string, unknown>>(),
    sdCampaigns: new Map<string, Record<string, unknown>>([[SDC, { campaignId: SDC, state: "enabled", budget: 5, budgetType: "daily", tactic: "T00020" }]]),
    sdTargets: new Map<string, Record<string, unknown>>([[SDT, { targetId: SDT, adGroupId: SDG, campaignId: SDC, state: "enabled", bid: 0.4, expression: [{ type: "asinSameAs", value: "B0COMP0001" }] }]]),
  };
  const calls: Seen[] = [];
  let n = 0;
  const num = (o: Record<string, unknown>) => JSON.stringify(o).replace(/"(\d{16,})"/g, "$1");
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === LWA_TOKEN_URL) return new Response(JSON.stringify({ access_token: "A", expires_in: 3600 }));
    const full = url.slice(ADS_HOST.length), [path, qs] = full.split("?");
    const raw = typeof init?.body === "string" ? init.body : "";
    calls.push({ method, path: full, raw });
    const body = raw ? JSON.parse(raw.replace(/:(\d{16,})/g, ':"$1"')) : null;
    if (path === "/sb/v4/campaigns/list") {
      const ids = (body.campaignIdFilter?.include ?? []) as string[];
      return new Response(JSON.stringify({ campaigns: [...store.sbCampaigns.values()].filter((c) => !ids.length || ids.includes(String(c.campaignId))) }));
    }
    if (path === "/sb/v4/campaigns" && method === "PUT") {
      const out = (body.campaigns as Record<string, unknown>[]).map((c, index) => { Object.assign(store.sbCampaigns.get(String(c.campaignId))!, c); return { index, campaignId: c.campaignId }; });
      return new Response(JSON.stringify({ campaigns: { success: out, error: [] } }), { status: 207 });
    }
    const m = path.match(/^\/(sb\/keywords|sb\/negativeKeywords|sd\/campaigns|sd\/targets|sd\/negativeTargets)$/);
    if (!m) throw new Error(`unexpected ${method} ${full}`);
    const key = { "sb/keywords": "sbKeywords", "sb/negativeKeywords": "sbNegativeKeywords", "sd/campaigns": "sdCampaigns", "sd/targets": "sdTargets", "sd/negativeTargets": "sdNegativeTargets" }[m[1]] as keyof typeof store;
    const idKey = key === "sdCampaigns" ? "campaignId" : key === "sdTargets" || key === "sdNegativeTargets" ? "targetId" : "keywordId";
    const items = store[key];
    if (method === "GET") {
      const q = new URLSearchParams(qs ?? "");
      const want = (q.get(`${idKey}Filter`) ?? q.get("campaignIdFilter") ?? "").split(",").filter(Boolean);
      const field = q.get(`${idKey}Filter`) ? idKey : "campaignId";
      return new Response(`[${[...items.values()].filter((x) => !want.length || want.includes(String(x[field]))).map(num).join(",")}]`);
    }
    const out = (body as Record<string, unknown>[]).map((it) => {
      if (method === "PUT") { Object.assign(items.get(String(it[idKey]))!, it); return `{"code":"SUCCESS","${idKey}":${it[idKey]}}`; }
      const id = `70000000000000000${++n}`;
      items.set(id, { ...it, [idKey]: id, state: it.state ?? "enabled" });
      return `{"code":"SUCCESS","${idKey}":${id}}`;
    });
    return new Response(`[${out.join(",")}]`, { status: 207 });
  }) as typeof fetch;
  return { f, calls, store, writes: () => calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/list")) };
}
const log = () => db.tables.ads_change_log;
const o = (a: ReturnType<typeof amazon>) => ({ f: a.f, sleep: noSleep });

describe("Apply now on SB and SD proposals", () => {
  it("an SB keyword bid: read live, sent as SB v3 wants it (exact int64 IDs), logged, applied, undone", async () => {
    db.tables.ads_proposals = [proposal("p1", "bid_down", [{ kind: "keyword_bid", campaignId: SBC, adGroupId: SBG, keywordId: SBK, bid: 0.42, adType: "SB" }])];
    const a = amazon();
    const run = await applyProposals(["p1"], o(a));
    expect(run.results[0]).toMatchObject({ status: "applied" });
    expect(a.writes()).toEqual([{ method: "PUT", path: "/sb/keywords", raw: `[{"keywordId":${SBK},"campaignId":${SBC},"adGroupId":${SBG},"bid":0.42}]` }]);
    expect(log()).toEqual([expect.objectContaining({ entity_type: "sbKeywords", entity_id: SBK, field: "bid", old_value: "0.5", new_value: "0.42", api_status: "applied" })]);
    expect(db.tables.ads_keywords[0].bid).toBe(0.42);
    const u = await undoChange(log()[0].id as string, o(a));
    expect(u.status).toBe("applied");
    expect(a.store.sbKeywords.get(SBK)!.bid).toBe(0.5);
  });

  it("stale: Amazon's bid moved since the proposal, so nothing is sent", async () => {
    db.tables.ads_proposals = [proposal("p1", "bid_down", [{ kind: "keyword_bid", campaignId: SBC, adGroupId: SBG, keywordId: SBK, bid: 0.42, adType: "SB" }])];
    const a = amazon();
    a.store.sbKeywords.get(SBK)!.bid = 0.61;
    const run = await applyProposals(["p1"], o(a));
    expect(run.results[0].status).toBe("stale");
    expect(a.writes()).toEqual([]);
  });

  it("an SD target pause and an SD budget, within the cap", async () => {
    db.tables.ads_proposals = [
      proposal("p2", "pause", [{ kind: "target_state", campaignId: SDC, adGroupId: SDG, targetId: SDT, state: "paused", adType: "SD" }]),
      proposal("p3", "budget", [{ kind: "campaign_budget", campaignId: SDC, dailyBudget: 7, adType: "SD" }]),
    ];
    const a = amazon();
    const run = await applyProposals(["p2", "p3"], o(a));
    expect(run.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect(a.writes().map((w) => [w.path, w.raw])).toEqual([
      ["/sd/targets", `[{"targetId":${SDT},"state":"paused"}]`],
      ["/sd/campaigns", `[{"campaignId":${SDC},"budget":7}]`],
    ]);
  });

  it("a budget over the product's cap is refused", async () => {
    db.tables.ads_proposals = [proposal("p3", "budget", [{ kind: "campaign_budget", campaignId: SBC, dailyBudget: 40, adType: "SB" }])];
    const a = amazon();
    const run = await applyProposals(["p3"], o(a));
    expect(run.results[0].status).not.toBe("applied");
    expect(a.writes()).toEqual([]);
  });

  it("an SB negative keyword goes to the ad group as negativeExact", async () => {
    db.tables.ads_proposals = [proposal("p4", "negative", [{ kind: "create_negative", campaignId: SBC, adGroupId: SBG, text: "cheap", matchType: "Negative exact", adType: "SB" }])];
    const a = amazon();
    const run = await applyProposals(["p4"], o(a));
    expect(run.results[0].status).toBe("applied");
    expect(a.writes()[0]).toMatchObject({ path: "/sb/negativeKeywords", raw: `[{"campaignId":${SBC},"adGroupId":${SBG},"keywordText":"cheap","matchType":"negativeExact"}]` });
  });

  it("never auto: the automatic run refuses SB and SD proposals", async () => {
    db.tables.ads_proposals = [proposal("p1", "bid_down", [{ kind: "keyword_bid", campaignId: SBC, adGroupId: SBG, keywordId: SBK, bid: 0.42, adType: "SB" }])];
    const a = amazon();
    const run = await applyProposals(["p1"], { ...o(a), source: "auto" } as Parameters<typeof applyProposals>[1]);
    expect(run.results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/never auto-applied/) });
    expect(a.writes()).toEqual([]);
  });
});

describe("direct edits on SB and SD", () => {
  const go = (a: ReturnType<typeof amazon>, edits: EditInput[], confirm = {}) => applyEdits(edits, confirm, o(a));

  it("an SB keyword bid and state, logged as manual", async () => {
    const a = amazon();
    const r = await go(a, [{ entity: "sbKeywords", id: SBK, field: "bid", expected: "0.5", value: "0.55" }]);
    expect(r.results[0]).toMatchObject({ status: "go", sent: "applied" });
    expect(a.writes()[0]).toMatchObject({ method: "PUT", path: "/sb/keywords" });
    expect(a.writes()[0].raw).toContain(`"keywordId":${SBK}`);
    expect(log()[0]).toMatchObject({ source: "manual", entity_type: "sbKeywords", old_value: "0.5", new_value: "0.55" });
  });

  it("an SB campaign budget: checked against the cap, sent to SB v4", async () => {
    const a = amazon();
    expect((await go(a, [{ entity: "sbCampaigns", id: SBC, field: "budget", expected: "10", value: "40" }])).results[0].status).not.toBe("go");
    expect(a.writes()).toEqual([]);
    const r = await go(a, [{ entity: "sbCampaigns", id: SBC, field: "budget", expected: "10", value: "12" }]);
    expect(r.results[0]).toMatchObject({ sent: "applied" });
    expect(JSON.parse(a.writes()[0].raw)).toEqual({ campaigns: [{ campaignId: SBC, budget: 12 }] });
  });

  it("an SD target state and an SD campaign pause", async () => {
    const a = amazon();
    const r = await go(a, [
      { entity: "sdTargets", id: SDT, field: "state", expected: "enabled", value: "paused" },
      { entity: "sdCampaigns", id: SDC, field: "state", expected: "enabled", value: "paused" },
    ]);
    expect(r.results.map((x) => x.sent)).toEqual(["applied", "applied"]);
    expect(a.store.sdTargets.get(SDT)!.state).toBe("paused");
    expect(a.store.sdCampaigns.get(SDC)!.state).toBe("paused");
  });

  it("stale: Amazon's SD bid isn't the one shown", async () => {
    const a = amazon();
    a.store.sdTargets.get(SDT)!.bid = 0.9;
    const r = await go(a, [{ entity: "sdTargets", id: SDT, field: "bid", expected: "0.4", value: "0.45" }]);
    expect(r.results[0].status).toBe("stale");
    expect(a.writes()).toEqual([]);
  });

  it("an SB negative keyword added by hand", async () => {
    const a = amazon();
    const r = await go(a, [{ entity: "sbNegativeKeywords", id: null, field: "create", expected: null, text: "cheap", matchType: "NEGATIVE_PHRASE", campaignId: SBC, adGroupId: SBG }]);
    expect(r.results[0]).toMatchObject({ sent: "applied" });
    expect(a.writes()[0].raw).toBe(`[{"campaignId":${SBC},"adGroupId":${SBG},"keywordText":"cheap","matchType":"negativePhrase"}]`);
    expect(db.tables.ads_negative_keywords).toEqual([expect.objectContaining({ campaign: "ub", ad_group_id: SBG, keyword_text: "cheap" })]);
  });

  it("an SD negative target (an ASIN) on the ad group", async () => {
    const a = amazon();
    const r = await go(a, [{ entity: "sdNegativeTargets", id: null, field: "create", expected: null, text: "B0COMP0009", matchType: null, campaignId: SDC, adGroupId: SDG }]);
    expect(r.results[0]).toMatchObject({ status: "go", sent: "applied" });
    expect(a.writes()[0]).toEqual({ method: "POST", path: "/sd/negativeTargets", raw: `[{"adGroupId":${SDG},"state":"enabled","expressionType":"manual","expression":[{"type":"asinSameAs","value":"B0COMP0009"}]}]` });
  });
});
