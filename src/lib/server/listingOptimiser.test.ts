import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn() }));
vi.mock("../spapi/client", async (orig) => ({ ...(await orig<typeof import("../spapi/client")>()), getSpApi: () => null }));

import { cleanBackend, listingOptimiser, previewPush, storeListingContent, submitPush, tidyDraft, undoPush } from "./listingOptimiser";

const MP = "A1F83G8C2ARO7P", ASIN = "B0H9ZH3RV5", SKU = "PET-CAR-HARNESS";
const TITLE = "MTIMEDCARE Dog Car Harness with Seat Belt Clip, Adjustable Padded Vest for Small and Medium Dogs";
const SCHEMA = { properties: {
  item_name: { items: { properties: { value: { maxLength: 150 } } } },
  bullet_point: { maxItems: 5, items: { properties: { value: { maxLength: 300 } } } },
  generic_keyword: { items: { properties: { value: { maxUtf8ByteLength: 120 } } } },
} };

function listingRaw(title = TITLE, backend = "restraint vehicle tether") {
  return {
    summaries: [{ marketplaceId: MP, productType: "PET_SUPPLIES" }],
    attributes: {
      item_name: [{ value: title, language_tag: "en_GB", marketplace_id: MP }],
      bullet_point: ["SAFER: one.", "SNUG: two.", "EASY: three.", "FITS: four.", "COMFORT: five."].map((value) => ({ value, language_tag: "en_GB", marketplace_id: MP })),
      generic_keyword: [{ value: backend, language_tag: "en_GB", marketplace_id: MP }],
      brand: [{ value: "MTIMEDCARE", marketplace_id: MP }],
    },
    issues: [],
  };
}
const catalogRaw = { images: [{ marketplaceId: MP, images: Array.from({ length: 7 }, (_, i) => ({ variant: i ? `PT0${i}` : "MAIN", height: 1500, width: 1500 })) }] };

function fakeSp() {
  const calls: { op: string; mode?: string; body?: unknown }[] = [];
  const sp = {
    config: { marketplaceId: MP, sellerId: "S1" },
    listingsItem: vi.fn(async () => listingRaw()),
    catalogItem: vi.fn(async () => catalogRaw),
    aplusPublished: vi.fn(async () => true),
    productTypeSchema: vi.fn(async () => ({ schema: SCHEMA, version: "v1" })),
    patchListingsItem: vi.fn(async (_sku: string, body: unknown, opts: { mode?: string } = {}) => {
      calls.push({ op: "patch", mode: opts.mode, body });
      return opts.mode ? { status: "VALID", issues: [] } : { status: "ACCEPTED", submissionId: "sub-1", issues: [] };
    }),
  };
  return { sp: sp as never, calls, raw: sp };
}

let db: FakeDb;
beforeEach(async () => {
  db = new FakeDb();
  __setDbForTests(db);
  const t = db.tables;
  for (const k of ["listing_content", "listing_ptd", "listing_drafts", "listing_changes", "ads_change_log", "ads_campaigns", "ads_search_terms", "kw_sqp_weekly", "kw_reports", "ads_launch_plans", "pl_niche_settings", "ads_products", "ads_auto_state"]) t[k] = [];
  t.business_settings = [{ key: "myBrands", value: ["MTIMEDCARE", "KALOOCARE", "DEWLENS"] }];
  t.listing_watch_products = [{ asin: ASIN, product_type: "own_brand" }];
  t.ads_settings = [{ key: "applyEnabled", value: 1 }];
});

const draft = { title: `${TITLE} Black`, bullets: ["SAFER: one.", "SNUG: two.", "EASY: three.", "FITS: four.", "COMFORT: five."], backend: "restraint vehicle tether crash" };

