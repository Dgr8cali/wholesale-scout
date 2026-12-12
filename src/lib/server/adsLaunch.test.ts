import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { ADS_HOST, forgetAccessTokens, LWA_TOKEN_URL } from "../adsapi/client";
import { json, type Call } from "../../test/adsAmazonMock";
import type { LaunchInput } from "../ads/launch";
import { undoChange } from "./adsApply";
import { archiveLaunch, enableLaunch, launches, launchInAmazon, previewApiLaunch, retryLaunch } from "./adsLaunch";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn(async () => ({ state: "sent" })) }));
vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: true })), emailConfigured: () => false, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
const ASIN = "B0TEST0001";
const NOW = new Date("2026-12-15T10:00:00Z");
const INPUT: LaunchInput = {
  asin: ASIN, sku: "SKU-1", price: 12, headTerms: ["pill box", "pill case"], competitorAsins: ["B0COMP0001"], dailyBudget: 10,
  targetAcos: 0.3, steadyTargetAcos: null, startingBid: 0.5, startDate: "2026-12-20", negatives: ["cheap"],
};
const noSleep = async () => {};
let db: FakeDb;

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|REFRESH-SECRET-TOKEN"), profile_id: "4001794308679428", profile_name: "UK", profile_country: "UK", needs_reconnect: false, reconnect_reason: null }];
  db.tables.ads_settings = [{ key: "applyEnabled", value: 1 }];
  db.tables.ads_products = [{ asin: ASIN, title: "Pill organiser", phase: null, apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: 30 }];
  db.tables.ads_campaigns = [{ id: "u1", campaign_id: "C1", name: "Old exact", budget: 5, state: "enabled", asin: ASIN, archived: false }];
  db.tables.ads_keywords = [];
  for (const t of ["ads_launches", "ads_launch_items", "ads_change_log", "ads_launch_plans", "ads_ad_groups", "ads_product_ads", "ads_product_targets", "ads_negative_keywords", "ads_placements"]) db.tables[t] = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

/* ===================== a stateful Amazon ===================== */

const SPEC: Record<string, { key: string; id: string; success: string; prefix: string }> = {
  campaigns: { key: "campaigns", id: "campaignId", success: "campaignId", prefix: "CA" },
  adGroups: { key: "adGroups", id: "adGroupId", success: "adGroupId", prefix: "AG" },
  productAds: { key: "productAds", id: "adId", success: "adId", prefix: "AD" },
  keywords: { key: "keywords", id: "keywordId", success: "keywordId", prefix: "KW" },
  targets: { key: "targetingClauses", id: "targetId", success: "targetId", prefix: "TG" },
  negativeKeywords: { key: "negativeKeywords", id: "keywordId", success: "negativeKeywordId", prefix: "NK" },
};
type Store = Record<string, Map<string, Record<string, unknown>>>;
interface Opts {
  /** An item refused (Amazon's message), by entity and method. */
  refuse?: (entity: string, method: string, item: Record<string, unknown>) => string | null;
  /** Writes of this entity land at Amazon but the answer is lost (500 on every try). */
  lose?: (entity: string, method: string) => boolean;
  /** Writes of this entity land but the connection drops before the answer (a timeout). */
  timeout?: (entity: string, method: string) => boolean;
}

