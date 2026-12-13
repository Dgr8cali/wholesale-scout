import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AMAZON_RULES, RECHECK_DAYS, ruleById, ruleFlags } from "./amazonRules";

const ROOT = join(__dirname, "..", "..");
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}
const SRC = files(join(ROOT, "src")).filter((p) => !p.endsWith("amazonRules.ts"));
const text = (p: string) => readFileSync(p, "utf8");
const TAG = /@amazon-rule\s+([a-z0-9.-]+)/g;
const tags = SRC.flatMap((p) => [...text(p).matchAll(TAG)].map((m) => ({ file: p.slice(ROOT.length + 1), id: m[1] })));

describe("Amazon rules register (Step 7.6)", () => {
  it("ids are unique and every row has a rule, value, source and where WS uses it", () => {
    expect(new Set(AMAZON_RULES.map((r) => r.id)).size).toBe(AMAZON_RULES.length);
    for (const r of AMAZON_RULES) {
      expect(r.rule && r.value && r.source && r.usedIn, r.id).toBeTruthy();
      if (r.checked) expect(r.checked, r.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (r.sourceUrl) expect(r.sourceUrl, r.id).toMatch(/^https:\/\//);
    }
  });

  it("every @amazon-rule tag in code names a row, and every row is used in code", () => {
    const unknown = tags.filter((t) => !ruleById(t.id));
    expect(unknown).toEqual([]);
    const used = new Set(tags.map((t) => t.id));
    expect(AMAZON_RULES.map((r) => r.id).filter((id) => !used.has(id))).toEqual([]);
  });

  it("every exported Amazon limit constant (…_CHARS, …_BYTES, …_PX) in src/lib carries a tag", () => {
    // Size caps of WS's own (uploads, report downloads) aren't Amazon rules.
    const OWN = new Set(["MAX_DOC_BYTES", "MAX_FILE_BYTES", "MAX_REPORT_BYTES", "TITLE_BANNED_CHARS"]);
    const untagged: string[] = [];
    for (const p of SRC.filter((f) => f.includes(`${join("src", "lib")}`))) {
      const lines = text(p).split("\n");
      lines.forEach((line, i) => {
        const m = line.match(/export const ([A-Z_]+_(?:CHARS|BYTES|PX))\b/);
        if (!m || OWN.has(m[1])) return;
        const near = lines.slice(Math.max(0, i - 6), i + 1).join("\n");
        if (!/@amazon-rule /.test(near)) untagged.push(`${p.slice(ROOT.length + 1)}: ${m[1]}`);
      });
    }
    expect(untagged).toEqual([]);
  });

  it("docs/AMAZON_RULES.md lists every row with its value and date", () => {
    const md = readFileSync(join(ROOT, "docs", "AMAZON_RULES.md"), "utf8");
    for (const r of AMAZON_RULES) {
      expect(md, r.id).toContain(`\`${r.id}\``);
      if (r.checked) expect(md, r.id).toContain(r.checked);
    }
  });

  it("AGENTS.md tells agents never to use an Amazon rule from memory", () => {
    expect(readFileSync(join(ROOT, "AGENTS.md"), "utf8")).toContain("Never use an Amazon limit, rule or API version from memory. Check Amazon's current docs, cite the URL and date, and add or update the row in docs/AMAZON_RULES.md.");
  });

  it(`flags rows older than ${RECHECK_DAYS} days or never checked as re-check, and rows with no URL as add source`, () => {
    const base = { ...AMAZON_RULES[1], sourceUrl: "https://example.test" };
    expect(ruleFlags({ ...base, checked: "2026-12-13" }, new Date("2027-03-12T12:00:00Z"))).toEqual([]);
    expect(ruleFlags({ ...base, checked: "2026-12-13" }, new Date("2027-03-14T12:00:00Z"))).toEqual(["re-check"]);
    expect(ruleFlags({ ...base, checked: null })).toEqual(["re-check"]);
    expect(ruleFlags({ ...base, sourceUrl: null }, new Date("2026-12-14T12:00:00Z"))).toEqual(["add source"]);
  });
});

describe("register sources (Step 7.5 R)", () => {
  const SOURCED = ["listing.backend.max-bytes", "solicitations.review-window", "reimb.customer-return", "reimb.lost-damaged", "api.ads-reporting-v3",
    "api.pricing-competitive-summary", "api.pricing-item-offers-v0", "api.catalog-items", "ai.anthropic-prices"];
  it("each row checked on 13 Dec 2026 has a public https URL and says how far it is confirmed", () => {
    for (const id of SOURCED) {
      const r = ruleById(id)!;
      expect(r, id).toBeTruthy();
      expect(r.sourceUrl, id).toMatch(/^https:\/\/[a-z0-9.-]+\//);
      expect(r.checked, id).toBe("2026-12-13");
    }
    for (const r of AMAZON_RULES) expect(r.confirmed, r.id).toMatch(/^(confirmed|partly confirmed \(.+\)|not confirmed \(.+\))/);
  });
  it("no confirmed row still says it was given by you", () => {
    expect(AMAZON_RULES.filter((r) => r.confirmed.startsWith("confirmed") && (r.how === "you" || /given by you/i.test(r.source))).map((r) => r.id)).toEqual([]);
  });
  it("the UK return windows are partly confirmed; the Ads v3 end date is confirmed on Amazon's Deprecations page (Step 7.9)", () => {
    expect(ruleById("reimb.customer-return")!.confirmed).toBe("partly confirmed (US announcement; UK page not yet found)");
    expect(ruleById("api.ads-reporting-v3")).toMatchObject({ confirmed: "confirmed", how: "docs", value: expect.stringContaining("30 Jun 2027"), sourceUrl: expect.stringContaining("deprecations") });
    expect(ruleById("api.pricing-competitive-summary")!.value).toMatch(/0\.033 requests\/s, burst 1; up to 20 ASINs/);
  });
});
