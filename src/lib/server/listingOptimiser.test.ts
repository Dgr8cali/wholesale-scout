import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

vi.mock("./notify", () => ({ notify: vi.fn(async () => ({ state: "sent" })), notifySystem: vi.fn() }));
vi.mock("../spapi/client", async (orig) => ({ ...(await orig<typeof import("../spapi/client")>()), getSpApi: () => null }));

import { cleanBackend, listingOptimiser, listingScores, previewPush, resolveIssue, storeListingContent, submitPush, tidyDraft, undoPush } from "./listingOptimiser";

const MP = "A1F83G8C2ARO7P", ASIN = "B0H9ZH3RV5", SKU = "PET-CAR-HARNESS";
const TITLE = "MTIMEDCARE Dog Car Harness, Seat Belt Clip, Padded Vest for Small Dogs";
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
  for (const k of ["listing_content", "listing_ptd", "listing_drafts", "listing_issue_resolutions", "listing_changes", "ads_change_log", "ads_campaigns", "ads_search_terms", "kw_sqp_weekly", "kw_reports", "ads_launch_plans", "pl_niche_settings", "ads_products", "ads_auto_state"]) t[k] = [];
  t.business_settings = [{ key: "myBrands", value: ["MTIMEDCARE", "KALOOCARE", "DEWLENS"] }];
  t.listing_watch_products = [{ asin: ASIN, product_type: "own_brand" }];
  t.ads_settings = [{ key: "applyEnabled", value: 1 }];
});

const draft = { title: `${TITLE}, Red`, bullets: ["SAFER: one.", "SNUG: two.", "EASY: three.", "FITS: four.", "COMFORT: five."], backend: "restraint vehicle tether crash" };

