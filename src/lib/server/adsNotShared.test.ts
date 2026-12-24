import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { forgetAccessTokens } from "../adsapi/client";
import { spWrite } from "../adsapi/sp";
import { amazon, json, UK_PROFILE } from "../../test/adsAmazonMock";
import { advanceAdsPulls, pullStatus, requestPull } from "./adsApiPulls";
import { applyProposals, undoChange } from "./adsApply";
import { advanceAutoApply, runAuto } from "./adsAuto";
import { adsRefusal, adsSession, connectionStatus, noteProfiles, NOT_SHARED_MSG, saveProfile, saveRefreshToken } from "./adsConnection";
import { applyEdits } from "./adsEdit";
import { advanceDayparting, revertAllDayparting } from "./daypart";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { advanceImpressionShare } from "./marketShare";
import { notify, notifySystem } from "./notify";

/**
 * An ad account not shared with WS (Amazon's "Only selected accounts"): GET /v2/profiles answers without it and
 * calls for it get a 401. Everything here is mocked; nothing reaches Amazon.
 */
vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn(async () => ({ state: "sent" })) }));
vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: false })), emailConfigured: () => false, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
const PROFILE = UK_PROFILE.profileId, ASIN = "B0TEST0001";
const EARLY = new Date("2026-12-10T05:00:00Z"); // before the 06:30 daily pull
const MORNING = new Date("2026-12-10T07:10:00Z");
const min = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
const sleep = async () => {};
const unauthorised = () => json({ code: "UNAUTHORIZED", message: "Not authorized" }, 401);
const others = () => json([{ ...UK_PROFILE, profileId: "999" }]);
let db: FakeDb;

const conn = () => db.tables.ads_connection[0];
const profileChecks = (a: ReturnType<typeof amazon>) => a.calls.filter((c) => c.path === "/v2/profiles").length;
const writes = (a: ReturnType<typeof amazon>) => a.calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/list"));
const mails = (key: RegExp) => vi.mocked(notifySystem).mock.calls.filter((c) => key.test(c[0]));
const pull = (a: ReturnType<typeof amazon>, now = EARLY) => requestPull("manual", { f: a.f, now, kinds: ["campaigns"] });
const setNotShared = (at = min(EARLY, -1)) => Object.assign(conn(), { not_shared_at: at.toISOString(), not_shared_checked_at: at.toISOString() });

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  vi.mocked(notify).mockClear(); vi.mocked(notifySystem).mockClear();
  db = new FakeDb();
  __setDbForTests(db);
  const t = db.tables;
  t.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|REFRESH-SECRET-TOKEN"), profile_id: PROFILE, profile_name: "UK", profile_country: "UK", connected_at: "2026-11-24T00:00:00Z", needs_reconnect: false, reconnect_reason: null, last_error: null, next_daily_attempt_at: null, structure_read_at: EARLY.toISOString(), ads_account_id: "acc-old", not_shared_at: null, not_shared_checked_at: null }];
  t.ads_settings = [{ key: "applyEnabled", value: 1 }, { key: "autoApplyEnabled", value: 1 }, { key: "daypartApply", value: 1 }];
  t.ads_rules = [{ rule: "bid_up", enabled: true, mode: "auto", thresholds: {} }];
  t.ads_auto_state = [{ id: 1, rules_refreshed_on: "2026-12-10", last_run_on: null, off_reason: null, off_at: null, lease_until: null }];
  t.ads_products = [{ asin: ASIN, title: "Pill organiser", phase: "launch", daypart: true, apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: null, auto_apply: true, auto_apply_days: [1, 2, 3, 4, 5, 6, 7] }];
  t.ads_campaigns = [{ id: "u1", campaign_id: "C1", name: "Exact", budget: 10, state: "enabled", asin: ASIN, archived: false, ad_type: "SP" }];
  t.ads_keywords = [{ keyword_id: "K1", campaign: "u1", ad_group_id: "G1", keyword_text: "pill box", match_type: "Exact", bid: 0.5, state: "enabled" }];
  t.ads_proposals = [{ id: "p-bid", rule: "bid_up", entity_key: "p-bid", asin: ASIN, status: "open", changes: [{ kind: "keyword_bid", campaignId: "C1", adGroupId: "G1", keywordId: "K1", bid: 0.55 }], entity: {}, reason: "r", confidence: "high", created_at: "2026-12-09T00:00:00Z" }];
  t.ads_daypart_schedules = [{ campaign_id: "C1", asin: ASIN, campaign_name: "Exact", hours: [1, 2, 3].map((hour) => ({ hour, pct: -30, reason: "poor" })), stats: [], enough_data: true, saving30: 5, computed_at: "2026-12-10T00:00:00Z" }];
  t.ads_daypart_campaigns = [{ campaign_id: "C1", first_seen_at: "2026-11-20T00:00:00Z", foreign_change_at: null, foreign_note: null }];
  t.ads_daypart_state = [{ id: 1, last_apply_hour: null, last_observe_on: "2026-12-10", last_refresh_on: "2026-12-10", last_summary_on: "2026-12-10", lease_until: null }];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

