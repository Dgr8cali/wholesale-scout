import { describe, expect, it } from "vitest";
import { ADS_HOST } from "./client";
import { deleteBody, readMultiStatus, SP, spDelete, spList, type SpContext, type SpEntity } from "./sp";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

function recorder(answer: (path: string, body: Record<string, unknown>) => Response) {
  const calls: { method: string; path: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).slice(ADS_HOST.length), body = JSON.parse(String(init?.body));
    calls.push({ method: init?.method ?? "GET", path, headers: init?.headers as Record<string, string>, body });
    return answer(path, body);
  }) as unknown as typeof fetch;
  const ctx: SpContext = { env: { clientId: "cid", clientSecret: "x", redirectUri: "https://ws.example/cb" }, token: "T", profileId: "4001794308679428", f, sleep: async () => {} };
  return { ctx, calls };
}

/** Amazon's SP v3 delete requests, exactly: path, media type and ID-filter body. */
const DELETES: [SpEntity, string, string, Record<string, unknown>][] = [
  ["keywords", "/sp/keywords/delete", "application/vnd.spKeyword.v3+json", { keywordIdFilter: { include: ["185336686906605"] } }],
  ["negativeKeywords", "/sp/negativeKeywords/delete", "application/vnd.spNegativeKeyword.v3+json", { negativeKeywordIdFilter: { include: ["185336686906605"] } }],
  ["campaignNegativeKeywords", "/sp/campaignNegativeKeywords/delete", "application/vnd.spCampaignNegativeKeyword.v3+json", { campaignNegativeKeywordIdFilter: { include: ["185336686906605"] } }],
  ["targets", "/sp/targets/delete", "application/vnd.spTargetingClause.v3+json", { targetIdFilter: { include: ["185336686906605"] } }],
  ["negativeTargets", "/sp/negativeTargets/delete", "application/vnd.spNegativeTargetingClause.v3+json", { negativeTargetIdFilter: { include: ["185336686906605"] } }],
  ["campaignNegativeTargets", "/sp/campaignNegativeTargets/delete", "application/vnd.spCampaignNegativeTargetingClause.v3+json", { campaignNegativeTargetIdFilter: { include: ["185336686906605"] } }],
];

describe("deleting (how Undo takes back something created)", () => {
  it.each(DELETES)("%s: POST %s, %s, with its ID filter", async (entity, path, media, body) => {
    expect(deleteBody(entity, ["185336686906605"])).toEqual(body);
    const r = recorder(() => json({ [SP[entity].key]: { success: [{ index: 0, [SP[entity].successId]: "185336686906605" }], error: [] } }, 207));
    const [res] = await spDelete(r.ctx, entity, ["185336686906605"]);
    expect(res).toEqual({ ok: true, id: "185336686906605" });
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ method: "POST", path, body });
    expect(r.calls[0].headers["Content-Type"]).toBe(media);
    expect(r.calls[0].headers.Accept).toBe(media);
    expect(r.calls[0].headers["Amazon-Advertising-API-Scope"]).toBe("4001794308679428");
  });

  it("Amazon's validation error on a delete comes back as that item's error", async () => {
    const r = recorder(() => json({ code: "400", details: "1 validation error detected: Value null at 'negativeKeywordIdFilter' failed to satisfy constraint" }, 400));
    const [res] = await spDelete(r.ctx, "negativeKeywords", ["116681948965813"]);
    expect(res).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/negativeKeywordIdFilter/) });
  });
});

describe("listing by ID uses the same filters", () => {
  it.each(DELETES)("%s", async (entity, path, _media, body) => {
    const r = recorder(() => json({ [SP[entity].key]: [] }));
    await spList(r.ctx, entity, ["185336686906605"]);
    expect(r.calls[0]).toMatchObject({ method: "POST", path: path.replace("/delete", "/list"), body: { ...body, maxResults: 100 } });
  });
});

describe("success items carry the entity's own ID field", () => {
  it.each([
    ["negativeKeywords", "negativeKeywordId"], ["campaignNegativeKeywords", "campaignNegativeKeywordId"],
    ["negativeTargets", "targetId"], ["campaignNegativeTargets", "campaignNegativeTargetingClauseId"], ["keywords", "keywordId"],
  ] as [SpEntity, string][])("%s → %s", (entity, field) => {
    const s = SP[entity];
    expect(s.successId).toBe(field);
    expect(readMultiStatus({ [s.key]: { success: [{ index: 0, [field]: "N1", campaignId: "C1" }], error: [] } }, s.key, s.id, 1, 207, s.successId)).toEqual([{ ok: true, id: "N1" }]);
  });
});
