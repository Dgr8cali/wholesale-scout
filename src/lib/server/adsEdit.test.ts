import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { forgetAccessTokens } from "../adsapi/client";
import { amazon, json, type Call } from "../../test/adsAmazonMock";
import type { EditInput } from "../ads/edit";
import { undoChange } from "./adsApply";
import { coolingSet } from "./adsAuto";
import { applyEdits, previewEdits, recentEdits } from "./adsEdit";
import { restoreDue } from "./daypart";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn(async () => ({ state: "sent" })) }));
vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: true })), emailConfigured: () => false, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
const ASIN = "B0TEST0001";
const noSleep = async () => {};
let db: FakeDb;

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|REFRESH-SECRET-TOKEN"), profile_id: "4001794308679428", profile_name: "UK", profile_country: "UK", needs_reconnect: false, reconnect_reason: null }];
  db.tables.ads_settings = [{ key: "applyEnabled", value: 1 }];
  db.tables.ads_products = [{ asin: ASIN, title: "Pill organiser", apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: null }];
  db.tables.ads_campaigns = [
    { id: "u1", campaign_id: "C1", name: "Exact", budget: 10, state: "enabled", bidding_strategy: "Dynamic bids - down only", asin: ASIN, archived: false },
    { id: "u2", campaign_id: "C2", name: "Auto", budget: 5, state: "enabled", bidding_strategy: null, asin: ASIN, archived: false },
    { id: "u3", campaign_id: "C3", name: "Broad", budget: 4, state: "paused", bidding_strategy: null, asin: ASIN, archived: false },
  ];
  db.tables.ads_ad_groups = [{ ad_group_id: "G1", campaign: "u1", name: "Exact group", default_bid: 0.4, state: "enabled" }];
  db.tables.ads_keywords = [
    { keyword_id: "K1", campaign: "u1", ad_group_id: "G1", keyword_text: "pill box", match_type: "Exact", bid: 0.5, state: "enabled" },
    { keyword_id: "K3", campaign: "u1", ad_group_id: "G1", keyword_text: "pill case", match_type: "Phrase", bid: 0.4, state: "enabled" },
  ];
  db.tables.ads_product_targets = [{ target_id: "T1", campaign: "u2", ad_group_id: "G2", expression: "close-match", bid: 0.3, state: "enabled" }];
  db.tables.ads_negative_keywords = [{ keyword_id: "N1", campaign: "u1", ad_group_id: "G1", keyword_text: "cheap", match_type: "Negative exact", state: "enabled", level: "ad group" }];
  for (const t of ["ads_placements", "ads_change_log", "ads_daypart_active", "ads_daypart_watch", "ads_daypart_campaigns"]) db.tables[t] = [];
  db.tables.ads_daypart_state = [{ id: 1, lease_until: null }];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

