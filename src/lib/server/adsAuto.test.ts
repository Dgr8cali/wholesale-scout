import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { forgetAccessTokens } from "../adsapi/client";
import { amazon, json } from "../../test/adsAmazonMock";
import { applySettings, saveApplySettings } from "./adsApply";
import { advanceAutoApply, autoRuns, coolingSet, runAuto, summaryText, ukWeekday, type AutoRun } from "./adsAuto";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { sendEmail } from "./email";

vi.mock("./notify", async () => {
  const e = await import("./email");
  return {
    notify: vi.fn(async (_kind: string, m: { subject: string; text: string; html: string }) => {
      if (false) return { state: "not configured" };
      const r = await e.sendEmail(m);
      return r.sent ? { state: "sent" } : { state: "failed", reason: r.reason };
    }),
    notifySystem: vi.fn(async () => ({ state: "off" })),
  };
});
vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: false, reason: "not set up" })), emailConfigured: () => false, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
const ASIN = "B0TEST0001", ASIN2 = "B0TEST0002";
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];
const DAY = 86_400_000;
const noSleep = vi.fn(async () => {});
let db: FakeDb;

const proposal = (id: string, changes: unknown[], extra: Record<string, unknown> = {}) => ({ id, rule: "bid_up", entity_key: id, asin: ASIN, status: "open", changes, entity: {}, reason: "r", confidence: "high", created_at: new Date().toISOString(), ...extra });

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  vi.mocked(sendEmail).mockClear();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|REFRESH-SECRET-TOKEN"), profile_id: "4001794308679428", profile_name: "UK", profile_country: "UK", needs_reconnect: false, reconnect_reason: null }];
  // Every switch on (each test turns off what it's about).
  db.tables.ads_settings = [{ key: "applyEnabled", value: 1 }, { key: "autoApplyEnabled", value: 1 }];
  db.tables.ads_auto_state = [{ id: 1, rules_refreshed_on: null, last_run_on: null, off_reason: null, off_at: null, lease_until: null }];
  db.tables.ads_auto_runs = [];
  db.tables.ads_rules = [
    { rule: "bid_up", enabled: true, mode: "auto", thresholds: {} },
    { rule: "harvest", enabled: true, mode: "auto", thresholds: {} },
    { rule: "budget", enabled: true, mode: "propose", thresholds: {} },
  ];
  db.tables.ads_products = [
    { asin: ASIN, title: "Pill organiser", apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: null, auto_apply: true, auto_apply_days: ALL_DAYS },
    { asin: ASIN2, title: "Other", apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: null, auto_apply: false, auto_apply_days: [6] },
  ];
  db.tables.ads_campaigns = [
    { id: "u1", campaign_id: "C1", name: "Exact", budget: 10, state: "enabled", asin: ASIN, archived: false },
    { id: "u2", campaign_id: "C2", name: "Auto", budget: 5, state: "enabled", asin: ASIN, archived: false },
  ];
  db.tables.ads_keywords = [
    { keyword_id: "K1", campaign: "u1", ad_group_id: "G1", keyword_text: "pill box", match_type: "Exact", bid: 0.5, state: "enabled" },
    { keyword_id: "K2", campaign: "u1", ad_group_id: "G1", keyword_text: "pill organiser", match_type: "Exact", bid: 0.3, state: "paused" },
  ];
  for (const t of ["ads_ad_groups", "ads_product_targets", "ads_placements", "ads_negative_keywords", "ads_change_log", "ads_api_reports"]) db.tables[t] = [];
  db.tables.ads_proposals = [
    proposal("p-bid", [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }]),
    proposal("p-budget", [{ kind: "campaign_budget", campaignId: "C1", dailyBudget: 12 }], { rule: "budget" }),
  ];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

const log = () => db.tables.ads_change_log;
const prop = (id: string) => db.tables.ads_proposals.find((p) => p.id === id)!;
const setting = (key: string, value: number) => { db.tables.ads_settings = db.tables.ads_settings.filter((r) => r.key !== key).concat([{ key, value }]); };
const product = (asin: string) => db.tables.ads_products.find((p) => p.asin === asin)!;
const proposalOf = (run: AutoRun, id: string) => run.products.flatMap((p) => p.proposals).find((x) => x.proposalId === id);

