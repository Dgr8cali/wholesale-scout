import { describe, expect, it } from "vitest";
import { harvestDestination, type DestCampaign } from "./destination";
import { runRules, type RuleCampaign, type RulesInput } from "./rules";

const A = "B000000001";
const perf = { impressions: 1000, clicks: 100, cost: 50, orders: 10, sales: 200 };
const camp = (id: string, over: Partial<RuleCampaign> = {}): RuleCampaign => ({ id, campaignId: `amz-${id}`, name: id, asin: A, targeting: "Manual", state: "enabled", budget: 10, biddingStrategy: null, daily: [], startDate: "2026-08-01", ...perf, ...over });
const kw = (campaign: string, matchType = "Exact", text = `kw ${campaign}`) => ({ keywordId: `k-${campaign}-${text}`, campaign, adGroupId: `g-${campaign}`, text, matchType, bid: 0.5, state: "enabled", history: [], ...perf, clicks: 0, cost: 0, orders: 0, sales: 0 });
const group = (campaign: string, state = "enabled") => ({ adGroupId: `g-${campaign}`, campaign, defaultBid: 0.5, state });

/** "broad" finds the term; the others are exact campaigns. */
const input = (exact: RuleCampaign[], harvestCampaignId: string | null = null, over: Partial<RulesInput> = {}): RulesInput => ({
  products: { [A]: { asin: A, price: 20, targetAcos: 0.3, sku: "SKU1", harvestCampaignId } },
  campaigns: [camp("broad"), ...exact], adGroups: [group("broad"), ...exact.map((c) => group(c.id))], keywords: [kw("broad", "Broad"), ...exact.map((c) => kw(c.id))],
  targets: [], placements: [], negatives: [], range: { from: "2026-11-01", to: "2026-11-30" }, today: "2026-12-01",
  terms: [{ campaign: "broad", term: "blue box", adGroupIds: ["g-broad"], matchTypes: ["Broad"], impressions: null, clicks: 20, cost: 10, orders: 3, sales: 60 }], ...over,
});
const harvest = (i: RulesInput) => runRules(i).proposals.find((p) => p.rule === "harvest")!;

describe("where harvested terms go", () => {
  const live = camp("new", { startDate: "2026-11-16" });

  it.each(["paused", "archived", "PAUSED"])("a %s Exact campaign is skipped, however many keywords it has", (state) => {
    const old = camp("hero", { state, startDate: "2026-12-01" });
    const i = input([old, live]);
    i.keywords.push(kw("hero", "Exact", "a"), kw("hero", "Exact", "b"));
    const p = harvest(i);
    expect(p.entity.destination).toEqual({ campaignId: "amz-new", name: "new", by: "automatic" });
    expect(p.changes).toEqual([
      expect.objectContaining({ kind: "create_keyword", campaignId: "amz-new", adGroupId: "g-new", text: "blue box" }),
      expect.objectContaining({ kind: "create_negative", campaignId: "amz-broad" }),
    ]);
  });

  it("of several enabled Exact campaigns the newest wins; on the same start date, the one first seen last", () => {
    expect(harvest(input([camp("a", { startDate: "2026-09-01" }), live, camp("b", { startDate: null })])).entity.destination?.name).toBe("new");
    const same: DestCampaign[] = [{ ...live, id: "x", name: "x", firstSeen: "2026-11-16T10:00:00Z" }, { ...live, id: "y", name: "y", firstSeen: "2026-11-17T10:00:00Z" }];
    expect(harvestDestination(A, { campaigns: same, keywords: [kw("x"), kw("y")], adGroups: [group("x"), group("y")] }).campaign?.name).toBe("y");
  });

  it("Harvest into campaign wins over the automatic choice", () => {
    const p = harvest(input([camp("older", { startDate: "2026-09-01" }), live], "amz-older"));
    expect(p.entity.destination).toEqual({ campaignId: "amz-older", name: "older", by: "you" });
    expect(p.changes[0]).toMatchObject({ kind: "create_keyword", campaignId: "amz-older" });
  });

  it("the term's own campaign as the destination: the keyword, and no negative to block it", () => {
    expect(harvest(input([live], "amz-broad")).changes.map((c) => c.kind)).toEqual(["create_keyword"]);
  });

  it("no enabled Exact campaign: flagged \"no destination\", with nothing to export", () => {
    for (const exact of [[], [camp("hero", { state: "paused" })]]) {
      const p = harvest(input(exact));
      expect(p).toMatchObject({ proposed: "no destination", changes: [], entity: { label: "blue box", destination: null } });
      expect(p.reason).toContain(`${A} has no enabled Exact campaign`);
    }
  });

  it("a chosen campaign that's since been paused is flagged, not swapped for another", () => {
    const p = harvest(input([camp("older", { state: "paused" }), live], "amz-older"));
    expect(p).toMatchObject({ proposed: "no destination", changes: [] });
    expect(p.reason).toContain('"older", is paused');
  });

  it("another product's, an auto, or one whose ad group is paused is never chosen", () => {
    const i = input([camp("other", { asin: "B000000002" }), camp("auto", { targeting: "Auto" }), camp("stopped")]);
    i.adGroups.find((g) => g.campaign === "stopped")!.state = "paused";
    expect(harvest(i).entity.destination).toBeNull();
  });
});

describe("a term already in the destination", () => {
  const live = camp("new", { startDate: "2026-11-16" });
  const withKw = (state: string) => {
    const i = input([live]);
    i.keywords.push({ ...kw("new", "Exact", "blue box"), keywordId: "k-blue", state, bid: 0.3 });
    return harvest(i);
  };

  it("enabled: covered, so only the negative where it was found", () => {
    const p = withKw("enabled");
    expect(p.proposed).toBe("already exact in new + negative exact in broad");
    expect(p.changes).toEqual([expect.objectContaining({ kind: "create_negative", campaignId: "amz-broad", text: "blue box" })]);
  });

  it("paused: re-enabled at the proposed bid, with no negative", () => {
    const p = withKw("paused");
    expect(p.proposed).toBe("re-enable exact in new at £0.55");
    expect(p.changes).toEqual([{ kind: "keyword_state", campaignId: "amz-new", adGroupId: "g-new", keywordId: "k-blue", state: "enabled", bid: 0.55 }]);
    expect(p.reason).toMatch(/paused exact keyword \(bid £0\.30\)/);
  });

  it("archived: counts as absent, so a new keyword and the negative", () => {
    expect(withKw("archived").changes.map((c) => c.kind)).toEqual(["create_keyword", "create_negative"]);
  });
});