/** Amazon with PUTs that change the account (keywords, targets, campaigns, ad groups), and the negatives. */
function account(opts: { fail?: (c: Call) => boolean } = {}) {
  const a = amazon({
    write: (c) => {
      const key = Object.keys(c.body ?? {})[0];
      const items = (c.body?.[key] as Record<string, unknown>[]) ?? [];
      if (opts.fail?.(c)) return json({ [key]: { success: [], error: items.map((_x, index) => ({ index, errors: [{ errorType: "INVALID", message: "boom" }] })) } }, 207);
      if (c.method !== "PUT") return undefined;
      const kind = ({ keywords: "keywords", targetingClauses: "targets", campaigns: "campaigns", adGroups: "adGroups" } as const)[key as "keywords"];
      const idKey = { keywords: "keywordId", targets: "targetId", campaigns: "campaignId", adGroups: "adGroupId" }[kind];
      for (const it of items) { const x = a.account[kind].get(String(it[idKey])); if (x) Object.assign(x, it); }
      return undefined;
    },
  });
  a.account.keywords.set("K1", { keywordId: "K1", campaignId: "C1", adGroupId: "G1", bid: 0.5, state: "ENABLED" });
  a.account.keywords.set("K3", { keywordId: "K3", campaignId: "C1", adGroupId: "G1", bid: 0.4, state: "ENABLED" });
  a.account.targets.set("T1", { targetId: "T1", campaignId: "C2", adGroupId: "G2", bid: 0.3, state: "ENABLED" });
  a.account.campaigns.set("C1", { campaignId: "C1", state: "ENABLED", budget: { budget: 10, budgetType: "DAILY" }, dynamicBidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_PRODUCT_PAGE", percentage: 10 }] } });
  a.account.campaigns.set("C3", { campaignId: "C3", state: "PAUSED", budget: { budget: 4, budgetType: "DAILY" }, dynamicBidding: { strategy: "AUTO_FOR_SALES", placementBidding: [] } });
  a.account.adGroups.set("G1", { adGroupId: "G1", campaignId: "C1", defaultBid: 0.4, state: "ENABLED" });
  return a;
}
const writes = (a: ReturnType<typeof amazon>) => a.calls.filter((c) => !c.path.endsWith("/list"));
const log = () => db.tables.ads_change_log;
const go = (a: ReturnType<typeof amazon>, edits: EditInput[], confirm = {}) => applyEdits(edits, confirm, { f: a.f, sleep: noSleep });
const bid = (id: string, expected: string, value: string): EditInput => ({ entity: "keywords", id, field: "bid", expected, value });
const product = (patch: Record<string, unknown>) => Object.assign(db.tables.ads_products[0], patch);

describe("the kill switch", () => {
  it("off: nothing is read or sent", async () => {
    db.tables.ads_settings = [{ key: "applyEnabled", value: 0 }];
    const a = account();
    const r = await go(a, [bid("K1", "0.5", "0.55")]);
    expect(r.results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/switched off/) });
    expect(a.calls).toHaveLength(0);
  });
  it("the preview still works with it off, and says so", async () => {
    db.tables.ads_settings = [];
    const a = account();
    const r = await previewEdits([bid("K1", "0.5", "0.55")], {}, { f: a.f, sleep: noSleep });
    expect(r).toMatchObject({ enabled: false, sent: false, message: expect.stringMatching(/switched off/) });
    expect(r.results[0]).toMatchObject({ status: "go", oldValue: "0.5", newValue: "0.55", what: "keyword pill box (exact): bid £0.50 → £0.55" });
    expect(writes(a)).toHaveLength(0);
  });
});