function amazonAccount(opts: Opts = {}) {
  const store: Store = Object.fromEntries(Object.keys(SPEC).map((k) => [k, new Map()]));
  store.campaigns.set("C1", { campaignId: "C1", name: "Old exact", state: "ENABLED", budget: { budget: 5, budgetType: "DAILY" } });
  const calls: Call[] = [];
  let next = 1;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === LWA_TOKEN_URL) return json({ access_token: "ACCESS", expires_in: 3600 });
    const path = url.slice(ADS_HOST.length);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    calls.push({ method, path, headers: {}, body });
    const m = path.match(/^\/sp\/(\w+?)(\/list|\/delete)?$/);
    if (!m || !SPEC[m[1]]) throw new Error(`unexpected ${method} ${path}`);
    const entity = m[1], s = SPEC[entity], items = store[entity];
    if (m[2] === "/list") {
      const inc = (k: string) => (body[k] as { include: string[] } | undefined)?.include;
      const ids = inc(`${s.id.replace(/Id$/, "")}IdFilter`) ?? inc(entity === "negativeKeywords" ? "negativeKeywordIdFilter" : "") ?? null;
      const out = [...items.values()].filter((x) =>
        (!ids || ids.includes(String(x[s.id]))) && (!inc("nameFilter") || inc("nameFilter")!.includes(String(x.name)))
        && (!inc("campaignIdFilter") || inc("campaignIdFilter")!.includes(String(x.campaignId))) && (!inc("adGroupIdFilter") || inc("adGroupIdFilter")!.includes(String(x.adGroupId)))
        && (!inc("stateFilter") || inc("stateFilter")!.includes(String(x.state))));
      return json({ [s.key]: out });
    }
    if (m[2] === "/delete") {
      const ids = (Object.values(body)[0] as { include: string[] }).include;
      for (const id of ids) { const x = items.get(id); if (x) x.state = "ARCHIVED"; }
      return json({ [s.key]: { success: ids.map((id, index) => ({ index, [s.success]: id })), error: [] } }, 207);
    }
    const list = (body[s.key] as Record<string, unknown>[]) ?? [];
    const success: Record<string, unknown>[] = [], error: Record<string, unknown>[] = [];
    list.forEach((it, index) => {
      const why = opts.refuse?.(entity, method, it);
      if (why) { error.push({ index, errors: [{ errorType: "INVALID_ARGUMENT", message: why }] }); return; }
      if (method === "PUT") {
        const x = items.get(String(it[s.id]));
        if (!x) { error.push({ index, errors: [{ message: "not found" }] }); return; }
        Object.assign(x, it);
        success.push({ index, [s.success]: x[s.id] });
        return;
      }
      const id = `${s.prefix}${next++}`;
      items.set(id, { ...it, [s.id]: id });
      success.push({ index, [s.success]: id });
      // Amazon makes an auto campaign's four targeting groups with its ad group.
      if (entity === "adGroups" && store.campaigns.get(String(it.campaignId))?.targetingType === "AUTO") {
        for (const type of ["QUERY_HIGH_REL_MATCHES", "QUERY_BROAD_REL_MATCHES", "ASIN_SUBSTITUTE_RELATED", "ASIN_ACCESSORY_RELATED"]) {
          const tid = `TG${next++}`;
          store.targets.set(tid, { targetId: tid, campaignId: it.campaignId, adGroupId: id, expression: [{ type }], expressionType: "AUTO", state: "ENABLED", bid: it.defaultBid });
        }
      }
    });
    if (opts.lose?.(entity, method)) return json({ code: "INTERNAL_ERROR" }, 500);
    if (opts.timeout?.(entity, method)) throw new Error("The operation timed out");
    return json({ [s.key]: { success, error } }, 207);
  }) as unknown as typeof fetch;
  const posts = (entity: string) => calls.filter((c) => c.method === "POST" && c.path === `/sp/${entity}`);
  return { f, calls, store, posts };
}
const live = (store: Store, entity: string) => [...store[entity].values()].filter((x) => x.state !== "ARCHIVED");
const opts = (a: ReturnType<typeof amazonAccount>, now = NOW) => ({ f: a.f, sleep: noSleep, now });

/* ===================== tests ===================== */

