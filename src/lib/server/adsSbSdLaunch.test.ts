import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { ADS_HOST, forgetAccessTokens, LWA_TOKEN_URL } from "../adsapi/client";
import type { SbLaunchInput, SdLaunchInput } from "../ads/sbsdLaunch";
import { archiveSbSd, checkModeration, createSbSd, enableSbSd, imageSize, previewSbSd, retrySbSd, sbsdLaunches, streamToFile, uploadAssetStream } from "./adsSbSdLaunch";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn(async () => ({ state: "sent" })) }));
vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: true })), emailConfigured: () => false, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
const ASIN = "B0TEST0001";
const NOW = new Date("2026-12-15T10:00:00Z");
const noSleep = async () => {};
/** Past what a JS number holds exactly: SD and SB v3 IDs must survive the round trip. */
const BIG = "123456789012345678";
let db: FakeDb;

const SB: SbLaunchInput = {
  adType: "SB", format: "productCollection", asin: ASIN, name: "SB - pill boxes", brandEntityId: "ENTITY1", brandName: "PillPal",
  asins: [ASIN, "B0TEST0002", "B0TEST0003"], headline: "Pill boxes for every week", logoAssetId: "amzn1.asset.LOGO:v1",
  landingPage: { type: "PRODUCT_LIST", asins: [ASIN, "B0TEST0002", "B0TEST0003"] },
  keywords: [{ text: "pill box", matchType: "exact", bid: 0.8 }, { text: "weekly pill organiser", matchType: "phrase", bid: 0.6 }],
  negatives: [{ text: "cheap", matchType: "negativePhrase" }], budget: 10, startDate: "2026-12-20",
};
const SD: SdLaunchInput = {
  adType: "SD", asin: ASIN, sku: "SKU-1", name: "SD - pill boxes", budget: 5, defaultBid: 0.5, startDate: "2026-12-20",
  targets: [{ type: "asin", asin: "B0COMP0001", bid: 0.6 }, { type: "category", categoryId: "2938", bid: 0.4 }],
  audiences: [{ type: "views", product: "exactProduct", lookback: 30, bid: 0.7 }],
};

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|REFRESH-SECRET-TOKEN"), profile_id: "4001794308679428", profile_name: "UK", profile_country: "UK", needs_reconnect: false, reconnect_reason: null }];
  db.tables.ads_settings = [{ key: "applyEnabled", value: 1 }];
  db.tables.ads_products = [{ asin: ASIN, title: "Pill organiser", phase: null, apply_bid_floor: null, apply_bid_ceiling: null, apply_budget_cap: 40 }];
  db.tables.ads_campaigns = [{ id: "u1", campaign_id: "C1", name: "Old exact", budget: 5, state: "enabled", asin: ASIN, archived: false, ad_type: "SP" }];
  for (const t of ["ads_launches", "ads_launch_items", "ads_change_log", "ads_ad_groups", "ads_product_ads", "ads_product_targets", "ads_keywords", "ads_negative_keywords", "ads_assets"]) db.tables[t] = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

/* ===================== a stateful SB and SD Amazon ===================== */

interface Seen { method: string; path: string; raw: string; body: unknown }
interface AmazonOpts {
  refuse?: (path: string, item: Record<string, unknown>) => string | null;
  /** Writes to this path land but the answer is lost (500 on every try). */
  lose?: (path: string) => boolean;
  moderation?: Record<string, unknown>;
  creativeStatus?: string;
}
const raw = (text: string, status = 200) => new Response(text, { status, headers: { "content-type": "application/json" } });
const json = (b: unknown, status = 200) => raw(JSON.stringify(b), status);