describe("keywords and targets", () => {
  it("a bid: re-read, sent, logged as manual, WS's copy follows", async () => {
    const a = account();
    const r = await go(a, [bid("K1", "0.5", "0.62")]);
    expect(r.results[0]).toMatchObject({ status: "go", sent: "applied" });
    expect(writes(a)).toEqual([expect.objectContaining({ method: "PUT", path: "/sp/keywords", body: { keywords: [{ keywordId: "K1", bid: 0.62 }] } })]);
    expect(log()).toEqual([expect.objectContaining({ source: "manual", rule: "manual", product_asin: ASIN, entity_type: "keywords", entity_id: "K1", field: "bid", old_value: "0.5", new_value: "0.62", api_status: "applied" })]);
    expect(db.tables.ads_keywords[0].bid).toBe(0.62);
  });

  it("stale: Amazon's value isn't the one shown, so nothing is sent and Amazon's value comes back", async () => {
    const a = account();
    a.account.keywords.get("K1")!.bid = 0.47;
    const r = await go(a, [bid("K1", "0.5", "0.6")]);
    expect(r.results[0]).toMatchObject({ status: "stale", live: "0.47", message: expect.stringMatching(/Amazon has £0\.47 now, not the £0\.50 shown/) });
    expect(writes(a)).toHaveLength(0);
    expect(log()).toHaveLength(0);
  });

  it("the product's floor and ceiling: refused outside them, never moved quietly", async () => {
    const a = account();
    expect((await go(a, [bid("K1", "0.5", "0.9")])).results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/outside .*£0\.20–£0\.80/) });
    product({ apply_bid_floor: 0.3, apply_bid_ceiling: 1.2 });
    expect((await go(a, [bid("K1", "0.5", "0.25")])).results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/£0\.30–£1\.20/) });
    expect(writes(a)).toHaveLength(0);
  });

  it("no 25% limit by hand, but over 50% needs the tick", async () => {
    const a = account();
    expect((await go(a, [bid("K1", "0.5", "0.7")])).results[0]).toMatchObject({ sent: "applied" }); // +40%
    const r = await go(a, [bid("K3", "0.4", "0.75")]); // +87.5%
    expect(r.results[0]).toMatchObject({ status: "confirm", needs: ["bigMove"], sent: null });
    expect((await go(a, [bid("K3", "0.4", "0.75")], { bigMove: true })).results[0]).toMatchObject({ sent: "applied" });
    expect(a.account.keywords.get("K3")!.bid).toBe(0.75);
  });

  it("bulk: a % move from each shown bid, then pause and enable, in one call per step", async () => {
    const a = account();
    const r = await go(a, [{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", pct: 10 }, { entity: "keywords", id: "K3", field: "bid", expected: "0.4", pct: 10 }]);
    expect(r.results.map((x) => x.newValue)).toEqual(["0.55", "0.44"]);
    expect(writes(a)).toHaveLength(1);
    expect(writes(a)[0].body).toEqual({ keywords: [{ keywordId: "K1", bid: 0.55 }, { keywordId: "K3", bid: 0.44 }] });
    await go(a, [{ entity: "keywords", id: "K1", field: "state", expected: "enabled", value: "paused" }, { entity: "keywords", id: "K3", field: "state", expected: "enabled", value: "paused" }]);
    expect(writes(a)[1].body).toEqual({ keywords: [{ keywordId: "K1", state: "PAUSED" }, { keywordId: "K3", state: "PAUSED" }] });
    expect(db.tables.ads_keywords.map((k) => k.state)).toEqual(["paused", "paused"]);
    await go(a, [{ entity: "keywords", id: "K1", field: "state", expected: "paused", value: "enabled" }]);
    expect(a.account.keywords.get("K1")!.state).toBe("ENABLED");
  });

  it("a target's bid, and archiving needs the tick", async () => {
    const a = account();
    expect((await go(a, [{ entity: "targets", id: "T1", field: "bid", expected: "0.3", value: "0.35" }])).results[0]).toMatchObject({ sent: "applied" });
    expect(writes(a)[0]).toMatchObject({ path: "/sp/targets", body: { targetingClauses: [{ targetId: "T1", bid: 0.35 }] } });
    const arch: EditInput = { entity: "targets", id: "T1", field: "state", expected: "enabled", value: "archived" };
    expect((await go(a, [arch])).results[0]).toMatchObject({ status: "confirm", needs: ["archive"] });
    expect((await go(a, [arch], { archive: true })).results[0]).toMatchObject({ sent: "applied" });
    expect(db.tables.ads_product_targets[0]).toMatchObject({ bid: 0.35, state: "archived" });
  });

  it("an API error is logged as an error and WS's copy is left alone", async () => {
    const a = account({ fail: (c) => c.method === "PUT" });
    const r = await go(a, [bid("K1", "0.5", "0.6")]);
    expect(r.results[0]).toMatchObject({ sent: "error", error: "boom" });
    expect(log()[0]).toMatchObject({ api_status: "error", source: "manual" });
    expect(db.tables.ads_keywords[0].bid).toBe(0.5);
  });
});

describe("campaigns", () => {
  const budget = (id: string, expected: string, value: string): EditInput => ({ entity: "campaigns", id, field: "budget", expected, value });
  it("no cap set: every budget change needs the no-cap tick, each time", async () => {
    const a = account();
    expect((await go(a, [budget("C1", "10", "8")])).results[0]).toMatchObject({ status: "confirm", needs: ["noCap"] });
    expect((await go(a, [budget("C1", "10", "8")], { noCap: true })).results[0]).toMatchObject({ sent: "applied" });
    expect(writes(a)[0].body).toEqual({ campaigns: [{ campaignId: "C1", budget: { budget: 8, budgetType: "DAILY" } }] });
    expect(db.tables.ads_campaigns[0].budget).toBe(8);
    expect((await go(a, [budget("C1", "8", "9")])).results[0]).toMatchObject({ status: "confirm" });
  });

  it("with a cap: a rise past it across the enabled campaigns is refused; within it goes without a tick", async () => {
    product({ apply_budget_cap: 18 });
    const a = account();
    // C1 10 + C2 5 = 15 now (C3 is paused).
    expect((await go(a, [budget("C1", "10", "14")])).results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/total £19\.00 a day, over its £18\.00 cap/) });
    expect((await go(a, [budget("C1", "10", "13")])).results[0]).toMatchObject({ sent: "applied" });
    // Enabling C3 adds its £4: 18 + 4 = 22.
    expect((await go(a, [{ entity: "campaigns", id: "C3", field: "state", expected: "paused", value: "enabled" }])).results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/over its £18\.00 cap/) });
  });

  it("enabling a paused campaign with no cap needs the tick", async () => {
    const a = account();
    const e: EditInput = { entity: "campaigns", id: "C3", field: "state", expected: "paused", value: "enabled" };
    expect((await go(a, [e])).results[0]).toMatchObject({ status: "confirm", needs: ["noCap"] });
    expect((await go(a, [e], { noCap: true })).results[0]).toMatchObject({ sent: "applied" });
  });

  it("placements and the bidding strategy go together, keeping the other placements", async () => {
    const a = account();
    const r = await go(a, [
      { entity: "campaigns", id: "C1", field: "placement:PLACEMENT_TOP", expected: "0", value: "50" },
      { entity: "campaigns", id: "C1", field: "strategy", expected: "LEGACY_FOR_SALES", value: "AUTO_FOR_SALES" },
    ]);
    expect(r.results.map((x) => x.sent)).toEqual(["applied", "applied"]);
    expect(writes(a)[0].body).toEqual({ campaigns: [{ campaignId: "C1", dynamicBidding: { strategy: "AUTO_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_PRODUCT_PAGE", percentage: 10 }, { placement: "PLACEMENT_TOP", percentage: 50 }] } }] });
    expect(db.tables.ads_campaigns[0].bidding_strategy).toBe("Dynamic bids - up and down");
    expect(db.tables.ads_placements).toEqual([expect.objectContaining({ campaign: "u1", percentage: 50 })]);
  });
});

