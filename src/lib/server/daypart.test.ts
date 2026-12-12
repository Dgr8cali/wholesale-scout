import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { forgetAccessTokens } from "../adsapi/client";
import { amazon, json, type Call } from "../../test/adsAmazonMock";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { notify, notifySystem } from "./notify";
import { advanceDayparting, campaignBlock, keepLocalBase, revertAllDayparting, summaryOf } from "./daypart";

vi.mock("./notify", () => ({
  notify: vi.fn(async () => ({ state: "sent" })),
  notifySystem: vi.fn(async () => ({ state: "sent" })),
}));
vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: false, reason: "not set up" })), emailConfigured: () => false, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
const ASIN = "B0TEST0001";
const DAY = 86_400_000;
const TODAY = "2026-12-10";
// December: UK time is UTC.
const at = (hhmm: string, date = TODAY) => new Date(`${date}T${hhmm}:00Z`);
const noSleep = async () => {};
let db: FakeDb;

const CUT = [1, 2, 3].map((hour) => ({ hour, pct: -30, reason: "poor" }));

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  vi.mocked(notify).mockClear();
  vi.mocked(notifySystem).mockClear();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|REFRESH-SECRET-TOKEN"), profile_id: "4001794308679428", profile_name: "UK", profile_country: "UK", needs_reconnect: false, reconnect_reason: null }];
  db.tables.ads_settings = [{ key: "applyEnabled", value: 1 }, { key: "daypartApply", value: 1 }];
  db.tables.ads_products = [{ asin: ASIN, title: "Pill organiser", phase: "launch", daypart: true, apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: null }];
  db.tables.ads_campaigns = [{ id: "u1", campaign_id: "C1", name: "Exact", budget: 10, state: "enabled", asin: ASIN, archived: false }];
  db.tables.ads_keywords = [
    { keyword_id: "K1", campaign: "u1", bid: 0.5, state: "enabled" },
    { keyword_id: "K3", campaign: "u1", bid: 0.25, state: "enabled" },
    { keyword_id: "K4", campaign: "u1", bid: 0.2, state: "enabled" },
  ];
  for (const t of ["ads_product_targets", "ads_change_log", "ads_daypart_active", "ads_daypart_watch", "ads_hourly"]) db.tables[t] = [];
  db.tables.ads_daypart_schedules = [{ campaign_id: "C1", asin: ASIN, campaign_name: "Exact", hours: CUT, stats: [], lookback_days: 30, data_from: "2026-11-10", data_to: "2026-12-09", target_acos: 0.3, enough_data: true, note: null, saving30: 5, extra_spend30: 0, sales_at_risk30: 0, computed_at: at("00:00").toISOString() }];
  db.tables.ads_daypart_campaigns = [{ campaign_id: "C1", first_seen_at: new Date(at("00:00").getTime() - 10 * DAY).toISOString(), foreign_change_at: null, foreign_note: null }];
  db.tables.ads_daypart_state = [{ id: 1, last_apply_hour: null, last_observe_on: TODAY, last_refresh_on: TODAY, last_summary_on: TODAY, off_reason: null, off_at: null, lease_until: null }];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

/** Amazon with K1 £0.50, K3 £0.25, K4 £0.20 in C1; PUTs change the bids unless `fail` says otherwise. */
function account(opts: { fail?: (c: Call) => boolean } = {}) {
  const a = amazon({
    write: (c) => {
      if (c.method !== "PUT") return undefined;
      const items = (c.body?.keywords as { keywordId: string; bid: number }[]) ?? [];
      if (opts.fail?.(c)) return json({ keywords: { success: [], error: items.map((_x, index) => ({ index, errors: [{ errorType: "INTERNAL_ERROR", message: "boom" }] })) } }, 207);
      for (const it of items) { const k = a.account.keywords.get(it.keywordId); if (k) k.bid = it.bid; }
      return undefined;
    },
  });
  a.account.keywords.clear();
  for (const [id, bid] of [["K1", 0.5], ["K3", 0.25], ["K4", 0.2]] as const) a.account.keywords.set(id, { keywordId: id, campaignId: "C1", bid, state: "ENABLED" });
  return a;
}
const puts = (a: ReturnType<typeof amazon>) => a.calls.filter((c) => c.method === "PUT");
const bid = (a: ReturnType<typeof amazon>, id: string) => a.account.keywords.get(id)!.bid;
const active = () => db.tables.ads_daypart_active;
const localBid = (id: string) => db.tables.ads_keywords.find((k) => k.keyword_id === id)!.bid;
const setting = (key: string, value: number) => { db.tables.ads_settings = db.tables.ads_settings.filter((r) => r.key !== key).concat([{ key, value }]); };
const run = (a: ReturnType<typeof amazon>, now: Date) => advanceDayparting({ now, f: a.f, sleep: noSleep });