function amazon(o: AmazonOpts = {}) {
  const store: Record<string, Map<string, Record<string, unknown>>> = {};
  const of = (k: string) => (store[k] ??= new Map());
  of("sp").set("C1", { campaignId: "C1", state: "ENABLED", budget: { budget: 5, budgetType: "DAILY" } });
  const calls: Seen[] = [];
  let n = 0;
  const id = (big: boolean) => (big ? `${BIG.slice(0, -3)}${String(++n).padStart(3, "0")}` : `7000${++n}`);
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === LWA_TOKEN_URL) return json({ access_token: "ACCESS", expires_in: 3600 });
    if (url.startsWith("https://upload.example/")) { calls.push({ method, path: url, raw: "", body: null }); return new Response("", { status: 200 }); }
    const full = url.slice(ADS_HOST.length), [path, qs] = full.split("?");
    const text = typeof init?.body === "string" ? init.body : "";
    const body = text ? JSON.parse(text) : null;
    calls.push({ method, path: full, raw: text, body });
    if (o.lose?.(path) && method === "POST" && !path.endsWith("/list")) {
      // The write lands, the answer is lost.
      const list = Array.isArray(body) ? body : (Object.values(body as object)[0] as Record<string, unknown>[]);
      for (const it of list) of(path).set(id(path.startsWith("/sd")), { ...it, state: it.state ?? "enabled" });
      return json({ code: "INTERNAL" }, 500);
    }
    if (path === "/sp/campaigns/list") return json({ campaigns: [...of("sp").values()] });
    // SB v4
    const v4 = path.match(/^\/sb\/v4\/(campaigns|adGroups|ads)(\/list|\/delete|\/productCollection|\/video)?$/);
    if (v4) {
      const entity = v4[1], key = entity, idKey = entity === "ads" ? "adId" : entity === "adGroups" ? "adGroupId" : "campaignId", items = of(`/sb/v4/${entity}`);
      if (v4[2] === "/list") {
        const f2 = body as Record<string, { include: string[] }>;
        const out = [...items.entries()].map(([k, x]) => ({ ...x, [idKey]: k })).filter((x) =>
          (!f2.stateFilter || f2.stateFilter.include.includes(String(x.state))) && (!f2[`${idKey}Filter`] || f2[`${idKey}Filter`].include.includes(String(x[idKey])))
          && (!f2.campaignIdFilter || f2.campaignIdFilter.include.includes(String(x.campaignId))) && (!f2.adGroupIdFilter || f2.adGroupIdFilter.include.includes(String(x.adGroupId))));
        return json({ [key]: out });
      }
      if (v4[2] === "/delete") {
        const ids = (Object.values(body as object)[0] as { include: string[] }).include;
        for (const i of ids) { const x = items.get(i); if (x) x.state = "ARCHIVED"; }
        return json({ [key]: { success: ids.map((i, index) => ({ index, [idKey]: i })), error: [] } }, 207);
      }
      const list = (body as Record<string, Record<string, unknown>[]>)[key];
      const success: Record<string, unknown>[] = [], error: Record<string, unknown>[] = [];
      list.forEach((it, index) => {
        const why = o.refuse?.(path, it);
        if (why) { error.push({ index, errors: [{ errorType: "INVALID_ARGUMENT", message: why }] }); return; }
        if (method === "PUT") { const x = items.get(String(it[idKey])); if (x) Object.assign(x, it); success.push({ index, [idKey]: it[idKey] }); return; }
        const nid = id(false);
        items.set(nid, { ...it, ...(entity === "ads" ? { creative: { ...(it.creative as object), creativeStatus: o.creativeStatus ?? "SUBMITTED_FOR_MODERATION" } } : {}) });
        success.push({ index, [idKey]: nid });
      });
      return json({ [key]: { success, error } }, 207);
    }
    if (path === "/moderation/results") return json({ moderationResults: [o.moderation ?? { moderationStatus: "IN_PROGRESS", etaForModeration: "2026-12-18T10:00:00Z", policyViolations: [] }] });
    if (path === "/brands") return json([{ brandId: "B1", brandEntityId: "ENTITY1", brandRegistryName: "PillPal" }]);
    if (path === "/assets/upload") return json({ url: "https://upload.example/put/abc" });
    if (path === "/assets/register") return json({ assetId: "amzn1.asset.NEW", versionId: "v1" });
    // SB v3 keywords and SD: bare arrays, int64 IDs as JSON numbers.
    const arr = path.match(/^\/(sb\/keywords|sb\/negativeKeywords|sd\/campaigns|sd\/adGroups|sd\/productAds|sd\/targets)(?:\/(\d+))?$/);
    if (arr) {
      const items = of(`/${arr[1]}`), idKey = /keywords/i.test(arr[1]) ? "keywordId" : arr[1].endsWith("adGroups") ? "adGroupId" : arr[1].endsWith("productAds") ? "adId" : arr[1].endsWith("targets") ? "targetId" : "campaignId";
      const big = arr[1].startsWith("sd") || arr[1].startsWith("sb/");
      if (method === "GET") {
        const q = new URLSearchParams(qs ?? "");
        const has = (k: string, v: unknown) => !q.get(k) || q.get(k)!.split(",").includes(String(v));
        const out = [...items.entries()].filter(([k, x]) => has(`${idKey}Filter`, k) && has("campaignIdFilter", x.campaignId) && has("adGroupIdFilter", x.adGroupId) && has("stateFilter", x.state));
        return raw(`[${out.map(([k, x]) => JSON.stringify({ ...x, [idKey]: "__ID__" }).replace('"__ID__"', k)).join(",")}]`);
      }
      if (method === "DELETE") { const x = items.get(arr[2]!); if (x) x.state = "archived"; return raw(`{"code":"SUCCESS","${idKey}":${arr[2]}}`); }
      const parts = (body as Record<string, unknown>[]).map((it) => {
        const why = o.refuse?.(path, it);
        if (why) return JSON.stringify({ code: "INVALID_ARGUMENT", description: why });
        if (method === "PUT") { const k = String(it[idKey]); const x = items.get(k); if (x) Object.assign(x, it, { [idKey]: undefined }); return `{"code":"SUCCESS","${idKey}":${k}}`; }
        const nid = id(big);
        items.set(nid, { ...it, state: it.state ?? "enabled" });
        return `{"code":"SUCCESS","${idKey}":${nid}}`;
      });
      return raw(`[${parts.join(",")}]`, 207);
    }
    throw new Error(`unexpected ${method} ${full}`);
  }) as typeof fetch;
  return { f, calls, store, writes: () => calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/list") && !c.path.startsWith("/moderation") && !c.path.startsWith("/sp/")) };
}
const opts = (f: typeof fetch) => ({ f, sleep: noSleep, now: NOW });

