import { describe, expect, it } from "vitest";
import { buildItems, canon, limitBid, planApply, undoPlan, type ApplyLimits, type LiveState } from "./apply";
import type { EntityState } from "./snapshot";
import { readMultiStatus } from "../adsapi/sp";

const L: ApplyLimits = { floor: 0.2, ceiling: 0.8, maxMovePct: 25, maxChanges: 25, budgetCap: null };
const IMPORTED: EntityState = {
  campaigns: [{ campaignId: "C1", name: "Exact", budget: 10, state: "enabled", biddingStrategy: "Dynamic bids - down only" }, { campaignId: "C2", name: "Auto", budget: 5, state: "enabled", biddingStrategy: null }],
  adGroups: [],
  keywords: [
    { campaignId: "C1", adGroupId: "G1", keywordId: "K1", text: "pill box", matchType: "Exact", bid: 0.5, state: "enabled" },
    { campaignId: "C1", adGroupId: "G1", keywordId: "K2", text: "pill organiser", matchType: "Exact", bid: 0.3, state: "paused" },
  ],
  targets: [{ campaignId: "C2", adGroupId: "G2", targetId: "T1", expression: "close-match", bid: 0.4, state: "enabled" }],
  placements: [{ campaignId: "C1", placement: "Top", percentage: 20 }],
  negatives: [],
};
const live = (): LiveState => ({
  keywords: new Map([["K1", { bid: 0.5, state: "enabled" }], ["K2", { bid: 0.3, state: "paused" }]]),
  targets: new Map([["T1", { bid: 0.4, state: "enabled" }]]),
  campaigns: new Map([
    ["C1", { budget: 10, state: "enabled", strategy: "LEGACY_FOR_SALES", placements: { PLACEMENT_TOP: 20, PLACEMENT_PRODUCT_PAGE: 10, PLACEMENT_REST_OF_SEARCH: 0 } }],
    ["C2", { budget: 5, state: "enabled", strategy: null, placements: { PLACEMENT_TOP: 0, PLACEMENT_PRODUCT_PAGE: 0, PLACEMENT_REST_OF_SEARCH: 0 } }],
  ]),
});
const camps = new Map([["B0TEST0001", ["C1", "C2"]]]);
const plan = (changes: Parameters<typeof planApply>[0][number]["changes"], lim: Partial<ApplyLimits> = {}, lv = live(), id = "p1") =>
  planApply([{ id, asin: "B0TEST0001", rule: "bid_up", changes }], IMPORTED, lv, () => ({ ...L, ...lim }), camps)[0];

describe("bid limits", () => {
  it("moves at most 25% of the live bid, then keeps to the floor and ceiling", () => {
    expect(limitBid(0.5, 0.55, L)).toEqual({ bid: 0.55, note: null });
    expect(limitBid(0.5, 0.9, L)).toMatchObject({ bid: 0.62 }); // 25% move (0.625, rounded towards the live bid)
    expect(limitBid(0.7, 0.95, L)).toMatchObject({ bid: 0.8 }); // move allows 0.88, ceiling 0.80
    expect(limitBid(0.3, 0.1, L)).toMatchObject({ bid: 0.23 }); // 25% down
    expect(limitBid(0.22, 0.1, L)).toMatchObject({ bid: 0.2 }); // floor
    expect(limitBid(null, 1.2, L)).toMatchObject({ bid: 0.8 }); // new keyword: ceiling only
  });
  it("blocks a bid the limits can't move, or would move the wrong way", () => {
    expect(limitBid(0.8, 0.95, L)).toHaveProperty("blocked");
    expect(limitBid(0.15, 0.12, L)).toHaveProperty("blocked"); // floor would raise it
  });
  it("a product's own floor and ceiling override any rule's bid", () => {
    expect(plan([{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.6 }], { ceiling: 0.55 }).fields[0]).toMatchObject({ newValue: "0.55" });
  });
});

