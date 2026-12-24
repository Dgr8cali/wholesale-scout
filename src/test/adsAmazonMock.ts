/** A mocked Amazon Ads API for the apply tests (adsApply, adsAuto). Test-only. */
import { ADS_HOST, LWA_TOKEN_URL } from "../lib/adsapi/client";

export const ACCESS = "ACCESS-TOKEN-XYZ";
export const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...headers } });

export const UK_PROFILE = { profileId: "4001794308679428", countryCode: "UK", currencyCode: "GBP", timezone: "Europe/London", accountInfo: { name: "UK", type: "seller", marketplaceStringId: "A1F83G8C2ARO7P" } };

export interface Call { method: string; path: string; headers: Record<string, string>; body: Record<string, unknown> | null }
export type Handler = (c: Call, n: number) => Response | undefined;

/**
 * A mocked Amazon Ads API: the token endpoint, the v3 list endpoints (from `account`), and writes
 * that succeed item by item unless a handler answers first.
 */
export function amazon(over: { token?: () => Response; write?: Handler; list?: Handler; /** GET /v2/profiles: the ad accounts shared with the app (the UK one by default). */ profiles?: () => Response | Promise<Response> } = {}) {
  const account = {
    keywords: new Map<string, Record<string, unknown>>([
      ["K1", { keywordId: "K1", bid: 0.5, state: "ENABLED" }],
      ["K2", { keywordId: "K2", bid: 0.3, state: "PAUSED" }],
    ]),
    campaigns: new Map<string, Record<string, unknown>>([
      ["C1", { campaignId: "C1", state: "ENABLED", budget: { budget: 10, budgetType: "DAILY" }, dynamicBidding: { strategy: "LEGACY_FOR_SALES", placementBidding: [] } }],
      ["C2", { campaignId: "C2", state: "ENABLED", budget: { budget: 5, budgetType: "DAILY" }, dynamicBidding: { strategy: "AUTO_FOR_SALES", placementBidding: [] } }],
    ]),
    targets: new Map<string, Record<string, unknown>>(),
    adGroups: new Map<string, Record<string, unknown>>(),
  };
  const calls: Call[] = [];
  let created = 0;
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    if (url === LWA_TOKEN_URL) return over.token?.() ?? json({ access_token: ACCESS, expires_in: 3600 });
    if (!url.startsWith(ADS_HOST)) throw new Error(`unexpected ${method} ${url}`);
    const path = url.slice(ADS_HOST.length);
    const call: Call = { method, path, headers: (init?.headers ?? {}) as Record<string, string>, body: typeof init?.body === "string" ? JSON.parse(init.body) : null };
    calls.push(call);
    if (path === "/v2/profiles") return over.profiles?.() ?? json([UK_PROFILE]);
    const n = calls.filter((c) => c.method === method && c.path === path).length - 1;
    if (path.endsWith("/list")) { const r = over.list?.(call, n); if (r) return r; }
    const list = path.match(/^\/sp\/(keywords|campaigns|targets|adGroups)\/list$/);
    if (list) {
      const kind = list[1] as "keywords" | "campaigns" | "targets" | "adGroups";
      const key = kind === "targets" ? "targetingClauses" : kind;
      // Dayparting's reads: a campaign's enabled keywords or targets (a state filter); a campaign list by ID has none.
      const byCampaign = call.body?.stateFilter ? (call.body?.campaignIdFilter as { include: string[] } | undefined)?.include : undefined;
      if (byCampaign) return json({ [key]: [...account[kind].values()].filter((x) => byCampaign.includes(String(x.campaignId)) && x.state === "ENABLED") });
      const ids = (Object.values(call.body ?? {})[0] as { include: string[] }).include;
      return json({ [key]: ids.map((id) => account[kind].get(id)).filter(Boolean) });
    }
    const r = over.write?.(call, n);
    if (r) return r;
    const key = Object.keys(call.body ?? {})[0];
    const items = (call.body?.[key] as Record<string, unknown>[]) ?? [];
    if (path.endsWith("/delete")) return json({ [key.replace(/IdFilter$/, "s")]: { success: [{ index: 0 }], error: [] } }, 207);
    const idKey = path.includes("Target") ? "targetId" : path.includes("campaigns") ? "campaignId" : "keywordId";
    return json({ [key]: { success: items.map((it, index) => ({ index, [idKey]: it[idKey] ?? `NEW${++created}` })), error: [] } }, 207);
  }) as unknown as typeof fetch;
  return { f, calls, writes: () => calls.filter((c) => !c.path.endsWith("/list") && c.path !== "/v2/profiles"), account };
}

