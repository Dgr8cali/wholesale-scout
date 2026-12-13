import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const notified = vi.hoisted(() => ({ calls: [] as { kind: string; subject: string; dedupeKey?: string; dedupeHours?: number }[] }));
vi.mock("./notify", () => ({
  notify: vi.fn(async (kind: string, m: { subject: string }, o: { dedupeKey?: string; dedupeHours?: number } = {}) => {
    notified.calls.push({ kind, subject: m.subject, dedupeKey: o.dedupeKey, dedupeHours: o.dedupeHours });
    return { state: "sent" };
  }),
  notifySystem: vi.fn(async () => ({ state: "sent" })),
}));
import { catalog, listing } from "../listingWatch/guard.test";
import type { RawCatalog, RawListing } from "../listingWatch/guard";
import { SpApiClient } from "../spapi/client";
import type { SpApiConfig } from "../spapi/types";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { advanceListingGuard, guardNow, listingGuard } from "./listingGuard";

const CFG: SpApiConfig = { clientId: "c", clientSecret: "s", refreshToken: "r", marketplaceId: "A1F83G8C2ARO7P", sellerId: "MYSELLER", endpoint: "https://sellingpartnerapi-eu.amazon.com" };
const A = "B0OWNBRAND", W = "B0WHOLESAL";
// 07:30 UK on 21 Dec 2026 (GMT).
const AT = (h: number, m = 0, day = 21) => new Date(`2026-12-${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let pages: { listings: Record<string, RawListing | number>; catalog: Record<string, RawCatalog | number> };
let calls: string[];
function client() {
  const fn = async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("https://api.amazon.com/auth/o2/token")) return json({ access_token: "t", expires_in: 3600 });
    calls.push(url.replace(CFG.endpoint, "").split("?")[0]);
    const li = url.match(/\/listings\/2021-08-01\/items\/MYSELLER\/([^?]+)/);
    if (li) { const v = pages.listings[decodeURIComponent(li[1])]; return typeof v === "number" ? json({ errors: [{ message: "x" }] }, v) : v ? json(v) : json({ errors: [{ message: "not found" }] }, 404); }
    const ci = url.match(/\/catalog\/2022-04-01\/items\/([A-Z0-9]{10})/);
    if (ci) { const v = pages.catalog[ci[1]]; return typeof v === "number" ? json({ errors: [{ message: "x" }] }, v) : v ? json(v) : json({ errors: [{ message: "not found" }] }, 404); }
    return json({ errors: [{ message: "unhandled" }] }, 404);
  };
  return new SpApiClient(CFG, fn as unknown as typeof fetch, async () => {});
}

let db: FakeDb;
const alerts = () => (db.tables.listing_alerts ?? []) as { asin: string; kind: string; before_value: string | null; after_value: string | null; not_by_me: boolean | null; resolved_at: string | null }[];
beforeEach(() => {
  db = new FakeDb();
  __setDbForTests(db as never);
  notified.calls = []; calls = [];
  db.tables.amazon_inventory = [{ sku: "SKU-A", asin: A, total: 5, fulfillable: 5, inbound: 0 }, { sku: "SKU-W", asin: W, total: 0, fulfillable: 0, inbound: 0 }];
  db.tables.ads_launch_plans = [{ asin: A, start_date: "2026-11-01" }];
  pages = { listings: { "SKU-A": listing(), "SKU-W": listing() }, catalog: { [A]: catalog({ title: "My own thing" }), [W]: catalog() } };
});
const tick = (d: Date) => advanceListingGuard({ now: d, sp: client() });

describe("the daily listing guard", () => {
  it("reads every ASIN of yours once a day from 07:30 UK, then compares", async () => {
    expect(await tick(AT(7, 0))).toEqual({ state: "idle" });
    expect(await tick(AT(7, 30))).toMatchObject({ state: "checked", asins: 2, alerts: 0, left: 0 });
    // The listing optimiser stores its content from the same reads (plus A+ publish records).
    expect(calls.filter((c) => !c.startsWith("/aplus/")).sort()).toEqual([`/catalog/2022-04-01/items/${A}`, `/catalog/2022-04-01/items/${W}`, "/listings/2021-08-01/items/MYSELLER/SKU-A", "/listings/2021-08-01/items/MYSELLER/SKU-W"]);
    expect(await tick(AT(9))).toEqual({ state: "idle" }); // once a day

    // Next day: someone retitles your own-brand listing and swaps its image; the wholesale one is suppressed.
    pages.catalog[A] = catalog({ title: "My own thing - CHEAP", image: "https://m.media-amazon.com/images/I/new.jpg" });
    pages.listings["SKU-W"] = listing({ status: ["DISCOVERABLE"], issues: [{ code: "18027", message: "Main image missing", severity: "ERROR", enforcements: { actions: [{ action: "LISTING_SUPPRESSED" }] } }] });
    expect(await tick(AT(7, 31, 22))).toMatchObject({ state: "checked", alerts: 5 });
    const own = alerts().filter((a) => a.asin === A);
    expect(own.map((a) => [a.kind, a.before_value, a.after_value, a.not_by_me])).toEqual([
      ["listing_title", "My own thing", "My own thing - CHEAP", true],
      ["listing_image", "https://m.media-amazon.com/images/I/aaa.jpg", "https://m.media-amazon.com/images/I/new.jpg", true],
    ]);
    expect(alerts().filter((a) => a.asin === W).map((a) => a.kind).sort()).toEqual(["listing_issue", "listing_status", "listing_suppressed"]);
    const t = notified.calls.find((c) => c.dedupeKey === `guard:${A}:listing_title`)!;
    expect(t).toMatchObject({ kind: "listing", dedupeHours: 6 });
    expect(t.subject).toMatch(/^Changed, not by you: Title changed/);

    // Fixed the day after: the suppression and the error close; the status change is recorded again.
    pages.listings["SKU-W"] = listing();
    await tick(AT(7, 45, 23));
    const w = alerts().filter((a) => a.asin === W);
    expect(w.filter((a) => a.kind === "listing_suppressed" || a.kind === "listing_issue").every((a) => a.resolved_at)).toBe(true);

    const g = await listingGuard(A);
    expect(g.latest).toMatchObject({ title: "My own thing - CHEAP", bullets: ["Controls algae", "Safe for fish"], brand: "Tetra" });
    expect(g.changes.map((c) => c.kind).sort()).toEqual(["listing_image", "listing_title"]);
  });

  it("a read that fails is recorded and the rest carry on", async () => {
    pages.catalog[W] = 500;
    expect(await tick(AT(7, 30))).toMatchObject({ state: "checked", asins: 1, failed: 1 });
    expect((db.tables.listing_guard_snapshots as { asin: string; error: string | null }[]).find((s) => s.asin === W)?.error).toMatch(/500/);
    expect((await listingGuard(W)).lastError).toMatch(/500/);
  });

  it("still throttled after the retries: waits and carries on with the same ASIN", async () => {
    pages.catalog[A] = 429;
    expect(await tick(AT(7, 30))).toMatchObject({ state: "error" });
    expect(await tick(AT(7, 31))).toEqual({ state: "waiting" });
    pages.catalog[A] = catalog();
    expect(await tick(AT(7, 34))).toMatchObject({ state: "checked", asins: 2 });
  });

  it("Check now reads one product", async () => {
    expect(await guardNow(A, { now: AT(12), sp: client() })).toEqual({ ok: true, alerts: 0 });
    pages.listings["SKU-A"] = listing({ price: null });
    expect(await guardNow(A, { now: AT(13), sp: client() })).toEqual({ ok: true, alerts: 1 });
    expect(alerts().map((a) => a.kind)).toEqual(["listing_price_missing"]);
  });
});
