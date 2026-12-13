import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planApply, type ApplyLimits, type LiveState } from "./apply";
import { parseBulk } from "./bulk";
import { brandKey, CUSTOM, DEFAULT_PRESETS, defendBlocked, describeGoal, ownBrandOf, goalRulesConfig, mergePresets, planPhase, resolveGoal, ruleActions, runGoalRules, type GoalInput } from "./goals";
import { DEFAULT_RULES, mergeRules, runRules, type RuleCampaign, type RuleKeyword, type RulesInput } from "./rules";

const A = "B0AAAAAAAA", B = "B0BBBBBBBB";
const TODAY = "2026-12-10";
const days = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - i * 86_400_000).toISOString().slice(0, 10));
const kw = (id: string, campaign: string, text: string, matchType: string, bid: number, clicks: number, cost: number, orders: number, sales: number): RuleKeyword => ({
  keywordId: id, campaign, adGroupId: `${campaign}-g`, text, matchType, bid, state: "enabled", impressions: clicks * 40, clicks, cost, orders, sales,
  history: [{ from: "2026-11-11", to: TODAY, impressions: clicks * 40, orders }],
});
const camp = (id: string, asin: string, keywords: RuleKeyword[], daily = false): RuleCampaign => {
  const sum = keywords.reduce((a, k) => ({ impressions: a.impressions + (k.impressions ?? 0), clicks: a.clicks + k.clicks, cost: a.cost + k.cost, orders: a.orders + k.orders, sales: a.sales + k.sales }), { impressions: 0, clicks: 0, cost: 0, orders: 0, sales: 0 });
  return {
    id, campaignId: `${id}-amz`, name: `${asin} exact`, asin, targeting: "Manual", state: "enabled", budget: 10, biddingStrategy: "Dynamic bids - down only", ...sum,
    // 14 days at the £10 budget, 5% ACoS: Budget would raise it, Bid up has its budget-limited days.
    daily: daily ? days(14).map((date) => ({ date, impressions: 1000, clicks: 20, cost: 10, orders: 10, sales: 200 })) : [],
  };
};

/** Product A: brand keyword at 40% ACoS, a 50% one, a broad one with no order, a cheap seller. Product B: one 50% keyword. */
function fixture(): RulesInput {
  const ka = [
    kw("k1", "c1", "acme widget", "Exact", 1, 30, 24, 3, 60), // 40% ACoS
    kw("k2", "c1", "cheap widget", "Exact", 1, 40, 20, 2, 40), // 50%
    kw("k3", "c1", "blue widget", "Broad", 0.8, 30, 15, 0, 0), // no order
    kw("k4", "c1", "widget set", "Exact", 0.5, 20, 4, 4, 80), // 5%
    kw("k6", "c1", "widget pack", "Exact", 0.3, 20, 13.6, 4, 80), // 17%: under 26% × 0.7, not under 26% × 0.6
  ];
  const kb = [kw("k5", "c2", "other thing", "Exact", 1, 40, 20, 2, 40)];
  return {
    products: {
      [A]: { asin: A, price: 20, targetAcos: 0.3, sku: "SKU-A" },
      [B]: { asin: B, price: 20, targetAcos: 0.3, sku: "SKU-B" },
    },
    campaigns: [camp("c1", A, ka, true), camp("c2", B, kb)],
    adGroups: [{ adGroupId: "c1-g", campaign: "c1", defaultBid: 0.5, state: "enabled" }, { adGroupId: "c2-g", campaign: "c2", defaultBid: 0.5, state: "enabled" }],
    keywords: [...ka, ...kb], targets: [], placements: [],
    terms: [{ campaign: "c1", term: "widget set", adGroupIds: ["c1-g"], matchTypes: ["Exact"], impressions: 800, clicks: 20, cost: 4, orders: 4, sales: 80 }],
    negatives: [], range: { from: "2026-11-11", to: TODAY }, today: TODAY,
  };
}
const BE = 0.4;
const goal = (g: Parameters<typeof resolveGoal>[0], ctx: Partial<Parameters<typeof resolveGoal>[1]> = {}, brand?: string): Record<string, GoalInput> =>
  ({ [A]: { resolved: resolveGoal(g, { breakEvenAcos: BE, ...ctx }), brand } });
const of = (r: ReturnType<typeof runRules>, rule: string, id?: string) => r.proposals.filter((p) => p.rule === rule && (!id || p.key.endsWith(`:${id}`) || p.key === id));