describe("launch in Amazon: preview", () => {
  it("shows the whole tree, the counts, the budget and every bid, and sends nothing", async () => {
    const a = amazonAccount();
    const p = await previewApiLaunch(INPUT, {}, opts(a));
    expect(p.check.counts).toEqual({ campaign: 4, adGroup: 4, productAd: 4, keyword: 4, target: 1, autoTarget: 4, negativeKeyword: 4 });
    expect(p.check.totalBudget).toBe(10);
    expect(p.check.budgetNow).toBe(5);
    expect(p.check.problems).toEqual([]);
    expect(p.check.bids.every((b) => b.ok)).toBe(true);
    expect(p.items[0]).toMatchObject({ kind: "campaign", body: { state: "PAUSED", targetingType: "AUTO", startDate: "2026-12-20", budget: { budget: 3, budgetType: "DAILY" }, dynamicBidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [{ placement: "PLACEMENT_TOP", percentage: 0 }] } } });
    expect(p.items.find((i) => i.key === "kw:Exact:EXACT:pill box")).toMatchObject({ body: { keywordText: "pill box", matchType: "EXACT", bid: 0.5 } });
    expect(p.items.find((i) => i.key === "pt:PT:B0COMP0001")).toMatchObject({ body: { expression: [{ type: "ASIN_SAME_AS", value: "B0COMP0001" }], expressionType: "MANUAL", bid: 0.45 } });
    expect(p.items.find((i) => i.key === "neg:Broad:NEGATIVE_PHRASE:cheap")).toMatchObject({ body: { keywordText: "cheap", matchType: "NEGATIVE_PHRASE", state: "ENABLED" } });
    // Dependency order: campaigns, ad groups, product ads, targeting, negatives.
    const steps = p.items.map((i) => ({ campaign: 0, adGroup: 1, productAd: 2, keyword: 3, target: 3, autoTarget: 3, negativeKeyword: 4 })[i.kind]);
    expect(steps).toEqual([...steps].sort());
    expect(a.calls.filter((c) => !c.path.endsWith("/list"))).toEqual([]);
    expect(db.tables.ads_launches).toEqual([]);
  });

  it("refuses a bid outside the product's floor and ceiling", async () => {
    db.tables.ads_products[0].apply_bid_ceiling = 0.45;
    const a = amazonAccount();
    const p = await previewApiLaunch(INPUT, {}, opts(a));
    expect(p.check.bids.filter((b) => !b.ok).map((b) => b.bid)).toContain(0.5);
    expect(p.check.problems[0]).toMatch(/outside this product's £0.20–£0.45/);
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("blocked");
    expect(a.posts("campaigns")).toEqual([]);
  });

  it("warns about campaigns with the same names and keywords the product already has enabled", async () => {
    db.tables.ads_campaigns.push({ id: "u9", campaign_id: "C9", name: `${ASIN} Exact - 2026-12-20`, budget: 1, state: "enabled", asin: ASIN, archived: false });
    db.tables.ads_keywords.push({ keyword_id: "K1", campaign: "u1", ad_group_id: "G1", keyword_text: "Pill Box", match_type: "Exact", bid: 0.5, state: "enabled" });
    const a = amazonAccount();
    a.store.campaigns.set("C8", { campaignId: "C8", name: `${ASIN} Auto - 2026-12-20`, state: "ENABLED", budget: { budget: 1 } });
    const p = await previewApiLaunch(INPUT, {}, opts(a));
    expect(p.check.warnings.join(" ")).toMatch(/same name: .*Auto - 2026-12-20.*|same name: .*Exact - 2026-12-20/);
    expect(p.check.warnings.join(" ")).toContain(`"${ASIN} Auto - 2026-12-20"`);
    expect(p.check.warnings.join(" ")).toContain(`"${ASIN} Exact - 2026-12-20"`);
    expect(p.check.warnings.join(" ")).toMatch(/already has 1 of these keywords enabled: "Pill Box" \(exact, Old exact\)/);
    // A warning, not a refusal.
    expect(p.check.problems).toEqual([]);
  });
});