describe("the switches (everything off by default)", () => {
  it("defaults: master off, product off, Saturday only", async () => {
    db.tables.ads_settings = [];
    const s = await applySettings();
    expect(s.autoEnabled).toBe(false);
    expect(s.enabled).toBe(false);
    expect(s.emailConfigured).toBe(false);
  });

  it("master Auto-apply off: no scheduled run at all, nothing read or sent", async () => {
    setting("autoApplyEnabled", 0);
    const a = amazon();
    expect(await runAuto(new Date(), { f: a.f, sleep: noSleep })).toBeNull();
    const refresh = vi.fn(async () => {});
    expect(await advanceAutoApply(new Date("2026-12-12T07:30:00Z"), { f: a.f, sleep: noSleep, refresh })).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(a.calls).toEqual([]);
    expect(log()).toEqual([]);
    expect(db.tables.ads_auto_runs).toEqual([]);
  });

  it("kill switch off with Auto-apply on: the run is recorded as skipped and nothing is sent", async () => {
    setting("applyEnabled", 0);
    const a = amazon();
    const run = await runAuto(new Date(), { f: a.f, sleep: noSleep });
    expect(run).toMatchObject({ status: "skipped", reason: expect.stringMatching(/kill switch is off/) });
    expect(a.calls).toEqual([]);
    expect(log()).toEqual([]);
  });

  it("product switch off: that product is never touched", async () => {
    product(ASIN).auto_apply = false;
    const a = amazon();
    expect(await runAuto(new Date(), { f: a.f, sleep: noSleep })).toBeNull();
    expect(a.calls).toEqual([]);
    expect(prop("p-bid").status).toBe("open");
  });

  it("only products with their switch on are in the run", async () => {
    db.tables.ads_proposals.push(proposal("p-other", [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }], { asin: ASIN2 }));
    const a = amazon();
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(run.products.map((p) => p.asin)).toEqual([ASIN]);
    expect(prop("p-other").status).toBe("open");
  });

  it("rules in Propose are ignored (their proposals wait for review); Auto rules are applied with source 'auto'", async () => {
    product(ASIN).apply_budget_cap = 50;
    const a = amazon();
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(run.status).toBe("done");
    expect(proposalOf(run, "p-budget")).toBeUndefined();
    expect(prop("p-budget").status).toBe("open");
    expect(a.writes().map((c) => c.path)).toEqual(["/sp/keywords"]);
    expect(log()).toEqual([expect.objectContaining({ proposal_id: "p-bid", source: "auto", api_status: "applied", run_id: run.change_run_id })]);
    expect(prop("p-bid").status).toBe("applied");
    expect(db.tables.ads_keywords.find((k) => k.keyword_id === "K1")!.bid).toBe(0.55); // the record follows Amazon
  });

  it("a goal's own proposals (Clear stock's pause-all, Defend's campaign) are never applied automatically", async () => {
    db.tables.ads_rules = [{ rule: "stock_guard", enabled: true, mode: "auto", thresholds: {} }, { rule: "bid_up", enabled: true, mode: "auto", thresholds: {} }];
    db.tables.ads_proposals.push(proposal("p-goal", [{ kind: "campaign_state", campaignId: "C2", state: "paused" }], { rule: "stock_guard", grp: "Goal: Clear stock" }));
    const a = amazon();
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-goal")).toBeUndefined();
    expect(prop("p-goal").status).toBe("open");
    expect(log().map((r) => r.proposal_id)).toEqual(["p-bid"]);
  });

  it("Reverse ASIN's keyword proposals are never applied automatically, even with Harvest on Auto (Step 7.7)", async () => {
    db.tables.ads_rules = [{ rule: "harvest", enabled: true, mode: "auto", thresholds: {} }, { rule: "bid_up", enabled: true, mode: "auto", thresholds: {} }];
    db.tables.ads_proposals.push(proposal("p-rev", [{ kind: "create_keyword", campaignId: "C1", adGroupId: "AG1", text: "pill case", matchType: "Exact", bid: 0.5 }], { rule: "harvest", grp: "Reverse ASIN" }));
    const a = amazon();
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-rev")).toBeUndefined();
    expect(prop("p-rev").status).toBe("open");
    expect(log().map((r) => r.proposal_id)).toEqual(["p-bid"]);
  });

  it("Market share's bid proposals (Under-exposed winner) are never applied automatically, even with Bid up on Auto (Step 7.9)", async () => {
    db.tables.ads_rules = [{ rule: "harvest", enabled: true, mode: "auto", thresholds: {} }, { rule: "bid_up", enabled: true, mode: "auto", thresholds: {} }];
    db.tables.ads_proposals.push(proposal("p-ms", [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "AG1", keywordId: "K9", bid: 0.6 }], { rule: "bid_up", grp: "Market share" }));
    const a = amazon();
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-ms")).toBeUndefined();
    expect(prop("p-ms").status).toBe("open");
    expect(log().map((r) => r.proposal_id)).toEqual(["p-bid"]);
  });

  it("no rule set to Auto: skipped, nothing sent", async () => {
    for (const r of db.tables.ads_rules) r.mode = "propose";
    const a = amazon();
    const run = await runAuto(new Date(), { f: a.f, sleep: noSleep });
    expect(run).toMatchObject({ status: "skipped", reason: expect.stringMatching(/No rule is set to Auto/) });
    expect(a.calls).toEqual([]);
  });

  it("switching Auto-apply on clears why it switched itself off", async () => {
    db.tables.ads_auto_state[0].off_reason = "3 API errors";
    setting("autoApplyEnabled", 0);
    const s = await saveApplySettings({ autoEnabled: true });
    expect(s).toMatchObject({ autoEnabled: true, autoOffReason: null });
  });
});

