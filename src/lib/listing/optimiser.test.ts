import { describe, expect, it } from "vitest";
import {
  auditListing, BACKEND_INDEXED_BYTES, buildPatch, fieldChanges, keywordCoverage, listingScope, MAIN_IMAGE_PX, parseListingContent, parsePtdLimits, parseSalesTraffic, sqpShare, termStats, topFixes, undoOf, wordDiff, withText,
  type AuditInput, type ListingContent, type PtdLimits, type TermStat,
} from "./optimiser";

const MP = "A1F83G8C2ARO7P";
const LIMITS: PtdLimits = { productType: "PET_SUPPLIES", titleMax: 150, bulletMax: 120, bulletCount: 5, backendBytes: 60, descriptionMax: 2000 };
const terms: TermStat[] = [
  { term: "dog car harness", impressions: 4000, clicks: 120, purchases: 14, sources: ["ads", "sqp"] },
  { term: "dog seat belt", impressions: 2000, clicks: 60, purchases: 6, sources: ["ads"] },
  { term: "puppy travel lead", impressions: 900, clicks: 20, purchases: 2, sources: ["sqp"] },
  { term: "cat carrier", impressions: 500, clicks: 9, purchases: 0, sources: ["ads"] },
];
const good: AuditInput["content"] = {
  title: "MTIMEDCARE Dog Car Harness with Seat Belt Clip, Adjustable Padded Vest for Small and Medium Dogs, Puppy Travel Lead",
  bullets: [
    "SAFER JOURNEYS: the padded vest spreads the load across the chest.",
    "STAYS PUT: two adjustment points keep it snug on small and medium dogs.",
    "EASY ON AND OFF: one buckle, no lifting legs.",
    "FITS MOST CARS: the clip suits standard seat belt buckles.",
    "COMFORT ALL DAY: breathable mesh lining.",
  ],
  backend: "restraint pet vehicle tether crash travelling",
  brand: "MTIMEDCARE",
  images: Array.from({ length: 7 }, (_, i) => ({ variant: i ? `PT0${i}` : "MAIN", width: 1500, height: 1500, link: null })),
  mainImagePx: 1500,
  issues: [],
};
const input = (c: Partial<AuditInput["content"]> = {}, limits: PtdLimits | null = LIMITS, t = terms): AuditInput => ({ content: { ...good, ...c }, limits, terms: t, brands: { own: ["MTIMEDCARE"], competitors: ["Ruffwear", "Kurgo"] } });
const check = (x: AuditInput, id: string) => auditListing(x).checks.find((c) => c.id === id)!;

describe("content and Amazon's limits", () => {
  it("reads the listing and catalog: text, product type, image slots at their largest, A+, browse node, issues", () => {
    const c = parseListingContent({
      asin: "B0H9ZH3RV5", sku: "PET-CAR-HARNESS", marketplaceId: MP, aplus: false,
      listing: {
        summaries: [{ marketplaceId: MP, productType: "PET_SUPPLIES" }],
        attributes: {
          item_name: [{ value: "Harness title", language_tag: "en_GB", marketplace_id: MP }],
          bullet_point: [{ value: "One", marketplace_id: MP }, { value: "Two", marketplace_id: MP }],
          generic_keyword: [{ value: "a b", marketplace_id: MP }],
          brand: [{ value: "MTIMEDCARE" }],
        },
        issues: [{ code: "20015", message: "Main image is missing a white background.", severity: "ERROR", attributeNames: ["main_product_image_locator"], categories: ["INVALID_IMAGE"] }],
      },
      catalog: {
        images: [{ marketplaceId: MP, images: [{ variant: "MAIN", height: 500, width: 500 }, { variant: "MAIN", height: 1600, width: 1200 }, { variant: "PT01", height: 1000, width: 1000 }] }],
        summaries: [{ marketplaceId: MP, browseClassification: { displayName: "Car Harnesses", classificationId: "123" } }],
      },
    });
    expect(c).toMatchObject({ productType: "PET_SUPPLIES", title: "Harness title", bullets: ["One", "Two"], backend: "a b", brand: "MTIMEDCARE", mainImagePx: 1600, aplus: false, browseNode: "Car Harnesses (123)", languageTag: "en_GB" });
    expect(c.images.map((i) => i.variant)).toEqual(["MAIN", "PT01"]);
    expect(c.issues[0]).toMatchObject({ code: "20015", severity: "ERROR", attributes: ["main_product_image_locator"] });
  });

  it("limits come from the product type's schema, whatever they are", () => {
    const schema = { properties: {
      item_name: { items: { properties: { value: { maxLength: 150 } } } },
      bullet_point: { maxItems: 5, items: { properties: { value: { maxLength: 500 } } } },
      generic_keyword: { items: { properties: { value: { maxUtf8ByteLength: 250 } } } },
      product_description: { items: { properties: { value: { maxLength: 2000 } } } },
    } };
    expect(parsePtdLimits("PET_SUPPLIES", schema)).toEqual({ productType: "PET_SUPPLIES", titleMax: 150, bulletMax: 500, bulletCount: 5, backendBytes: 250, descriptionMax: 2000 });
    expect(parsePtdLimits("X", {})).toEqual({ productType: "X", titleMax: null, bulletMax: null, bulletCount: null, backendBytes: null, descriptionMax: null });
  });
});