describe("each goal's values from break-even ACoS", () => {
  it("Launch: BE × 1.3 capped at 80%, ceiling × 1.25, bid down only over target × 1.5, budgets may raise, no dayparting", () => {
    const g = resolveGoal("launch", { breakEvenAcos: 0.4 });
    expect(g).toMatchObject({ goal: "launch", preset: "launch", targetAcos: 0.52, ceilingMult: 1.25, bidDownOver: 1.5, budget: "raise", dayparting: "off" });
    expect(g.rules).toMatchObject({ harvest: true, ngram_winner: true, bid_up: true, bid_down: true });
    expect(resolveGoal("launch", { breakEvenAcos: 0.7 }).targetAcos).toBe(0.8); // 91% capped
  });
  it("Grow: BE × 1.0 with Harvest, N-gram winner, Bid up and Placement on, bid down over target × 1.2", () => {
    const g = resolveGoal("grow", { breakEvenAcos: 0.4 });
    expect(g).toMatchObject({ targetAcos: 0.4, bidDownOver: 1.2, budget: "both", dayparting: "switch" });
    expect(g.rules).toMatchObject({ harvest: true, ngram_winner: true, bid_up: true, placement: true, bid_down: true });
  });
  it("Profit: BE × 0.65, bid up only under target × 0.6, budgets only cut, dayparting cuts", () => {
    const g = resolveGoal("profit", { breakEvenAcos: 0.4 });
    expect(g).toMatchObject({ targetAcos: 0.26, bidUpUnder: 0.6, budget: "cut", dayparting: "cuts" });
    expect(g.rules).toMatchObject({ bid_down: true, negative: true, ngram_negative: true, pause: true, harvest: true, ngram_winner: false, placement: false });
    // Defend keeps Profit's old rules: no Harvest.
    expect(resolveGoal("defend", { breakEvenAcos: 0.4 }).rules).toMatchObject({ harvest: false, ngram_winner: false, placement: false, bid_down: true });
  });
  it("Defend: Profit's target elsewhere, BE × 1.1 for brand and top terms", () => {
    expect(resolveGoal("defend", { breakEvenAcos: 0.4 })).toMatchObject({ targetAcos: 0.26, defend: { targetAcos: 0.44, topTerms: 10 }, budget: "cut" });
  });
  it("Clear stock: BE × 1.5 over 120 days of cover, Profit at or under it, pause-all at FBA 0", () => {
    expect(resolveGoal("clear_stock", { breakEvenAcos: 0.4, daysOfCover: 200, fbaStock: 50 })).toMatchObject({ preset: "clear_stock", targetAcos: 0.6, pauseAll: false });
    expect(resolveGoal("clear_stock", { breakEvenAcos: 0.4, daysOfCover: 120, fbaStock: 50 })).toMatchObject({ preset: "profit", targetAcos: 0.26, budget: "cut" });
    expect(resolveGoal("clear_stock", { breakEvenAcos: 0.4, daysOfCover: 30, fbaStock: 50 }).note).toMatch(/30 days of total cover, not over 120: back to Profit/);
    expect(resolveGoal("clear_stock", { breakEvenAcos: 0.4, daysOfCover: 300, fbaStock: 0 })).toMatchObject({ pauseAll: true });
    // A threshold of your own.
    const p = mergePresets({ clear_stock: { coverDays: 60 } });
    expect(resolveGoal("clear_stock", { breakEvenAcos: 0.4, daysOfCover: 90, fbaStock: 5 }, p)).toMatchObject({ preset: "clear_stock", targetAcos: 0.6 });
    expect(resolveGoal("clear_stock", { breakEvenAcos: 0.4, daysOfCover: null }, p)).toMatchObject({ preset: "profit" });
  });
  it("Custom: nothing; no break-even: the product's own target", () => {
    expect(resolveGoal("custom", { breakEvenAcos: 0.4 })).toBe(CUSTOM);
    const g = resolveGoal("profit", { breakEvenAcos: null });
    expect(g.targetAcos).toBeNull();
    expect(g.note).toMatch(/No break-even ACoS yet/);
  });
  it("presets: saved values over the defaults, bad ones dropped", () => {
    const p = mergePresets({ launch: { targetMult: 1.5, targetCap: null, budget: "sideways", rules: { pause: true, nope: true } }, grow: { targetMult: -3 } });
    expect(p.launch).toMatchObject({ targetMult: 1.5, targetCap: null, budget: "raise", ceilingMult: 1.25 });
    expect(p.launch.rules.pause).toBe(true);
    expect(p.grow.targetMult).toBe(1);
    expect(mergePresets(null)).toEqual(DEFAULT_PRESETS);
    expect(resolveGoal("launch", { breakEvenAcos: 0.7 }, p).targetAcos).toBe(1.05); // no cap now
  });
  it("describes what a goal sets", () => {
    expect(describeGoal(resolveGoal("launch", { breakEvenAcos: 0.4 }), 0.4)).toEqual(expect.arrayContaining(["Target ACoS 52% (break-even 40%)", "Bid ceiling × 1.25", "Bid down when ACoS is over target × 1.5", "Budget rule may only raise (within the cap)", "Dayparting off"]));
  });
});

