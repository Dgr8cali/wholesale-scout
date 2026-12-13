import { describe, expect, it } from "vitest";
import { changesEmail, DIFF_MAX_LINES, diffLines, hashLines, normaliseMarkdown, parseRss, ptdLines, rssLines, sourceLabel } from "./amazonWatch";

const MD = `---
updatedAt: 2026-09-09T22:32:48.000Z
---

# SP-API Deprecation Schedule

## Orders API

| Data product     | Removed items | Deprecation date   | Removal date   |
| :--------------- | :------------ | :----------------- | :------------- |
| Orders v0 | \`getOrders\` | January 28, 2026 | March 27, 2027 |
`;

describe("Amazon changes watch: parsing (Step 7.6)", () => {
  it("markdown: front matter, blank lines and table padding don't count", () => {
    const a = normaliseMarkdown(MD);
    expect(a[0]).toBe("# SP-API Deprecation Schedule");
    expect(a.some((l) => l.includes("updatedAt"))).toBe(false);
    // The same page with a new updatedAt and wider columns is the same.
    const b = normaliseMarkdown(MD.replace("2026-09-09", "2026-12-01").replace("| :--------------- |", "| :------------------------ |").replace("Orders v0 |", "Orders v0        |"));
    expect(hashLines(b)).toBe(hashLines(a));
    // An HTML page (the URL without .md) is refused, so it can't fill a diff with page furniture.
    expect(() => normaliseMarkdown("<!DOCTYPE html><html>…")).toThrow(/HTML/);
  });

  it("RSS: one line per item with its date, title, description start and link", () => {
    const xml = `<rss><channel><title>Amazon Ads API Release Notes</title>
      <item><title>Sponsored Brands &amp; IDs</title><description><![CDATA[<p>The campaign.id is now 18 digits.</p>]]></description><link>https://advertising.amazon.com/x</link><pubDate>Sun, 06 Dec 2026 10:00:00 GMT</pubDate></item>
      <item><title>Audiences API</title><description>Six operations</description><pubDate>Thu, 10 Dec 2026 19:00:00 GMT</pubDate></item>
    </channel></rss>`;
    expect(parseRss(xml)).toEqual([
      { date: "2026-12-06", title: "Sponsored Brands & IDs", link: "https://advertising.amazon.com/x", description: "The campaign.id is now 18 digits." },
      { date: "2026-12-10", title: "Audiences API", link: null, description: "Six operations" },
    ]);
    expect(rssLines(xml)[0]).toBe("2026-12-06 | Sponsored Brands & IDs | The campaign.id is now 18 digits. | https://advertising.amazon.com/x");
  });

  it("Product Type Definitions: required attributes and every limit by path, not enums or descriptions", () => {
    const schema = {
      required: ["item_name", "brand"],
      properties: {
        item_name: { type: "array", maxItems: 1, items: { type: "object", required: ["value"], properties: { value: { type: "string", maxLength: 200, description: "Title" } } } },
        title_differentiation: { type: "array", maxUniqueItems: 1, items: { properties: { value: { maxLength: 125 } } } },
        generic_keyword: { items: { properties: { value: { maxLength: 500, maxUtf8ByteLength: 2000 } } } },
        color: { items: { properties: { value: { enum: ["red", "blue"] } } } },
      },
    };
    expect(ptdLines(schema)).toEqual([
      "required: brand, item_name",
      "generic_keyword.value: maxLength 500, maxUtf8ByteLength 2000",
      "item_name: maxItems 1",
      "item_name requires: value",
      "item_name.value: maxLength 200",
      "title_differentiation: maxUniqueItems 1",
      "title_differentiation.value: maxLength 125",
    ]);
    // item_name dropping to 75 shows as one line removed and one added.
    const after = ptdLines({ ...schema, properties: { ...schema.properties, item_name: { ...schema.properties.item_name, items: { ...schema.properties.item_name.items, properties: { value: { maxLength: 75 } } } } } });
    expect(diffLines(ptdLines(schema), after)).toEqual({ added: ["item_name.value: maxLength 75"], removed: ["item_name.value: maxLength 200"], more: 0 });
  });

  it("diff: lines added and removed as sets, capped, with the rest counted", () => {
    expect(diffLines(["a", "b", "c"], ["c", "a", "d"])).toEqual({ added: ["d"], removed: ["b"], more: 0 });
    const many = Array.from({ length: DIFF_MAX_LINES + 5 }, (_, i) => `new ${i}`);
    const d = diffLines([], many);
    expect(d.added).toHaveLength(DIFF_MAX_LINES);
    expect(d.more).toBe(5);
    expect(diffLines(["x".repeat(1000)], [])).toMatchObject({ removed: [expect.stringMatching(/…$/)] });
  });

  it("email: per source, the lines added and removed, the rows due a re-check and a link to the register", () => {
    const m = changesEmail([{ source: "sp-api-deprecations", diff: { added: ["| Orders v0 | All | Jan 28, 2026 | Feb 1, 2027 |"], removed: ["| Orders v0 | All | Jan 28, 2026 | Mar 27, 2027 |"], more: 0 } }, { source: "ptd:ANIMAL_HARNESS", diff: { added: ["x <b>"], removed: [], more: 3 } }], [{ id: "reports.retention", rule: "Report retention" }], "https://ws.example/");
    expect(m.subject).toBe("Amazon changes: 2 sources");
    expect(m.text).toContain("== SP-API deprecation schedule (https://developer-docs.amazon/sp-api/docs/sp-api-deprecations.md)");
    expect(m.text).toContain("+ | Orders v0 | All | Jan 28, 2026 | Feb 1, 2027 |");
    expect(m.text).toContain("- | Orders v0 | All | Jan 28, 2026 | Mar 27, 2027 |");
    expect(m.text).toContain("… and 3 more lines");
    expect(m.text).toContain("reports.retention");
    expect(m.text).toContain("https://ws.example/settings?tab=amazon-rules");
    expect(m.html).toContain("x &lt;b&gt;");
    expect(sourceLabel("ptd:ANIMAL_HARNESS")).toBe("Product Type Definitions: ANIMAL_HARNESS");
  });
});
