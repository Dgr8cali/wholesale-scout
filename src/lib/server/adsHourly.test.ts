import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { hourlyStatus, importHourlyCsv, ingestReceivedEmail } from "./adsHourly";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";
import { verifySvix } from "./webhookSig";

const REAL = readFileSync(join(__dirname, "../ads/__fixtures__/hourly-report.csv"), "utf8");
const HEAD = "Campaign ID,Campaign name,Date,Hour,Impressions,Clicks,Total cost,Purchases,Sales";
const S3 = "https://decorated-reports-prod-dub.s3.eu-west-1.amazonaws.com/2026/12/11/x/hourly.csv?X-Amz-Signature=abc";

let db: FakeDb;
beforeEach(() => { db = new FakeDb(); __setDbForTests(db as never); process.env.RESEND_API_KEY = "re_test_key"; });
afterEach(() => { delete process.env.RESEND_API_KEY; vi.restoreAllMocks(); });

describe("storing hourly rows", () => {
  it("stores the real report and logs the import", async () => {
    const r = await importHourlyCsv(REAL, "AdPilotPro_hourly_SP.csv");
    expect(r).toMatchObject({ rows: 11, campaigns: 5, dateFrom: "2026-12-04", dateTo: "2026-12-10", warnings: [] });
    expect(db.tables.ads_hourly).toHaveLength(11);
    expect(db.tables.ads_hourly_imports).toMatchObject([{ source: "upload", status: "imported", rows: 11, file_name: "AdPilotPro_hourly_SP.csv" }]);
  });

  it("a later report restates its days: values replaced, hours it no longer has removed, other days and campaigns kept", async () => {
    await importHourlyCsv([HEAD, "1,A,2026-12-01,9,10,2,1.00,0,0", "1,A,2026-12-02,9,10,2,1.00,0,0", "1,A,2026-12-02,10,5,1,0.50,0,0", "2,B,2026-12-02,9,3,1,0.30,0,0"].join("\n"), "a.csv");
    await importHourlyCsv([HEAD, "1,A,2026-12-02,9,12,3,1.40,1,12.99", "1,A,2026-12-03,9,4,1,0.40,0,0"].join("\n"), "b.csv");
    const rows = db.tables.ads_hourly.map((r) => `${r.campaign_id} ${r.date} ${r.hour} ${r.clicks} ${r.orders}`).sort();
    expect(rows).toEqual(["1 2026-12-01 9 2 0", "1 2026-12-02 9 3 1", "1 2026-12-03 9 1 0", "2 2026-12-02 9 1 0"]);
  });

  it("a file with no hourly rows is refused and logged as failed", async () => {
    await expect(importHourlyCsv("Campaign ID,Date\n1,2026-12-01\n", "x.csv")).rejects.toThrow(/Not an hourly campaign report/);
    expect(db.tables.ads_hourly_imports).toMatchObject([{ status: "failed" }]);
    expect(db.tables.ads_hourly ?? []).toEqual([]);
  });

  it("status: days, campaigns linked to a product, gaps, latest imports", async () => {
    db.tables.ads_campaigns = [{ campaign_id: "1", asin: "B0TEST0001", name: "A" }, { campaign_id: "9", asin: null, name: "Z" }];
    await importHourlyCsv([HEAD, "1,A,2026-12-01,9,1,1,0.1,0,0", "2,B,2026-12-03,9,1,1,0.1,0,0"].join("\n"), "a.csv");
    const s = await hourlyStatus(new Date("2026-12-12T10:00:00Z"));
    expect(s.coverage).toEqual({ days: 2, from: "2026-12-01", to: "2026-12-03", campaigns: 2, linked: 1, missingDays: ["2026-12-02"] });
    expect(s.imports).toHaveLength(1);
    expect(s.inbound).toEqual({ webhookSecret: false, apiKey: true });
  });
});