describe("launch in Amazon: create", () => {
  it("creates everything paused in dependency order, logs each item and fills WS's tables; the plan waits for enable", async () => {
    const a = amazonAccount();
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("created");
    expect(r.launch).toMatchObject({ status: "paused", created: 25, total: 25, failed: 0, dailyBudget: 10 });
    // Order of the calls.
    const order = a.calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/list")).map((c) => `${c.method} ${c.path}`);
    expect(order.indexOf("POST /sp/campaigns")).toBeLessThan(order.indexOf("POST /sp/adGroups"));
    expect(order.indexOf("POST /sp/adGroups")).toBeLessThan(order.indexOf("POST /sp/productAds"));
    expect(order.indexOf("POST /sp/productAds")).toBeLessThan(order.indexOf("POST /sp/keywords"));
    expect(order.lastIndexOf("POST /sp/keywords")).toBeLessThan(order.indexOf("POST /sp/negativeKeywords"));
    // Paused: campaigns, ad groups, product ads, keywords, targets; negatives can't be paused.
    expect(live(a.store, "campaigns").filter((c) => c.campaignId !== "C1").map((c) => c.state)).toEqual(["PAUSED", "PAUSED", "PAUSED", "PAUSED"]);
    for (const e of ["adGroups", "productAds", "keywords", "targets"]) expect(live(a.store, e).every((x) => x.state === "PAUSED")).toBe(true);
    expect(live(a.store, "productAds")[0]).toMatchObject({ sku: "SKU-1" });
    // The auto groups Amazon made were set (PUT), not created again.
    expect(live(a.store, "targets").filter((t) => t.expressionType === "AUTO")).toHaveLength(4);
    expect(a.calls.some((c) => c.method === "PUT" && c.path === "/sp/targets")).toBe(true);
    // Logged: every item, source launch, the launch's ID as run_id.
    const logs = db.tables.ads_change_log;
    expect(logs).toHaveLength(25);
    expect(logs.every((l) => l.source === "launch" && l.run_id === r.launch!.id && l.field === "create" && l.api_status === "applied" && l.entity_id)).toBe(true);
    // WS's own records, with Amazon's IDs.
    const camps = db.tables.ads_campaigns.filter((c) => c.id !== "u1");
    expect(camps).toHaveLength(4);
    expect(camps.every((c) => /^CA/.test(String(c.campaign_id)) && c.asin === ASIN && c.state === "paused")).toBe(true);
    expect(db.tables.ads_ad_groups).toHaveLength(4);
    expect(db.tables.ads_product_ads).toHaveLength(4);
    expect(db.tables.ads_keywords.map((k) => `${k.keyword_text}|${k.match_type}`).sort()).toEqual(["pill box|Broad", "pill box|Exact", "pill case|Broad", "pill case|Exact"]);
    expect(db.tables.ads_product_targets.map((t) => t.expression).sort()).toEqual(['asin="B0COMP0001"', "close-match", "complements", "loose-match", "substitutes"]);
    expect(db.tables.ads_negative_keywords).toHaveLength(4);
    expect(db.tables.ads_placements).toHaveLength(4);
    // The 60-day plan starts on enable, not now.
    expect(db.tables.ads_launch_plans).toEqual([]);
    expect(db.tables.ads_products[0].phase).toBe(null);
  });

  it("created enabled: live now, the auto campaign's loose-match and complements stay paused, and the plan starts today", async () => {
    const a = amazonAccount();
    const r = await launchInAmazon(INPUT, { paused: false }, opts(a));
    expect(r.launch?.status).toBe("enabled");
    expect(live(a.store, "campaigns").every((c) => c.state === "ENABLED")).toBe(true);
    const auto = live(a.store, "targets").filter((t) => t.expressionType === "AUTO");
    const stateOf = (type: string) => auto.find((t) => (t.expression as { type: string }[])[0].type === type)?.state;
    expect(stateOf("QUERY_HIGH_REL_MATCHES")).toBe("ENABLED");
    expect(stateOf("QUERY_BROAD_REL_MATCHES")).toBe("PAUSED");
    expect(stateOf("ASIN_ACCESSORY_RELATED")).toBe("PAUSED");
    expect(db.tables.ads_launch_plans).toHaveLength(1);
    expect(db.tables.ads_launch_plans[0]).toMatchObject({ asin: ASIN, start_date: "2026-12-15", launch_id: r.launch!.id, batch_id: null });
    expect(db.tables.ads_products[0].phase).toBe("launch");
  });

  it("refuses when the launch would take the product past its daily budget cap, and sends nothing", async () => {
    db.tables.ads_products[0].apply_budget_cap = 12;
    const a = amazonAccount();
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("blocked");
    expect(r.message).toMatch(/Budget cap: .* £15.00 a day \(£5.00 now \+ £10.00\), over its £12.00 cap/);
    expect(a.posts("campaigns")).toEqual([]);
    expect(db.tables.ads_launches).toEqual([]);
  });

  it("with no cap, needs the \"I understand there's no cap\" tick", async () => {
    db.tables.ads_products[0].apply_budget_cap = null;
    const a = amazonAccount();
    const p = await previewApiLaunch(INPUT, {}, opts(a));
    expect(p.check.needs).toEqual(["noCap"]);
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("blocked");
    expect(r.message).toMatch(/no daily budget cap/);
    expect(a.posts("campaigns")).toEqual([]);
    const ok = await launchInAmazon(INPUT, { noCap: true }, opts(a));
    expect(ok.status).toBe("created");
  });

  it("sends nothing while applying is switched off", async () => {
    db.tables.ads_settings = [{ key: "applyEnabled", value: 0 }];
    const a = amazonAccount();
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("blocked");
    expect(r.message).toMatch(/switched off/);
    expect(a.calls.filter((c) => c.method === "POST" && !c.path.endsWith("/list"))).toEqual([]);
  });
});

