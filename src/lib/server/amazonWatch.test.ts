import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const notified = vi.hoisted(() => ({ calls: [] as { kind: string; subject: string; text: string; dedupeKey?: string }[] }));
vi.mock("./notify", () => ({
  notify: vi.fn(async (kind: string, m: { subject: string; text: string }, o: { dedupeKey?: string } = {}) => {
    notified.calls.push({ kind, subject: m.subject, text: m.text, dedupeKey: o.dedupeKey });
    return { state: "sent" };
  }),
}));
import { WATCH_SOURCES } from "../amazonWatch";
import type { SpApiClient } from "../spapi/client";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { advanceAmazonWatch, amazonRulesView, amazonWatchFacts, markChangesSeen } from "./amazonWatch";
import { buildSteps, type TodayFacts } from "./nextSteps";

// 06:00 UK on 14 Dec 2026 (GMT).
const AT = (h: number, m = 0, day = 14) => new Date(`2026-12-${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
const DEP = (removal: string) => `---\nupdatedAt: 2026-09-09\n---\n# SP-API Deprecation Schedule\n## Orders API\n| Orders v0 | All | January 28, 2026 | ${removal} |\n`;
const NOTES = "# SP-API Release Notes\n## November 18, 2026\n* Added replenishmentDiscount\n";
const RSS = (titles: string[]) => `<rss><channel>${titles.map((t) => `<item><title>${t}</title><pubDate>Sun, 06 Dec 2026 10:00:00 GMT</pubDate></item>`).join("")}</channel></rss>`;
const PTD = (titleMax: number) => ({ required: ["item_name"], properties: { item_name: { items: { properties: { value: { maxLength: titleMax } } } } } });

let pages: Record<string, string | number>;
let ptd: Record<string, unknown>;
let fetched: string[];
const fetchImpl = async (url: string) => {
  fetched.push(url);
  const v = pages[url];
  if (typeof v === "number" || v == null) return new Response("nope", { status: typeof v === "number" ? v : 404 });
  return new Response(v, { status: 200 });
};
const sp = { productTypeSchema: vi.fn(async (pt: string) => { if (!ptd[pt]) throw new Error("400 bad product type"); return { schema: ptd[pt], version: "1" }; }) } as unknown as SpApiClient;
const tick = (d: Date, force = false) => advanceAmazonWatch({ now: d, fetchImpl: fetchImpl as never, sp, force });

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  __setDbForTests(db as never);
  notified.calls = []; fetched = [];
  db.tables.listing_content = [{ asin: "B0H9ZKYYHZ", product_type: "PERSONAL_PILL_DISPENSER" }, { asin: "B0H9ZH3RV5", product_type: "ANIMAL_HARNESS" }, { asin: "B0HM8FBX3T", product_type: "ANIMAL_HARNESS" }];
  const [dep, notes, rss] = WATCH_SOURCES.map((s) => s.url);
  pages = { [dep]: DEP("March 27, 2027"), [notes]: NOTES, [rss]: RSS(["Audiences API"]) };
  ptd = { PERSONAL_PILL_DISPENSER: PTD(200), ANIMAL_HARNESS: PTD(200) };
});