/** A mocked Resend API and Amazon report bucket. */
function fetcher(email: { subject?: string; html?: string; text?: string } | number, csv: string | number = REAL) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.startsWith("https://api.resend.com/")) return typeof email === "number" ? new Response("{}", { status: email }) : Response.json(email);
    if (url.startsWith("https://decorated-reports-")) return typeof csv === "number" ? new Response("", { status: csv }) : new Response(csv);
    throw new Error(`unexpected ${url}`);
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe("the report email (Resend inbound)", () => {
  it("reads the email, downloads Amazon's CSV and stores it, once per email", async () => {
    const f = fetcher({ subject: "Your report is ready: WS hourly SP", html: `<a href="${S3.replace(/&/g, "&amp;")}">Download report</a>` });
    expect(await ingestReceivedEmail("em_1", { fetchFn: f.fn })).toEqual({ status: "imported", detail: "11 rows, 2026-12-04…2026-12-10" });
    expect(f.calls[0].url).toBe("https://api.resend.com/emails/receiving/em_1");
    expect((f.calls[0].init?.headers as Record<string, string>).authorization).toBe("Bearer re_test_key");
    expect(f.calls[1]).toMatchObject({ url: S3, init: { redirect: "error" } });
    expect(db.tables.ads_hourly_imports).toMatchObject([{ source: "email", email_id: "em_1", status: "imported", file_name: "hourly.csv" }]);
    // Resend retries: nothing fetched or stored twice.
    expect(await ingestReceivedEmail("em_1", { fetchFn: f.fn })).toEqual({ status: "duplicate", detail: "already imported" });
    expect(f.calls).toHaveLength(2);
  });

  it("an email without Amazon's report link is skipped; a link elsewhere is never fetched", async () => {
    const f = fetcher({ subject: "Hello", html: '<a href="https://evil.example/r.csv">r</a>' });
    expect(await ingestReceivedEmail("em_2", { fetchFn: f.fn })).toEqual({ status: "skipped", detail: "no report link" });
    expect(f.calls.map((c) => c.url)).toEqual(["https://api.resend.com/emails/receiving/em_2"]);
    expect(db.tables.ads_hourly_imports).toMatchObject([{ status: "skipped", file_name: "Hello" }]);
  });

  it("Resend failing throws (the webhook answers 5xx and Resend retries); an expired link throws without the URL", async () => {
    await expect(ingestReceivedEmail("em_3", { fetchFn: fetcher(503).fn })).rejects.toThrow("Resend: reading the received email gave 503");
    const err = await ingestReceivedEmail("em_4", { fetchFn: fetcher({ text: S3 }, 403).fn }).catch((e: Error) => e.message);
    expect(err).toBe("Downloading the report gave 403 (the link lasts 48 hours)");
    expect(db.tables.ads_hourly_imports ?? []).toEqual([]);
  });

  it("without RESEND_API_KEY it records why", async () => {
    delete process.env.RESEND_API_KEY;
    expect((await ingestReceivedEmail("em_5", { fetchFn: fetcher({}).fn })).status).toBe("failed");
    expect(db.tables.ads_hourly_imports).toMatchObject([{ status: "failed", error: "RESEND_API_KEY isn't set: can't read the email." }]);
  });
});

describe("Resend webhook signature (Svix)", () => {
  const secret = `whsec_${Buffer.from("test-signing-key-0123456789").toString("base64")}`;
  const sign = (id: string, ts: string, body: string) => createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64");
  const now = 1_797_000_000_000;
  const ts = String(now / 1000);
  const body = '{"type":"email.received","data":{"email_id":"em_1"}}';
  it("accepts a valid v1 signature among several", () => {
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: `v1,bm90LWl0 v1,${sign("msg_1", ts, body)}` }, body, now)).toBe(true);
  });
  it("refuses a changed body, another id, an old timestamp, a missing secret or header", () => {
    const sig = `v1,${sign("msg_1", ts, body)}`;
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: sig }, body.replace("em_1", "em_2"), now)).toBe(false);
    expect(verifySvix(secret, { id: "msg_2", timestamp: ts, signature: sig }, body, now)).toBe(false);
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: sig }, body, now + 301_000)).toBe(false);
    expect(verifySvix(undefined, { id: "msg_1", timestamp: ts, signature: sig }, body, now)).toBe(false);
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: null }, body, now)).toBe(false);
    expect(verifySvix(secret, { id: "msg_1", timestamp: ts, signature: `v2,${sign("msg_1", ts, body)}` }, body, now)).toBe(false);
  });
});
