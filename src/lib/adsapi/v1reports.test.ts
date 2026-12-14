import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { AdsApiError } from "./client";
import { accountForProfile, createV1Report, downloadV1Parts, impressionShareBody, listAdsAccounts, parseImpressionShare, parseRows, retrieveV1Report, SHARE_TIME_FIELD, SP_AD_PRODUCT, v1Error } from "./v1reports";

/** Amazon's answer to WS's first request (13 Dec 2026), which had no time dimension. */
const NO_TIME_DIMENSION = "fields must contain exactly one time-related dimension (e.g. date.value)";

const env = { clientId: "cid", clientSecret: "s", redirectUri: "https://x" };
type Call = { url: string; init?: RequestInit };
const fake = (answers: (Response | (() => Response))[]) => {
  const calls: Call[] = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); const a = answers.shift()!; return typeof a === "function" ? a() : a; }) as unknown as typeof fetch;
  return { f, calls };
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

describe("Ads API v1 impression share report (Step 7.9)", () => {
  it("asks for the SP search term impression share and rank for one week, account-wide", () => {
    const b = impressionShareBody("amzn1.ads-account.g.abc", "2026-11-29", "2026-12-05");
    expect(b.accessRequestedAccounts).toEqual([{ advertiserAccountId: "amzn1.ads-account.g.abc" }]);
    expect(b.reports).toHaveLength(1);
    const r = b.reports[0];
    expect(r.periods).toEqual([{ datePeriod: { startDate: "2026-11-29", endDate: "2026-12-05" } }]);
    expect(r.query.fields).toEqual(["dateRange.value", "adProduct.value", "advertiserAccount.id", "searchTerm.value", "metric.impressionShare", "metric.impressionShareRank"]);
    // Exactly one time dimension (Amazon's 400016 otherwise).
    const TIME = /^(year|month|week|date|day|dayOfWeek|dayOfMonth|dateRange|hour)\./;
    expect(r.query.fields.filter((f) => TIME.test(f))).toEqual([SHARE_TIME_FIELD]);
    // No campaign, ad group or product field: Amazon says they're incompatible with the share.
    expect(r.query.fields.some((f) => /campaign|adGroup|advertisedProduct|placement|hour/i.test(f))).toBe(false);
    expect(r.query.filter.on).toEqual({ field: "adProduct.value", comparisonOperator: "EQUALS", not: false, values: ["SPONSORED_PRODUCTS"] });
  });

  it("reads a fraction file (every share ≤ 1) as ×100 and a percent file as is", () => {
    const frac = parseImpressionShare([
      { "searchTerm.value": "Pill Box", "metric.impressionShare": 0.256, "metric.impressionShareRank": 2, "adProduct.value": "SPONSORED_PRODUCTS" },
      { searchTerm: { value: "pill organiser" }, metric: { impressionShare: 0.04, impressionShareRank: 7 } },
    ]);
    expect(frac.scale).toBe("fraction");
    expect(frac.rows).toEqual([
      { term: "pill box", share: 25.6, rank: 2, rawShare: 0.256 },
      { term: "pill organiser", share: 4, rank: 7, rawShare: 0.04 },
    ]);
    const pct = parseImpressionShare([{ "searchTerm.value": "pill box", "metric.impressionShare": "25.6%", "metric.impressionShareRank": "2" }, { "searchTerm.value": "weekly pill box", "metric.impressionShare": 0.5 }]);
    expect(pct.scale).toBe("percent");
    expect(pct.rows.map((r) => [r.term, r.share])).toEqual([["pill box", 25.6], ["weekly pill box", 0.5]]);
  });

  it("merges a term that comes twice by its normalised text (larger share, better rank) and drops other ad products", () => {
    const { rows } = parseImpressionShare([
      { "searchTerm.value": "Pill-Box", "metric.impressionShare": 10, "metric.impressionShareRank": 5 },
      { "searchTerm.value": "pill box", "metric.impressionShare": 12, "metric.impressionShareRank": 6 },
      { "searchTerm.value": "pill box", "metric.impressionShare": 90, "adProduct.value": "SPONSORED_BRANDS" },
      { "searchTerm.value": "", "metric.impressionShare": 50 },
    ]);
    expect(rows).toEqual([{ term: "pill box", share: 12, rank: 5, rawShare: 12 }]);
  });

  it("reads JSON arrays, wrapped arrays and one object a line", () => {
    expect(parseRows('[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(parseRows('{"rows":[{"a":1},{"a":2}]}')).toEqual([{ a: 1 }, { a: 2 }]);
    expect(parseRows('{"a":1}\n{"a":2}\n')).toEqual([{ a: 1 }, { a: 2 }]);
    expect(parseRows("")).toEqual([]);
  });

  it("creates and retrieves through /adsApi/v1 with both client id headers; downloads pre-signed parts without auth", async () => {
    const part = gzipSync(Buffer.from(JSON.stringify([{ "searchTerm.value": "pill box", "metric.impressionShare": 0.3 }])));
    const { f, calls } = fake([
      json({ success: [{ index: 0, report: { reportId: "r-1", status: "PENDING" } }], error: [] }),
      json({ success: [{ report: { status: "PROCESSING" } }] }),
      json({ success: [{ report: { status: "COMPLETED", completedReportParts: [{ url: "https://s3.example/part-1" }] } }] }),
      json({ success: [{ report: { status: "FAILED", failureCode: "INVALID", failureReason: "bad field" } }] }),
      () => new Response(part, { status: 200 }),
    ]);
    expect(await createV1Report(env, "tok", impressionShareBody("acc", "2026-11-29", "2026-12-05"), f)).toBe("r-1");
    expect(await retrieveV1Report(env, "tok", "r-1", f)).toEqual({ status: "PROCESSING" });
    expect(await retrieveV1Report(env, "tok", "r-1", f)).toEqual({ status: "COMPLETED", urls: ["https://s3.example/part-1"] });
    expect(await retrieveV1Report(env, "tok", "r-1", f)).toEqual({ status: "FAILED", reason: "INVALID: bad field" });
    expect(await downloadV1Parts(["https://s3.example/part-1"], f)).toEqual([{ "searchTerm.value": "pill box", "metric.impressionShare": 0.3 }]);
    expect(calls[0].url).toBe("https://advertising-api-eu.amazon.com/adsApi/v1/create/reports");
    expect(calls[1].url).toBe("https://advertising-api-eu.amazon.com/adsApi/v1/retrieve/reports");
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ reportIds: ["r-1"] });
    const h = calls[0].init?.headers as Record<string, string>;
    expect(h["Amazon-Ads-ClientId"]).toBe("cid");
    expect(h["Amazon-Advertising-API-ClientId"]).toBe("cid");
    expect(calls[4].init).toBeUndefined(); // no token goes to the pre-signed link
    // Never an Amazon search page (AGENTS.md: no scraping).
    for (const c of calls) expect(c.url).not.toMatch(/amazon\.co\.uk|\/s\?k=|field-keywords/);
  });

  it("a refused request names Amazon's reason; no report id is an error", async () => {
    const { f } = fake([json({ message: "Not authorized for v1" }, 403), json({ success: [], error: [{ code: "BAD", message: "unknown field" }] }, 207)]);
    await expect(createV1Report(env, "tok", {}, f)).rejects.toThrow(/403.*Not authorized for v1/);
    await expect(createV1Report(env, "tok", {}, f)).rejects.toThrow(/unknown field/);
  });

  it("finds the ads account holding the UK profile through every page (an empty page with a nextToken included)", async () => {
    const { f, calls } = fake([
      json({ advertiserAccounts: [], nextToken: "t1" }),
      json({ advertiserAccounts: [{ advertiserAccountId: "amzn1.ads-account.g.us", alternateIds: [{ countryCode: "US", profileId: "111" }] }], nextToken: "t2" }),
      json({ advertiserAccounts: [{ advertiserAccountId: "amzn1.ads-account.g.eu", displayName: "EU", isGlobalAccount: true, alternateIds: [{ dspAdvertiserId: "9", region: "EU" }, { countryCode: "GB", entityId: "E1", profileId: 222 }] }] }),
    ]);
    const accts = await listAdsAccounts(env, "tok", f);
    expect(calls.map((c) => c.url)).toEqual(Array(3).fill("https://advertising-api-eu.amazon.com/adsApi/v1/query/advertiserAccounts"));
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ maxResults: 100, nextToken: "t1" });
    expect(accountForProfile(accts, "222")).toMatchObject({ adsAccountId: "amzn1.ads-account.g.eu", countryCodes: ["GB"], isGlobal: true });
    expect(accountForProfile(accts, "999")).toBeNull();
  });
});