describe("Amazon changes watch (Step 7.6)", () => {
  it("runs once a day from 06:00 UK; the first run stores a baseline and sends nothing", async () => {
    expect(await tick(AT(5, 59))).toEqual({ state: "idle" });
    const r = await tick(AT(6, 0));
    expect(r).toMatchObject({ state: "checked", sources: 5, changes: 0, baselines: 5, errors: [], email: null });
    // The three public pages (the .md copies) and each product type you sell once.
    expect(fetched).toEqual(WATCH_SOURCES.map((s) => s.url));
    expect((sp.productTypeSchema as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]).sort()).toEqual(["ANIMAL_HARNESS", "PERSONAL_PILL_DISPENSER"]);
    expect((db.tables.amazon_watch_snapshots ?? []).map((s) => s.source).sort()).toEqual(["ads-api-rss", "ptd:ANIMAL_HARNESS", "ptd:PERSONAL_PILL_DISPENSER", "sp-api-deprecations", "sp-api-release-notes"]);
    expect(db.tables.amazon_watch_changes ?? []).toEqual([]);
    expect(notified.calls).toEqual([]);
    expect(await tick(AT(9))).toEqual({ state: "idle" }); // once a day
  });

  it("a change is stored with its diff, raised on Today and emailed (on by default) with the lines; an unchanged source isn't", async () => {
    await tick(AT(6, 0, 13));
    pages[WATCH_SOURCES[0].url] = DEP("February 1, 2027");
    pages[WATCH_SOURCES[2].url] = RSS(["Audiences API", "Reporting v3 stops 30 June 2027"]);
    ptd.ANIMAL_HARNESS = PTD(75);
    const r = await tick(AT(6, 5));
    expect(r).toMatchObject({ state: "checked", changes: 3, baselines: 0, email: "sent" });
    const changes = db.tables.amazon_watch_changes as { source: string; diff: { added: string[]; removed: string[] }; seen_at?: string | null }[];
    expect(changes.map((c) => c.source).sort()).toEqual(["ads-api-rss", "ptd:ANIMAL_HARNESS", "sp-api-deprecations"]);
    expect(changes.find((c) => c.source === "sp-api-deprecations")!.diff).toMatchObject({ added: ["| Orders v0 | All | January 28, 2026 | February 1, 2027 |"], removed: ["| Orders v0 | All | January 28, 2026 | March 27, 2027 |"] });
    expect(changes.find((c) => c.source === "ptd:ANIMAL_HARNESS")!.diff).toMatchObject({ added: ["item_name.value: maxLength 75"], removed: ["item_name.value: maxLength 200"] });
    expect(notified.calls).toHaveLength(1);
    expect(notified.calls[0]).toMatchObject({ kind: "amazon_changes", subject: "Amazon changes: 3 sources" });
    expect(notified.calls[0].text).toContain("+ 2026-12-06 | Reporting v3 stops 30 June 2027");
    expect(notified.calls[0].dedupeKey).toBe("amazon-changes:2026-12-14:sp-api-deprecations,ads-api-rss,ptd:ANIMAL_HARNESS");

    // Today: one line for the unread changes, linking to the register.
    const facts = await amazonWatchFacts(AT(7));
    expect(facts.changes).toHaveLength(3);
    const steps = buildSteps({ amazon: facts, system: { cron: null, keepa: { available: false, tokensLeft: null, refillRate: null }, spapi: { configured: true, lastSyncAt: null, error: null } }, ads: { lastBulkImport: null, products: [], launches: [], proposals: [] }, stock: { missingCosts: [], restock: [] }, pl: { candidates: [], leads: [] }, wholesale: { applied: [], toChase: [], shortlist: { outdated: 0, total: 0, oldest: null } } } as TodayFacts, AT(7));
    const line = steps.find((s) => s.id === "system:amazon-changes")!;
    expect(line).toMatchObject({ title: "Amazon changed 3 pages WS watches", cta: { href: "/settings?tab=amazon-rules" } });
    // Every row has been checked within 90 days: no re-check line. Once report retention's check is over 90 days old, it's back.
    expect(steps.find((s) => s.id === "system:amazon-rules-recheck")).toBeUndefined();
    const later = new Date("2027-03-26T07:00:00Z");
    const old = await amazonWatchFacts(later);
    expect(old.recheck.map((r) => r.id)).toContain("reports.retention");
    expect(buildSteps({ amazon: old, system: { cron: null, keepa: { available: false, tokensLeft: null, refillRate: null }, spapi: { configured: true, lastSyncAt: null, error: null } }, ads: { lastBulkImport: null, products: [], launches: [], proposals: [] }, stock: { missingCosts: [], restock: [] }, pl: { candidates: [], leads: [] }, wholesale: { applied: [], toChase: [], shortlist: { outdated: 0, total: 0, oldest: null } } } as TodayFacts, later).some((s) => s.id === "system:amazon-rules-recheck")).toBe(true);

    // Marked read: off Today, still listed in Settings.
    expect(await markChangesSeen(null, AT(8))).toBe(3);
    expect((await amazonWatchFacts(AT(8))).changes).toEqual([]);
    const view = await amazonRulesView(AT(8));
    expect(view.watch.changes).toHaveLength(3);
    expect(view.watch.changes.every((c) => c.seenAt)).toBe(true);
    expect(view.rules.find((x) => x.id === "listing.title.max")).toMatchObject({ value: expect.stringMatching(/^75 characters/), flags: ["add source"] });
  });

  it("a source that can't be read is reported and keeps its snapshot; the others still run", async () => {
    await tick(AT(6, 0, 13));
    pages[WATCH_SOURCES[1].url] = 503;
    pages[WATCH_SOURCES[0].url] = "<!DOCTYPE html><html>a page</html>";
    delete ptd.PERSONAL_PILL_DISPENSER;
    const r = await tick(AT(6, 0));
    expect(r).toMatchObject({ state: "checked", sources: 2, changes: 0 });
    if (r.state !== "checked") throw new Error("not checked");
    expect(r.errors).toEqual([
      "SP-API deprecation schedule: got an HTML page, not markdown",
      "SP-API release notes: 503 from developer-docs.amazon",
      "Product Type Definitions PERSONAL_PILL_DISPENSER: 400 bad product type",
    ]);
    expect((db.tables.amazon_watch_snapshots ?? []).find((s) => s.source === "sp-api-release-notes")!.lines).toEqual(["# SP-API Release Notes", "## November 18, 2026", "* Added replenishmentDiscount"]);
    expect((await amazonRulesView()).watch.lastError).toMatch(/503/);
    expect(notified.calls).toEqual([]);
  });

  it("Check now runs whatever the time", async () => {
    expect(await tick(AT(3), true)).toMatchObject({ state: "checked", baselines: 5 });
  });
});
