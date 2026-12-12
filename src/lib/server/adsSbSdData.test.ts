/** SB and SD data, read-only: the structure read, the reports stored with their ad type, which reports the daily pull asks for. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "../adsapi/crypto";
import { ADS_HOST, forgetAccessTokens, LWA_TOKEN_URL } from "../adsapi/client";
import { activeKinds } from "./adsApiPulls";
import { storeApiReport } from "./adsApiStore";
import { readSbSdStructure } from "./adsSbSd";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn(async () => ({ state: "off" })) }));
vi.mock("./email", () => ({ sendEmail: vi.fn(async () => ({ sent: true })), emailConfigured: () => false, appUrl: () => "https://ws.example", escapeHtml: (s: string) => s }));

const ENV = { ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "client-secret-value", ADS_REDIRECT_URI: "https://ws.example/api/ads/callback" };
let db: FakeDb;

beforeEach(() => {
  Object.assign(process.env, ENV);
  forgetAccessTokens();
  db = new FakeDb();
  __setDbForTests(db);
  db.tables.ads_connection = [{ id: 1, refresh_token_enc: encryptToken("Atzr|REFRESH-SECRET-TOKEN"), profile_id: "4001794308679428", profile_name: "UK", profile_country: "UK", needs_reconnect: false, reconnect_reason: null }];
  db.tables.ads_campaigns = [{ id: "u1", campaign_id: "C1", name: "SP exact", type: "Sponsored Products", ad_type: "SP", asin: "B0TEST0001", asin_source: "product_ad", archived: false }];
  for (const t of ["ads_ad_groups", "ads_keywords", "ads_negative_keywords", "ads_product_targets", "ads_product_ads", "ads_imports", "ads_sb_purchased", "ads_api_daily", "ads_daily"]) db.tables[t] = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; vi.restoreAllMocks(); });

function amazon() {
  const calls: { method: string; path: string }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === LWA_TOKEN_URL) return new Response(JSON.stringify({ access_token: "A", expires_in: 3600 }));
    const full = url.slice(ADS_HOST.length), path = full.split("?")[0];
    calls.push({ method, path: full });
    if (method !== "GET" && !path.endsWith("/list")) throw new Error(`a write during a read: ${method} ${full}`);
    const body = (x: unknown) => new Response(typeof x === "string" ? x : JSON.stringify(x));
    switch (path) {
      case "/sb/v4/campaigns/list": return body({ campaigns: [{ campaignId: "900", name: "SB brand", state: "ENABLED", budget: 12, budgetType: "DAILY", costType: "CPC" }] });
      case "/sb/v4/ads/list": return body({ ads: [{ adId: "910", campaignId: "900", adGroupId: "901", creative: { type: "PRODUCT_COLLECTION", asins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"] }, landingPage: { asins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"] } }] });
      case "/sb/v4/adGroups/list": return body({ adGroups: [{ adGroupId: "901", campaignId: "900", name: "g", state: "ENABLED" }] });
      case "/sb/keywords": return body(`[{"keywordId":500000000000000003,"campaignId":900,"adGroupId":901,"keywordText":"pill box","matchType":"exact","bid":0.6,"state":"enabled"}]`);
      case "/sb/negativeKeywords": return body("[]");
      case "/sb/targets/list": return body({ targets: [] });
      case "/sd/campaigns": return body(`[{"campaignId":600000000000000001,"name":"SD comp","state":"enabled","budget":5,"budgetType":"daily","tactic":"T00020","costType":"cpc"}]`);
      case "/sd/productAds": return body(`[{"adId":600000000000000004,"campaignId":600000000000000001,"adGroupId":600000000000000002,"asin":"B0TEST0001","sku":"SKU-1","state":"enabled"}]`);
      case "/sd/adGroups": return body(`[{"adGroupId":600000000000000002,"campaignId":600000000000000001,"name":"g","defaultBid":0.5,"state":"enabled"}]`);
      case "/sd/targets": return body(`[{"targetId":600000000000000003,"adGroupId":600000000000000002,"state":"enabled","bid":0.4,"expression":[{"type":"asinSameAs","value":"B0COMP0001"}]}]`);
    }
    throw new Error(`unexpected ${method} ${full}`);
  }) as typeof fetch;
  return { f, calls };
}

describe("the SB/SD structure read", () => {
  it("reads campaigns, ads, ad groups, keywords and targets without writing anything; stores them with their ad type", async () => {
    const a = amazon();
    const r = await readSbSdStructure({ f: a.f, now: new Date("2026-12-15T06:00:00Z") });
    expect(r.errors).toEqual([]);
    expect(r.sb).toEqual({ campaigns: 1, keywords: 1, targets: 0 });
    expect(r.sd).toEqual({ campaigns: 1, targets: 1 });
    const sb = db.tables.ads_campaigns.find((c) => c.campaign_id === "900")!;
    expect(sb).toMatchObject({ ad_type: "SB", type: "Sponsored Brands", asins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"], ad_format: "product_collection", cost_type: "cpc" });
    // Several products: not mapped to one; the split is by sales share.
    expect(sb.asin ?? null).toBeNull();
    const sd = db.tables.ads_campaigns.find((c) => c.campaign_id === "600000000000000001")!;
    expect(sd).toMatchObject({ ad_type: "SD", asin: "B0TEST0001", ad_format: "T00020" });
    expect(db.tables.ads_keywords).toEqual([expect.objectContaining({ keyword_id: "500000000000000003", keyword_text: "pill box", match_type: "Exact", bid: 0.6, campaign: sb.id })]);
    expect(db.tables.ads_product_targets).toEqual([expect.objectContaining({ target_id: "600000000000000003", campaign: sd.id, bid: 0.4 })]);
    expect(db.tables.ads_product_ads).toEqual([expect.objectContaining({ ad_id: "600000000000000004", sku: "SKU-1" })]);
    expect(db.tables.ads_connection[0].structure_read_at).toBe("2026-12-15T06:00:00.000Z");
  });

  it("the daily pull asks for SB and SD reports only once the account has such campaigns", async () => {
    expect((await activeKinds()).some((k) => k.startsWith("sb_") || k.startsWith("sd_"))).toBe(false);
    await readSbSdStructure({ f: amazon().f });
    const kinds = await activeKinds();
    expect(kinds).toEqual(expect.arrayContaining(["campaigns", "sb_campaigns", "sb_search_terms", "sb_targeting", "sb_purchased_products", "sd_campaigns", "sd_targeting", "sd_advertised_products"]));
  });
});

describe("SB/SD reports stored", () => {
  it("SB purchased products: summed per campaign and ASIN, for the spend split", async () => {
    const win = { from: "2026-11-15", to: "2026-12-14" };
    await storeApiReport("sb_purchased_products", [
      { campaignId: "900", campaignName: "SB brand", purchasedAsin: "B0TEST0001", orders14d: 2, sales14d: 24, unitsSold14d: 2 },
      { campaignId: "900", campaignName: "SB brand", purchasedAsin: "B0TEST0001", orders14d: 1, sales14d: 12, unitsSold14d: 1 },
      { campaignId: "900", campaignName: "SB brand", purchasedAsin: "B0TEST0002", orders14d: 1, sales14d: 10, unitsSold14d: 1 },
    ], win);
    const camp = db.tables.ads_campaigns.find((c) => c.campaign_id === "900")!;
    expect(camp).toMatchObject({ ad_type: "SB" });
    expect(db.tables.ads_sb_purchased.map((r) => [r.asin, r.orders, r.sales])).toEqual([["B0TEST0001", 3, 36], ["B0TEST0002", 1, 10]]);
  });
});