describe("the rules config a goal runs with", () => {
  it("switches its rules, sets the multiples, and never makes Auto apply a rule you switched off", () => {
    const base = mergeRules({ pause: { enabled: false, mode: "auto" }, bid_down: { mode: "auto" } });
    const cfg = goalRulesConfig(base, resolveGoal("profit", { breakEvenAcos: 0.4 }));
    expect(cfg.pause).toMatchObject({ enabled: true, mode: "propose" }); // off in Rules: Propose under the goal
    expect(cfg.bid_down).toMatchObject({ enabled: true, mode: "auto" }); // on in Rules: its mode stands
    expect(cfg.harvest.enabled).toBe(true); // Profit harvests (exact-match graduation)
    expect(cfg.ngram_winner.enabled).toBe(false);
    expect(cfg.placement.enabled).toBe(false);
    expect(cfg.bid_up.thresholds.underTarget).toBe(0.6);
    expect(cfg.revive).toEqual(base.revive); // not a goal rule
    expect(goalRulesConfig(base, CUSTOM)).toBe(base);
    expect(goalRulesConfig(DEFAULT_RULES, resolveGoal("launch", { breakEvenAcos: 0.4 })).bid_up.thresholds.cap).toBe(1.88); // £1.50 × 1.25
    expect(ruleActions(DEFAULT_RULES, resolveGoal("profit", { breakEvenAcos: 0.4 })).find((r) => r.rule === "budget")?.how).toBe("on, Propose: cut only");
  });
});