describe("a 401 from an account-level call: the profiles are checked once", () => {
  it("the login itself is rejected: needs reconnecting, as before", async () => {
    const a = amazon({ write: unauthorised, profiles: unauthorised });
    const r = await pull(a);
    expect(profileChecks(a)).toBe(1);
    expect(conn()).toMatchObject({ needs_reconnect: true, not_shared_at: null });
    expect(r.error).toMatch(/reconnect Amazon Ads/);
    expect(mails(/^ads-token$/)).toHaveLength(1);
    expect(mails(/^ads-not-shared/)).toHaveLength(0);
  });

  it("a refresh token Amazon rejects needs no profile check: needs reconnecting", async () => {
    const a = amazon({ token: () => json({ error: "invalid_grant" }, 400) });
    await expect(pull(a)).rejects.toThrow(/invalid_grant/);
    expect(profileChecks(a)).toBe(0);
    expect(conn().needs_reconnect).toBe(true);
  });

  it("the login works, our profile is missing: login kept, account not shared, nothing deleted or switched", async () => {
    const token = conn().refresh_token_enc;
    const a = amazon({ write: unauthorised, profiles: others });
    const r = await pull(a);
    expect(r.error).toBe("This ad account isn't shared with Wholesale Scout. Reconnect Amazon Ads and include it.");
    expect(profileChecks(a)).toBe(1);
    expect(conn()).toMatchObject({ needs_reconnect: false, profile_id: PROFILE, profile_name: "UK", refresh_token_enc: token, not_shared_at: expect.any(String) });
    expect(await connectionStatus()).toMatchObject({ connected: true, notShared: true, needsReconnect: false });
    expect(db.tables.ads_keywords).toHaveLength(1);
    expect(db.tables.ads_campaigns).toHaveLength(1);
  });

  it("an empty profile list counts as missing", async () => {
    await pull(amazon({ write: unauthorised, profiles: () => json([]) }));
    expect(conn().not_shared_at).toEqual(expect.any(String));
  });

  it("the login works and the profile is there: the 401 is its own error, no state changes", async () => {
    const before = { ...conn() };
    const a = amazon({ write: unauthorised });
    const r = await pull(a);
    expect(profileChecks(a)).toBe(1);
    expect(r.error).toMatch(/401/);
    expect(r.error).not.toMatch(/reconnect|isn't shared/i);
    expect(conn()).toEqual(before);
    expect(notifySystem).not.toHaveBeenCalled();
  });

  it.each([
    ["a timeout", () => Promise.reject(new DOMException("The operation timed out", "TimeoutError"))],
    ["a 429", () => json({ message: "slow down" }, 429)],
    ["a 503", () => json({ message: "oops" }, 503)],
    ["an answer that isn't a list", () => json({ message: "hello" })],
  ] as [string, () => Response | Promise<Response>][])("the check itself fails (%s): temporary, no state changes, tried again on the next run", async (_n, profiles) => {
    const before = { ...conn() };
    const a = amazon({ write: unauthorised, profiles });
    const r = await pull(a);
    expect(profileChecks(a)).toBe(1); // no retry
    expect(r.error).toMatch(/next/i);
    expect(conn()).toEqual(before);
    expect(notifySystem).not.toHaveBeenCalled();
  });

  it("the token endpoint failing during the check is temporary too", async () => {
    let n = 0;
    const before = { ...conn() };
    await pull(amazon({ write: unauthorised, token: () => (n++ === 0 ? json({ access_token: "A", expires_in: 3600 }) : json({ error: "server_error" }, 503)) }));
    expect(conn()).toEqual(before);
  });

  it("several 401s in one run share one check", async () => {
    const a = amazon({ profiles: others });
    const { AdsApiError } = await import("../adsapi/client");
    const e = () => new AdsApiError("Amazon 401: Not authorized", 401);
    const rs = await Promise.all([adsRefusal(e(), a.f), adsRefusal(e(), a.f)]);
    rs.push(await adsRefusal(e(), a.f));
    expect(rs.map((r) => r.kind)).toEqual(["not_shared", "not_shared", "not_shared"]);
    expect(profileChecks(a)).toBe(1);
    expect(mails(/^ads-not-shared/)).toHaveLength(1);
  });

  it("anything but a refusal isn't checked", async () => {
    const a = amazon();
    expect(await adsRefusal(new Error("boom"), a.f)).toMatchObject({ kind: null, message: "boom" });
    expect(a.calls).toEqual([]);
  });

  it("a report being checked: the 401 as its own error fails that report, not the connection", async () => {
    db.tables.ads_api_reports = [{ id: "r1", profile_id: PROFILE, report_type: "campaigns", date_from: "2026-12-03", date_to: "2026-12-09", trigger: "manual", amazon_report_id: "amz-1", status: "pending", attempts: 0, requested_at: EARLY.toISOString(), next_check_at: EARLY.toISOString(), claimed_at: null }];
    await advanceAdsPulls({ f: amazon({ write: unauthorised }).f, now: EARLY });
    expect(db.tables.ads_api_reports[0]).toMatchObject({ status: "failed", failure_reason: expect.stringMatching(/401/) });
    expect(conn()).toMatchObject({ needs_reconnect: false, not_shared_at: null });
  });
});

describe("while the account isn't shared", () => {
  it("one email when it starts, none on later pulls; a new start emails again", async () => {
    const a = amazon({ write: unauthorised, profiles: others });
    conn().structure_read_at = null; // the structure read comes first and hits the 401 too
    for (let m = 0; m < 60; m += 5) await advanceAdsPulls({ f: a.f, now: min(MORNING, m) });
    expect(notifySystem).toHaveBeenCalledTimes(1);
    const [key, title, detail] = vi.mocked(notifySystem).mock.calls[0];
    expect(key).toMatch(/^ads-not-shared/);
    expect(title).toMatch(/not shared/i);
    expect(detail).toContain(NOT_SHARED_MSG);
    await noteProfiles([PROFILE]);
    expect(conn().not_shared_at).toBeNull();
    await new Promise((r) => setTimeout(r, 5)); // a later start has a later time
    await noteProfiles(["999"]);
    const keys = mails(/^ads-not-shared/).map((c) => c[0]);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2); // not swallowed by the once-a-day dedupe
  });

  it("pulls stop: a pull is refused and pending reports aren't touched", async () => {
    setNotShared();
    db.tables.ads_api_reports = [{ id: "r1", profile_id: PROFILE, report_type: "campaigns", trigger: "daily", amazon_report_id: "amz-1", status: "pending", attempts: 0, requested_at: EARLY.toISOString(), next_check_at: EARLY.toISOString() }];
    const before = { ...db.tables.ads_api_reports[0] };
    const a = amazon({ profiles: others });
    await expect(pull(a)).rejects.toThrow(NOT_SHARED_MSG);
    expect(await advanceAdsPulls({ f: a.f, now: EARLY })).toMatchObject({ state: "account not shared" });
    expect(a.calls).toEqual([]);
    expect(db.tables.ads_api_reports[0]).toEqual(before);
    expect(await pullStatus({ now: EARLY })).toMatchObject({ nextRun: null, connection: { notShared: true, needsReconnect: false } });
  });

  it("Apply, undo and direct edits send nothing", async () => {
    setNotShared();
    const a = amazon();
    expect((await applyProposals(["p-bid"], { f: a.f, sleep })).results[0]).toMatchObject({ status: "error", message: NOT_SHARED_MSG });
    db.tables.ads_change_log = [{ id: "l1", proposal_id: "p", product_asin: ASIN, rule: "bid_up", entity_type: "keywords", entity_id: "K1", field: "bid", old_value: "0.4", new_value: "0.5", api_status: "applied", source: "approved" }];
    expect(await undoChange("l1", { f: a.f, sleep })).toMatchObject({ status: "error", message: NOT_SHARED_MSG });
    const e = await applyEdits([{ entity: "keywords", id: "K1", field: "bid", value: 0.55 } as never], {}, { f: a.f, sleep });
    expect(e).toMatchObject({ sent: false, message: NOT_SHARED_MSG });
    expect(a.calls).toEqual([]);
    expect(db.tables.ads_proposals[0].status).toBe("open");
  });

  it("auto-apply: the scheduled run waits (no run, no email, stays on), and a run by hand sends nothing", async () => {
    setNotShared();
    const a = amazon();
    await advanceAutoApply(MORNING, { f: a.f, sleep, refresh: async () => {} });
    expect(db.tables.ads_auto_state[0].last_run_on).toBeNull(); // still due today once it's back
    expect(db.tables.ads_auto_runs ?? []).toEqual([]);
    await runAuto(MORNING, { f: a.f, sleep });
    expect(a.calls).toEqual([]);
    expect(db.tables.ads_settings.find((s) => s.key === "autoApplyEnabled")!.value).toBe(1);
  });

  it("auto-apply that finds out mid-run stops, without switching itself off", async () => {
    const a = amazon({ list: unauthorised, profiles: others });
    const run = await runAuto(MORNING, { f: a.f, sleep });
    expect(run).toMatchObject({ status: "stopped", reason: expect.stringContaining(NOT_SHARED_MSG) });
    expect(writes(a)).toEqual([]);
    expect(db.tables.ads_settings.find((s) => s.key === "autoApplyEnabled")!.value).toBe(1);
  });

  it("dayparting moves nothing and puts nothing back; no repeated emails; the moved bid is remembered", async () => {
    setNotShared();
    const row = { entity_type: "keywords", entity_id: "K1", campaign_id: "C1", asin: ASIN, base_bid: 0.5, applied_bid: 0.35, pct: -30, window_start: "2026-12-10T00:00:00Z", window_end: "2026-12-10T01:00:00Z", applied_at: "2026-12-10T00:00:00Z", restore_attempts: 0, last_error: null, alerted_at: null };
    db.tables.ads_daypart_active = [{ ...row }];
    const a = amazon();
    const r = await advanceDayparting({ now: new Date("2026-12-10T01:05:00Z"), f: a.f, sleep });
    await advanceDayparting({ now: new Date("2026-12-10T02:05:00Z"), f: a.f, sleep });
    await revertAllDayparting({ now: new Date("2026-12-10T02:06:00Z"), f: a.f, sleep });
    expect(r).toMatchObject({ apply: { moved: 0 } });
    expect(a.calls).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    expect(db.tables.ads_daypart_active[0]).toMatchObject({ entity_id: "K1", base_bid: 0.5, applied_bid: 0.35, last_error: NOT_SHARED_MSG });
  });

  it("dayparting that finds out while writing sends nothing more and isn't switched to Propose", async () => {
    const a = amazon({ write: unauthorised, profiles: others });
    a.account.keywords.clear();
    for (const id of ["K1", "K3", "K4"]) a.account.keywords.set(id, { keywordId: id, campaignId: "C1", bid: 0.5, state: "ENABLED" });
    a.account.targets.set("T1", { targetId: "T1", campaignId: "C1", bid: 0.5, state: "ENABLED" });
    await advanceDayparting({ now: new Date("2026-12-10T01:05:00Z"), f: a.f, sleep });
    expect(writes(a).map((c) => c.path)).toEqual(["/sp/keywords"]); // the targets were never tried
    expect(db.tables.ads_settings.find((s) => s.key === "daypartApply")!.value).toBe(1);
  });

  it("a run that already had its session can't write either", async () => {
    const a = amazon();
    const s = await adsSession(a.f);
    await noteProfiles(["999"]);
    await expect(spWrite({ env: s.env, token: s.token, profileId: s.profileId!, f: a.f, sleep }, "keywords", "PUT", [{ keywordId: "K1", bid: 0.6 }])).rejects.toThrow(NOT_SHARED_MSG);
    expect(a.calls).toEqual([]);
  });
});

