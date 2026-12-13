import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

/* The dashboard, the stock block and the mailer as fixtures; the goals, rules and change log are the real ones on a fake database. */
const m = vi.hoisted(() => ({
  adsDashboard: vi.fn(), adsSettings: vi.fn(), loadAll: vi.fn(), stockForAsins: vi.fn(), notify: vi.fn(),
}));
vi.mock("./ads", () => ({ adsDashboard: m.adsDashboard, adsSettings: m.adsSettings, loadAll: m.loadAll }));
vi.mock("./stock", () => ({ stockForAsins: m.stockForAsins }));
vi.mock("./notify", () => ({ notify: m.notify }));
vi.mock("./adsOps", () => ({ createBatch: vi.fn(), entityState: vi.fn(), guardsByAsin: async () => ({}), launchPlans: async () => [], rankHistory: async () => ({}), stockByAsin: async () => ({}) }));
vi.mock("./adsKeywords", () => ({ listsByAsin: async () => ({}) }));

import { advanceGoalPhases, daypartAllows, daypartModes, decideGoalSuggestion, goalPresets, goalSuggestions, ownBrands, resolveGoals, saveGoalPresets, setOwnBrand, setProductGoal } from "./adsGoals";
import { goalPreview } from "./adsRules";
import { undoChange } from "./adsApply";

const A = "B0AAAAAAAA";
let db: FakeDb;

beforeEach(() => {
  vi.resetAllMocks();
  db = new FakeDb();
  __setDbForTests(db);
  for (const t of ["ads_products", "ads_change_log", "ads_goal_presets", "ads_goal_suggestions", "ads_launch_plans", "listing_guard_snapshots", "ads_rules", "ads_settings", "ads_campaigns", "ads_auto_state",
    "ads_imports", "ads_campaign_ranges", "ads_campaign_daily", "ads_ad_groups", "ads_keywords", "ads_keyword_ranges", "ads_product_targets", "ads_placements", "ads_negative_keywords", "ads_product_ads"]) db.tables[t] = [];
  m.notify.mockResolvedValue({ state: "sent" });
});
afterEach(() => vi.restoreAllMocks());

describe("setting a goal: WS only, in the change log, undoable", () => {
  it("every product starts on Custom; a change is logged with its source; the same goal again is no change", async () => {
    db.tables.ads_products = [{ asin: A, title: "Widget" }];
    expect((await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }]))[A].resolved.goal).toBe("custom");
    expect(await setProductGoal(A, "profit", { source: "manual" })).toMatchObject({ from: "custom", to: "profit", changed: true });
    expect(db.tables.ads_products[0]).toMatchObject({ asin: A, goal: "profit", title: "Widget" });
    expect(await setProductGoal(A, "profit")).toMatchObject({ changed: false });
    await setProductGoal(A, "launch", { source: "mcp" });
    expect(db.tables.ads_change_log.map((r) => [r.rule, r.entity_type, r.field, r.old_value, r.new_value, r.source, r.api_status])).toEqual([
      ["goal", "product", "goal", "custom", "profit", "manual", "applied"],
      ["goal", "product", "goal", "profit", "launch", "mcp", "applied"],
    ]);
    await expect(setProductGoal("nope", "grow")).rejects.toThrow(/ASIN/);
    await expect(setProductGoal(A, "yolo" as never)).rejects.toThrow(/Goal/);
  });

  it("undo puts the old goal back, even with the kill switch off (nothing goes to Amazon)", async () => {
    db.tables.ads_settings = [{ key: "applyEnabled", value: 0 }];
    await setProductGoal(A, "grow");
    const row = db.tables.ads_change_log[0];
    const r = await undoChange(row.id as string);
    expect(r.status).toBe("applied");
    expect(db.tables.ads_products[0].goal).toBe("custom");
    expect(db.tables.ads_change_log[1]).toMatchObject({ rule: "goal", old_value: "grow", new_value: "custom", undo_of: row.id });
    expect(db.tables.ads_change_log[0].undone_by).toBe(db.tables.ads_change_log[1].id);
    expect((await undoChange(row.id as string)).status).toBe("blocked");
  });
});