describe("the schedule (UK time, summer time included)", () => {
  it("weekday is the UK's, across the clock change", () => {
    expect(ukWeekday(new Date("2026-06-26T23:30:00Z"))).toBe(6); // 00:30 BST Saturday
    expect(ukWeekday(new Date("2026-12-11T23:30:00Z"))).toBe(5); // 23:30 GMT Friday
    expect(ukWeekday(new Date("2026-12-12T07:00:00Z"))).toBe(6);
  });

  it("summer: the rules at 06:45 BST, the run at 07:00 BST (05:45 / 06:00 UTC), once a day", async () => {
    product(ASIN).auto_apply_days = [6];
    const a = amazon(), refresh = vi.fn(async () => {});
    const deps = { f: a.f, sleep: noSleep, refresh };
    expect(await advanceAutoApply(new Date("2026-06-27T05:40:00Z"), deps)).toBeNull(); // 06:40
    expect(await advanceAutoApply(new Date("2026-06-27T05:46:00Z"), deps)).toEqual({ step: "rules refreshed" });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(a.writes()).toEqual([]);
    expect(await advanceAutoApply(new Date("2026-06-27T06:00:00Z"), deps)).toEqual({ step: "done" });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(a.writes()).toHaveLength(1);
    expect(await advanceAutoApply(new Date("2026-06-27T06:30:00Z"), deps)).toBeNull(); // once a day
    expect(a.writes()).toHaveLength(1);
  });

  it("winter: 06:10 UTC is 06:10 GMT, too early; 07:00 GMT refreshes and runs", async () => {
    product(ASIN).auto_apply_days = [6];
    const a = amazon(), refresh = vi.fn(async () => {});
    expect(await advanceAutoApply(new Date("2026-12-12T06:10:00Z"), { f: a.f, sleep: noSleep, refresh })).toBeNull();
    expect(await advanceAutoApply(new Date("2026-12-12T07:00:00Z"), { f: a.f, sleep: noSleep, refresh })).toEqual({ step: "done" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("default Saturday only: nothing on a Friday", async () => {
    product(ASIN).auto_apply_days = [6];
    const a = amazon(), refresh = vi.fn(async () => {});
    expect(await advanceAutoApply(new Date("2026-12-11T07:30:00Z"), { f: a.f, sleep: noSleep, refresh })).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(a.calls).toEqual([]);
  });

  it("chosen days: Monday and Wednesday", async () => {
    product(ASIN).auto_apply_days = [1, 3];
    const a = amazon(), refresh = vi.fn(async () => {});
    expect(await advanceAutoApply(new Date("2026-12-12T07:30:00Z"), { f: a.f, sleep: noSleep, refresh })).toBeNull(); // Saturday
    expect(await advanceAutoApply(new Date("2026-12-14T07:30:00Z"), { f: a.f, sleep: noSleep, refresh })).toEqual({ step: "done" }); // Monday
  });

  it("waits for the daily pull to finish (until 08:00)", async () => {
    db.tables.ads_api_reports = [{ id: "r1", trigger: "daily", status: "pending", requested_at: "2026-12-12T06:30:00Z" }];
    const a = amazon(), refresh = vi.fn(async () => {});
    expect(await advanceAutoApply(new Date("2026-12-12T07:05:00Z"), { f: a.f, sleep: noSleep, refresh })).toEqual({ step: "waiting for the daily pull" });
    expect(refresh).not.toHaveBeenCalled();
    db.tables.ads_api_reports[0].status = "imported";
    expect(await advanceAutoApply(new Date("2026-12-12T07:10:00Z"), { f: a.f, sleep: noSleep, refresh })).toEqual({ step: "done" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("the same safety limits as Apply now", () => {
  it("25% move limit and the ceiling", async () => {
    prop("p-bid").changes = [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.9 }];
    const a = amazon();
    await runAuto(new Date(), { f: a.f, sleep: noSleep });
    expect(a.writes()[0].body).toEqual({ keywords: [{ keywordId: "K1", bid: 0.62 }] });
  });

  it("budget changes: skipped when the cap is blank, and never above the cap", async () => {
    for (const r of db.tables.ads_rules) if (r.rule === "budget") r.mode = "auto";
    const a = amazon();
    let run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-budget")).toMatchObject({ status: "blocked", message: expect.stringMatching(/budget cap/) });
    expect(run.products[0].cap).toBe(1);
    product(ASIN).apply_budget_cap = 16; // 10 + 5 now; 12 + 5 = 17 > 16
    run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-budget")).toMatchObject({ status: "blocked", message: expect.stringMatching(/over its £16.00 cap/) });
    expect(a.writes().filter((c) => c.path === "/sp/campaigns")).toEqual([]);
  });

  it("25 changes per product per run: the rest wait", async () => {
    setting("applyMaxChanges", 1);
    db.tables.ads_proposals.push(proposal("p-enable", [{ kind: "keyword_state", campaignId: "C1", adGroupId: "G1", keywordId: "K2", state: "enabled" }]));
    const a = amazon();
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-enable")).toMatchObject({ status: "waiting" });
    expect(run.products[0]).toMatchObject({ applied: 1, limit: 1 });
  });
});

describe("the clash guard", () => {
  it("a live value that differs from WS's record is skipped as changed elsewhere, never overwritten", async () => {
    const a = amazon();
    a.account.keywords.get("K1")!.bid = 0.6; // e.g. AdPilotPro moved it
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-bid")).toMatchObject({ status: "changed_elsewhere", message: expect.stringMatching(/Changed elsewhere.*£0.60 at Amazon.*£0.50 as WS last recorded/) });
    expect(run.products[0].changed_elsewhere).toBe(1);
    expect(a.writes()).toEqual([]);
    expect(prop("p-bid").status).toBe("open");
  });

  it("7-day cool-off: something WS changed 3 days ago is left alone; 8 days ago it may move", async () => {
    db.tables.ads_change_log = [{ id: "L1", applied_at: new Date(Date.now() - 3 * DAY).toISOString(), entity_type: "keywords", entity_id: "K1", field: "bid", api_status: "applied", source: "approved" }];
    const a = amazon();
    let run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-bid")).toMatchObject({ status: "cooling", message: expect.stringMatching(/Cooling off.*7 days/) });
    expect(a.writes()).toEqual([]);
    db.tables.ads_change_log[0].applied_at = new Date(Date.now() - 8 * DAY).toISOString();
    run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(proposalOf(run, "p-bid")).toMatchObject({ status: "applied" });
  });

  it("the cool-off set holds keywords, targets and campaigns WS applied (not failed rows, not dayparting's temporary moves)", async () => {
    const now = new Date();
    db.tables.ads_change_log = [
      { id: "a", applied_at: now.toISOString(), entity_type: "campaigns", entity_id: "C1", api_status: "applied" },
      { id: "b", applied_at: now.toISOString(), entity_type: "targets", entity_id: "T1", api_status: "applied" },
      { id: "c", applied_at: now.toISOString(), entity_type: "keywords", entity_id: "K9", api_status: "error" },
      { id: "d", applied_at: now.toISOString(), entity_type: "negativeKeywords", entity_id: "N1", api_status: "applied" },
      { id: "e", applied_at: now.toISOString(), entity_type: "keywords", entity_id: "K7", api_status: "applied", source: "dayparting" },
    ];
    expect([...(await coolingSet(now))].sort()).toEqual(["campaigns:C1", "targets:T1"]);
  });
});

describe("stopping by itself", () => {
  it("3+ API errors: the run stops, Auto-apply switches off, and the reason shows", async () => {
    db.tables.ads_products.push({ asin: "B0TEST0003", title: "Third", auto_apply: true, auto_apply_days: ALL_DAYS });
    db.tables.ads_proposals = [
      proposal("p1", [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }]),
      proposal("p2", [{ kind: "keyword_state", campaignId: "C1", adGroupId: "G1", keywordId: "K2", state: "enabled" }]),
      proposal("p3", [{ kind: "create_keyword", campaignId: "C1", adGroupId: "G1", text: "pill case", matchType: "Exact", bid: 0.45 }], { rule: "harvest" }),
      proposal("p4", [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }], { asin: "B0TEST0003" }),
    ];
    const a = amazon({ write: (c) => { const key = Object.keys(c.body ?? {})[0]; const items = (c.body?.[key] as unknown[]) ?? []; return json({ [key]: { success: [], error: items.map((_x, index) => ({ index, errors: [{ errorType: "INVALID", message: "boom" }] })) } }, 207); } });
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(run.status).toBe("stopped");
    expect(run.reason).toMatch(/3 API errors.*switched off/);
    expect(run.products.find((p) => p.asin === ASIN)!.errors).toBe(3);
    expect(run.products.find((p) => p.asin === "B0TEST0003")).toMatchObject({ notRun: true, proposals: [expect.objectContaining({ proposalId: "p4", status: "not run" })] });
    const s = await applySettings();
    expect(s.autoEnabled).toBe(false);
    expect(s.enabled).toBe(true); // the kill switch is left as it was
    expect(s.autoOffReason).toMatch(/3 API errors/);
    expect(await runAuto(new Date(), { f: a.f, sleep: noSleep })).toBeNull(); // off now
  });

  it("a rejected token: stops, switches Auto-apply off, says to reconnect", async () => {
    const a = amazon({ token: () => json({ error: "invalid_grant", error_description: "The refresh token is invalid" }, 400) });
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(run).toMatchObject({ status: "stopped", reason: expect.stringMatching(/reconnect Amazon Ads/) });
    expect((await applySettings()).autoEnabled).toBe(false);
    expect(a.writes()).toEqual([]);
  });
});

describe("the run summary", () => {
  it("is saved with each product's counts and proposals, linked to its change-log rows, and emailed", async () => {
    db.tables.ads_proposals.push(proposal("p-enable", [{ kind: "keyword_state", campaignId: "C1", adGroupId: "G1", keywordId: "K2", state: "enabled" }]));
    const a = amazon();
    a.account.keywords.get("K2")!.state = "ARCHIVED";
    const run = (await runAuto(new Date(), { f: a.f, sleep: noSleep }))!;
    expect(db.tables.ads_auto_runs).toHaveLength(1);
    expect(run.products).toEqual([expect.objectContaining({ asin: ASIN, title: "Pill organiser", applied: 1, changed_elsewhere: 1, errors: 0 })]);
    expect(log().every((r) => r.run_id === run.change_run_id)).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const mail = vi.mocked(sendEmail).mock.calls[0][0];
    expect(mail.subject).toBe("Ads auto-apply: 1 applied, 1 changed elsewhere");
    expect(mail.text).toContain(`${ASIN} (Pill organiser): 1 applied, 1 changed elsewhere`);
    expect(mail.text).toMatch(/Changed elsewhere/);
    expect(mail.text).toContain(`https://ws.example/ads/proposals?tab=log&run=${run.change_run_id}`);
    expect(run.emailed).toBe(false); // email isn't set up here
    const list = await autoRuns();
    expect(list).toMatchObject({ emailConfigured: false, autoEnabled: true, runs: [expect.objectContaining({ id: run.id, status: "done" })] });
  });

  it("a stopped run's summary leads with why", () => {
    const t = summaryText({ status: "stopped", reason: "3 API errors", change_run_id: null, products: [{ asin: ASIN, title: null, applied: 0, stale: 0, changed_elsewhere: 0, cooling: 0, limit: 0, cap: 0, other: 0, errors: 3, proposals: [] }] });
    expect(t.subject).toBe("Ads auto-apply: stopped");
    expect(t.text).toMatch(/^Stopped: 3 API errors/);
    expect(t.text).toContain(`${ASIN}: 3 errors`);
  });
});