describe("ad groups", () => {
  it("default bid (within the limits) and state", async () => {
    const a = account();
    const r = await go(a, [{ entity: "adGroups", id: "G1", field: "defaultBid", expected: "0.4", value: "0.45" }, { entity: "adGroups", id: "G1", field: "state", expected: "enabled", value: "paused" }]);
    expect(r.results.map((x) => x.sent)).toEqual(["applied", "applied"]);
    expect(writes(a)[0]).toMatchObject({ path: "/sp/adGroups", body: { adGroups: [{ adGroupId: "G1", defaultBid: 0.45, state: "PAUSED" }] } });
    expect(db.tables.ads_ad_groups[0]).toMatchObject({ default_bid: 0.45, state: "paused" });
    expect((await go(a, [{ entity: "adGroups", id: "G1", field: "defaultBid", expected: "0.45", value: "0.1" }])).results[0]).toMatchObject({ status: "blocked" });
  });
});

describe("negatives", () => {
  it("adds exact and phrase keywords and ASINs, at ad-group or campaign level", async () => {
    const a = account();
    const r = await go(a, [
      { entity: "negativeKeywords", id: null, field: "create", expected: null, campaignId: "C1", adGroupId: "G1", text: "free", matchType: "NEGATIVE_EXACT" },
      { entity: "campaignNegativeKeywords", id: null, field: "create", expected: null, campaignId: "u1", text: "kids pill box", matchType: "NEGATIVE_PHRASE" },
      { entity: "negativeTargets", id: null, field: "create", expected: null, campaignId: "C1", adGroupId: "G1", text: "b0abcdefgh" },
      { entity: "campaignNegativeTargets", id: null, field: "create", expected: null, campaignId: "C1", text: "B0ABCDEFGJ" },
    ]);
    expect(r.results.map((x) => x.sent)).toEqual(["applied", "applied", "applied", "applied"]);
    const body = (p: string) => writes(a).find((c) => c.path === p)!.body;
    expect(body("/sp/negativeKeywords")).toEqual({ negativeKeywords: [{ campaignId: "C1", adGroupId: "G1", keywordText: "free", matchType: "NEGATIVE_EXACT", state: "ENABLED" }] });
    expect(body("/sp/campaignNegativeKeywords")).toEqual({ campaignNegativeKeywords: [{ campaignId: "C1", keywordText: "kids pill box", matchType: "NEGATIVE_PHRASE", state: "ENABLED" }] });
    expect(body("/sp/negativeTargets")).toEqual({ negativeTargetingClauses: [{ campaignId: "C1", adGroupId: "G1", expression: [{ type: "ASIN_SAME_AS", value: "B0ABCDEFGH" }], state: "ENABLED" }] });
    expect(body("/sp/campaignNegativeTargets")).toEqual({ campaignNegativeTargetingClauses: [{ campaignId: "C1", expression: [{ type: "ASIN_SAME_AS", value: "B0ABCDEFGJ" }], state: "ENABLED" }] });
    expect(log().every((l) => l.field === "create" && l.source === "manual" && l.product_asin === ASIN && l.entity_id)).toBe(true);
    expect(db.tables.ads_negative_keywords.map((n) => n.keyword_text)).toEqual(["cheap", "free", "kids pill box", "B0ABCDEFGH", "B0ABCDEFGJ"]);
  });

  it("refuses a bad negative before sending", async () => {
    const a = account();
    const r = await go(a, [
      { entity: "negativeKeywords", id: null, field: "create", expected: null, campaignId: "C1", adGroupId: null, text: "free", matchType: "NEGATIVE_EXACT" },
      { entity: "negativeTargets", id: null, field: "create", expected: null, campaignId: "C1", adGroupId: "G1", text: "not an asin" },
      { entity: "negativeKeywords", id: null, field: "create", expected: null, campaignId: "C1", adGroupId: "G1", text: "B0ABCDEFGH", matchType: "NEGATIVE_EXACT" },
    ]);
    expect(r.results.map((x) => x.status)).toEqual(["blocked", "blocked", "blocked"]);
    expect(writes(a)).toHaveLength(0);
  });

  it("archiving an existing negative needs the tick, then deletes it at Amazon", async () => {
    const amz = amazon({ list: (c) => (c.path === "/sp/negativeKeywords/list" ? json({ negativeKeywords: [{ keywordId: "N1", campaignId: "C1", adGroupId: "G1", state: "ENABLED" }] }) : undefined) });
    const e: EditInput = { entity: "negativeKeywords", id: "N1", field: "archive", expected: "enabled" };
    expect((await go(amz, [e])).results[0]).toMatchObject({ status: "confirm", needs: ["archive"] });
    const r = await go(amz, [e], { archive: true });
    expect(r.results[0]).toMatchObject({ sent: "applied" });
    expect(writes(amz)[0]).toMatchObject({ path: "/sp/negativeKeywords/delete", body: { negativeKeywordIdFilter: { include: ["N1"] } } });
    expect(log()[0]).toMatchObject({ field: "state", old_value: "enabled", new_value: "archived" });
    expect(db.tables.ads_negative_keywords).toHaveLength(0);
    expect((await undoChange(log()[0].id as string, { f: amz.f, sleep: noSleep })).status).toBe("blocked");
  });
});