describe("recovery", () => {
  it("the profile back in Amazon's list clears the state by itself, and pulls carry on in the same tick", async () => {
    setNotShared(min(MORNING, -16));
    const a = amazon({ write: (c) => (c.path === "/reporting/reports" ? json({ reportId: `rep-${Math.random()}` }) : undefined) });
    const r = await advanceAdsPulls({ f: a.f, now: MORNING });
    expect(conn()).toMatchObject({ not_shared_at: null, not_shared_checked_at: null, needs_reconnect: false });
    expect(r.state).toBe("ok");
    expect(r.started?.requested.length).toBeGreaterThan(0);
    expect((await applyProposals(["p-bid"], { f: a.f, sleep })).results[0].status).toBe("applied");
  });

  it("while it lasts, Amazon is asked at most every 15 minutes", async () => {
    setNotShared(min(MORNING, -16));
    const a = amazon({ profiles: others });
    for (let m = 0; m < 30; m++) await advanceAdsPulls({ f: a.f, now: min(MORNING, m) });
    expect(profileChecks(a)).toBe(2);
    expect(a.calls).toHaveLength(2);
    expect(conn().not_shared_at).not.toBeNull();
  });

  it("a recovery check that fails changes nothing", async () => {
    setNotShared(min(MORNING, -16));
    const at = conn().not_shared_at;
    await advanceAdsPulls({ f: amazon({ profiles: () => json({}, 503) }).f, now: MORNING });
    expect(conn()).toMatchObject({ not_shared_at: at, needs_reconnect: false });
  });
});

