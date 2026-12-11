import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveAdsProduct } from "./ads";
import { decide } from "./adsRules";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

const A = "B000000001";

describe("harvest destination, server side", () => {
  let db: FakeDb;
  beforeEach(() => {
    db = new FakeDb();
    __setDbForTests(db);
    const c = (id: string, over = {}) => ({ id, campaign_id: `amz-${id}`, name: id, asin: A, targeting: "Manual", state: "enabled", archived: false, ...over });
    db.tables.ads_products = [{ asin: A, harvest_campaign_id: null }];
    db.tables.ads_campaigns = [c("exact"), c("hero", { state: "paused" }), c("auto", { targeting: "Auto" }), c("pat"), c("other", { asin: "B000000002" })];
    db.tables.ads_keywords = ["exact", "hero", "auto", "other"].map((id) => ({ keyword_id: `k-${id}`, campaign: id }));
    db.tables.ads_proposals = [{ id: "ok", status: "open", changes: [{ kind: "create_keyword" }] }, { id: "none", status: "open", changes: [] }];
  });
  afterEach(() => __setDbForTests(null));
  const saved = () => db.tables.ads_products[0].harvest_campaign_id;

  it("saves an enabled keyword campaign of the product, and clears it", async () => {
    await saveAdsProduct(A, { harvest_campaign_id: "amz-exact" });
    expect(saved()).toBe("amz-exact");
    await saveAdsProduct(A, { harvest_campaign_id: null });
    expect(saved()).toBeNull();
  });

  it.each(["amz-hero", "amz-auto", "amz-pat", "amz-other", "amz-nope"])("refuses %s", async (id) => {
    await expect(saveAdsProduct(A, { harvest_campaign_id: id })).rejects.toThrow(/enabled keyword campaigns/);
    expect(saved()).toBeNull();
  });

  it("a \"no destination\" proposal can't be approved, alone or in a bulk approve", async () => {
    await expect(decide(["none"], "approve")).rejects.toThrow(/No destination/);
    await decide(["ok", "none"], "approve");
    expect(db.tables.ads_proposals.map((p) => p.status)).toEqual(["approved", "open"]);
  });
});