/* ===================== Sponsored Brands ===================== */

describe("Sponsored Brands launch", () => {
  it("previews without sending anything: the tree, the creative, bids and budget against the cap", async () => {
    const a = amazon();
    const pv = await previewSbSd(SB, {}, opts(a.f));
    expect(a.writes()).toEqual([]);
    expect(pv.items.map((i) => i.kind)).toEqual(["sbCampaign", "sbAdGroup", "sbAd", "sbKeyword", "sbKeyword", "sbNegativeKeyword"]);
    expect(pv.items[0].body).toMatchObject({ state: "PAUSED", budget: 10, brandEntityId: "ENTITY1", costType: "CPC", startDate: "2026-12-20" });
    expect(pv.check.problems).toEqual([]);
    expect(pv.check.budgetNow).toBe(5);
    expect(pv.check.warnings.some((w) => /72 hours/.test(w))).toBe(true);
  });

  it("refuses a headline in capitals, too long, or with repeated punctuation, before anything is sent", async () => {
    const a = amazon();
    const r = await createSbSd({ ...SB, headline: "BEST PILL BOXES EVER!! BUY NOW BEFORE THEY ARE ALL GONE" }, {}, opts(a.f));
    expect(r.status).toBe("blocked");
    expect(r.message).toMatch(/50/);
    expect(r.message).toMatch(/capitals/);
    expect(r.message).toMatch(/Repeated punctuation/);
    expect(a.writes()).toEqual([]);
    expect(db.tables.ads_launches).toEqual([]);
  });

  it("refuses a product collection without 3 ASINs, a logo or a valid store page", async () => {
    const a = amazon();
    const r = await createSbSd({ ...SB, asins: [ASIN], logoAssetId: undefined, landingPage: { type: "STORE", url: "https://example.com/shop" } }, {}, opts(a.f));
    expect(r.status).toBe("blocked");
    expect(r.message).toMatch(/3 products/);
    expect(r.message).toMatch(/logo/);
    expect(r.message).toMatch(/Amazon Store/);
    expect(a.writes()).toEqual([]);
  });

  it("creates it paused, in order, with exact int64 IDs, logs it and keeps WS's tables in step; moderation read", async () => {
    const a = amazon();
    const r = await createSbSd(SB, {}, opts(a.f));
    expect(r.message).toBeNull();
    expect(r.status).toBe("created");
    expect(a.writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /sb/v4/campaigns", "POST /sb/v4/adGroups", "POST /sb/v4/ads/productCollection", "POST /sb/keywords", "POST /sb/negativeKeywords",
    ]);
    const camp = (a.writes()[0].body as { campaigns: Record<string, unknown>[] }).campaigns[0];
    expect(camp).toMatchObject({ state: "PAUSED", budgetType: "DAILY", brandEntityId: "ENTITY1" });
    const ad = (a.writes()[2].body as { ads: Record<string, unknown>[] }).ads[0];
    expect(ad).toMatchObject({ adGroupId: "70002", landingPage: { pageType: "PRODUCT_LIST" }, creative: { brandName: "PillPal", headline: "Pill boxes for every week", brandLogoAssetID: "amzn1.asset.LOGO:v1", asins: SB.asins } });
    expect(ad).not.toHaveProperty("format");
    // SB v3 keywords: bare array, lowercase match types, the IDs as numbers (here SB v4's string IDs aren't numeric, so the
    // keyword body is checked for shape; the int64 round trip is checked on SD).
    expect(a.writes()[3].raw).toContain('"matchType":"exact"');
    expect(a.writes()[4].raw).toContain('"matchType":"negativePhrase"');
    const launch = r.launch!;
    expect(launch.status).toBe("paused");
    expect(launch.created).toBe(6);
    expect(db.tables.ads_campaigns.find((c) => c.campaign_id === "70001")).toMatchObject({ ad_type: "SB", type: "Sponsored Brands", state: "paused", asins: SB.asins, ad_format: "productCollection" });
    expect(db.tables.ads_keywords).toHaveLength(2);
    expect(db.tables.ads_keywords[0]).toMatchObject({ match_type: "Exact", bid: 0.8 });
    expect(db.tables.ads_change_log.every((l) => l.source === "launch" && l.run_id === launch.id)).toBe(true);
    expect(db.tables.ads_change_log.map((l) => l.entity_type)).toContain("sbAds");
    expect(launch.moderation).toMatchObject({ state: "pending", eta: "2026-12-18T10:00:00Z" });
    expect(a.calls.some((c) => c.path === "/moderation/results")).toBe(true);
  });

  it("stops at a refused step, and a retry sends only what isn't there (never a duplicate)", async () => {
    let refuse = true;
    const a = amazon({ refuse: (p) => (refuse && p === "/sb/keywords" ? "Keyword is not allowed" : null) });
    const r = await createSbSd(SB, {}, opts(a.f));
    expect(r.status).toBe("failed");
    expect(r.message).toMatch(/keywords and targets: 2 of 2 not created/);
    expect(r.launch!.items.find((i) => i.kind === "sbNegativeKeyword")!.status).toBe("pending");
    refuse = false;
    const n = a.writes().length;
    const again = await retrySbSd(r.launch!.id, {}, opts(a.f));
    expect(again.status).toBe("created");
    expect(a.writes().slice(n).map((c) => c.path)).toEqual(["/sb/keywords", "/sb/negativeKeywords"]);
    expect(a.store["/sb/v4/campaigns"].size).toBe(1);
  });

  it("an answer lost after the campaign landed: the retry finds it at Amazon instead of creating another", async () => {
    let lose = true;
    const a = amazon({ lose: (p) => lose && p === "/sb/v4/campaigns" });
    const r = await createSbSd(SB, {}, opts(a.f));
    expect(r.status).toBe("failed");
    expect(r.launch!.items[0].status).toBe("unknown");
    lose = false;
    const again = await retrySbSd(r.launch!.id, {}, opts(a.f));
    expect(again.status).toBe("created");
    expect(a.store["/sb/v4/campaigns"].size).toBe(1);
  });

  it("budget cap: over it is refused; with no cap the tick is needed", async () => {
    const a = amazon();
    const over = await createSbSd({ ...SB, budget: 36 }, {}, opts(a.f));
    expect(over.status).toBe("blocked");
    expect(over.message).toMatch(/Budget cap: .*£41\.00 a day.*£40\.00 cap/);
    db.tables.ads_products[0].apply_budget_cap = null;
    const tick = await createSbSd(SB, {}, opts(a.f));
    expect(tick.message).toMatch(/cap/);
    expect(a.writes()).toEqual([]);
    expect((await createSbSd(SB, { noCap: true }, opts(a.f))).status).toBe("created");
  });

  it("bids outside the floor and ceiling are refused", async () => {
    const a = amazon();
    const r = await createSbSd({ ...SB, keywords: [{ text: "pill box", matchType: "exact", bid: 9 }] }, {}, opts(a.f));
    expect(r.status).toBe("blocked");
    expect(r.message).toMatch(/outside this product's/);
  });

  it("nothing goes with the kill switch off", async () => {
    db.tables.ads_settings = [{ key: "applyEnabled", value: 0 }];
    const a = amazon();
    const r = await createSbSd(SB, {}, opts(a.f));
    expect(r.status).toBe("blocked");
    expect(r.message).toMatch(/switched off/);
    expect(a.writes()).toEqual([]);
  });

  it("enable switches the campaign on; a rejected ad can't be enabled; archive needs the tick", async () => {
    const a = amazon();
    const r = await createSbSd(SB, {}, opts(a.f));
    const id = r.launch!.id;
    const en = await enableSbSd(id, {}, opts(a.f));
    expect(en.status).toBe("enabled");
    expect(a.calls.find((c) => c.method === "PUT" && c.path === "/sb/v4/campaigns")!.body).toEqual({ campaigns: [{ campaignId: "70001", state: "ENABLED" }] });
    expect(db.tables.ads_campaigns.find((c) => c.campaign_id === "70001")!.state).toBe("enabled");
    expect((await archiveSbSd(id, {}, opts(a.f))).status).toBe("blocked");
    const ar = await archiveSbSd(id, { archive: true }, opts(a.f));
    expect(ar.status).toBe("archived");
    expect(a.calls.some((c) => c.path === "/sb/v4/campaigns/delete")).toBe(true);
    expect(db.tables.ads_campaigns.find((c) => c.campaign_id === "70001")).toMatchObject({ state: "archived", archived: true });
    expect(ar.launch!.items.every((i) => i.status === "archived")).toBe(true);

    const b = amazon({ moderation: { moderationStatus: "REJECTED", policyViolations: [{ policyDescription: "Headline claims", violatingTextContents: [{ moderatedComponent: "HEADLINE" }] }] } });
    const r2 = await createSbSd({ ...SB, name: "SB two" }, {}, opts(b.f));
    expect(r2.launch!.moderation).toMatchObject({ state: "rejected", violations: ["Headline claims (HEADLINE)"] });
    const en2 = await enableSbSd(r2.launch!.id, {}, opts(b.f));
    expect(en2.status).toBe("blocked");
    expect(en2.message).toMatch(/moderation rejected/);
  });

  it("Check moderation reads the ad's status again", async () => {
    const a = amazon({ creativeStatus: "APPROVED_BY_MODERATION", moderation: { moderationStatus: "APPROVED" } });
    const r = await createSbSd(SB, {}, opts(a.f));
    const m = await checkModeration(r.launch!.id, opts(a.f));
    expect(m.status).toBe("checked");
    expect(m.launch!.moderation!.state).toBe("approved");
  });
});