describe("runGoalRules", () => {
  it("Custom is no change: the same result as the rules alone (all Custom, no goals, or a Custom product next to a goal)", () => {
    const bulk = parseBulk(new Uint8Array(readFileSync(join(__dirname, "../../../docs/samples/ads/bulk-template.xlsx"))), { dateFrom: "2026-08-10", dateTo: "2026-10-02" });
    const products: RulesInput["products"] = {};
    for (const asin of new Set(bulk.campaignAsins.values())) products[asin] = { asin, price: 8.99, targetAcos: 0.3, sku: null };
    const input: RulesInput = {
      products, campaigns: bulk.campaigns.map((c) => ({ ...c, id: c.campaignId, asin: bulk.campaignAsins.get(c.campaignId) ?? null, daily: [] })),
      adGroups: bulk.adGroups.map((g) => ({ adGroupId: g.adGroupId, campaign: g.campaignId, defaultBid: g.defaultBid, state: g.state })),
      keywords: bulk.keywords.map((k) => ({ ...k, campaign: k.campaignId, history: [] })), targets: bulk.targets.map((t) => ({ ...t, campaign: t.campaignId })),
      placements: bulk.placements.map((p) => ({ ...p, campaign: p.campaignId })), terms: [], negatives: [], range: { from: "2026-08-10", to: "2026-10-02" }, today: "2026-10-02",
    };
    const plain = runRules(input);
    expect(plain.proposals.length).toBeGreaterThan(0);
    expect(runGoalRules(input, DEFAULT_RULES, null)).toEqual(plain);
    expect(runGoalRules(input, DEFAULT_RULES, Object.fromEntries(Object.keys(products).map((a) => [a, { resolved: CUSTOM }])))).toEqual(plain);

    const f = fixture();
    const alone = runRules(f).proposals.filter((p) => p.asin === B);
    const mixed = runGoalRules(f, DEFAULT_RULES, goal("launch")).proposals.filter((p) => p.asin === B);
    expect(mixed).toEqual(alone);
  });

  it("Custom (today, 30% target): bid down on the 40% and 50% keywords, pause on the broad one with no order", () => {
    const r = runRules(fixture());
    expect(of(r, "bid_down", "k1")).toHaveLength(1);
    expect(of(r, "bid_down", "k2")).toHaveLength(1);
    expect(of(r, "pause", "k3")).toHaveLength(1);
  });

  it("Launch: bids cut only far over its 52% target, no Pause, budgets raised, bid up to the ceiling × 1.25", () => {
    const r = runGoalRules(fixture(), DEFAULT_RULES, goal("launch"));
    const a = r.proposals.filter((p) => p.asin === A);
    expect(of(r, "bid_down", "k1")).toHaveLength(0); // 40% < 52% × 1.5
    expect(of(r, "bid_down", "k2")).toHaveLength(0); // 50% < 78%
    expect(a.filter((p) => p.rule === "pause")).toEqual([]);
    expect(of(r, "bid_down", "k3")).toHaveLength(1); // no sales at all
    expect(a.find((p) => p.rule === "budget")).toMatchObject({ current: "£10.00/day", proposed: "£12.00/day" });
    const up = of(r, "bid_up", "k4")[0];
    expect(up).toMatchObject({ current: "£0.50", proposed: "£0.58" });
    expect(up.reason).toMatch(/× 1\.25 for the launch goal/);
  });

  it("Profit: cuts at its 26% target, Bid up only under target × 0.6, budgets never raised", () => {
    const r = runGoalRules(fixture(), DEFAULT_RULES, goal("profit"));
    expect(of(r, "bid_down", "k1")[0].reason).toMatch(/over 1\.2 × the 26% target/);
    expect(of(r, "bid_down", "k2")).toHaveLength(1);
    expect(of(r, "pause", "k3")).toHaveLength(1);
    expect(of(r, "bid_up", "k4")).toHaveLength(1); // 5% < 26% × 0.6
    expect(of(r, "bid_up", "k6")).toHaveLength(0); // 17%: not under 15.6%
    // With Bid up's usual × 0.7 at the same target it would be.
    const usual = runGoalRules(fixture(), DEFAULT_RULES, { [A]: { resolved: { ...resolveGoal("profit", { breakEvenAcos: BE }), bidUpUnder: 0.7 } } });
    expect(of(usual, "bid_up", "k6")).toHaveLength(1);
    expect(r.proposals.filter((p) => p.asin === A && p.rule === "budget")).toEqual([]); // would raise: cut only
    expect(r.proposals.filter((p) => p.asin === A && (p.rule === "ngram_winner" || p.rule === "placement"))).toEqual([]);
  });

  it("Defend: the brand keyword runs at BE × 1.1, the rest at Profit's target; a product-targeting campaign on own ASINs is proposed", () => {
    const r = runGoalRules(fixture(), DEFAULT_RULES, goal("defend", {}, "Acme"));
    expect(of(r, "bid_down", "k1")).toHaveLength(0); // 40% < 44% × 1.2
    expect(of(r, "bid_down", "k2")).toHaveLength(1); // 50% > 26% × 1.2
    const up = of(r, "bid_up", "k4")[0]; // a top converting term: defended, bid up at the usual × 0.7
    expect(up.reason).toMatch(/under 0\.7 × the 44% defend target/);
    const d = r.proposals.find((p) => p.key === `defend:${A}`)!;
    expect(d).toMatchObject({ rule: "harvest", group: "Goal: Defend", asin: A });
    expect(d.changes[0]).toMatchObject({ kind: "create_campaign", sku: "SKU-A", targetingType: "Manual", keywords: [] });
    const t = (d.changes[0] as { targets: { expression: string }[] }).targets.map((x) => x.expression);
    expect(t).toEqual([`asin="${A}"`, `asin="${B}"`]);
    // Already one: none proposed.
    const f = fixture();
    f.targets = [{ targetId: "t1", campaign: "c1", adGroupId: "c1-g", expression: `asin="${A}"`, bid: 0.5, state: "enabled", impressions: 0, clicks: 0, cost: 0, orders: 0, sales: 0 }];
    expect(runGoalRules(f, DEFAULT_RULES, goal("defend", {}, "Acme")).proposals.find((p) => p.key === `defend:${A}`)).toBeUndefined();
  });

  it("Clear stock: the high target over the cover threshold; every campaign proposed paused at FBA 0", () => {
    const high = runGoalRules(fixture(), DEFAULT_RULES, goal("clear_stock", { daysOfCover: 300, fbaStock: 40 }));
    expect(of(high, "bid_down", "k2")).toHaveLength(0); // 50% < 60% × 1.2
    const low = runGoalRules(fixture(), DEFAULT_RULES, goal("clear_stock", { daysOfCover: 60, fbaStock: 40 }));
    expect(of(low, "bid_down", "k2")).toHaveLength(1); // Profit: 26%
    const out = runGoalRules(fixture(), DEFAULT_RULES, goal("clear_stock", { daysOfCover: 0, fbaStock: 0 }));
    const a = out.proposals.filter((p) => p.asin === A);
    expect(a.filter((p) => p.rule === "stock_guard")).toEqual([expect.objectContaining({ key: "stock:c1", proposed: "paused", group: "Goal: Clear stock", changes: [{ kind: "campaign_state", campaignId: "c1-amz", state: "paused" }] })]);
    expect(a.filter((p) => ["bid_down", "bid_up", "pause", "budget"].includes(p.rule))).toEqual([]);
  });

  it("the safety limits still win: a goal's higher bid is held to the product's ceiling and the largest move", () => {
    const up = of(runGoalRules(fixture(), DEFAULT_RULES, goal("launch")), "bid_up", "k4")[0];
    const limits: ApplyLimits = { floor: 0.2, ceiling: 0.55, maxMovePct: 25, maxChanges: 25, budgetCap: 11 };
    const imported = { campaigns: [{ campaignId: "c1-amz", name: "x", budget: 10, state: "enabled", biddingStrategy: null }], adGroups: [], keywords: [{ campaignId: "c1-amz", adGroupId: "c1-g", keywordId: "k4", text: "widget set", matchType: "Exact", bid: 0.5, state: "enabled" }], targets: [], placements: [], negatives: [] };
    const live: LiveState = { keywords: new Map([["k4", { bid: 0.5, state: "enabled" }]]), targets: new Map(), campaigns: new Map([["c1-amz", { budget: 10, state: "enabled", strategy: null, placements: { PLACEMENT_TOP: 0, PLACEMENT_PRODUCT_PAGE: 0, PLACEMENT_REST_OF_SEARCH: 0 } }]]) };
    const [p] = planApply([{ id: "p", asin: A, rule: "bid_up", changes: up.changes }], imported, live, () => limits, new Map([[A, ["c1-amz"]]]));
    expect(Number(p.fields[0].newValue)).toBe(0.55); // £0.58 proposed, £0.55 ceiling
    const budget = runGoalRules(fixture(), DEFAULT_RULES, goal("launch")).proposals.find((x) => x.asin === A && x.rule === "budget")!;
    const [b] = planApply([{ id: "b", asin: A, rule: "budget", changes: budget.changes }], imported, live, () => limits, new Map([[A, ["c1-amz"]]]));
    expect(b).toMatchObject({ status: "blocked" }); // £12 asked, the £11 cap holds
    expect(b.message).toMatch(/cap/i);
  });
});

