import { describe, expect, it } from "vitest";
import {
  auditListing, BACKEND_MAX_BYTES, relevantTerms, buildPatch, HIGHLIGHTS_ATTR, sendProblems, TITLE_MAX_CHARS, fieldChanges, keywordCoverage, listingScope, MAIN_IMAGE_PX, parseListingContent, parsePtdLimits, parseSalesTraffic, sqpShare, termStats, topFixes, undoOf, wordDiff, withText,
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
  title: "MTIMEDCARE Dog Car Harness, Seat Belt Clip, Padded Vest, Puppy Travel Lead",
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
    expect(parsePtdLimits("PET_SUPPLIES", schema)).toEqual({ productType: "PET_SUPPLIES", titleMax: 150, bulletMax: 500, bulletCount: 5, backendBytes: 250, descriptionMax: 2000, highlightsAttr: null, highlightsMax: null });
    expect(parsePtdLimits("X", {})).toEqual({ productType: "X", titleMax: null, bulletMax: null, bulletCount: null, backendBytes: null, descriptionMax: null, highlightsAttr: null, highlightsMax: null });
    // As read 13 Dec 2026 for PERSONAL_PILL_DISPENSER and ANIMAL_HARNESS: item_name 200, Item Highlight (title_differentiation) 125.
    const real = { properties: { item_name: { items: { properties: { value: { maxLength: 200 } } } }, [HIGHLIGHTS_ATTR]: { title: "Item Highlight", items: { properties: { value: { maxLength: 125 } } } } } };
    expect(parsePtdLimits("PERSONAL_PILL_DISPENSER", real)).toMatchObject({ titleMax: 200, highlightsAttr: "title_differentiation", highlightsMax: 125 });
  });
});