describe("Amazon's Sponsored Products label (live file, 14 Dec 2026)", () => {
  it("keeps rows labelled \"Sponsored Products\" (with a space) and drops Sponsored Brands / Display", () => {
    expect(SP_AD_PRODUCT).toBe("Sponsored Products");
    const p = parseImpressionShare([
      { adProduct: { value: "Sponsored Products" }, searchTerm: { value: "dog seat belt restraint" }, metric: { impressionShare: 100, impressionShareRank: 1 } },
      { adProduct: { value: "Sponsored Brands" }, searchTerm: { value: "dog seat belt" }, metric: { impressionShare: 40 } },
      { adProduct: { value: "Sponsored Display" }, searchTerm: { value: "dog harness" }, metric: { impressionShare: 40 } },
    ]);
    expect(p.rows).toEqual([{ term: "dog seat belt restraint", share: 100, rank: 1, rawShare: 100 }]);
    expect(p).toMatchObject({ scale: "percent", otherProduct: 2, adProducts: ["Sponsored Products", "Sponsored Brands", "Sponsored Display"] });
  });
});

describe("the first live file (13 Dec 2026): 59 rows dropped as another ad product", () => {
  it("keeps rows whatever their Sponsored Products label, drops only Brands or Display, and reports the labels", () => {
    const p = parseImpressionShare([
      { adProduct: { value: "SPONSORED_PRODUCT" }, searchTerm: { value: "pill box" }, metric: { impressionShare: 0.1 } },
      { adProduct: { value: "sp" }, searchTerm: { value: "pill case" }, metric: { impressionShare: 0.2 } },
      { adProduct: { value: "SPONSORED_BRANDS" }, searchTerm: { value: "pill tray" }, metric: { impressionShare: 0.3 } },
      { adProduct: { value: "SPONSORED_DISPLAY" }, searchTerm: { value: "pill dish" }, metric: { impressionShare: 0.4 } },
    ]);
    expect(p.rows.map((r) => r.term)).toEqual(["pill box", "pill case"]);
    expect(p).toMatchObject({ fileRows: 4, otherProduct: 2, adProducts: ["SPONSORED_PRODUCT", "sp", "SPONSORED_BRANDS", "SPONSORED_DISPLAY"] });
  });
});

describe("Amazon's 400016 (no time dimension)", () => {
  it("keeps the HTTP status, Amazon's code and its words, as a plain body or an error list (207)", async () => {
    const plain = new Response(JSON.stringify({ code: "400016", message: NO_TIME_DIMENSION }), { status: 400 });
    const listed = new Response(JSON.stringify({ success: [], error: [{ index: 0, code: "400016", message: NO_TIME_DIMENSION }] }), { status: 207 });
    const answers = [plain, listed];
    const f = (async () => answers.shift()!) as unknown as typeof fetch;
    for (let i = 0; i < 2; i++) {
      const e = await createV1Report(env, "tok", impressionShareBody("acc", "2026-12-06", "2026-12-12"), f).then(() => null, (x: AdsApiError) => x);
      expect(e).toBeInstanceOf(AdsApiError);
      expect(e).toMatchObject({ status: 400, code: "400016" });
      expect(e?.message).toBe(`Requesting the impression share report failed (400 / 400016): ${NO_TIME_DIMENSION}`);
    }
    expect(v1Error(429, "", "x", "30")).toMatchObject({ status: 429, retryAfterS: 30, code: undefined });
  });
});