describe("switches (everything off by default)", () => {
  it("Propose mode sends nothing to Amazon", async () => {
    setting("daypartApply", 0);
    const a = account();
    const r = await run(a, at("01:05"));
    expect(a.calls).toHaveLength(0);
    expect(r).toMatchObject({ apply: { status: "skipped", reason: "Propose mode" } });
  });
  it("a product with its switch off is never moved", async () => {
    db.tables.ads_products[0].daypart = false;
    const a = account();
    const r = await run(a, at("01:05"));
    expect(a.calls).toHaveLength(0);
    expect(r).toMatchObject({ apply: { status: "skipped" } });
  });
  it("the kill switch off sends nothing", async () => {
    setting("applyEnabled", 0);
    const a = account();
    await run(a, at("01:05"));
    expect(a.calls).toHaveLength(0);
  });
  it("another run holding the lease is left alone", async () => {
    db.tables.ads_daypart_state[0].lease_until = at("01:08").toISOString();
    const a = account();
    expect(await run(a, at("01:05"))).toEqual({ skipped: "another run is going" });
  });
});

describe("applying a window", () => {
  it("cuts from the base bid within the floor, records the base before sending, leaves the app's copy alone", async () => {
    const a = account();
    const r = await run(a, at("01:05"));
    expect(r).toMatchObject({ apply: { status: "done", moved: 2, skipped: 1 } });
    expect(puts(a)).toHaveLength(1);
    expect(bid(a, "K1")).toBe(0.35);
    expect(bid(a, "K3")).toBe(0.2); // 0.175 → the £0.20 floor
    expect(bid(a, "K4")).toBe(0.2); // at the floor: skipped
    expect(active().map((x) => [x.entity_id, x.base_bid, x.applied_bid, x.window_end])).toEqual([
      ["K1", 0.5, 0.35, at("04:00").toISOString()],
      ["K3", 0.25, 0.2, at("04:00").toISOString()],
    ]);
    expect(db.tables.ads_change_log.map((l) => [l.entity_id, l.source, l.rule, l.old_value, l.new_value, l.api_status])).toEqual([
      ["K1", "dayparting", "dayparting", "0.50", "0.35", "applied"],
      ["K3", "dayparting", "dayparting", "0.25", "0.20", "applied"],
    ]);
    expect(localBid("K1")).toBe(0.5);
    expect(db.tables.ads_daypart_state[0].last_apply_hour).toBe(`${TODAY}T01`);
    expect(db.tables.ads_daypart_state[0].lease_until).toBeNull();
  });

  it("runs once an hour", async () => {
    const a = account();
    await run(a, at("01:05"));
    const r = await run(a, at("01:06"));
    expect(r).not.toHaveProperty("apply");
    expect(puts(a)).toHaveLength(1);
  });

  it("never compounds: a moved bid is not cut again in the next hour", async () => {
    const a = account();
    await run(a, at("01:05"));
    const r = await run(a, at("02:05"));
    expect(r).toMatchObject({ apply: { moved: 0 } });
    expect(puts(a)).toHaveLength(1);
    expect(bid(a, "K1")).toBe(0.35);
    // Dayparting's own bid isn't taken for another tool's change.
    expect(db.tables.ads_daypart_campaigns[0].foreign_change_at).toBeNull();
  });

  it("an import during the window that brings the moved bid into the app's copy is set back to the base", async () => {
    const a = account();
    await run(a, at("01:05"));
    db.tables.ads_keywords.find((k) => k.keyword_id === "K1")!.bid = 0.35;
    expect(await keepLocalBase()).toBe(1);
    expect(localBid("K1")).toBe(0.5);
  });
});