describe("dayparting", () => {
  const moved = (pct = -30, base = 0.5, applied = 0.35) => [{ entity_type: "keywords", entity_id: "K1", campaign_id: "C1", asin: ASIN, base_bid: base, applied_bid: applied, pct, window_start: new Date(Date.now() - 3_600_000).toISOString(), window_end: new Date(Date.now() + 3_600_000).toISOString(), applied_at: new Date().toISOString(), restore_attempts: 0, last_error: null, alerted_at: null }];

  it("a moved bid is edited as its base: the new base is kept, Amazon gets the window's bid from it, and the restore puts back the new base", async () => {
    db.tables.ads_daypart_active = moved();
    const a = account();
    a.account.keywords.get("K1")!.bid = 0.35;
    const p = await previewEdits([bid("K1", "0.5", "0.6")], {}, { f: a.f, sleep: noSleep });
    expect(p.results[0]).toMatchObject({ status: "go", oldValue: "0.5", newValue: "0.6" });
    const r = await go(a, [bid("K1", "0.5", "0.6")]);
    expect(r.results[0]).toMatchObject({ sent: "applied", daypart: { sent: 0.42 } });
    expect(writes(a)[0].body).toEqual({ keywords: [{ keywordId: "K1", bid: 0.42 }] });
    expect(db.tables.ads_daypart_active[0]).toMatchObject({ base_bid: 0.6, applied_bid: 0.42 });
    expect(log()[0]).toMatchObject({ old_value: "0.5", new_value: "0.6", change: expect.objectContaining({ daypart: expect.objectContaining({ base: 0.6, sent: 0.42 }) }) });
    expect(db.tables.ads_keywords[0].bid).toBe(0.6);
    expect(db.tables.ads_daypart_state[0].lease_until).toBeNull();
    // The window ends: the new base goes back, never the old one.
    const back = await restoreDue(new Date(Date.now() + 2 * 3_600_000), { f: a.f, sleep: noSleep });
    expect(back).toMatchObject({ restored: 1, kept: 0 });
    expect(a.account.keywords.get("K1")!.bid).toBe(0.6);
  });

  it("a new base the window's cut would push under the floor ends the window for that bid", async () => {
    db.tables.ads_daypart_active = moved();
    const a = account();
    a.account.keywords.get("K1")!.bid = 0.35;
    const r = await go(a, [bid("K1", "0.5", "0.2")], { bigMove: true });
    expect(r.results[0]).toMatchObject({ sent: "applied", daypart: null });
    expect(writes(a)[0].body).toEqual({ keywords: [{ keywordId: "K1", bid: 0.2 }] });
    expect(db.tables.ads_daypart_active).toHaveLength(0);
  });

  it("waits while a dayparting run holds the lease", async () => {
    db.tables.ads_daypart_active = moved();
    db.tables.ads_daypart_state[0].lease_until = new Date(Date.now() + 60_000).toISOString();
    const a = account();
    a.account.keywords.get("K1")!.bid = 0.35;
    const r = await go(a, [bid("K1", "0.5", "0.6")]);
    expect(r.results[0]).toMatchObject({ status: "blocked", message: expect.stringMatching(/Dayparting is putting bids back/) });
    expect(writes(a)).toHaveLength(0);
  });
});