/* ===================== Sponsored Display ===================== */

describe("Sponsored Display launch", () => {
  it("a product-targeting and a views-remarketing campaign, CPC, paused, with exact int64 IDs", async () => {
    const a = amazon();
    const r = await createSbSd(SD, {}, opts(a.f));
    expect(r.status).toBe("created");
    const w = a.writes();
    expect(w.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /sd/campaigns", "POST /sd/adGroups", "POST /sd/productAds", "POST /sd/targets"]);
    expect(w[0].body).toEqual([
      { name: "SD - pill boxes - product targeting", tactic: "T00020", budgetType: "daily", budget: 5, startDate: "20261220", costType: "cpc", state: "paused" },
      { name: "SD - pill boxes - views remarketing", tactic: "T00030", budgetType: "daily", budget: 5, startDate: "20261220", costType: "cpc", state: "paused" },
    ]);
    // The campaign ID Amazon gave (18 digits) goes back exactly, as a bare number.
    expect(w[1].raw).toMatch(new RegExp(`"campaignId":${BIG.slice(0, -3)}001[,}]`));
    expect(w[3].body).toEqual(expect.arrayContaining([
      expect.objectContaining({ expressionType: "manual", expression: [{ type: "asinSameAs", value: "B0COMP0001" }], bid: 0.6 }),
      expect.objectContaining({ expression: [{ type: "asinCategorySameAs", value: "2938" }] }),
      expect.objectContaining({ expression: [{ type: "views", value: [{ type: "exactProduct" }, { type: "lookback", value: "30" }] }], bid: 0.7 }),
    ]));
    const local = db.tables.ads_campaigns.filter((c) => c.ad_type === "SD");
    expect(local.map((c) => c.campaign_id)).toEqual([`${BIG.slice(0, -3)}001`, `${BIG.slice(0, -3)}002`]);
    expect(db.tables.ads_product_ads[0]).toMatchObject({ sku: "SKU-1", asin: ASIN });
    expect(db.tables.ads_product_targets).toHaveLength(3);
    expect(r.launch!.dailyBudget).toBe(10);
    expect(r.launch!.moderation ?? null).toBeNull();
  });

  it("the two campaigns' budgets count against the cap together", async () => {
    db.tables.ads_products[0].apply_budget_cap = 12;
    const a = amazon();
    const r = await createSbSd(SD, {}, opts(a.f));
    expect(r.status).toBe("blocked");
    expect(r.message).toMatch(/£15\.00 a day/);
  });

  it("enable and archive go to the SD endpoints", async () => {
    const a = amazon();
    const r = await createSbSd({ ...SD, audiences: [] }, {}, opts(a.f));
    expect((await enableSbSd(r.launch!.id, {}, opts(a.f))).status).toBe("enabled");
    const put = a.calls.find((c) => c.method === "PUT" && c.path === "/sd/campaigns")!;
    expect(put.raw).toBe(`[{"campaignId":${BIG.slice(0, -3)}001,"state":"enabled"}]`);
    expect((await archiveSbSd(r.launch!.id, { archive: true }, opts(a.f))).status).toBe("archived");
    expect(a.calls.some((c) => c.method === "DELETE" && c.path === `/sd/campaigns/${BIG.slice(0, -3)}001`)).toBe(true);
  });

  it("lists SB/SD launches apart from SP's", async () => {
    const a = amazon();
    await createSbSd(SD, {}, opts(a.f));
    db.tables.ads_launches.push({ id: "sp1", asin: ASIN, ad_type: "SP", status: "paused", created_at: "2026-12-01" });
    const list = await sbsdLaunches();
    expect(list.map((l) => l.ad_type)).toEqual(["SD"]);
  });
});

/* ===================== assets ===================== */

function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(64);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer);
  v.setUint32(16, w); v.setUint32(20, h);
  return b;
}

