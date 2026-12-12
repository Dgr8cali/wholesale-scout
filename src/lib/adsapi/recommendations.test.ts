import { describe, expect, it, vi } from "vitest";
import { keywordRecommendations } from "./recommendations";

const ctx = (f: typeof fetch) => ({ env: { clientId: "cid", clientSecret: "s", redirectUri: "r" }, token: "tok", profileId: "prof", f });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("Amazon Ads keyword recommendations", () => {
  it("asks for KEYWORDS_FOR_ASINS with v5 and turns its pence into pounds", async () => {
    const f = vi.fn(async () => json(200, { keywordTargetList: [{ keyword: "pill box", searchTermImpressionShare: 0.05, bidInfo: [{ matchType: "BROAD", rank: 19, bid: 46, suggestedBid: { rangeStart: 35, rangeMedian: 46, rangeEnd: 58 } }] }] }));
    const recs = await keywordRecommendations(ctx(f as unknown as typeof fetch), "B0H9ZKYYHZ");
    expect(recs).toEqual([{ keyword: "pill box", matchType: "broad", rank: 19, bid: 0.46, bidLow: 0.35, bidHigh: 0.58, impressionShare: 0.05, impressionRank: null }]);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://advertising-api-eu.amazon.com/sp/targets/keywords/recommendations");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/vnd.spkeywordsrecommendation.v5+json");
    expect(JSON.parse(init.body as string)).toMatchObject({ recommendationType: "KEYWORDS_FOR_ASINS", asins: ["B0H9ZKYYHZ"], locale: "en_GB" });
  });
  it("falls back to v4 when v5's media type is refused; other errors are the answer", async () => {
    const f = vi.fn().mockResolvedValueOnce(json(415, { message: "Unsupported media type" })).mockResolvedValueOnce(json(200, { keywordTargetList: [] }));
    expect(await keywordRecommendations(ctx(f as unknown as typeof fetch), "B0H9ZKYYHZ")).toEqual([]);
    expect(f).toHaveBeenCalledTimes(2);
    const g = vi.fn(async () => json(403, { message: "Forbidden" }));
    await expect(keywordRecommendations(ctx(g as unknown as typeof fetch), "B0H9ZKYYHZ")).rejects.toThrow("Amazon 403: Forbidden");
    expect(g).toHaveBeenCalledTimes(1);
  });
});