describe("resolving goals", () => {
  it("Clear stock reads the stock block (only then), with no sales and stock on hand as plenty of cover", async () => {
    db.tables.ads_products = [{ asin: A, goal: "clear_stock" }, { asin: "B0BBBBBBBB", goal: "grow" }];
    m.stockForAsins.mockResolvedValue(new Map([[A, { fbaSellable: 300, total: 300, daysOfCover: 200 }]]));
    const g = await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }, { asin: "B0BBBBBBBB", breakEvenAcos: 0.3 }]);
    expect(m.stockForAsins).toHaveBeenCalledWith([A]);
    expect(g[A].resolved).toMatchObject({ preset: "clear_stock", targetAcos: 0.6 });
    expect(g.B0BBBBBBBB.resolved).toMatchObject({ preset: "grow", targetAcos: 0.3 });
    m.stockForAsins.mockResolvedValue(new Map([[A, { fbaSellable: 0, total: 0, daysOfCover: 0 }]]));
    expect((await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }]))[A].resolved).toMatchObject({ preset: "profit", pauseAll: true });
    m.stockForAsins.mockResolvedValue(new Map([[A, { fbaSellable: 50, total: 80, daysOfCover: null }]]));
    expect((await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }]))[A].resolved.preset).toBe("clear_stock");
    // Total cover, not FBA cover: 721 days in total (home stock) with 47 at FBA is still overstock.
    m.stockForAsins.mockResolvedValue(new Map([[A, { fbaSellable: 85, total: 985, daysOfCover: 721, fbaDaysOfCover: 47 }]]));
    expect((await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }]))[A].resolved).toMatchObject({ preset: "clear_stock", pauseAll: false });
    // …and 30 days in total with 300 at FBA is not.
    m.stockForAsins.mockResolvedValue(new Map([[A, { fbaSellable: 300, total: 300, daysOfCover: 30, fbaDaysOfCover: 300 }]]));
    expect((await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }]))[A].resolved.preset).toBe("profit");
    // All Custom: no stock read at all.
    m.stockForAsins.mockClear();
    db.tables.ads_products = [{ asin: A }];
    await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }]);
    expect(m.stockForAsins).not.toHaveBeenCalled();
  });

  it("Defend's brand: the one set on the goal, else the listing's", async () => {
    db.tables.ads_products = [{ asin: A, goal: "defend" }];
    db.tables.listing_guard_snapshots = [{ asin: A, brand: "Acme", checked_at: "2026-12-01T00:00:00Z" }];
    expect((await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }]))[A].brand).toBe("Acme");
    await setProductGoal(A, "defend", { brand: "Widgetco" });
    expect((await resolveGoals([{ asin: A, breakEvenAcos: 0.4 }]))[A].brand).toBe("Widgetco");
  });

  it("Defend: only for your own brand, from the product's flag or My brands; the reason comes back", async () => {
    db.tables.business_settings = [];
    db.tables.ads_products = [{ asin: A, title: "Widget" }];
    db.tables.listing_guard_snapshots = [{ asin: A, brand: "Acme", checked_at: "2026-12-01T00:00:00Z" }];
    // Not on My brands, no flag: refused, nothing changed or logged.
    await expect(setProductGoal(A, "defend")).rejects.toThrow(/Defend is only for your own brand.*"Acme".*My brands/);
    await expect(goalPreview(A, "defend")).rejects.toThrow(/only for your own brand/);
    expect(db.tables.ads_products[0].goal).toBeUndefined();
    expect(db.tables.ads_change_log).toEqual([]);
    // On My brands: allowed (default true when the listing's brand matches).
    db.tables.business_settings = [{ key: "myBrands", value: ["ACME"] }];
    expect((await ownBrands([A])).get(A)).toMatchObject({ own: true, auto: true, flag: null, listingBrand: "Acme" });
    expect(await setProductGoal(A, "defend")).toMatchObject({ to: "defend", changed: true });
    await setProductGoal(A, "profit");
    // The product's own flag wins over the list, both ways; null follows the list again.
    expect(await setOwnBrand(A, false)).toMatchObject({ own: false, auto: false });
    await expect(setProductGoal(A, "defend")).rejects.toThrow(/Marked as not your own brand/);
    db.tables.business_settings = [];
    expect(await setOwnBrand(A, true)).toMatchObject({ own: true, auto: false });
    expect(await setProductGoal(A, "defend")).toMatchObject({ changed: true });
    expect((await setOwnBrand(A, null)).own).toBe(false);
    // Undo back to Defend when it's no longer your brand: blocked.
    await setProductGoal(A, "grow");
    const last = db.tables.ads_change_log.at(-1)!;
    expect(await undoChange(last.id as string)).toMatchObject({ status: "blocked" });
    expect(db.tables.ads_products[0].goal).toBe("grow");
  });

  it("presets: saved over the defaults, used by the goals", async () => {
    expect((await goalPresets()).launch.targetMult).toBe(1.3);
    await saveGoalPresets({ launch: { targetMult: 1.5, targetCap: null } });
    expect((await goalPresets()).launch).toMatchObject({ targetMult: 1.5, targetCap: null, ceilingMult: 1.25 });
    db.tables.ads_products = [{ asin: A, goal: "launch" }];
    expect((await resolveGoals([{ asin: A, breakEvenAcos: 0.7 }]))[A].resolved.targetAcos).toBe(1.05);
  });

  it("dayparting under the goal: Launch none, Profit cuts only, Custom as the switch", async () => {
    db.tables.ads_products = [{ asin: A, goal: "launch" }, { asin: "B0BBBBBBBB", goal: "profit" }, { asin: "B0CCCCCCCC" }];
    const modes = await daypartModes([A, "B0BBBBBBBB", "B0CCCCCCCC"]);
    expect(daypartAllows(modes.get(A), -20)).toBe(false);
    expect(daypartAllows(modes.get("B0BBBBBBBB"), -20)).toBe(true);
    expect(daypartAllows(modes.get("B0BBBBBBBB"), 15)).toBe(false);
    expect(daypartAllows(modes.get("B0CCCCCCCC"), 15)).toBe(true);
  });
});