describe("planning a run", () => {
  it("a bid change goes with its live value as the old value", () => {
    const p = plan([{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }]);
    expect(p.status).toBe("go");
    expect(p.fields).toEqual([expect.objectContaining({ entity: "keywords", entityId: "K1", field: "bid", oldValue: "0.5", newValue: "0.55" })]);
  });
  it("a live value that differs from the import is stale, and nothing of the proposal goes", () => {
    const lv = live(); lv.keywords.set("K1", { bid: 0.45, state: "enabled" });
    const p = plan([{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }, { kind: "target_state", campaignId: "C2", adGroupId: "G2", targetId: "T1", state: "paused" }], {}, lv);
    expect(p.status).toBe("stale");
    expect(p.message).toMatch(/£0\.45 at Amazon, £0\.50 when proposed/);
    expect(p.fields).toEqual([]);
  });
  it("an entity Amazon no longer has is stale", () => {
    const lv = live(); lv.keywords.delete("K1");
    expect(plan([{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }], {}, lv).status).toBe("stale");
  });
  it("re-enabling a paused keyword at a bid sends both fields", () => {
    const p = plan([{ kind: "keyword_state", campaignId: "C1", adGroupId: "G1", keywordId: "K2", state: "enabled", bid: 0.35 }]);
    expect(p.fields.map((f) => [f.field, f.oldValue, f.newValue])).toEqual([["state", "paused", "enabled"], ["bid", "0.3", "0.35"]]);
    expect(buildItems(p.fields, live(), 1)).toEqual([{ entity: "keywords", method: "PUT", body: { keywordId: "K2", state: "ENABLED", bid: 0.35 }, fields: p.fields }]);
  });
  it("at most maxChanges changes per product per run: later proposals wait", () => {
    const ps = planApply([
      { id: "a", asin: "B0TEST0001", rule: "r", changes: [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }, { kind: "target_bid", campaignId: "C2", adGroupId: "G2", targetId: "T1", bid: 0.45 }] },
      { id: "b", asin: "B0TEST0001", rule: "r", changes: [{ kind: "keyword_state", campaignId: "C1", adGroupId: "G1", keywordId: "K2", state: "enabled" }] },
    ], IMPORTED, live(), () => ({ ...L, maxChanges: 2 }), camps);
    expect(ps.map((p) => p.status)).toEqual(["go", "waiting"]);
  });
  it("budget changes are blocked while the product has no cap", () => {
    const p = plan([{ kind: "campaign_budget", campaignId: "C1", dailyBudget: 12 }]);
    expect(p.status).toBe("blocked");
    expect(p.message).toMatch(/until you set its daily budget cap/);
  });
  it("a rise that takes the product's enabled campaigns over the cap is blocked; a cut goes", () => {
    expect(plan([{ kind: "campaign_budget", campaignId: "C1", dailyBudget: 12 }], { budgetCap: 16 }).status).toBe("blocked"); // 12 + 5 = 17
    expect(plan([{ kind: "campaign_budget", campaignId: "C1", dailyBudget: 11 }], { budgetCap: 16 }).status).toBe("go"); // 16
    expect(plan([{ kind: "campaign_budget", campaignId: "C1", dailyBudget: 8 }], { budgetCap: 1 }).status).toBe("go");
  });
  it("one unsupported change holds the whole proposal", () => {
    const p = plan([{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }, { kind: "ad_group_bid", campaignId: "C1", adGroupId: "G1", defaultBid: 0.4 }]);
    expect(p).toMatchObject({ status: "blocked", fields: [] });
    expect(p.message).toMatch(/bulk sheet/);
  });
  it("a change an earlier run applied isn't sent again", () => {
    const c1 = { kind: "create_keyword" as const, campaignId: "C1", adGroupId: "G1", text: "pill case", matchType: "Exact" as const, bid: 0.4 };
    const c2 = { kind: "create_negative" as const, campaignId: "C2", adGroupId: "G2", text: "pill case", matchType: "Negative exact" as const };
    const p = planApply([{ id: "h", asin: "B0TEST0001", rule: "harvest", changes: [c1, c2] }], IMPORTED, live(), () => L, camps, new Map([["h", new Set([canon(c1)])]]))[0];
    expect(p.fields.map((f) => f.entity)).toEqual(["negativeKeywords"]);
  });
});