describe("the checks", () => {
  it("a clean listing passes every check and scores 100", () => {
    const a = auditListing(input());
    expect(a.checks.filter((c) => c.state !== "pass")).toEqual([]);
    expect(a.score).toBe(100);
    expect(topFixes(a)).toEqual([]);
  });

  it("title: over 75 characters fails whatever the schema allows (Amazon may rewrite or suppress); a smaller schema limit wins", () => {
    const t75 = "x".repeat(TITLE_MAX_CHARS), t76 = "x".repeat(TITLE_MAX_CHARS + 1);
    expect(check(input({ title: t76 }, { ...LIMITS, titleMax: 200 }), "title_length")).toMatchObject({ state: "fail", level: "error", detail: expect.stringMatching(/^76 characters, over Amazon's 75 .*Amazon may rewrite or suppress it\.$/) });
    expect(check(input({ title: t75 }, { ...LIMITS, titleMax: 200 }), "title_length").state).toBe("pass");
    expect(check(input({ title: t76 }, null), "title_length").state).toBe("fail");
    expect(check(input({ title: t75 }, { ...LIMITS, titleMax: 60 }), "title_length").detail).toMatch(/over Amazon's 60/);
    expect(check(input({ title: "MTIMEDCARE Dog Car Harness" }), "title_length")).toMatchObject({ state: "fail", level: "warn" }); // under half of 75
  });

  it("Item highlights (title_differentiation): present, at most 125, no title words; only when the product type has it", () => {
    const L = { ...LIMITS, highlightsAttr: HIGHLIGHTS_ATTR, highlightsMax: 125 };
    expect(check(input({}, L), "highlights")).toMatchObject({ state: "fail", level: "warn", detail: expect.stringMatching(/^No Item Highlights/) });
    expect(check(input({ highlights: "Breathable mesh, two adjustment points" }, L), "highlights").state).toBe("pass");
    expect(check(input({ highlights: "Padded harness for travel" }, L), "highlights").detail).toMatch(/padded, harness, travel/);
    expect(check(input({ highlights: "y".repeat(126) }, L), "highlights")).toMatchObject({ state: "fail", level: "error" });
    expect(check(input({}, LIMITS), "highlights")).toBeUndefined();
  });

  it("main keyword in the title's first 75 characters", () => {
    const late = "MTIMEDCARE Adjustable Padded Vest for Small and Medium Sized Dogs in Every Colour and Style, Dog Car Harness";
    expect(check(input({ title: late }), "title_keyword")).toMatchObject({ state: "fail", fix: 'Put "dog car harness" right after the brand name.' });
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
    expect(check(input({}, { ...LIMITS, backendBytes: null }), "backend_bytes").state).toBe("pass");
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

describe("score fixes (Step 7.5 0b)", () => {
  const coverageGroup = (x: AuditInput) => auditListing(x).groups.find((g) => g.group === "keywords")!.score;
  it("keyword coverage scores in proportion: covered ÷ checked × 15", () => {
    // All three converting terms covered: 15 of 15.
    expect(coverageGroup(input())).toBe(15);
    // Two of three (no "puppy travel lead"): 10 of 15, not 0.
    const twoOfThree = input({ title: "MTIMEDCARE Dog Car Harness, Seat Belt Clip, Padded Vest", backend: "restraint" });
    expect(check(twoOfThree, "keywords_coverage")).toMatchObject({ state: "fail", share: 2 / 3 });
    expect(coverageGroup(twoOfThree)).toBe(10);
    // One of three: 5.
    expect(coverageGroup(input({ title: "MTIMEDCARE Dog Car Harness", bullets: good.bullets.map((b) => b.replace(/seat belt/i, "")), backend: "restraint" }))).toBe(5);
  });

  it("an Amazon image issue counts once, under Amazon's listing issues; the images check is informational", () => {
    const img = { code: "20015", message: "Your image file type isn't supported.", severity: "WARNING" as const, attributes: [], categories: ["INVALID_IMAGE"], enforcement: [] };
    const a = auditListing(input({ issues: [img] }));
    const images = a.groups.find((g) => g.group === "images")!;
    expect(a.checks.find((c) => c.id === "images_issues")).toMatchObject({ state: "fail", info: true });
    expect(images.score).toBe(15); // count and main image pass: the issue doesn't take points here
    expect(a.groups.find((g) => g.group === "issues")!.score).toBe(0); // …only here
    expect(a.score).toBe(85);
  });

  it("a term marked not relevant leaves coverage, the main keyword and the score; restoring brings it back", () => {
    const t = [...terms, { term: "dog car harness xl 14 day", impressions: 3000, clicks: 200, purchases: 30, sources: ["ads" as const] }];
    const before = auditListing(input({}, LIMITS, t));
    expect(before.mainKeyword).toBe("dog car harness xl 14 day");
    expect(before.coverage.find((r) => r.term === "dog car harness xl 14 day")!.covered).toBe(false);
    expect(before.groups.find((g) => g.group === "keywords")!.score).toBe(11.3);
    const dismissed = [{ term: "Dog Car Harness XL  14 day", reason: "One size; not a 14-day product", dismissedAt: "2026-12-13T15:00:00Z" }];
    const after = auditListing({ ...input({}, LIMITS, t), dismissed });
    expect(after.coverage.map((r) => r.term)).not.toContain("dog car harness xl 14 day");
    expect(after.mainKeyword).toBe("dog car harness");
    expect(after.groups.find((g) => g.group === "keywords")!.score).toBe(15);
    expect(after.dismissed).toEqual(dismissed);
    expect(relevantTerms(t, dismissed).map((x) => x.term)).not.toContain("dog car harness xl 14 day");
    expect(relevantTerms(t, []).length).toBe(t.length);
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

describe("Step 7.6: hard backend limit, the send rules, Resolved – stale", () => {
  const long = Array.from({ length: 60 }, (_, i) => `term${i}`).join(" "); // 409 bytes
  it("backend over 249 bytes fails as an error even where the schema allows 2000", () => {
    const big: PtdLimits = { ...LIMITS, backendBytes: 2000 };
    expect(check(input({ backend: long }, big), "backend_bytes")).toMatchObject({ state: "fail", level: "error", detail: "409 bytes, over Amazon's 249: over it the whole field can be ignored." });
    expect(check(input({ backend: "x".repeat(BACKEND_MAX_BYTES) }, big), "backend_bytes").state).toBe("pass");
    expect(check(input({ backend: "x".repeat(BACKEND_MAX_BYTES + 1) }, big), "backend_bytes").state).toBe("fail");
    expect(auditListing(input({ backend: long }, big)).checks.some((c) => c.id === "backend_indexed")).toBe(false);
  });

  it("Send to Amazon's own refusals: title over 75, backend over 249 bytes, highlights over 125 or not on the product type", () => {
    const t = { title: "x".repeat(76), bullets: [], backend: long, highlights: "h" };
    const p = sendProblems(t, { ...LIMITS, titleMax: 200, backendBytes: 2000 });
    expect(p[0]).toMatch(/^The title is 76 characters: Amazon allows 75/);
    expect(p[1]).toBe("The backend search terms are 409 bytes: Amazon's limit is 249.");
    expect(p[2]).toMatch(/no Item Highlights attribute \(title_differentiation\)/);
    expect(sendProblems({ title: "x".repeat(75), bullets: [], backend: "a b", highlights: "z".repeat(126) }, { ...LIMITS, highlightsAttr: HIGHLIGHTS_ATTR, highlightsMax: 125 })).toEqual(["Item Highlights are 126 characters: Amazon allows 125."]);
    expect(sendProblems({ title: good.title!, bullets: good.bullets, backend: good.backend! }, LIMITS)).toEqual([]);
  });

  it("Resolved – stale: the issue leaves the score and Fix first, shown as resolved; others still count", () => {
    const img = { code: "20015", message: "Your image file type isn't supported.", severity: "ERROR" as const, attributes: [], categories: ["INVALID_IMAGE"], enforcement: [] };
    const open = auditListing(input({ issues: [img] }));
    expect(open.score).toBeLessThan(100);
    const r = auditListing({ ...input({ issues: [img] }), resolved: [{ code: "20015", resolvedAt: "2026-12-13T15:00:00Z" }] });
    expect(r.score).toBe(100);
    expect(topFixes(r)).toEqual([]);
    expect(r.checks.find((c) => c.id === "resolved_20015")).toMatchObject({ state: "pass", label: "20015: resolved – stale" });
    expect(r.checks.find((c) => c.id === "images_issues")!.state).toBe("pass");
  });

  it("a field emptied by Undo is deleted, not replaced with nothing", () => {
    const p = buildPatch({ productType: "PET_SUPPLIES", marketplaceId: MP, languageTag: "en_GB", changes: [{ field: "title_differentiation", values: [] }, { field: "item_name", values: ["T"] }] });
    expect(p.patches).toEqual([{ op: "delete", path: "/attributes/title_differentiation" }, { op: "replace", path: "/attributes/item_name", value: [{ value: "T", language_tag: "en_GB", marketplace_id: MP }] }]);
  });
});