describe("the fail-safe restore", () => {
  it("puts the exact base bids back when the window ends", async () => {
    const a = account();
    await run(a, at("01:05"));
    const r = await run(a, at("04:01"));
    expect(r).toMatchObject({ restore: { restored: 2, failed: 0 } });
    expect(bid(a, "K1")).toBe(0.5);
    expect(bid(a, "K3")).toBe(0.25);
    expect(active()).toHaveLength(0);
    const back = db.tables.ads_change_log.filter((l) => l.rule === "dayparting_restore");
    expect(back.map((l) => [l.entity_id, l.old_value, l.new_value, l.source])).toEqual([["K1", "0.35", "0.50", "dayparting"], ["K3", "0.20", "0.25", "dayparting"]]);
  });

  it("restores first after downtime, before anything else is sent", async () => {
    const a = account();
    await run(a, at("01:05"));
    const before = a.calls.length;
    const r = await run(a, at("09:30"));
    expect(r).toMatchObject({ restore: { restored: 2 } });
    const after = a.calls.slice(before).filter((c) => c.method === "PUT");
    expect(after).toHaveLength(1);
    expect(after[0].body).toEqual({ keywords: [{ keywordId: "K1", bid: 0.5 }, { keywordId: "K3", bid: 0.25 }] });
  });

  it("a bid changed by hand during the window is kept as the new base", async () => {
    const a = account();
    await run(a, at("01:05"));
    a.account.keywords.get("K1")!.bid = 0.6;
    const r = await run(a, at("04:01"));
    expect(r).toMatchObject({ restore: { restored: 1, kept: 1 } });
    expect(bid(a, "K1")).toBe(0.6);
    expect(bid(a, "K3")).toBe(0.25);
    expect(localBid("K1")).toBe(0.6);
    const kept = db.tables.ads_change_log.find((l) => l.rule === "dayparting_restore" && l.entity_id === "K1")!;
    expect(kept.change).toMatchObject({ kept: true });
    expect(kept.new_value).toBe("0.60");
    // …and the campaign is left alone for 7 days.
    expect(db.tables.ads_daypart_campaigns[0].foreign_change_at).toBe(at("04:01").toISOString());
    const next = await run(a, at("01:05", "2026-12-11"));
    expect(next).toMatchObject({ apply: { moved: 0, campaigns: [{ campaignId: "C1", note: expect.stringMatching(/outside WS/) }] } });
  });

  it("a switch going off puts the bids back at once", async () => {
    const a = account();
    await run(a, at("01:05"));
    setting("applyEnabled", 0);
    expect(await run(a, at("01:10"))).toMatchObject({ restore: { restored: 2 } });
    expect(bid(a, "K1")).toBe(0.5);
  });

  it("the product switch going off puts its bids back", async () => {
    const a = account();
    await run(a, at("01:05"));
    db.tables.ads_products[0].daypart = false;
    expect(await run(a, at("01:10"))).toMatchObject({ restore: { restored: 2 } });
  });

  it("Revert all puts everything back now and sets Propose", async () => {
    const a = account();
    await run(a, at("01:05"));
    const r = await revertAllDayparting({ now: at("01:30"), f: a.f, sleep: noSleep });
    expect(r).toMatchObject({ restored: 2 });
    expect(bid(a, "K1")).toBe(0.5);
    expect(db.tables.ads_settings.find((s) => s.key === "daypartApply")!.value).toBe(0);
  });

  it("a bid that can't be put back is emailed at once (past the digest), retried, and emailed again hourly", async () => {
    let failing = false;
    const a = account({ fail: () => failing });
    await run(a, at("01:05"));
    failing = true;
    expect(await run(a, at("04:01"))).toMatchObject({ restore: { failed: 2 } });
    expect(notify).toHaveBeenCalledTimes(1);
    const [kind, msg, opts] = vi.mocked(notify).mock.calls[0] as unknown as [string, { subject: string }, { urgent: boolean }];
    expect(kind).toBe("system");
    expect(opts.urgent).toBe(true);
    expect(msg.subject).toMatch(/couldn't put 2 bids back/);
    expect(active().map((x) => x.restore_attempts)).toEqual([1, 1]);

    await run(a, at("04:02")); // retried, not emailed again within the hour
    expect(notify).toHaveBeenCalledTimes(1);
    expect(active().map((x) => x.restore_attempts)).toEqual([2, 2]);

    await run(a, at("05:03"));
    expect(notify).toHaveBeenCalledTimes(2);
    expect((vi.mocked(notify).mock.calls[1][1] as { subject: string }).subject).toMatch(/over an hour late/);

    failing = false;
    expect(await run(a, at("05:04"))).toMatchObject({ restore: { restored: 2 } });
    expect(active()).toHaveLength(0);
  });

  it("three API errors while moving switch dayparting to Propose", async () => {
    const a = account({ fail: (c) => (c.body?.keywords as { bid: number }[]).some((k) => k.bid < 0.3) });
    a.account.keywords.set("K5", { keywordId: "K5", campaignId: "C1", bid: 0.4, state: "ENABLED" });
    const r = await run(a, at("01:05"));
    expect(r).toMatchObject({ apply: { status: "stopped", errors: 3 } });
    expect(db.tables.ads_settings.find((s) => s.key === "daypartApply")!.value).toBe(0);
    expect(notifySystem).toHaveBeenCalled();
    // The failed moves are still put back (Amazon still has the base: nothing to send).
    expect(await run(a, at("04:01"))).toMatchObject({ restore: { already: 3 } });
    expect(active()).toHaveLength(0);
  });
});

describe("other tools", () => {
  it("a campaign not watched for 7 days is left alone, and starts being watched", async () => {
    db.tables.ads_daypart_campaigns = [];
    const a = account();
    const r = await run(a, at("01:05"));
    expect(puts(a)).toHaveLength(0);
    expect(r).toMatchObject({ apply: { campaigns: [{ note: expect.stringMatching(/0 of 7 days/) }] } });
    expect(db.tables.ads_daypart_campaigns[0].first_seen_at).toBe(at("01:05").toISOString());
  });

  it("a bid changed outside WS since the last look blocks the campaign before anything is sent", async () => {
    db.tables.ads_daypart_watch = [{ entity_type: "keywords", entity_id: "K1", campaign_id: "C1", bid: 0.45, seen_at: at("06:00", "2026-12-09").toISOString() }];
    const a = account();
    const r = await run(a, at("01:05"));
    expect(puts(a)).toHaveLength(0);
    expect(r).toMatchObject({ apply: { campaigns: [{ note: expect.stringMatching(/outside WS/) }] } });
  });

  it("a change WS itself made is not taken for another tool's", async () => {
    db.tables.ads_daypart_watch = [{ entity_type: "keywords", entity_id: "K1", campaign_id: "C1", bid: 0.45, seen_at: at("06:00", "2026-12-09").toISOString() }];
    db.tables.ads_change_log = [{ entity_type: "keywords", entity_id: "K1", field: "bid", new_value: "0.50", api_status: "applied", applied_at: at("09:00", "2026-12-09").toISOString(), source: "approved", rule: "bid_up" }];
    const a = account();
    await run(a, at("01:05"));
    expect(puts(a)).toHaveLength(1);
  });

  it("campaignBlock: watching, blocked, then free", () => {
    const now = at("12:00");
    expect(campaignBlock(undefined, now)).toMatch(/Not watched yet/);
    expect(campaignBlock({ first_seen_at: new Date(now.getTime() - 3 * DAY).toISOString(), foreign_change_at: null, foreign_note: null }, now)).toMatch(/3 of 7 days/);
    expect(campaignBlock({ first_seen_at: new Date(now.getTime() - 30 * DAY).toISOString(), foreign_change_at: new Date(now.getTime() - 2 * DAY).toISOString(), foreign_note: "x" }, now)).toMatch(/left alone until/);
    expect(campaignBlock({ first_seen_at: new Date(now.getTime() - 30 * DAY).toISOString(), foreign_change_at: new Date(now.getTime() - 8 * DAY).toISOString(), foreign_note: "x" }, now)).toBeNull();
  });
});

describe("the daily summary", () => {
  it("counts what moved and estimates the saving from the cut hours' usual spend", () => {
    const stats = [1, 2, 3].map((hour) => ({ hour, impressions: 0, clicks: 30, cost: 30, orders: 0, sales: 0 }));
    const change = { campaignId: "C1", pct: -30, windowStart: at("01:00").toISOString(), windowEnd: at("04:00").toISOString() };
    const rows = [
      { rule: "dayparting", product_asin: ASIN, entity_id: "K1", old_value: "0.50", new_value: "0.35", api_status: "applied", change, applied_at: at("01:05").toISOString() },
      { rule: "dayparting", product_asin: ASIN, entity_id: "K3", old_value: "0.25", new_value: "0.20", api_status: "applied", change, applied_at: at("01:05").toISOString() },
      { rule: "dayparting_restore", product_asin: ASIN, entity_id: "K1", old_value: "0.35", new_value: "0.50", api_status: "applied", change: {}, applied_at: at("04:01").toISOString() },
      { rule: "dayparting_restore", product_asin: ASIN, entity_id: "K3", old_value: "0.20", new_value: "0.60", api_status: "applied", change: { kept: true }, applied_at: at("04:01").toISOString() },
    ];
    const s = summaryOf(rows, [{ campaign_id: "C1", stats, data_from: "2026-11-10", data_to: "2026-12-09", campaign_name: "Exact" }])!;
    // 3 hours × (£30 / 30 days) × 30% = £0.90
    expect(s.saving).toBe(0.9);
    expect(s.text).toMatch(/2 bids cut in 1 campaign, 1 put back, 1 changed at Amazon/);
    expect(summaryOf([], [])).toBeNull();
  });
});
