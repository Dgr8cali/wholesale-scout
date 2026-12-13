import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exactBid, queueExact } from "./adsKeywords";
import { refreshProposals } from "./adsRules";
import { __setDbForTests, activeRateCard } from "./db";
import { FakeDb } from "./fakeDb";
import { addListingKeywords, finderAddExact, keywordFinder, listingKeywords, listingText, removeListingKeyword } from "./keywordFinder";

const A = "B0H9ZKYYHZ";

describe("the finder's exact bid", () => {
  it("is Amazon's suggestion, else the bank's, kept within the floor and ceiling", () => {
    expect(exactBid(0.46, 0.3, { floor: 0.1, ceiling: 1 })).toEqual({ bid: 0.46, why: null });
    expect(exactBid(1.85, 0.3, { floor: 0.1, ceiling: 0.8 })).toEqual({ bid: 0.8, why: "capped at the £0.80 bid ceiling" });
    expect(exactBid(0.05, 0.3, { floor: 0.15, ceiling: 0.8 })).toEqual({ bid: 0.15, why: "raised to the £0.15 bid floor" });
    expect(exactBid(null, 0.3, { floor: 0.1, ceiling: 0.8 })).toEqual({ bid: 0.3, why: null });
  });
});

describe("keyword finder actions", () => {
  let db: FakeDb;
  const fetchSpy = vi.fn();
  beforeEach(async () => {
    db = new FakeDb();
    __setDbForTests(db);
    await activeRateCard();
    vi.stubGlobal("fetch", fetchSpy);
    const t = db.tables;
    t.ads_products = [{ asin: A, title: "Pill organiser", price: 12.99, landed_cost: 3, phase: "launch", apply_bid_ceiling: 0.6, apply_bid_floor: null }];
    t.ads_settings = [{ key: "applyBidFloor", value: 0.1 }, { key: "applyBidCeiling", value: 2 }];
    t.ads_campaigns = [
      { id: "cx", campaign_id: "111", name: "Pill Exact", asin: A, state: "enabled", targeting: "Manual", archived: false, start_date: "2026-11-01" },
      { id: "cb", campaign_id: "222", name: "Pill Broad", asin: A, state: "enabled", targeting: "Manual", archived: false, start_date: "2026-11-01" },
    ];
    t.ads_ad_groups = [{ ad_group_id: "agx", campaign: "cx", state: "enabled" }, { ad_group_id: "agb", campaign: "cb", state: "enabled" }];
    t.ads_keywords = [
      { keyword_id: "k1", campaign: "cx", ad_group_id: "agx", keyword_text: "pill organiser", match_type: "Exact", state: "enabled" },
      { keyword_id: "k2", campaign: "cb", ad_group_id: "agb", keyword_text: "pill box", match_type: "Broad", state: "enabled" },
    ];
    t.ads_negative_keywords = [{ keyword_id: "n1", campaign: "cb", keyword_text: "dispenser", match_type: "Negative phrase", level: "campaign" }];
    t.ads_imports = []; t.ads_campaign_ranges = []; t.ads_campaign_daily = [];
    t.ads_search_terms = [{ id: "s1", campaign: "cb", ad_group_id: "agb", keyword_id: "k2", keyword_text: "pill box", match_type: "BROAD", term: "pill dispenser 14 day", date_from: "2026-12-01", date_to: "2026-12-01", impressions: 40, clicks: 2, cost: 1, orders: 1, sales: 12.99, units: 1, source: "api" }];
    t.ads_proposals = [];
    t.kw_recommendations = [
      { asin: A, keyword: "weekly pill box", match_type: "broad", rank: 3, bid: 0.45 },
      { asin: A, keyword: "weekly pill box", match_type: "exact", rank: 7, bid: 0.52 },
      { asin: A, keyword: "pill case large", match_type: "exact", rank: 1, bid: 1.9 },
    ];
    t.kw_sqp_weekly = [{ asin: A, week_start: "2026-11-29", week_end: "2026-12-05", query: "pill dispenser 14 day", volume: 20, purchases_total: 3, purchases_asin: 0 }];
    t.kw_top_terms = []; t.kw_finder_state = []; t.listing_keywords = [];
  });
  afterEach(() => { vi.unstubAllGlobals(); fetchSpy.mockReset(); });

  it("Add as exact: an approved harvest proposal in the destination, at the exact suggestion, capped by the product's ceiling; nothing sent", async () => {
    const r = await finderAddExact(A, ["weekly pill box", "Pill Case Large", "pill organiser"]);
    expect(r).toEqual({ done: 2, skipped: ['"pill organiser" is already exact'] });
    const props = db.tables.ads_proposals;
    expect(props.map((p) => [p.rule, p.status, p.entity_key, p.grp])).toEqual([
      ["harvest", "approved", `bank:exact:${A}:weekly pill box`, "keyword finder"],
      ["harvest", "approved", `bank:exact:${A}:pill case large`, "keyword finder"],
    ]);
    expect(props[0].changes).toEqual([{ kind: "create_keyword", campaignId: "111", adGroupId: "agx", text: "weekly pill box", matchType: "Exact", bid: 0.52 }]);
    expect((props[1].changes as { bid: number }[])[0].bid).toBe(0.6);
    expect(props[1].reason).toContain("Amazon's suggested bid £1.90, capped at the £0.60 bid ceiling");
    expect(fetchSpy).not.toHaveBeenCalled();
    // Asked again: already queued, whichever page asked.
    expect(await finderAddExact(A, ["weekly pill box"])).toEqual({ done: 0, skipped: ['"weekly pill box" is already queued'] });
  });

  it("Claude's add_keyword_proposal (origin mcp): an open proposal for review, kept when the rules refresh", async () => {
    const r = await queueExact(A, ["weekly pill box"], { origin: "mcp", bids: { "weekly pill box": 0.75 }, limits: { floor: 0.1, ceiling: 0.6 } });
    expect(r).toEqual({ done: 1, skipped: [] });
    const [p] = db.tables.ads_proposals;
    expect(p).toMatchObject({ rule: "harvest", status: "open", grp: "Claude (MCP)", decided_at: null });
    expect((p.changes as { bid: number }[])[0].bid).toBe(0.6);
    expect(p.reason).toContain("Suggested by Claude");
    await refreshProposals();
    expect(db.tables.ads_proposals.map((x) => x.id)).toEqual([p.id]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("Reverse ASIN's Add as keyword proposal (origin reverse_asin): open in Propose mode, its own group, kept when the rules refresh, nothing sent", async () => {
    const r = await queueExact(A, ["weekly pill box"], { origin: "reverse_asin" });
    expect(r).toEqual({ done: 1, skipped: [] });
    const [p] = db.tables.ads_proposals;
    expect(p).toMatchObject({ rule: "harvest", status: "open", grp: "Reverse ASIN", decided_at: null });
    expect(p.reason).toContain("From Reverse ASIN");
    expect(p.reason).toContain("never applied automatically");
    await refreshProposals();
    expect(db.tables.ads_proposals.map((x) => x.id)).toEqual([p.id]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("listing keywords: added once each, listed, exported as text, removed", async () => {
    expect(await addListingKeywords(A, ["Weekly Pill Box", "weekly pill box!", "pill case"])).toEqual({ added: 2, skipped: 1 });
    expect(await addListingKeywords(A, ["pill case"])).toEqual({ added: 0, skipped: 1 });
    const rows = await listingKeywords(A);
    expect(rows.map((r) => r.norm).sort()).toEqual(["pill case", "weekly pill box"]);
    expect(listingText(rows).split("\n").filter(Boolean).sort()).toEqual(["pill case", "weekly pill box"]);
    await removeListingKeyword(A, "Pill Case");
    expect((await listingKeywords(A)).map((r) => r.norm)).toEqual(["weekly pill box"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the page carries the sources' freshness, the too-broad check and the listing", async () => {
    await addListingKeywords(A, ["weekly pill box"]);
    const f = await keywordFinder(A, new Date("2026-12-12T09:00:00Z"));
    expect(f.adsDays).toEqual({ from: "2026-12-01", to: "2026-12-01" });
    expect(f.sqpWeeks).toEqual(["2026-11-29"]);
    expect(f.listing).toEqual(["weekly pill box"]);
    expect(f.tooBroad).toEqual([{ negative: "dispenser", matchType: "phrase", campaigns: ["Pill Broad"], lost: 1, blocked: [{ search: "pill dispenser 14 day", sqpPurchases: 3, sqpMine: 0, sqpWeeks: 1, adOrders: 1, reachedBy: null }] }]);
  });
});