describe("asset upload", () => {
  it("reads PNG dimensions", () => {
    expect(imageSize(png(500, 400))).toEqual({ width: 500, height: 400 });
  });

  const streamOf = (...parts: Uint8Array[]) => new ReadableStream<Uint8Array>({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } });
  const tmpFiles = async () => (await readdir(tmpdir())).filter((f) => f.startsWith("ws-asset-"));

  it("refuses a logo under 400×400 without calling Amazon, and deletes the temp file", async () => {
    const a = amazon();
    const before = await tmpFiles();
    const r = await uploadAssetStream(streamOf(png(300, 300)), { name: "logo.png", mime: "image/png", kind: "logo", brandEntityId: "ENTITY1" }, opts(a.f));
    expect(r.asset).toBeNull();
    expect(r.problems.join()).toMatch(/at least 400×400/);
    expect(a.calls).toEqual([]);
    expect(await tmpFiles()).toEqual(before);
  });

  it("streams the file to a temp file and on to Amazon (a stream, not a buffer), registers it, deletes the file", async () => {
    const a = amazon();
    const before = await tmpFiles();
    let putBody: unknown = null, putInit: RequestInit | undefined;
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith("https://upload.example/")) { putBody = init?.body; putInit = init; await new Response(init!.body as BodyInit).arrayBuffer(); }
      return a.f(input, init);
    }) as typeof fetch;
    const r = await uploadAssetStream(streamOf(png(600, 600).subarray(0, 32), png(600, 600).subarray(32)), { name: "logo.png", mime: "image/png", kind: "logo", brandEntityId: "ENTITY1" }, opts(f));
    expect(r.problems).toEqual([]);
    expect(r.asset).toMatchObject({ status: "registered", amazon_asset_id: "amzn1.asset.NEW", amazon_version: "v1", width: 600, bytes: 64 });
    expect(a.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /assets/upload", "PUT https://upload.example/put/abc", "POST /assets/register"]);
    expect(putBody).toBeInstanceOf(ReadableStream);
    expect(putInit).toMatchObject({ duplex: "half", headers: { "Content-Type": "image/png", "Content-Length": "64" } });
    expect(a.calls[2].body).toMatchObject({ assetType: "IMAGE", assetSubTypeList: ["LOGO"], associatedSubEntityList: [{ brandEntityId: "ENTITY1" }] });
    expect(await tmpFiles()).toEqual(before);
  });

  it("stops reading past the size limit", async () => {
    const path = join(tmpdir(), "ws-test-cap");
    expect(await streamToFile(streamOf(new Uint8Array(10), new Uint8Array(10)), path, 15)).toBeNull();
    expect(await streamToFile(streamOf(new Uint8Array(10)), path, 15)).toBe(10);
    await rm(path, { force: true });
  });

  it("one upload at a time: a second while one runs is refused", async () => {
    const a = amazon();
    let release!: () => void;
    const slow = new ReadableStream<Uint8Array>({ async start(c) { c.enqueue(png(600, 600)); await new Promise<void>((r) => { release = r; }); c.close(); } });
    const first = uploadAssetStream(slow, { name: "a.png", mime: "image/png", kind: "logo", brandEntityId: "ENTITY1" }, opts(a.f));
    await new Promise((r) => setTimeout(r, 5));
    const second = await uploadAssetStream(streamOf(png(600, 600)), { name: "b.png", mime: "image/png", kind: "logo", brandEntityId: "ENTITY1" }, opts(a.f));
    expect(second).toMatchObject({ busy: true, asset: null });
    release();
    expect((await first).asset).not.toBeNull();
    // Free again afterwards.
    expect((await uploadAssetStream(streamOf(png(600, 600)), { name: "c.png", mime: "image/png", kind: "logo", brandEntityId: "ENTITY1" }, opts(a.f))).asset).not.toBeNull();
  });
});
