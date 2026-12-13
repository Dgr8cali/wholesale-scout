import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isSearchPage, SEARCH_PAGE_PATTERNS } from "./noSearchPages";

const ROOT = join(__dirname, "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".next", "fonts", "icons"]);
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    if (SKIP_DIRS.has(n)) return [];
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    // Code only: tests quote pasted links as parser input, and this guard holds the patterns themselves.
    return /\.(ts|tsx|js|mjs|cjs|sh|py|json|html)$/.test(n) && !/\.test\.(ts|tsx|js)$/.test(n) && !p.endsWith("noSearchPages.ts") ? [p] : [];
  });
}

describe("no Amazon search pages (Step 7.8)", () => {
  it("recognises search pages and leaves product, review and seller pages alone", () => {
    for (const u of ["https://www.amazon.co.uk/s?k=pill+organiser", "https://www.amazon.co.uk/s?k=x&page=2", "https://www.amazon.co.uk/s/ref=nb_sb_noss?field-keywords=x", "https://www.amazon.com/s?me=A1", "https://amazon.co.uk/s"])
      expect(isSearchPage(u), u).toBe(true);
    for (const u of ["https://www.amazon.co.uk/dp/B0H9ZKYYHZ", "https://www.amazon.co.uk/product-reviews/B0H9ZKYYHZ/", "https://www.amazon.co.uk/sp?seller=A30PLPOC3L6XYK", "https://www.amazon.co.uk/stores/x", "https://sellercentral.amazon.co.uk/product-search/search?q=B0H9ZKYYHZ"])
      expect(isSearchPage(u), u).toBe(false);
  });

  it("no code in the app, scripts, infra or the extension holds an Amazon search-page URL", () => {
    const hits: string[] = [];
    for (const dir of ["src", "scripts", "infra", "extension"]) {
      for (const p of files(join(ROOT, dir))) {
        readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (SEARCH_PAGE_PATTERNS.some((re) => re.test(line))) hits.push(`${p.slice(ROOT.length + 1)}:${i + 1}: ${line.trim().slice(0, 120)}`);
        });
      }
    }
    expect(hits).toEqual([]);
  });

  it("the extension has no rank checker (it opened search pages in a tab)", () => {
    const ext = readdirSync(join(ROOT, "extension"));
    expect(ext).not.toContain("ranks.js");
    expect(ext).not.toContain("rankread.js");
    expect(readFileSync(join(ROOT, "extension", "background.js"), "utf8")).not.toMatch(/ranks\.js/);
  });
});