describe("launch plan → goal suggestions", () => {
  const NOW = (d: string) => new Date(`${d}T09:00:00Z`);
  it("a plan from before goals records its phase silently; a new plan proposes Launch, then Grow at steady state, once each, in-app and by email", async () => {
    db.tables.ads_products = [{ asin: A }, { asin: "B0OLDOLD01" }];
    db.tables.ads_launch_plans = [
      { asin: "B0OLDOLD01", start_date: "2026-10-01", plan: [], goal_phase: "baseline" },
      { asin: A, start_date: "2026-12-01", plan: [{ from: "2026-12-01" }, { from: "2026-12-15" }, { from: "2026-12-29" }, { from: "2027-01-19" }], goal_phase: null },
    ];
    expect(await advanceGoalPhases(NOW("2026-12-02"))).toEqual({ proposed: 1, recorded: 2 });
    expect(db.tables.ads_launch_plans.map((p) => p.goal_phase)).toEqual(["steady", "launch"]);
    expect(await goalSuggestions()).toEqual([expect.objectContaining({ asin: A, phase: "launch", from_goal: "custom", to_goal: "launch", status: "open" })]);
    expect(m.notify).toHaveBeenCalledTimes(1);
    expect(m.notify.mock.calls[0][0]).toBe("ads_goals");
    expect(m.notify.mock.calls[0][1].subject).toMatch(/Goal suggestion for B0AAAAAAAA: Launch/);
    // Nothing was switched.
    expect(db.tables.ads_products.find((p) => p.asin === A)?.goal).toBeUndefined();
    expect(db.tables.ads_change_log).toEqual([]);

    // The next ticks in the same phase: nothing new.
    expect(await advanceGoalPhases(NOW("2026-12-20"))).toEqual({ proposed: 0, recorded: 0 });
    // Accepted: the goal is set (manual) and the suggestion closed.
    const [s] = await goalSuggestions();
    await decideGoalSuggestion(s.id, "accept");
    expect(db.tables.ads_products.find((p) => p.asin === A)?.goal).toBe("launch");
    expect(db.tables.ads_change_log[0]).toMatchObject({ rule: "goal", new_value: "launch", source: "manual" });
    await expect(decideGoalSuggestion(s.id, "dismiss")).rejects.toThrow(/Already accepted/);

    // Steady state: Grow proposed, not switched.
    expect(await advanceGoalPhases(NOW("2027-01-19"))).toEqual({ proposed: 1, recorded: 1 });
    expect(await goalSuggestions()).toEqual([expect.objectContaining({ phase: "steady", from_goal: "launch", to_goal: "grow" })]);
    expect(db.tables.ads_products.find((p) => p.asin === A)?.goal).toBe("launch");
    expect(m.notify).toHaveBeenCalledTimes(2);
  });

  it("no suggestion when the product is already on the phase's goal; none before the plan starts", async () => {
    db.tables.ads_products = [{ asin: A, goal: "launch" }];
    db.tables.ads_launch_plans = [{ asin: A, start_date: "2026-12-10", plan: [], goal_phase: null }];
    expect(await advanceGoalPhases(NOW("2026-12-09"))).toEqual({ proposed: 0, recorded: 0 });
    expect(await advanceGoalPhases(NOW("2026-12-10"))).toEqual({ proposed: 0, recorded: 1 });
    expect(db.tables.ads_goal_suggestions).toEqual([]);
    expect(m.notify).not.toHaveBeenCalled();
  });
});

