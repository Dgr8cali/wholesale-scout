import { describe, expect, it } from "vitest";
import { describeEdit, editItems, liveFieldsOf, planEdits, type EditInput, type LiveMap } from "./edit";

const limits = () => ({ floor: 0.2, ceiling: 0.8, budgetCap: null });
const live: LiveMap = new Map([
  ["keywords:K1", liveFieldsOf("keywords", { keywordId: "K1", bid: 0.5, state: "ENABLED" })],
  ["keywords:K9", liveFieldsOf("keywords", { keywordId: "K9", bid: 0.5, state: "ARCHIVED" })],
  ["campaigns:C1", liveFieldsOf("campaigns", { campaignId: "C1", state: "ENABLED", budget: { budget: 10 }, dynamicBidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_TOP", percentage: 25 }] } })],
]);
const plan = (edits: EditInput[], confirm = {}) => planEdits(edits, edits.map(() => null), live, limits, new Map(), confirm);

describe("planEdits", () => {
  it("reads Amazon's campaign as strings", () => {
    expect(live.get("campaigns:C1")).toMatchObject({ budget: "10", state: "enabled", strategy: "LEGACY_FOR_SALES", "placement:PLACEMENT_TOP": "25", "placement:PLACEMENT_REST_OF_SEARCH": "0" });
  });
  it("refuses no change, the same field twice, an unknown field and an archived entity", () => {
    expect(plan([{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", value: "0.50" }])[0].message).toMatch(/No change/);
    expect(plan([{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", value: "0.6" }, { entity: "keywords", id: "K1", field: "bid", expected: "0.5", value: "0.7" }])[1].message).toMatch(/twice/);
    expect(plan([{ entity: "keywords", id: "K1", field: "budget", expected: "0.5", value: "5" }])[0].message).toMatch(/can't change its budget/);
    expect(plan([{ entity: "keywords", id: "K9", field: "bid", expected: "0.5", value: "0.6" }])[0].message).toMatch(/Archived/);
    expect(plan([{ entity: "keywords", id: "K9", field: "state", expected: "archived", value: "enabled" }])[0].message).toMatch(/can't be enabled/);
  });
  it("checks values: bids, strategy, placement range", () => {
    expect(plan([{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", value: "abc" }])[0].message).toMatch(/between £0\.02/);
    expect(plan([{ entity: "campaigns", id: "C1", field: "strategy", expected: "LEGACY_FOR_SALES", value: "RULE_BASED" }])[0].message).toMatch(/bidding strategy/);
    expect(plan([{ entity: "campaigns", id: "C1", field: "placement:PLACEMENT_TOP", expected: "25", value: "901" }])[0].message).toMatch(/0 to 900/);
    expect(plan([{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", pct: -100 }])[0].message).toMatch(/above −100%/);
  });
  it("a % move rounds to the penny, and a cut over 50% needs the tick", () => {
    expect(plan([{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", pct: 15 }])[0]).toMatchObject({ status: "go", newValue: "0.58" });
    expect(plan([{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", value: "0.22" }])[0]).toMatchObject({ status: "confirm", needs: ["bigMove"] });
  });
  it("an undo skips the limits and ticks but not the stale check", () => {
    const e: EditInput[] = [{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", value: "1.5" }];
    expect(planEdits(e, [null], live, limits, new Map(), {}, { undo: true })[0].status).toBe("go");
    expect(planEdits([{ ...e[0], expected: "0.4" }], [null], live, limits, new Map(), {}, { undo: true })[0].status).toBe("stale");
  });
});

describe("editItems", () => {
  it("one PUT per entity with its fields merged; a bid override for dayparting", () => {
    const p = plan([{ entity: "keywords", id: "K1", field: "bid", expected: "0.5", value: "0.6" }, { entity: "keywords", id: "K1", field: "state", expected: "enabled", value: "paused" }]);
    expect(editItems(p, live, new Map([[0, 0.42]]))).toEqual([{ entity: "keywords", method: "PUT", body: { keywordId: "K1", bid: 0.42, state: "PAUSED" }, edits: [0, 1] }]);
  });
  it("a placement keeps the strategy and the other placements", () => {
    const p = plan([{ entity: "campaigns", id: "C1", field: "placement:PLACEMENT_REST_OF_SEARCH", expected: "0", value: "15" }]);
    expect(editItems(p, live)[0].body).toEqual({ campaignId: "C1", dynamicBidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_TOP", percentage: 25 }, { placement: "PLACEMENT_REST_OF_SEARCH", percentage: 15 }] } });
  });
  it("describes edits for the preview", () => {
    expect(describeEdit({ entity: "campaigns", label: "Exact", field: "placement:PLACEMENT_TOP", oldValue: "0", newValue: "50" })).toBe("campaign Exact: Top of search adjustment +0% → +50%");
    expect(describeEdit({ entity: "campaigns", label: "Exact", field: "strategy", oldValue: "LEGACY_FOR_SALES", newValue: "MANUAL" })).toBe("campaign Exact: bidding strategy Dynamic bids - down only → Fixed bids");
  });
});
