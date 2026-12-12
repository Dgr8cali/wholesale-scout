import { describe, expect, it } from "vitest";
import { buildLaunch, type LaunchInput } from "./launch";
import { bodyFor, checkLaunch, launchItems, matchesItem } from "./launchApi";

const INPUT: LaunchInput = { asin: "B0TEST0001", sku: "SKU-1", price: 12, headTerms: ["pill box"], competitorAsins: [], dailyBudget: 6, targetAcos: 0.3, steadyTargetAcos: null, startingBid: 0.5, startDate: "2026-12-20", negatives: [] };
const none = { campaigns: [], keywords: [] };

describe("launchItems", () => {
  it("is the sheet's structure: the same campaigns, budgets, bids and targets", () => {
    const l = buildLaunch(INPUT);
    const items = launchItems(l, false);
    expect(items.filter((i) => i.kind === "campaign").map((i) => [i.label, i.budget])).toEqual(l.campaigns.map((c) => [c.name, c.budget]));
    expect(items.filter((i) => i.kind === "campaign").every((i) => i.body.state === "ENABLED")).toBe(true);
    expect(items.find((i) => i.key === "auto:Auto:loose-match")).toMatchObject({ finalState: "paused", body: { state: "PAUSED", expressionType: "AUTO", expression: [{ type: "QUERY_BROAD_REL_MATCHES" }] } });
    expect(launchItems(l, true).every((i) => i.kind === "negativeKeyword" || i.body.state === "PAUSED")).toBe(true);
  });
  it("fills in the parents' Amazon IDs and matches what Amazon lists", () => {
    const kw = launchItems(buildLaunch(INPUT), true).find((i) => i.kind === "keyword")!;
    expect(bodyFor(kw, "C1", "G1")).toMatchObject({ campaignId: "C1", adGroupId: "G1", keywordText: "pill box" });
    expect(matchesItem(kw, { keywordText: "Pill  Box", matchType: "BROAD", state: "PAUSED" })).toBe(true);
    expect(matchesItem(kw, { keywordText: "pill box", matchType: "BROAD", state: "ARCHIVED" })).toBe(false);
  });
});

describe("checkLaunch", () => {
  const items = launchItems(buildLaunch(INPUT), true);
  it("refuses a start date in the past and a total over the cap", () => {
    const c = checkLaunch(items, { floor: 0.2, ceiling: 0.8, budgetCap: 8 }, 3, none, { startDate: "2026-12-20", today: "2026-12-21" });
    expect(c.problems.join(" ")).toMatch(/in the past/);
    expect(c.problems.join(" ")).toMatch(/£9.00 a day \(£3.00 now \+ £6.00\), over its £8.00 cap/);
  });
  it("asks for the no-cap tick, and not once it's ticked", () => {
    expect(checkLaunch(items, { floor: 0.2, ceiling: 0.8, budgetCap: null }, 0, none, { startDate: "2026-12-20", today: "2026-12-19" }).needs).toEqual(["noCap"]);
    expect(checkLaunch(items, { floor: 0.2, ceiling: 0.8, budgetCap: null }, 0, none, { startDate: "2026-12-20", today: "2026-12-19", noCap: true }).needs).toEqual([]);
  });
});