describe("launch in Amazon: a failure partway", () => {
  it("stops at the failing step, shows what was created and what failed, and archives everything it created", async () => {
    const a = amazonAccount({ refuse: (e, m, it) => (e === "keywords" && m === "POST" && it.keywordText === "pill case" ? "Keyword text is not allowed" : null) });
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("failed");
    expect(r.message).toMatch(/targeting: 2 of 9 not created \(pill case \(\w+\): Keyword text is not allowed\)/);
    const items = r.launch!.items;
    expect(items.filter((i) => i.kind === "campaign").every((i) => i.status === "created")).toBe(true);
    expect(items.filter((i) => i.kind === "keyword" && i.status === "error")).toHaveLength(2);
    // Negatives (the step after) never sent.
    expect(a.posts("negativeKeywords")).toEqual([]);
    expect(items.filter((i) => i.kind === "negativeKeyword").every((i) => i.status === "pending")).toBe(true);
    expect(r.launch!.status).toBe("failed");

    // Archive: refused without the tick, then every campaign it created archived.
    expect((await archiveLaunch(r.launch!.id, {}, opts(a))).status).toBe("blocked");
    const ar = await archiveLaunch(r.launch!.id, { archive: true }, opts(a));
    expect(ar.status).toBe("archived");
    const del = a.calls.filter((c) => c.path === "/sp/campaigns/delete");
    expect(del).toHaveLength(1);
    expect((del[0].body!.campaignIdFilter as { include: string[] }).include).toHaveLength(4);
    expect(live(a.store, "campaigns").map((c) => c.campaignId)).toEqual(["C1"]);
    expect(db.tables.ads_campaigns.filter((c) => c.id !== "u1").every((c) => c.archived === true && c.state === "archived")).toBe(true);
    expect(ar.launch!.items.filter((i) => i.amazon_id).every((i) => i.status === "archived")).toBe(true);
    expect(db.tables.ads_change_log.filter((l) => l.field === "state" && l.new_value === "archived")).toHaveLength(4);
  });

  it("retry sends only what isn't there yet: never a duplicate", async () => {
    let refuse = true;
    const a = amazonAccount({ refuse: (e, m) => (refuse && e === "keywords" && m === "POST" ? "Temporarily unavailable" : null) });
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("failed");
    refuse = false;
    const again = await retryLaunch(r.launch!.id, {}, opts(a));
    expect(again.status).toBe("created");
    expect(again.launch).toMatchObject({ status: "paused", created: 25 });
    expect(a.posts("campaigns")).toHaveLength(1);
    expect(a.posts("adGroups")).toHaveLength(1);
    expect(live(a.store, "campaigns")).toHaveLength(5);
    expect(live(a.store, "keywords")).toHaveLength(4);
    expect(live(a.store, "negativeKeywords")).toHaveLength(4);
    // A second retry has nothing to do.
    expect((await retryLaunch(r.launch!.id, {}, opts(a))).status).toBe("blocked");
    expect(db.tables.ads_change_log.filter((l) => l.field === "create")).toHaveLength(25);
  });

  it("a send whose answer was lost is looked up on the retry, not sent again", async () => {
    let lose = true;
    const a = amazonAccount({ lose: (e, m) => lose && e === "campaigns" && m === "POST" });
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("failed");
    expect(r.launch!.items.filter((i) => i.kind === "campaign").every((i) => i.status === "unknown")).toBe(true);
    // Amazon has them (the 500 came after they landed), and only once: a create is never resent after a 5xx.
    expect(a.posts("campaigns")).toHaveLength(1);
    const made = live(a.store, "campaigns").length;
    expect(made).toBe(1 + r.launch!.items.filter((i) => i.kind === "campaign").length);
    lose = false;
    const again = await retryLaunch(r.launch!.id, {}, opts(a));
    expect(again.status).toBe("created");
    expect(live(a.store, "campaigns")).toHaveLength(made);
    expect(a.posts("campaigns")).toHaveLength(1);
    expect(again.launch!.items.filter((i) => i.kind === "campaign").every((i) => i.status === "created" && i.amazon_id)).toBe(true);
  });
});

