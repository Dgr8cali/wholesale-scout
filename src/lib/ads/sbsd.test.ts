import { describe, expect, it } from "vitest";
import { parseJson } from "../adsapi/client";
import { parseSbPurchased, parseSbSdTargeting, parseSbSearchTerms, parseSdAdvertised, REPORTS, reportAdType, windowFor } from "../adsapi/reports";
import { toNative } from "../adsapi/sbsd";
import { toJson } from "../adsapi/sp";
import { adTypeOf, campaignShares, spreadRows, splitByType, tagAdType } from "./adType";
import type { BulkChange } from "./bulk";
import {
  assetProblems, checkSbSd, headlineProblems, readModeration, sbInputProblems, sbItems, sdItems,
  type SbLaunchInput, type SdLaunchInput,
} from "./sbsdLaunch";

const SB: SbLaunchInput = {
  adType: "SB", format: "productCollection", asin: "B0TEST0001", name: "SB test", brandEntityId: "E1", brandName: "PillPal",
  asins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"], headline: "Pill boxes for every week", logoAssetId: "a:1",
  landingPage: { type: "PRODUCT_LIST", asins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"] },
  keywords: [{ text: "pill box", matchType: "exact", bid: 0.8 }], budget: 10, startDate: "2026-12-20",
};
const SD: SdLaunchInput = {
  adType: "SD", asin: "B0TEST0001", sku: "SKU", name: "SD test", budget: 5, defaultBid: 0.5, startDate: "2026-12-20",
  targets: [{ type: "asin", asin: "B0COMP0001", bid: 0.6 }], audiences: [],
};
const LIMITS = { floor: 0.2, ceiling: 2, budgetCap: 30 };

describe("SB creative rules", () => {
  it("passes a plain headline", () => {
    expect(headlineProblems("Pill boxes for every week")).toEqual({ problems: [], warnings: [] });
  });
  it("refuses over 50 characters, all caps, repeated or excessive punctuation, links", () => {
    expect(headlineProblems("x".repeat(51)).problems.join()).toMatch(/51 characters/);
    expect(headlineProblems("BEST PILL BOX").problems.join()).toMatch(/capitals/);
    expect(headlineProblems("Pill boxes!!").problems.join()).toMatch(/Repeated punctuation/);
    expect(headlineProblems("Great! Pill boxes! Now").problems.join()).toMatch(/More than one exclamation/);
    expect(headlineProblems("Visit www.pillpal.co.uk").problems.join()).toMatch(/links/);
    expect(headlineProblems("").problems).toEqual(["Write the headline"]);
  });
  it("warns on claims and offers Amazon usually rejects", () => {
    expect(headlineProblems("The #1 pill box").warnings.join()).toMatch(/#1/);
    expect(headlineProblems("Pill boxes 20% off").warnings.join()).toMatch(/discounts/);
  });
  it("checks the logo and the video against Amazon's specs", () => {
    expect(assetProblems("logo", { mime: "image/png", bytes: 500_000, width: 400, height: 400 })).toEqual([]);
    expect(assetProblems("logo", { mime: "image/gif", bytes: 2_000_000, width: 300, height: 300 })).toHaveLength(3);
    expect(assetProblems("video", { mime: "video/mp4", bytes: 50e6, width: 1920, height: 1080, seconds: 30 })).toEqual([]);
    expect(assetProblems("video", { mime: "video/mp4", bytes: 50e6, width: 1080, height: 1920, seconds: 60 }).join()).toMatch(/16:9.*|6 to 45/);
  });
  it("needs 3 ASINs, a logo and a landing page for a product collection; 1 ASIN and a video for video", () => {
    expect(sbInputProblems(SB).problems).toEqual([]);
    const pc = sbInputProblems({ ...SB, asins: ["B0TEST0001"], logoAssetId: undefined, landingPage: { type: "PRODUCT_LIST", asins: ["B0TEST0001"] } }).problems.join(" | ");
    expect(pc).toMatch(/3 products/);
    expect(pc).toMatch(/logo/);
    expect(pc).toMatch(/at least 3 ASINs/);
    const v = sbInputProblems({ ...SB, format: "video", videoAssetId: undefined }).problems.join(" | ");
    expect(v).toMatch(/advertises 1 product/);
    expect(v).toMatch(/video/);
    expect(sbInputProblems({ ...SB, brandName: "x".repeat(31) }).problems.join()).toMatch(/30 characters/);
    expect(sbInputProblems({ ...SB, keywords: [{ text: "a", matchType: "exact", bid: 1 }, { text: " A ", matchType: "exact", bid: 1 }] }).problems.join()).toMatch(/twice/);
  });
});

describe("SB/SD items and checks", () => {
  it("SB: campaign paused, the rest enabled; the ad's creative and landing page as Amazon wants them", () => {
    const it = sbItems(SB, true);
    expect(it.map((i) => i.kind)).toEqual(["sbCampaign", "sbAdGroup", "sbAd", "sbKeyword"]);
    expect(it[0].body.state).toBe("PAUSED");
    expect(it[2].body).toMatchObject({ landingPage: { pageType: "PRODUCT_LIST", asins: SB.asins }, creative: { headline: SB.headline, brandLogoAssetID: "a:1" } });
    expect(sbItems({ ...SB, format: "video", videoAssetId: "v:1" }, false)[2].body).toMatchObject({ creative: { asins: SB.asins, videoAssetIds: ["v:1"] } });
  });
  it("SD: one campaign per tactic, CPC, start date as YYYYMMDD, views audiences on T00030", () => {
    const it = sdItems({ ...SD, audiences: [{ type: "views", product: "similarProduct", lookback: 14, bid: 0.4 }] }, true);
    expect(it.filter((i) => i.kind === "sdCampaign").map((i) => i.body.tactic)).toEqual(["T00020", "T00030"]);
    expect(it[0].body).toMatchObject({ costType: "cpc", startDate: "20261220", state: "paused" });
    expect(it.at(-1)!.body.expression).toEqual([{ type: "views", value: [{ type: "similarProduct" }, { type: "lookback", value: "14" }] }]);
  });
  it("budget against the cap, bids against floor and ceiling, the no-cap tick", () => {
    const ok = checkSbSd(SB, sbItems(SB, true), LIMITS, 15, { today: "2026-12-15" });
    expect(ok.problems).toEqual([]);
    expect(checkSbSd(SB, sbItems(SB, true), LIMITS, 25, { today: "2026-12-15" }).problems.join()).toMatch(/£35\.00 a day.*£30\.00 cap/);
    expect(checkSbSd(SB, sbItems(SB, true), { ...LIMITS, budgetCap: null }, 0, { today: "2026-12-15" }).needs).toEqual(["noCap"]);
    expect(checkSbSd(SB, sbItems(SB, true), { ...LIMITS, budgetCap: null }, 0, { today: "2026-12-15", noCap: true }).needs).toEqual([]);
    const hi = { ...SB, keywords: [{ text: "x", matchType: "exact" as const, bid: 3 }] };
    expect(checkSbSd(hi, sbItems(hi, true), LIMITS, 0, { today: "2026-12-15" }).problems.join()).toMatch(/floor and ceiling/);
    expect(checkSbSd(SB, sbItems(SB, true), LIMITS, 0, { today: "2026-12-25" }).problems.join()).toMatch(/in the past/);
  });
  it("reads moderation results", () => {
    expect(readModeration("SUBMITTED_FOR_MODERATION").state).toBe("pending");
    expect(readModeration(null, { moderationStatus: "APPROVED", etaForModeration: "x" })).toMatchObject({ state: "approved", eta: "x" });
    expect(readModeration("PUBLISHED").state).toBe("live");
    expect(readModeration(null, { moderationStatus: "REJECTED", policyViolations: [{ policyDescription: "Prohibited claims" }] })).toMatchObject({ state: "rejected", violations: ["Prohibited claims"] });
  });
});

describe("ad types and the spend split", () => {
  it("names the ad type from the campaign's type", () => {
    expect(adTypeOf("Sponsored Brands")).toBe("SB");
    expect(adTypeOf("Sponsored Display")).toBe("SD");
    expect(adTypeOf("Sponsored Products")).toBe("SP");
    expect(adTypeOf(null)).toBe("SP");
  });
  it("splits an SB campaign showing several products by each one's attributed sales, else equally", () => {
    const camps = [
      { id: "sp", asin: "A1", ad_type: "SP" },
      { id: "sb", asin: null, asins: ["A1", "A2"], ad_type: "SB" },
      { id: "sb0", asin: null, asins: ["A1", "A2", "A3"], ad_type: "SB" },
      { id: "none", asin: null, asins: [], ad_type: "SB" },
    ];
    const s = campaignShares(camps, [{ campaign: "sb", asin: "A1", sales: 30 }, { campaign: "sb", asin: "A2", sales: 10 }, { campaign: "sb", asin: "ZZ", sales: 99 }]);
    expect(s.get("sp")).toEqual([{ asin: "A1", share: 1, basis: "single" }]);
    expect(s.get("sb")).toEqual([{ asin: "A1", share: 0.75, basis: "sales" }, { asin: "A2", share: 0.25, basis: "sales" }]);
    expect(s.get("sb0")!.map((x) => [x.share, x.basis])).toEqual([[1 / 3, "equal"], [1 / 3, "equal"], [1 / 3, "equal"]]);
    expect(s.has("none")).toBe(false);
    const spread = spreadRows([{ campaign: "sb", cost: 20, sales: 40 }, { campaign: "none", cost: 5, sales: 0 }], s);
    expect(spread.map((r) => [r.asin, r.cost, r.sales])).toEqual([["A1", 15, 30], ["A2", 5, 10], [null, 5, 0]]);
  });
  it("splits a product's spend, sales and ACoS by ad type", () => {
    const t = splitByType([{ campaign: "sp", cost: 10, sales: 50 }, { campaign: "sb", cost: 6, sales: 12 }, { campaign: "sd", cost: 2, sales: 0 }], new Map([["sp", "SP"], ["sb", "SB"], ["sd", "SD"]]));
    expect(t.SP).toMatchObject({ cost: 10, sales: 50, acos: 0.2 });
    expect(t.SB).toMatchObject({ cost: 6, sales: 12, acos: 0.5 });
    expect(t.SD).toMatchObject({ cost: 2, sales: 0, acos: null });
  });
});

describe("rules on SB and SD: proposing only what the API allows", () => {
  const types = new Map<string, "SP" | "SB" | "SD">([["c-sp", "SP"], ["c-sb", "SB"], ["c-sd", "SD"]]);
  it("SP proposals pass untouched", () => {
    const ch = [{ kind: "keyword_bid", campaignId: "c-sp", keywordId: "k", bid: 1 }] as unknown as BulkChange[];
    expect(tagAdType("bid_up", ch, types)).toEqual({ changes: ch, adType: "SP" });
  });
  it("SB keyword bids, SD target bids, budgets and pauses are tagged; harvest and placements aren't raised", () => {
    const sb = tagAdType("bid_down", [{ kind: "keyword_bid", campaignId: "c-sb", keywordId: "k", bid: 0.4 }] as unknown as BulkChange[], types);
    expect(sb).toMatchObject({ adType: "SB", changes: [{ adType: "SB" }] });
    expect(tagAdType("budget", [{ kind: "campaign_budget", campaignId: "c-sd", budget: 8 }] as unknown as BulkChange[], types)).toMatchObject({ adType: "SD" });
    expect(tagAdType("pause", [{ kind: "target_state", campaignId: "c-sd", targetId: "t", state: "paused" }] as unknown as BulkChange[], types)).toMatchObject({ adType: "SD" });
    expect(tagAdType("harvest", [{ kind: "create_keyword", campaignId: "c-sb" }] as unknown as BulkChange[], types)).toEqual({ drop: "harvest doesn't run on SB" });
    expect("drop" in tagAdType("bid_up", [{ kind: "keyword_bid", campaignId: "c-sd", keywordId: "k", bid: 1 }] as unknown as BulkChange[], types)).toBe(true);
  });
  it("SB negatives only at ad-group level as text; SD gets no negatives from a rule", () => {
    expect(tagAdType("negative", [{ kind: "create_negative", campaignId: "c-sb", adGroupId: "g", text: "cheap", matchType: "negativeExact" }] as unknown as BulkChange[], types)).toMatchObject({ adType: "SB" });
    expect("drop" in tagAdType("negative", [{ kind: "create_negative", campaignId: "c-sb", text: "cheap" }] as unknown as BulkChange[], types)).toBe(true);
    expect("drop" in tagAdType("negative", [{ kind: "create_negative", campaignId: "c-sd", adGroupId: "g", text: "cheap" }] as unknown as BulkChange[], types)).toBe(true);
  });
});

describe("SB/SD edits as Amazon wants them", () => {
  it("SB v4 campaign budget and state: uppercase, the budget a number", () => {
    expect(toNative("sbCampaigns", "PUT", { campaignId: "123", budget: { budget: 12 }, state: "paused" })).toEqual({ campaignId: "123", state: "PAUSED", budget: 12 });
  });
  it("SB v3 keyword bid: lowercase, exact int64 IDs from the live keyword", () => {
    const body = toNative("sbKeywords", "PUT", { keywordId: "123456789012345678", bid: 0.55 }, { campaignId: "223456789012345678", adGroupId: "323456789012345678" });
    expect(toJson([body])).toBe('[{"keywordId":123456789012345678,"campaignId":223456789012345678,"adGroupId":323456789012345678,"bid":0.55}]');
  });
  it("SB negative keyword and SD negative target creation", () => {
    expect(toJson([toNative("sbNegativeKeywords", "POST", { campaignId: "1", adGroupId: "2", keywordText: "cheap", matchType: "NEGATIVE_EXACT" })])).toBe('[{"campaignId":1,"adGroupId":2,"keywordText":"cheap","matchType":"negativeExact"}]');
    expect(toNative("sdNegativeTargets", "POST", { adGroupId: "9", expression: [{ type: "ASIN_SAME_AS", value: "B0COMP0001" }] })).toMatchObject({ state: "enabled", expressionType: "manual", expression: [{ type: "asinSameAs", value: "B0COMP0001" }] });
  });
  it("SD target state and bid", () => {
    expect(toJson([toNative("sdTargets", "PUT", { targetId: "123456789012345678", state: "PAUSED", bid: 0.3 })])).toBe('[{"targetId":123456789012345678,"state":"paused","bid":0.3}]');
  });
  it("big IDs in Amazon's answers stay exact", () => {
    expect(parseJson('[{"code":"SUCCESS","keywordId":123456789012345678,"bid":0.5}]')).toEqual([{ code: "SUCCESS", keywordId: "123456789012345678", bid: 0.5 }]);
  });
});

describe("SB and SD reports", () => {
  it("requests SB and SD with their ad product and the windows they allow", () => {
    expect(reportAdType("sb_campaigns")).toBe("SB");
    expect(reportAdType("sd_targeting")).toBe("SD");
    expect(reportAdType("campaigns")).toBe("SP");
    expect(REPORTS.sb_search_terms.adProduct).toBe("SPONSORED_BRANDS");
    expect(REPORTS.sd_advertised_products.adProduct).toBe("SPONSORED_DISPLAY");
    const w = windowFor("sb_purchased_products", "daily", new Date("2026-12-15T10:00:00Z"));
    expect((Date.parse(w.to) - Date.parse(w.from)) / 86_400_000).toBeLessThanOrEqual(31);
  });
  it("parses SB search terms, SB keywords and targets, SD targets, purchased products and SD products", () => {
    expect(parseSbSearchTerms([{ date: "2026-12-14", campaignId: 1, adGroupId: 2, keywordId: 3, keywordText: "pill box", matchType: "EXACT", searchTerm: "Pill Box Weekly", impressions: 100, clicks: 4, cost: 2, purchases: 1, sales: 12 }])[0])
      .toMatchObject({ campaignId: "1", keywordText: "pill box", matchType: "Exact", term: "pill box weekly", orders: 1, sales: 12 });
    const t = parseSbSdTargeting([
      { campaignId: 1, adGroupId: 2, keywordId: 3, keywordText: "pill box", matchType: "BROAD", keywordBid: 0.7, clicks: 1, cost: 1, purchases: 0, sales: 0 },
      { campaignId: 1, adGroupId: 2, targetingId: 4, targetingText: "asin=\"B0COMP0001\"", targetingType: "TARGETING_EXPRESSION", clicks: 2, cost: 1, purchases: 1, sales: 9 },
    ]);
    expect(t.keywords).toEqual([expect.objectContaining({ id: "3", text: "pill box", matchType: "Broad", bid: 0.7 })]);
    expect(t.targets).toEqual([expect.objectContaining({ id: "4", expression: "asin=\"B0COMP0001\"", orders: 1, sales: 9 })]);
    expect(parseSbPurchased([{ campaignId: 1, purchasedAsin: "b0test0002", orders14d: 2, sales14d: 24, unitsSold14d: 3 }])).toEqual([{ campaignId: "1", campaignName: "1", asin: "B0TEST0002", orders: 2, sales: 24, units: 3 }]);
    expect(parseSdAdvertised([{ campaignId: 1, adGroupId: 2, promotedAsin: "B0TEST0001", promotedSku: "SKU", clicks: 5, cost: 3, purchases: 1, sales: 12 }])[0]).toMatchObject({ asin: "B0TEST0001", sku: "SKU", cost: 3, orders: 1 });
  });
});
