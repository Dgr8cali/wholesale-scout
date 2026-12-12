/**
 * Sponsored Products keyword recommendations for an ASIN (POST /sp/targets/keywords/recommendations,
 * KEYWORDS_FOR_ASINS). Read-only: Amazon answers with suggestions; nothing in the account changes.
 * v5 first (theme-based suggested bids, in pence); v4 if Amazon refuses the v5 media type for the profile.
 */
import { ADS_HOST, AdsApiError, type AdsEnv } from "./client";
import { parseKeywordRecs, type KeywordRec } from "../keywords/finder";

const MEDIA = ["application/vnd.spkeywordsrecommendation.v5+json", "application/vnd.spkeywordsrecommendation.v4+json"];

export async function keywordRecommendations(ctx: { env: AdsEnv; token: string; profileId: string; f?: typeof fetch }, asin: string, max = 200): Promise<KeywordRec[]> {
  const f = ctx.f ?? fetch;
  let last: AdsApiError | null = null;
  for (const media of MEDIA) {
    const v5 = media.includes("v5");
    const body = { recommendationType: "KEYWORDS_FOR_ASINS", asins: [asin], maxRecommendations: max, sortDimension: "DEFAULT", locale: "en_GB", ...(v5 ? { bidsEnabled: true, biddingStrategy: "LEGACY_FOR_SALES" } : {}) };
    const res = await f(`${ADS_HOST}/sp/targets/keywords/recommendations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.token}`, "Amazon-Advertising-API-ClientId": ctx.env.clientId, "Amazon-Advertising-API-Scope": ctx.profileId, "Content-Type": media, Accept: media },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    // v5's suggested bids are in the currency's minor unit (pence): 45 = £0.45 (seen live, 12 Dec 2026).
    if (res.ok) return parseKeywordRecs(json, { minorUnits: v5 });
    const msg = (json as { message?: string; details?: string; code?: string } | null);
    last = new AdsApiError(`Amazon ${res.status}: ${msg?.message ?? msg?.details ?? msg?.code ?? "no detail"}`, res.status);
    // Only a media-type or version refusal moves on to v4; anything else is the answer.
    if (![400, 406, 415].includes(res.status)) break;
  }
  throw last ?? new Error("No answer from Amazon Ads");
}