describe("the checks", () => {
  it("a clean listing passes every check and scores 100", () => {
    const a = auditListing(input());
    expect(a.checks.filter((c) => c.state !== "pass")).toEqual([]);
    expect(a.score).toBe(100);
    expect(topFixes(a)).toEqual([]);
  });

  it("title length follows the product type's limit (no number of its own), unknown without one", () => {
    const t = good.title!;
    expect(check(input({}, { ...LIMITS, titleMax: t.length - 1 }), "title_length")).toMatchObject({ state: "fail", level: "error" });
    expect(check(input({}, { ...LIMITS, titleMax: t.length }), "title_length").state).toBe("pass");
    expect(check(input({}, { ...LIMITS, titleMax: t.length * 3 }), "title_length")).toMatchObject({ state: "fail", level: "warn" }); // under half
    expect(check(input({}, null), "title_length").state).toBe("unknown");
  });

  it("main keyword in the first 80 characters (mobile)", () => {
    const late = "MTIMEDCARE Adjustable Padded Vest for Small and Medium Sized Dogs in Every Colour and Style, Dog Car Harness";
    expect(check(input({ title: late }), "title_keyword")).toMatchObject({ state: "fail", fix: 'Move "dog car harness" right after the brand name.' });
    expect(check(input({}, LIMITS, []), "title_keyword").state).toBe("unknown");
  });

  it("no banned characters or promotional words in the title", () => {
    expect(check(input({ title: `${good.title}!` }), "title_chars")).toMatchObject({ state: "fail" });
    expect(check(input({ title: `${good.title} - Best Seller` }), "title_promo").detail).toMatch(/"best"/);
  });

  it("bullets: 5, within the product type's limit, each opening with a benefit", () => {
    expect(check(input({ bullets: good.bullets.slice(0, 3) }), "bullets_count")).toMatchObject({ state: "fail", fix: expect.stringMatching(/2 more bullets/) });
    expect(check(input({}, { ...LIMITS, bulletMax: 40 }), "bullets_length").detail).toMatch(/over Amazon's 40/);
    expect(check(input({}, { ...LIMITS, bulletMax: 200 }), "bullets_length").state).toBe("pass");
    expect(check(input({}, { ...LIMITS, bulletMax: null }), "bullets_length").state).toBe("unknown");
    const specs = [...good.bullets.slice(0, 3), "Material: nylon webbing.", "MTIMEDCARE harness fits most cars."];
    expect(check(input({ bullets: specs }), "bullets_benefit").detail).toMatch(/^Bullet 4, Bullet 5 open with a spec or the brand/);
  });

  it("backend: the product type's byte limit, no title words, ASINs or brands", () => {
    expect(check(input({}, { ...LIMITS, backendBytes: 20 }), "backend_bytes")).toMatchObject({ state: "fail" });
    expect(check(input({}, { ...LIMITS, backendBytes: null }), "backend_bytes").state).toBe("unknown");
    expect(check(input({ backend: "harness restraint vest" }), "backend_repeats").detail).toMatch(/harness, vest/);
    expect(check(input({ backend: "restraint B0ABCDEFGH" }), "backend_asins").detail).toMatch(/B0ABCDEFGH/);
    expect(check(input({ backend: "restraint kurgo" }), "backend_brands").detail).toMatch(/Kurgo.*other brands/);
    expect(check(input({ backend: "restraint mtimedcare" }), "backend_brands").detail).toMatch(/MTIMEDCARE/);
    expect(check(input({ backend: "" }), "backend_present").state).toBe("fail");
  });

  it("images: 7 or more, the main one 1000px+, Amazon's image issues", () => {
    expect(check(input({ images: good.images.slice(0, 4) }), "images_count").fix).toMatch(/3 more images/);
    expect(check(input({ mainImagePx: MAIN_IMAGE_PX - 1 }), "images_main").state).toBe("fail");
    const issue = { code: "20015", message: "Main image is missing a white background.", severity: "ERROR" as const, attributes: ["main_product_image_locator"], categories: [], enforcement: [] };
    expect(check(input({ issues: [issue] }), "images_issues").detail).toMatch(/20015/);
  });

  it("keyword coverage: top converting terms missing from title, bullets and backend, with their numbers", () => {
    const rows = keywordCoverage({ ...good, title: "MTIMEDCARE Dog Car Harness", bullets: [], backend: "" }, terms);
    expect(rows.map((r) => [r.term, r.covered, r.purchases])).toEqual([["dog car harness", true, 14], ["dog seat belt", false, 6], ["puppy travel lead", false, 2]]);
    expect(check(input({ title: "MTIMEDCARE Dog Car Harness", bullets: good.bullets.map((b) => b.replace(/seat belt/i, "")) , backend: "restraint" }), "keywords_coverage").detail).toMatch(/"puppy travel lead"/);
  });

  it("Amazon's listing issues, with severity and Amazon's own fix; an error empties that group", () => {
    const issues = [
      { code: "90220", message: "'bullet_point' is required but not supplied.", severity: "ERROR" as const, attributes: ["bullet_point"], categories: [], enforcement: ["SEARCH_SUPPRESSED"] },
      { code: "18027", message: "Add a size.", severity: "WARNING" as const, attributes: [], categories: [], enforcement: [] },
    ];
    const a = auditListing(input({ issues }));
    expect(a.checks.filter((c) => c.group === "issues").map((c) => [c.label, c.level, c.fix])).toEqual([
      ["Error 90220 (bullet_point)", "error", "'bullet_point' is required but not supplied."], ["Warning 18027", "warn", "Add a size."],
    ]);
    expect(a.groups.find((g) => g.group === "issues")!.score).toBe(0);
    expect(topFixes(a)[0].label).toBe("Error 90220 (bullet_point)");
    expect(a.score).toBe(85);
  });

  it("Fix first doesn't list an Amazon image issue twice (its echo in the images group is dropped)", () => {
    const issues = [{ code: "20015", message: "Your image file type isn't supported.", severity: "ERROR" as const, attributes: [], categories: ["INVALID_IMAGE"], enforcement: [] }];
    const a = auditListing(input({ issues }));
    const ids = topFixes(a).map((c) => c.id);
    expect(ids).toContain("issue_20015");
    expect(a.checks.find((c) => c.id === "images_issues")!.state).toBe("fail");
    expect(ids).not.toContain("images_issues");
  });
});

describe("drafts and the patch", () => {
  const current = { title: good.title!, bullets: good.bullets, backend: good.backend! };
  it("only the fields that change, old and new; a word diff", () => {
    const draft = { ...current, title: `${good.title} Black` };
    expect(fieldChanges(current, draft)).toEqual([{ field: "item_name", label: "Title", old: [good.title], new: [`${good.title} Black`] }]);
    expect(fieldChanges(current, current)).toEqual([]);
    expect(wordDiff("dog car harness", "dog seat harness")).toEqual([
      { text: "dog ", kind: "same" }, { text: "car", kind: "del" }, { text: "seat", kind: "add" }, { text: " harness", kind: "same" },
    ]);
  });

  it("the patch replaces each changed field with its language tag; the undo patch carries the old values", () => {
    const draft = { ...current, backend: "restraint tether" };
    const ch = fieldChanges(current, draft);
    expect(buildPatch({ productType: "PET_SUPPLIES", marketplaceId: MP, languageTag: "en_GB", changes: ch.map((c) => ({ field: c.field, values: c.new })) })).toEqual({
      productType: "PET_SUPPLIES", patches: [{ op: "replace", path: "/attributes/generic_keyword", value: [{ value: "restraint tether", language_tag: "en_GB", marketplace_id: MP }] }],
    });
    expect(undoOf(ch)).toEqual([{ field: "generic_keyword", values: [good.backend] }]);
  });

  it("the checks re-run on a draft", () => {
    const c = good as ListingContent;
    expect(auditListing({ ...input(), content: withText(c, { ...current, backend: "B0ABCDEFGH" }) }).checks.find((x) => x.id === "backend_asins")!.state).toBe("fail");
  });
});

describe("who may edit", () => {
  it("own brand on My brands only; wholesale is read-only", () => {
    expect(listingScope({ type: "own_brand", brand: "MTIMEDCARE", myBrands: ["Mtimedcare", "KALOOCARE"] }).editable).toBe(true);
    expect(listingScope({ type: "wholesale", brand: "Biotene", myBrands: ["MTIMEDCARE"] })).toMatchObject({ editable: false, why: expect.stringMatching(/only the brand owner/) });
    expect(listingScope({ type: "own_brand", brand: "Other", myBrands: ["MTIMEDCARE"] }).editable).toBe(false);
    expect(listingScope({ type: "own_brand", brand: null, myBrands: ["MTIMEDCARE"] }).editable).toBe(false);
  });
});

describe("terms and results", () => {
  it("ads search terms and Brand Analytics over 90 days, imports not double counted, ASIN searches left out", () => {
    const t = termStats({
      today: "2027-01-05", days: 90,
      ads: [
        { term: "Dog Car Harness", dateFrom: "2026-12-20", dateTo: "2026-12-20", impressions: 100, clicks: 5, orders: 1, source: "api" },
        { term: "dog car harness", dateFrom: "2026-12-01", dateTo: "2026-12-31", impressions: 999, clicks: 99, orders: 9, source: "import" }, // overlaps the API: left out
        { term: "dog car harness", dateFrom: "2026-11-01", dateTo: "2026-11-30", impressions: 50, clicks: 2, orders: 1, source: "import" },
        { term: "b0abcdefgh", dateFrom: "2026-12-20", dateTo: "2026-12-20", impressions: 10, clicks: 1, orders: 1, source: "api" },
        { term: "old", dateFrom: "2026-09-01", dateTo: "2026-09-30", impressions: 10, clicks: 1, orders: 1, source: "import" }, // before the 90 days
      ],
      sqp: [{ query: "dog car harness", week_start: "2026-12-13", impressions_asin: 300, clicks_asin: 10, purchases_asin: 3 }],
    });
    expect(t).toEqual([{ term: "dog car harness", impressions: 450, clicks: 17, purchases: 5, sources: ["ads", "sqp"] }]);
  });

  it("sessions and conversion from Sales and Traffic; impression share from SQP", () => {
    const json = { salesAndTrafficByAsin: [{ childAsin: "B0X", salesByAsin: { unitsOrdered: 12 }, trafficByAsin: { sessions: 300, pageViews: 420, buyBoxPercentage: 98 } }] };
    expect(parseSalesTraffic(json, "B0X", "2027-01-01", "2027-01-14")).toEqual({ from: "2027-01-01", to: "2027-01-14", sessions: 300, pageViews: 420, units: 12, conversion: 4, buyBoxPct: 98 });
    expect(sqpShare([{ week_start: "2027-01-03", impressions_asin: 50, impressions_total: 1000 }, { week_start: "2026-12-01", impressions_asin: 1, impressions_total: 1 }], "2027-01-01", "2027-01-14")).toBe(5);
  });
});

describe("backend: PTD's hard limit, and a warning past what Amazon UK indexes (Step 7.4a)", () => {
  const long = Array.from({ length: 60 }, (_, i) => `term${i}`).join(" "); // 409 bytes
  it("over 250 bytes but within PTD's limit: a warning, not an error; PTD's limit still decides the error", () => {
    const big: PtdLimits = { ...LIMITS, backendBytes: 2000 };
    expect(check(input({ backend: long }, big), "backend_indexed")).toMatchObject({ state: "fail", level: "warn", detail: expect.stringMatching(/^409 bytes: Amazon UK indexes about the first 250 bytes/) });
    expect(check(input({ backend: long }, big), "backend_bytes")).toMatchObject({ state: "pass", detail: "409 of 2000 bytes (PET_SUPPLIES)." });
    expect(check(input({ backend: long }, LIMITS), "backend_bytes")).toMatchObject({ state: "fail", level: "error" });
    expect(check(input({ backend: "x".repeat(BACKEND_INDEXED_BYTES) }, big), "backend_indexed").state).toBe("pass");
    expect(check(input({ backend: "x".repeat(BACKEND_INDEXED_BYTES + 1) }, big), "backend_indexed").state).toBe("fail");
  });
});