describe("launch in Amazon: a timeout", () => {
  it("a create that timed out is sent once, then looked up on the retry: no duplicate", async () => {
    let drop = true;
    const a = amazonAccount({ timeout: (e, m) => drop && e === "adGroups" && m === "POST" });
    const r = await launchInAmazon(INPUT, {}, opts(a));
    expect(r.status).toBe("failed");
    expect(a.posts("adGroups")).toHaveLength(1);
    expect(r.launch!.items.filter((i) => i.kind === "adGroup").every((i) => i.status === "unknown")).toBe(true);
    const groups = live(a.store, "adGroups").length;
    drop = false;
    const again = await retryLaunch(r.launch!.id, {}, opts(a));
    expect(again.status).toBe("created");
    expect(a.posts("adGroups")).toHaveLength(1);
    expect(live(a.store, "adGroups")).toHaveLength(groups);
  });
});

describe("launch in Amazon: enable and the plan", () => {
  it("enable switches each item to its launch state, campaigns last, and starts the 60-day plan that day", async () => {
    const a = amazonAccount();
    const r = await launchInAmazon(INPUT, {}, opts(a));
    const later = new Date("2026-12-22T09:00:00Z");
    const e = await enableLaunch(r.launch!.id, {}, opts(a, later));
    expect(e.status).toBe("enabled");
    const puts = a.calls.filter((c) => c.method === "PUT").map((c) => c.path);
    const enables = puts.slice(puts.indexOf("/sp/productAds"));
    expect(enables[enables.length - 1]).toBe("/sp/campaigns");
    expect(live(a.store, "campaigns").every((c) => c.state === "ENABLED")).toBe(true);
    expect(live(a.store, "keywords").every((k) => k.state === "ENABLED")).toBe(true);
    const loose = live(a.store, "targets").find((t) => (t.expression as { type: string }[])[0].type === "QUERY_BROAD_REL_MATCHES");
    expect(loose?.state).toBe("PAUSED");
    expect(db.tables.ads_campaigns.filter((c) => c.id !== "u1").every((c) => c.state === "enabled")).toBe(true);
    // The plan: from the enable date, not the creation or start date.
    const plan = db.tables.ads_launch_plans[0];
    expect(plan.start_date).toBe("2026-12-22");
    expect((plan.plan as { from: string }[])[0].from).toBe("2026-12-22");
    expect((plan.plan as { from: string }[])[1].from).toBe("2027-01-05");
    expect(db.tables.ads_products[0].phase).toBe("launch");
    expect(db.tables.ads_change_log.filter((l) => l.field === "state" && l.new_value === "enabled" && l.source === "launch").length).toBeGreaterThan(10);
    expect((await enableLaunch(r.launch!.id, {}, opts(a, later))).status).toBe("blocked");
  });

  it("enable checks the cap again (a campaign enabled meanwhile counts)", async () => {
    const a = amazonAccount();
    const r = await launchInAmazon(INPUT, {}, opts(a));
    a.store.campaigns.get("C1")!.budget = { budget: 25, budgetType: "DAILY" };
    const e = await enableLaunch(r.launch!.id, {}, opts(a));
    expect(e.status).toBe("blocked");
    expect(e.message).toMatch(/£35.00 a day/);
    expect(live(a.store, "campaigns").filter((c) => c.campaignId !== "C1").every((c) => c.state === "PAUSED")).toBe(true);
    expect(db.tables.ads_launch_plans).toEqual([]);
  });

  it("archiving an enabled launch removes its plan; a launch row can't be undone from the change log", async () => {
    const a = amazonAccount();
    const r = await launchInAmazon(INPUT, { paused: false }, opts(a));
    expect(db.tables.ads_launch_plans).toHaveLength(1);
    const u = await undoChange(String(db.tables.ads_change_log[0].id), { f: a.f, sleep: noSleep });
    expect(u.status).toBe("blocked");
    expect(u.message).toMatch(/archive the launch/);
    const ar = await archiveLaunch(r.launch!.id, { archive: true }, opts(a));
    expect(ar.status).toBe("archived");
    expect(db.tables.ads_launch_plans).toEqual([]);
    const list = await launches(ASIN);
    expect(list.map((l) => l.status)).toEqual(["archived"]);
  });
});