describe("the saved ads account id", () => {
  const accounts = (id: string) => json({ advertiserAccounts: [{ advertiserAccountId: id, alternateIds: [{ countryCode: "GB", profileId: PROFILE }] }] });
  const v1 = (lookup: () => Response) => {
    const sent: { url: string; body: string }[] = [];
    const f = (async (u: string, init?: RequestInit) => {
      const url = String(u);
      if (url.includes("/auth/o2/token")) return json({ access_token: "A", expires_in: 3600 });
      sent.push({ url, body: String(init?.body ?? "") });
      if (url.endsWith("/query/advertiserAccounts")) return lookup();
      if (url.endsWith("/create/reports")) return json({ success: [{ report: { reportId: "r-new", status: "PENDING" } }] });
      throw new Error(`unexpected ${url}`);
    }) as unknown as typeof fetch;
    return { f, sent };
  };

  it("is cleared by a reconnect and by a profile switch, with the not-shared state", async () => {
    setNotShared();
    await saveRefreshToken("Atzr|NEW");
    expect(conn()).toMatchObject({ ads_account_id: null, not_shared_at: null, profile_id: null });
    Object.assign(conn(), { ads_account_id: "acc-old" });
    await saveProfile({ profileId: PROFILE, name: "UK", country: "UK" });
    expect(conn()).toMatchObject({ ads_account_id: null, profile_id: PROFILE });
  });

  it("is looked up again before market share asks for anything", async () => {
    await saveProfile({ profileId: PROFILE, name: "UK", country: "UK" });
    const x = v1(() => accounts("acc-new"));
    expect(await advanceImpressionShare({ f: x.f, now: MORNING })).toMatchObject({ state: "ok" });
    expect(x.sent[0].url).toMatch(/advertiserAccounts$/);
    expect(x.sent[1].body).toContain("acc-new");
    expect(JSON.stringify(x.sent)).not.toContain("acc-old");
    expect(conn().ads_account_id).toBe("acc-new");
  });

  it.each([["no account lists the profile", () => json({ advertiserAccounts: [] })], ["Amazon answers 503", () => json({ message: "oops" }, 503)]])("a failed lookup (%s) skips market share with a clear message, never the old id", async (_n, lookup) => {
    await saveProfile({ profileId: PROFILE, name: "UK", country: "UK" });
    const x = v1(lookup);
    const r = await advanceImpressionShare({ f: x.f, now: MORNING });
    expect(r.error).toMatch(/^Market share skipped: /);
    expect(x.sent.every((s) => s.url.endsWith("/query/advertiserAccounts"))).toBe(true);
    expect(conn().ads_account_id).toBeNull();
    expect(db.tables.amazon_job_status.find((j) => j.job === "market_share")!.message).toMatch(/^Market share skipped: /);
  });

  it("a report asked for under the old account isn't stored under the new one", async () => {
    conn().ads_account_id = null;
    db.tables.ads_share_reports = [{ report_id: "r-old", week_start: "2026-11-29", week_end: "2026-12-05", account_id: "acc-old", status: "pending", amazon_status: "PENDING", requested_at: min(MORNING, -5).toISOString(), next_check_at: MORNING.toISOString(), attempts: 0 }];
    const x = v1(() => accounts("acc-new"));
    await advanceImpressionShare({ f: x.f, now: MORNING });
    expect(x.sent.map((s) => s.url).some((u) => u.endsWith("/retrieve/reports"))).toBe(false);
    expect(db.tables.ads_share_reports[0]).toMatchObject({ status: "failed", error: expect.stringMatching(/another ads account/) });
    expect(db.tables.ads_search_term_share ?? []).toEqual([]);
  });

  it("market share waits while the account isn't shared", async () => {
    setNotShared();
    const x = v1(() => accounts("acc-new"));
    expect(await advanceImpressionShare({ f: x.f, now: MORNING })).toMatchObject({ state: "account not shared" });
    expect(x.sent).toEqual([]);
  });
});