describe("the rules and undo", () => {
  it("a manual edit starts the 7-day cool-off for auto-apply", async () => {
    const a = account();
    await go(a, [bid("K1", "0.5", "0.6"), { entity: "campaigns", id: "C1", field: "placement:PLACEMENT_TOP", expected: "0", value: "20" }]);
    const cool = await coolingSet(new Date());
    expect(cool.has("keywords:K1")).toBe(true);
    expect(cool.has("campaigns:C1")).toBe(true);
  });

  it("undo puts the old value back (logged as manual, linked), and only once", async () => {
    const a = account();
    await go(a, [bid("K1", "0.5", "0.6")]);
    const orig = log()[0];
    const u = await undoChange(orig.id as string, { f: a.f, sleep: noSleep });
    expect(u.status).toBe("applied");
    expect(a.account.keywords.get("K1")!.bid).toBe(0.5);
    const undo = log().find((r) => r.undo_of === orig.id)!;
    expect(undo).toMatchObject({ source: "manual", old_value: "0.6", new_value: "0.5" });
    expect(log().find((r) => r.id === orig.id)!.undone_by).toBe(undo.id);
    expect(db.tables.ads_keywords[0].bid).toBe(0.5);
    expect((await undoChange(orig.id as string, { f: a.f, sleep: noSleep })).status).toBe("blocked");
  });

  it("an edit through MCP is logged as source 'mcp', cools off auto-apply, shows in Recent edits, and undoes like a manual one", async () => {
    const a = account();
    await applyEdits([bid("K1", "0.5", "0.6")], {}, { f: a.f, sleep: noSleep, source: "mcp" });
    const orig = log()[0];
    expect(orig).toMatchObject({ source: "mcp", rule: "manual", api_status: "applied", new_value: "0.6" });
    expect((await coolingSet(new Date())).has("keywords:K1")).toBe(true);
    expect((await recentEdits(orig.product_asin as string)).map((r) => r.id)).toContain(orig.id);
    // Undone from the UI: logged as manual; from MCP: as mcp.
    const u = await undoChange(orig.id as string, { f: a.f, sleep: noSleep, source: "mcp" });
    expect(u.status).toBe("applied");
    expect(a.account.keywords.get("K1")!.bid).toBe(0.5);
    expect(log().find((r) => r.undo_of === orig.id)).toMatchObject({ source: "mcp", old_value: "0.6", new_value: "0.5" });
  });

  it("undo skips the limits (it puts back what was there) but is stale when Amazon has moved since", async () => {
    product({ apply_bid_ceiling: 1 });
    const a = account();
    a.account.keywords.get("K1")!.bid = 0.9;
    db.tables.ads_keywords[0].bid = 0.9;
    await go(a, [bid("K1", "0.9", "0.6")]);
    product({ apply_bid_ceiling: 0.8 });
    const id = log()[0].id as string;
    a.account.keywords.get("K1")!.bid = 0.65;
    expect((await undoChange(id, { f: a.f, sleep: noSleep })).status).toBe("stale");
    a.account.keywords.get("K1")!.bid = 0.6;
    expect((await undoChange(id, { f: a.f, sleep: noSleep })).status).toBe("applied"); // back to £0.90, over today's ceiling
    expect(a.account.keywords.get("K1")!.bid).toBe(0.9);
  });

  it("undo of an ad group or strategy edit", async () => {
    const a = account();
    await go(a, [{ entity: "adGroups", id: "G1", field: "defaultBid", expected: "0.4", value: "0.5" }, { entity: "campaigns", id: "C1", field: "strategy", expected: "LEGACY_FOR_SALES", value: "MANUAL" }]);
    for (const r of [...log()]) expect((await undoChange(r.id as string, { f: a.f, sleep: noSleep })).status).toBe("applied");
    expect(a.account.adGroups.get("G1")!.defaultBid).toBe(0.4);
    expect((a.account.campaigns.get("C1")!.dynamicBidding as { strategy: string }).strategy).toBe("LEGACY_FOR_SALES");
  });

  it("undo of an added negative deletes it", async () => {
    const a = account();
    await go(a, [{ entity: "negativeKeywords", id: null, field: "create", expected: null, campaignId: "C1", adGroupId: "G1", text: "free", matchType: "NEGATIVE_EXACT" }]);
    const u = await undoChange(log()[0].id as string, { f: a.f, sleep: noSleep });
    expect(u.status).toBe("applied");
    expect(writes(a).at(-1)!.path).toBe("/sp/negativeKeywords/delete");
    expect(log().at(-1)).toMatchObject({ source: "manual", new_value: "deleted" });
  });

  it("Recent edits lists the product's manual edits, newest first", async () => {
    const a = account();
    await go(a, [bid("K1", "0.5", "0.6")]);
    db.tables.ads_change_log.push({ id: "x", applied_at: new Date(0).toISOString(), source: "approved", product_asin: ASIN, entity_type: "keywords", entity_id: "K1", field: "bid", old_value: "0.4", new_value: "0.5", api_status: "applied", change: null });
    const r = await recentEdits(ASIN);
    expect(r).toHaveLength(1);
    expect(r[0].what).toBe("keyword pill box (exact): bid £0.50 → £0.60");
  });
});