describe("content and limits", () => {
  it("stores the listing, reads the product type's limits from Product Type Definitions, and audits with them", async () => {
    const { sp, raw } = fakeSp();
    await storeListingContent(sp, ASIN, SKU, listingRaw(), catalogRaw);
    expect(raw.productTypeSchema).toHaveBeenCalledWith("PET_SUPPLIES");
    expect(db.tables.listing_ptd[0]).toMatchObject({ product_type: "PET_SUPPLIES", limits: { titleMax: 150, bulletMax: 300, backendBytes: 120 } });
    const v = await listingOptimiser(ASIN);
    expect(v.audit!.checks.find((c) => c.id === "title_length")!.detail).toMatch(/of 150 characters \(PET_SUPPLIES\)/);
    expect(v.scope.editable).toBe(true);
    expect(db.tables.listing_content[0]).toMatchObject({ asin: ASIN, aplus: true, score: v.audit!.score });
  });

  it("no limit is hardcoded: the audit's source has no Amazon character or byte limit in it", () => {
    // The only byte figures allowed are the two named ones for what Amazon UK indexes (a warning and the draft's
    // cap), never the hard limit: that is PTD's backendBytes.
    const all = readFileSync(join(__dirname, "../listing/optimiser.ts"), "utf8");
    expect(all).toContain("export const BACKEND_INDEXED_BYTES = 250;");
    expect(all).toContain("export const BACKEND_DRAFT_BYTES = 249;");
    const src = all.replace("export const BACKEND_INDEXED_BYTES = 250;", "").replace("export const BACKEND_DRAFT_BYTES = 249;", "");
    for (const n of ["200", "249", "250", "500", "1000 characters", "2000"]) expect(src).not.toContain(` ${n}`);
    expect(all).toMatch(/b > L\.backendBytes \? "fail"/);
  });
});