describe("the goal preview", () => {
  beforeEach(() => {
    // One product: break-even 40%, own target 45%; an exact keyword at 50% ACoS, another with no order.
    db.tables.ads_products = [{ asin: A, title: "Widget" }];
    db.tables.ads_imports = [{ id: "i1", report_type: "bulk", date_from: "2026-11-11", date_to: "2026-12-10", imported_at: "2026-12-10T08:00:00Z" }];
    db.tables.ads_campaigns = [{ id: "c1", campaign_id: "111", ad_type: "SP", asin: A, budget: 10, state: "enabled", archived: false }];
    db.tables.ads_ad_groups = [{ ad_group_id: "g1", campaign: "c1", default_bid: 0.5, state: "enabled" }];
    db.tables.ads_keywords = [
      { keyword_id: "k2", campaign: "c1", ad_group_id: "g1", keyword_text: "cheap widget", match_type: "Exact", bid: 1, state: "enabled", impressions: 1600, clicks: 40, cost: 20, orders: 2, sales: 40 },
    ];
    db.tables.ads_settings = [{ key: "applyEnabled", value: 1 }, { key: "applyBidFloor", value: 0.15 }, { key: "applyBidCeiling", value: 2.5 }];
    m.adsSettings.mockResolvedValue({ targetAcos: 30, smoothingK: 20 });
    m.loadAll.mockResolvedValue({ terms: [] });
    m.adsDashboard.mockResolvedValue({
      asins: [{ asin: A, title: "Widget", campaigns: 1, totals: { units: 2, orders: 2, clicks: 40, cost: 20, sales: 40 }, economics: { price: 20, priceSource: "manual", breakEvenAcos: 0.4 }, targetAcos: 0.45, from: "2026-11-11", to: "2026-12-10", harvestCampaignId: null, insights: null,
        goal: { goal: "custom", preset: null, targetAcos: null, note: null, ownTarget: 0.45 } }],
      campaigns: [{ id: "c1", campaign_id: "111", name: "Widget exact", asin: A, mainAsin: A, targeting: "Manual", state: "enabled", budget: 10, bidding_strategy: null, start_date: null, first_seen: null, totals: { impressions: 1600, clicks: 40, cost: 20, orders: 2, sales: 40 } }],
    });
  });

  it("old vs new target, the safety limits, which rules act and how, budget and dayparting, and the proposals now; nothing saved", async () => {
    const p = await goalPreview(A, "profit");
    expect(p).toMatchObject({ asin: A, breakEvenAcos: 0.4, sendsToAmazon: false });
    expect(p.from).toMatchObject({ goal: "custom", targetAcos: 0.45, budget: "both", dayparting: "switch", total: 0 });
    expect(p.from.rules.every((r) => r.on)).toBe(true); // Custom: your Rules settings (all on by default)
    expect(p.to).toMatchObject({ goal: "profit", targetAcos: 0.26, budget: "cut", dayparting: "cuts", ruleCeilingMult: 1, total: 1, counts: { bid_down: 1 } });
    // Safety limits: the same before and after, never raised by a goal.
    expect([p.from.bidFloor, p.from.bidCeiling, p.to.bidFloor, p.to.bidCeiling]).toEqual([p.safety.floor, p.safety.ceiling, p.safety.floor, p.safety.ceiling]);
    expect(p.to.rules.find((r) => r.rule === "bid_down")).toMatchObject({ on: true, how: "on, Propose: ACoS over target × 1.2" });
    expect(p.to.rules.find((r) => r.rule === "harvest")).toMatchObject({ on: true });
    expect(p.to.rules.find((r) => r.rule === "placement")).toMatchObject({ on: false, how: "off" });
    expect(p.to.lines).toContain("Target ACoS 26% (break-even 40%)");
    expect(p.to.proposals[0]).toMatchObject({ rule: "bid_down", label: "cheap widget (exact)", current: "£1.00" });
    // Nothing saved by a preview.
    expect(db.tables.ads_change_log).toEqual([]);
    expect(db.tables.ads_products[0].goal).toBeUndefined();

    const l = await goalPreview(A, "launch");
    expect(l.to).toMatchObject({ targetAcos: 0.52, ruleCeilingMult: 1.25, budget: "raise", dayparting: "off", total: 0 });
    await expect(goalPreview("B0NOTHERE1", "grow")).rejects.toThrow(/no ads data/);
  });
});