describe("launch plan phases", () => {
  const plan = [{ from: "2026-11-01" }, { from: "2026-11-15" }, { from: "2026-11-29" }, { from: "2026-12-20" }];
  it("weeks 1–7 are launch, from the steady step steady", () => {
    expect(planPhase("2026-11-01", plan, "2026-10-31")).toBeNull();
    expect(planPhase("2026-11-01", plan, "2026-11-01")).toBe("launch");
    expect(planPhase("2026-11-01", plan, "2026-12-19")).toBe("launch");
    expect(planPhase("2026-11-01", plan, "2026-12-20")).toBe("steady");
    expect(planPhase("2026-11-01", null, "2026-12-20")).toBe("steady"); // day 49 by default
    expect(planPhase("2026-11-01", null, "2026-12-19")).toBe("launch");
  });
});

describe("own brand (Defend)", () => {
  it("follows the product's flag when set, else the listing's brand against My brands", () => {
    expect(ownBrandOf(true, null, [])).toMatchObject({ own: true, auto: false });
    expect(ownBrandOf(false, "Acme", ["Acme"])).toMatchObject({ own: false, auto: false });
    expect(ownBrandOf(null, "Acme Ltd.", ["acme ltd"])).toMatchObject({ own: true, auto: true });
    expect(ownBrandOf(undefined, "L'Oréal", ["l oreal"]).own).toBe(true);
    expect(ownBrandOf(null, "Other", ["Acme"])).toMatchObject({ own: false, auto: true });
    expect(ownBrandOf(null, null, ["Acme"])).toMatchObject({ own: false, auto: true });
    expect(ownBrandOf(null, "Acme", []).why).toMatch(/My brands .* is empty/);
    expect(brandKey("  ACME—Pets ")).toBe("acme pets");
  });

  it("blocks Defend unless the product is your own brand, saying how to fix it", () => {
    expect(defendBlocked(ownBrandOf(null, "Acme", ["Acme"]))).toBeNull();
    expect(defendBlocked(ownBrandOf(null, "Other", ["Acme"]))).toMatch(/^Defend is only for your own brand\. .*My brands/);
  });
});