describe("Send to Amazon", () => {
  beforeEach(async () => { await storeListingContent(fakeSp().sp, ASIN, SKU, listingRaw(), catalogRaw); });

  it("VALIDATION_PREVIEW first; submit only after it, then the real patch; logged with the submission", async () => {
    const { sp, calls } = fakeSp();
    await expect(submitPush("nope", { sp })).rejects.toThrow(/wasn't found/);
    const p = await previewPush(ASIN, draft, { sp });
    expect(p.status).toBe("previewed");
    expect(calls).toEqual([{ op: "patch", mode: "VALIDATION_PREVIEW", body: expect.objectContaining({ productType: "PET_SUPPLIES" }) }]);
    expect(p.changes.map((c) => c.field)).toEqual(["item_name", "generic_keyword"]);
    const s = await submitPush(p.id, { sp });
    expect(s).toMatchObject({ status: "accepted", submissionId: "sub-1", amazonStatus: "ACCEPTED" });
    expect(calls.map((c) => c.mode)).toEqual(["VALIDATION_PREVIEW", undefined]);
    expect(calls[1].body).toEqual(calls[0].body); // what was checked is what's sent
    expect(db.tables.ads_change_log.map((r) => [r.entity_type, r.field, r.source, r.api_status])).toEqual([["listing", "item_name", "manual", "applied"], ["listing", "generic_keyword", "manual", "applied"]]);
    await expect(submitPush(p.id, { sp })).rejects.toThrow(/accepted: preview it again/);
  });

  it("an INVALID preview can't be submitted", async () => {
    const { sp, raw } = fakeSp();
    raw.patchListingsItem.mockResolvedValueOnce({ status: "INVALID", issues: [{ code: "8541", message: "Title too long.", severity: "ERROR" }] } as never);
    const p = await previewPush(ASIN, draft, { sp });
    expect(p).toMatchObject({ status: "preview_invalid", preview: { status: "INVALID", issues: [{ code: "8541" }] } });
    await expect(submitPush(p.id, { sp })).rejects.toThrow(/validation preview found problems/);
    expect(raw.patchListingsItem).toHaveBeenCalledTimes(1);
  });

  it("Undo previews the old values back (then submits like any change)", async () => {
    const { sp, calls } = fakeSp();
    const p = await previewPush(ASIN, draft, { sp });
    await submitPush(p.id, { sp });
    // Amazon now holds the new values.
    await storeListingContent(sp, ASIN, SKU, listingRaw(draft.title, draft.backend), catalogRaw);
    const u = await undoPush(p.id, { sp });
    expect(u.changes.map((c) => [c.field, c.new])).toEqual([["item_name", [TITLE]], ["generic_keyword", ["restraint vehicle tether"]]]);
    expect(calls[2]).toMatchObject({ mode: "VALIDATION_PREVIEW", body: { patches: [
      { op: "replace", path: "/attributes/item_name", value: [{ value: TITLE, language_tag: "en_GB", marketplace_id: MP }] },
      { op: "replace", path: "/attributes/generic_keyword", value: [{ value: "restraint vehicle tether", language_tag: "en_GB", marketplace_id: MP }] },
    ] } });
    await submitPush(u.id, { sp });
    expect(db.tables.listing_changes.find((c) => c.id === p.id)).toMatchObject({ undone_by: u.id });
    await expect(undoPush(p.id, { sp })).rejects.toThrow(/Already undone/);
  });

  it("the Apply kill switch blocks the preview and the submit", async () => {
    const { sp, raw } = fakeSp();
    const p = await previewPush(ASIN, draft, { sp });
    db.tables.ads_settings = [{ key: "applyEnabled", value: 0 }];
    await expect(submitPush(p.id, { sp })).rejects.toThrow(/kill switch is off/);
    await expect(previewPush(ASIN, draft, { sp })).rejects.toThrow(/kill switch is off/);
    expect(raw.patchListingsItem).toHaveBeenCalledTimes(1);
  });

  it("a wholesale listing (or a brand not on My brands) can't be pushed", async () => {
    const { sp, raw } = fakeSp();
    db.tables.listing_watch_products = [{ asin: ASIN, product_type: "wholesale" }];
    await expect(previewPush(ASIN, draft, { sp })).rejects.toThrow(/only the brand owner can change its content/);
    db.tables.listing_watch_products = [{ asin: ASIN, product_type: "own_brand" }];
    db.tables.business_settings = [{ key: "myBrands", value: ["KALOOCARE"] }];
    await expect(previewPush(ASIN, draft, { sp })).rejects.toThrow(/isn't on Settings → Business → My brands/);
    expect(raw.patchListingsItem).not.toHaveBeenCalled();
  });

  it("a stale preview isn't sent: the listing changed on Amazon since", async () => {
    const { sp } = fakeSp();
    const p = await previewPush(ASIN, draft, { sp });
    await storeListingContent(sp, ASIN, SKU, listingRaw("Someone else's title"), catalogRaw);
    await expect(submitPush(p.id, { sp })).rejects.toThrow(/changed on Amazon since this preview/);
  });
});

describe("Draft with Scout keeps backend terms to 249 bytes (Step 7.4a)", () => {
  const backend = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
  it("PTD allows 2000, the draft still stops at 249; a smaller PTD limit wins", () => {
    const limits = { productType: "ANIMAL_HARNESS", titleMax: 200, bulletMax: 700, bulletCount: 5, backendBytes: 2000, descriptionMax: 2000 };
    const d = tidyDraft({ title: "KALOOCARE Dog Seat Belt", bullets: ["SAFE: yes."], backend }, { brand: "KALOOCARE", limits, brands: [] });
    expect(Buffer.byteLength(d.backend, "utf8")).toBeLessThanOrEqual(249);
    expect(Buffer.byteLength(d.backend, "utf8")).toBeGreaterThan(240);
    const small = tidyDraft({ title: "KALOOCARE Dog", bullets: [], backend }, { brand: "KALOOCARE", limits: { ...limits, backendBytes: 100 }, brands: [] });
    expect(Buffer.byteLength(small.backend, "utf8")).toBeLessThanOrEqual(100);
    const none = tidyDraft({ title: "KALOOCARE Dog", bullets: [], backend }, { brand: "KALOOCARE", limits: null, brands: [] });
    expect(Buffer.byteLength(none.backend, "utf8")).toBeLessThanOrEqual(249);
    expect(cleanBackend("a b c", "", [], null)).toBe("a b c");
  });
});