describe("content and limits", () => {
  it("stores the listing, reads the product type's limits from Product Type Definitions, and audits with them", async () => {
    const { sp, raw } = fakeSp();
    await storeListingContent(sp, ASIN, SKU, listingRaw(), catalogRaw);
    expect(raw.productTypeSchema).toHaveBeenCalledWith("PET_SUPPLIES");
    expect(db.tables.listing_ptd[0]).toMatchObject({ product_type: "PET_SUPPLIES", limits: { titleMax: 150, bulletMax: 300, backendBytes: 120 } });
    const v = await listingOptimiser(ASIN);
    expect(v.audit!.checks.find((c) => c.id === "title_length")!.detail).toBe(`${TITLE.length} of 75 characters.`);
    expect(v.scope.editable).toBe(true);
    expect(db.tables.listing_content[0]).toMatchObject({ asin: ASIN, aplus: true, score: v.audit!.score });
  });

  it("limits stored before Step 7.6 (no Item Highlights key) are read again, even inside the week", async () => {
    const { sp, raw } = fakeSp();
    db.tables.listing_ptd = [{ product_type: "PET_SUPPLIES", limits: { productType: "PET_SUPPLIES", titleMax: 200, bulletMax: 700, bulletCount: 5, backendBytes: 2000 }, version: "old", fetched_at: new Date().toISOString() }];
    await storeListingContent(sp, ASIN, SKU, listingRaw(), catalogRaw);
    expect(raw.productTypeSchema).toHaveBeenCalledTimes(1);
    expect(db.tables.listing_ptd[0].limits).toHaveProperty("highlightsAttr");
    // Once stored with the key, the week's cache holds.
    await storeListingContent(sp, ASIN, SKU, listingRaw(), catalogRaw);
    expect(raw.productTypeSchema).toHaveBeenCalledTimes(1);
  });

  it("no limit is hardcoded: the audit's numbers are named constants tagged with their register row, or the schema's", () => {
    const limits = readFileSync(join(__dirname, "../amazonLimits.ts"), "utf8");
    const all = readFileSync(join(__dirname, "../listing/optimiser.ts"), "utf8");
    for (const [name, rule] of [["TITLE_MAX_CHARS = 75", "listing.title.max"], ["HIGHLIGHTS_MAX_CHARS = 125", "listing.highlights.max"], ["BACKEND_MAX_BYTES = 249", "listing.backend.max-bytes"], ["MAIN_IMAGE_PX = 1000", "listing.image.min-px"]]) {
      const at = limits.indexOf(`export const ${name};`);
      expect(at).toBeGreaterThan(0);
      expect(limits.slice(Math.max(0, at - 600), at)).toContain(`@amazon-rule ${rule}`);
    }
    // Outside those declarations and comments, none of Amazon's numbers appear.
    const code = all.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/export const [A-Z_]+ = \d+;/g, "");
    for (const n of ["75", "125", "200", "249", "250", "500", "2000"]) expect(code).not.toMatch(new RegExp(`[^\\w.]${n}[^\\w]`));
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

describe("Step 7.6: the 75-character title and 249-byte backend at Send; out-of-date drafts", () => {
  beforeEach(async () => { await storeListingContent(fakeSp().sp, ASIN, SKU, listingRaw(), catalogRaw); });

  it("a title over 75 is refused before Amazon is asked, even though its validation preview would pass", async () => {
    const { sp, calls } = fakeSp();
    await expect(previewPush(ASIN, { ...draft, title: `${TITLE} in Black` }, { sp })).rejects.toThrow(/^Not sent: The title is 79 characters: Amazon allows 75/);
    expect(calls).toEqual([]);
    expect(db.tables.listing_changes).toEqual([]);
  });

  it("submit re-checks: a stored change whose title is over 75 is never sent", async () => {
    const { sp, calls } = fakeSp();
    const p = await previewPush(ASIN, draft, { sp });
    const row = db.tables.listing_changes.find((r) => r.id === p.id)!;
    row.changes = (row.changes as { field: string; new: string[] }[]).map((c) => (c.field === "item_name" ? { ...c, new: ["y".repeat(80)] } : c));
    await expect(submitPush(p.id, { sp })).rejects.toThrow(/The title is 80 characters/);
    expect(calls.filter((c) => !c.mode)).toEqual([]);
  });

  it("backend terms over 249 bytes are refused even where the schema allows 2000", async () => {
    db.tables.listing_ptd[0].limits = { ...(db.tables.listing_ptd[0].limits as object), backendBytes: 2000 };
    const long = Array.from({ length: 60 }, (_, i) => `term${i}`).join(" ");
    await expect(previewPush(ASIN, { ...draft, backend: long }, { sp: fakeSp().sp })).rejects.toThrow("The backend search terms are 409 bytes: Amazon's limit is 249.");
  });

  it("a saved draft with a title over 75 is marked out of date", async () => {
    db.tables.listing_drafts = [{ asin: ASIN, title: "z".repeat(90), bullets: [], backend: "", source: "scout", updated_at: "2026-12-12T10:00:00Z" }];
    expect((await listingOptimiser(ASIN)).draft!.outOfDate).toBe("Out of date – title too long");
    db.tables.listing_drafts[0].title = TITLE;
    expect((await listingOptimiser(ASIN)).draft!.outOfDate).toBeNull();
  });
});

describe("Step 7.6: Resolved – stale", () => {
  const withIssue = () => ({ ...listingRaw(), issues: [{ code: "20015", message: "Your image file type isn't supported.", severity: "ERROR", categories: ["INVALID_IMAGE", "INVALID_ATTRIBUTE", "LISTING"] }] });

  it("leaves the score and Today until a refresh still finds it; then it's back", async () => {
    const { sp } = fakeSp();
    await storeListingContent(sp, ASIN, SKU, withIssue(), catalogRaw, new Date("2026-12-13T11:50:00Z"));
    const before = (await listingScores()).get(ASIN)!;
    expect(before.errors).toBe(1);
    const v = await resolveIssue(ASIN, "20015", "Old rejected submission; all 6 live images fine", new Date("2026-12-13T15:00:00Z"));
    expect(v.audit!.score).toBeGreaterThan(before.score!);
    expect(v.resolved).toEqual([{ code: "20015", resolvedAt: "2026-12-13T15:00:00.000Z" }]);
    expect((await listingScores()).get(ASIN)!.errors).toBe(0);
    // The next refresh still sees it: re-raised.
    await storeListingContent(sp, ASIN, SKU, withIssue(), catalogRaw, new Date("2026-12-14T06:00:00Z"));
    expect(db.tables.listing_issue_resolutions).toEqual([]);
    expect((await listingScores()).get(ASIN)!.errors).toBe(1);
  });

  it("a refresh where Amazon no longer reports it keeps it resolved; an issue Amazon doesn't report can't be marked", async () => {
    const { sp } = fakeSp();
    await storeListingContent(sp, ASIN, SKU, withIssue(), catalogRaw, new Date("2026-12-13T11:50:00Z"));
    await resolveIssue(ASIN, "20015", null, new Date("2026-12-13T15:00:00Z"));
    await storeListingContent(sp, ASIN, SKU, listingRaw(), catalogRaw, new Date("2026-12-14T06:00:00Z"));
    expect(db.tables.listing_issue_resolutions).toHaveLength(1);
    await expect(resolveIssue(ASIN, "99999")).rejects.toThrow("Amazon doesn't report issue 99999 on this listing now");
  });
});

describe("Step 7.5: converting terms marked not relevant", () => {
  const NOW = new Date("2026-12-13T15:00:00Z");
  beforeEach(async () => {
    await storeListingContent(fakeSp().sp, ASIN, SKU, listingRaw(), catalogRaw, new Date("2026-12-13T11:50:00Z"));
    db.tables.kw_sqp_weekly = [
      { asin: ASIN, query: "dog car harness", week_start: "2026-11-30", impressions_asin: 900, clicks_asin: 40, purchases_asin: 9 },
      { asin: ASIN, query: "dog car harness 14 day", week_start: "2026-11-30", impressions_asin: 500, clicks_asin: 30, purchases_asin: 12 },
    ];
  });

  it("needs a reason; leaves coverage, the terms table and Scout's draft; listed with its reason; restorable", async () => {
    const { dismissTerm, restoreTerm, draftListing } = await import("./listingOptimiser");
    const { __setAnthropicForTests } = await import("./adsAi");
    const before = await listingOptimiser(ASIN, NOW);
    expect(before.audit!.coverage.map((r) => r.term)).toContain("dog car harness 14 day");
    await expect(dismissTerm(ASIN, "dog car harness 14 day", "  ")).rejects.toThrow(/Say why/);

    const v = await dismissTerm(ASIN, "Dog Car Harness 14 Day", "7-day box", NOW);
    expect(v.dismissed).toEqual([{ term: "dog car harness 14 day", reason: "7-day box", dismissedAt: NOW.toISOString() }]);
    expect(v.audit!.coverage.map((r) => r.term)).toEqual(["dog car harness"]);
    expect(v.terms.map((t) => t.term)).not.toContain("dog car harness 14 day");
    expect(v.audit!.score).toBeGreaterThan(before.audit!.score);

    const create = vi.fn(async () => ({ stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "text", text: JSON.stringify({ title: TITLE, bullets: draft.bullets, backend: "restraint", notes: [] }) }] }));
    __setAnthropicForTests({ messages: { create } } as never);
    process.env.ANTHROPIC_API_KEY = "test";
    await draftListing(ASIN, { save: false, now: NOW });
    const sent = JSON.stringify((create.mock.calls as unknown as [{ messages: { content: string }[] }][])[0][0].messages);
    expect(sent).not.toContain("14 day");
    __setAnthropicForTests(null);

    const back = await restoreTerm(ASIN, "dog car harness 14 day");
    expect(back.dismissed).toEqual([]);
    expect(back.audit!.coverage.map((r) => r.term)).toContain("dog car harness 14 day");
  });
});