describe("API items", () => {
  it("harvest: an EXACT keyword in phase 1 and its NEGATIVE_EXACT in phase 2", () => {
    const p = plan([
      { kind: "create_keyword", campaignId: "C1", adGroupId: "G1", text: "pill case", matchType: "Exact", bid: 0.4 },
      { kind: "create_negative", campaignId: "C2", adGroupId: "G2", text: "pill case", matchType: "Negative exact" },
    ]);
    expect(buildItems(p.fields, live(), 1).map((i) => i.body)).toEqual([{ campaignId: "C1", adGroupId: "G1", keywordText: "pill case", matchType: "EXACT", bid: 0.4, state: "ENABLED" }]);
    expect(buildItems(p.fields, live(), 2).map((i) => [i.entity, i.body])).toEqual([["negativeKeywords", { campaignId: "C2", adGroupId: "G2", keywordText: "pill case", matchType: "NEGATIVE_EXACT", state: "ENABLED" }]]);
  });
  it("an n-gram negative is NEGATIVE_PHRASE; an ASIN negative is a negative target", () => {
    const p = plan([
      { kind: "create_negative", campaignId: "C2", adGroupId: "G2", text: "cheap", matchType: "Negative phrase" },
      { kind: "create_negative", campaignId: "C2", adGroupId: "G2", text: "b0abcdefgh", matchType: "Negative exact" },
    ]);
    expect(buildItems(p.fields, live(), 2).map((i) => [i.entity, i.body])).toEqual([
      ["negativeKeywords", { campaignId: "C2", adGroupId: "G2", keywordText: "cheap", matchType: "NEGATIVE_PHRASE", state: "ENABLED" }],
      ["negativeTargets", { campaignId: "C2", adGroupId: "G2", expression: [{ type: "ASIN_SAME_AS", value: "B0ABCDEFGH" }], state: "ENABLED" }],
    ]);
  });
  it("a placement keeps the campaign's strategy and its other placements", () => {
    const p = plan([{ kind: "placement", campaignId: "C1", biddingStrategy: "Dynamic bids - down only", placement: "Placement Top", percentage: 35 }]);
    expect(buildItems(p.fields, live(), 1)[0].body).toEqual({
      campaignId: "C1",
      dynamicBidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_PRODUCT_PAGE", percentage: 10 }, { placement: "PLACEMENT_TOP", percentage: 35 }] },
    });
  });
  it("a budget goes as budget.budget, DAILY", () => {
    const p = plan([{ kind: "campaign_budget", campaignId: "C1", dailyBudget: 9 }], { budgetCap: 20 });
    expect(buildItems(p.fields, live(), 1)[0].body).toEqual({ campaignId: "C1", budget: { budget: 9, budgetType: "DAILY" } });
  });
});

describe("Amazon's multi-status answer", () => {
  it("reads each item's success (with the new ID) or error, by index", () => {
    const r = readMultiStatus({ keywords: { success: [{ index: 1, keywordId: "K9", keyword: {} }], error: [{ index: 0, errors: [{ errorType: "duplicateValueError", errorValue: { duplicateValueError: { message: "Keyword already exists" } } }] }] } }, "keywords", "keywordId", 2);
    expect(r).toEqual([{ ok: false, error: "Keyword already exists", status: 400 }, { ok: true, id: "K9" }]);
  });
  it("an item Amazon didn't mention is an error, not a success", () => {
    expect(readMultiStatus({ keywords: { success: [], error: [] } }, "keywords", "keywordId", 1)[0].ok).toBe(false);
  });
});

describe("undo", () => {
  const row = { id: "L1", entity_type: "keywords" as const, entity_id: "K1", field: "bid", old_value: "0.5", new_value: "0.55", api_status: "applied", undone_by: null, undo_of: null };
  it("sends the old value back through the same call", () => {
    const u = undoPlan(row, live());
    expect(u).toMatchObject({ kind: "put", expect: "0.55", item: { entity: "keywords", method: "PUT", body: { keywordId: "K1", bid: 0.5 } } });
  });
  it("deletes what was created, and refuses what can't be undone", () => {
    expect(undoPlan({ ...row, field: "create", old_value: null }, live())).toEqual({ kind: "delete", entity: "keywords", id: "K1" });
    expect(undoPlan({ ...row, api_status: "error" }, live())).toHaveProperty("error");
    expect(undoPlan({ ...row, undone_by: "L2" }, live())).toHaveProperty("error");
  });
});
