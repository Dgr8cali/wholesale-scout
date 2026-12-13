import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { __setDbForTests } from "./db";
import { __setTransportForTests, type Mail } from "./email";
import { FakeDb } from "./fakeDb";
import { advanceNotify, digestOf, notify, notifyOverview, notifySystem, saveNotifySettings, sendTestEmail } from "./notify";

const ENV = { SMTP_HOST: "mail.example.test", SMTP_USER: "alerts@example.test", SMTP_PASS: "s3cret-pass", ALERT_EMAIL_TO: "me@example.test" };
const saved: Record<string, string | undefined> = {};
let db: FakeDb;
let sent: Mail[];
let failNext: string[];
// 12:00 UK on 12 Dec 2026 (GMT).
const NOON = new Date("2026-12-12T12:00:00Z");
const at = (m: number) => new Date(NOON.getTime() + m * 60_000);
const msg = (s: string) => ({ subject: s, text: `${s} text`, html: `<p>${s}</p>` });
const rows = () => db.tables.notify_outbox ?? [];

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v; }
  db = new FakeDb();
  __setDbForTests(db as never);
  sent = []; failNext = [];
  __setTransportForTests(async (m) => { const f = failNext.shift(); if (f) throw new Error(f); sent.push(m); });
});
afterEach(() => {
  for (const k of Object.keys(ENV)) { if (saved[k] == null) delete process.env[k]; else process.env[k] = saved[k]; }
  __setTransportForTests(null);
  __setDbForTests(null);
});

describe("notify", () => {
  it("sends now with the [WS] prefix and logs it", async () => {
    expect(await notify("apply_results", msg("Ads applied"), { now: NOON })).toEqual({ state: "sent" });
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe("[WS] Ads applied");
    expect(rows()).toMatchObject([{ kind: "apply_results", status: "sent", attempts: 1, subject: "[WS] Ads applied" }]);
  });

  it("does nothing for a kind switched off, or when email isn't set up", async () => {
    await saveNotifySettings({ enabled: { review_alerts: false } });
    expect(await notify("review_alerts", msg("x"))).toEqual({ state: "off" });
    expect((await notify("auto_run", msg("y"))).state).toBe("sent");
    delete process.env.SMTP_HOST;
    expect(await notify("auto_run", msg("z"))).toEqual({ state: "not configured" });
    expect(sent.map((m) => m.subject)).toEqual(["[WS] y"]);
  });

  it("Reimbursements is off until switched on", async () => {
    expect(await notify("reimbursements", msg("claims"))).toEqual({ state: "off" });
    await saveNotifySettings({ enabled: { reimbursements: true } });
    expect((await notify("reimbursements", msg("claims"))).state).toBe("sent");
    await saveNotifySettings({ enabled: { auto_run: false } });
    expect((await notify("reimbursements", msg("again"))).state).toBe("sent");
  });

  it("sends a system problem once a day per key, with the link", async () => {
    await notifySystem("ads-token", "Amazon Ads needs reconnecting", "Rejected.", "/settings?tab=amazon-ads");
    await notifySystem("ads-token", "Amazon Ads needs reconnecting", "Rejected.", "/settings?tab=amazon-ads");
    await notifySystem("sp-token", "Seller Central rejected", "Rejected.", "/ads/profit");
    expect(sent.map((m) => m.subject)).toEqual(["[WS] Amazon Ads needs reconnecting", "[WS] Seller Central rejected"]);
    expect(sent[0].text).toContain("/settings?tab=amazon-ads");
    expect(sent[0].html).toContain('href="https://');
  });

  it("retries a failed send at most 3 times, then gives up and lists it", async () => {
    failNext = ["ETIMEDOUT 1", "ETIMEDOUT 2", "ETIMEDOUT 3", "ETIMEDOUT 4"];
    expect((await notify("auto_run", msg("Run"), { now: NOON })).state).toBe("failed");
    expect(rows()[0]).toMatchObject({ status: "failed", attempts: 1, next_attempt_at: at(10).toISOString() });
    expect(await advanceNotify({ now: at(5) })).toMatchObject({ retried: 0 }); // not due yet
    expect(await advanceNotify({ now: at(10) })).toMatchObject({ retried: 1, sent: 0 });
    expect(rows()[0]).toMatchObject({ status: "failed", attempts: 2, next_attempt_at: at(40).toISOString() });
    await advanceNotify({ now: at(40) });
    expect(rows()[0]).toMatchObject({ status: "failed", attempts: 3, next_attempt_at: at(160).toISOString() });
    expect(await advanceNotify({ now: at(160) })).toMatchObject({ retried: 1, gaveUp: 1 });
    expect(rows()[0]).toMatchObject({ status: "gave_up", attempts: 4, next_attempt_at: null, last_error: "ETIMEDOUT 4" });
    await advanceNotify({ now: at(600) });
    expect(sent).toHaveLength(0);
    const o = await notifyOverview();
    expect(o.problems).toMatchObject([{ status: "gave_up", attempts: 4, lastError: "ETIMEDOUT 4" }]);
  });

  it("a retry that goes through is marked sent", async () => {
    failNext = ["ECONNREFUSED"];
    await notify("watchlist", msg("Watch"), { now: NOON });
    await advanceNotify({ now: at(10) });
    expect(rows()[0]).toMatchObject({ status: "sent", attempts: 2, last_error: null });
    expect(sent).toHaveLength(1);
  });
});

describe("the daily digest", () => {
  it("queues notifications and sends one email from 18:00 UK, once a day", async () => {
    await saveNotifySettings({ digest: true });
    expect(await notify("auto_run", msg("Run summary"), { now: NOON })).toEqual({ state: "queued" });
    await notify("review_alerts", msg("Reviews: 1 alert"), { now: at(60) });
    expect(sent).toHaveLength(0);
    await advanceNotify({ now: at(5 * 60) }); // 17:00
    expect(sent).toHaveLength(0);
    expect(await advanceNotify({ now: at(6 * 60) })).toMatchObject({ digest: 2 }); // 18:00
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe("[WS] Daily digest: 2 notifications");
    expect(sent[0].text.indexOf("Run summary")).toBeLessThan(sent[0].text.indexOf("Reviews: 1 alert"));
    expect(rows().filter((r) => r.status === "digested")).toHaveLength(2);
    await notify("auto_run", msg("Later"), { now: at(6 * 60 + 30) });
    expect(await advanceNotify({ now: at(7 * 60) })).toMatchObject({ digest: null }); // already sent today
    expect(sent).toHaveLength(1);
    expect(await advanceNotify({ now: new Date("2026-12-13T18:01:00Z") })).toMatchObject({ digest: 1 });
  });

  it("hijacker / Buy Box alerts go straight away even with the digest on, until set otherwise", async () => {
    await saveNotifySettings({ digest: true });
    expect(await notify("hijacker", msg("Possible hijacker"), { now: NOON })).toEqual({ state: "sent" });
    expect(await notify("auto_run", msg("Run"), { now: NOON })).toEqual({ state: "queued" });
    await saveNotifySettings({ instant: { hijacker: false, auto_run: true } });
    expect(await notify("hijacker", msg("Buy Box lost"), { now: NOON })).toEqual({ state: "queued" });
    expect(await notify("auto_run", msg("Run 2"), { now: NOON })).toEqual({ state: "sent" });
  });

  it("switching it off sends what's waiting on the next tick", async () => {
    await saveNotifySettings({ digest: true });
    await notify("auto_run", msg("Run"), { now: NOON });
    await saveNotifySettings({ digest: false });
    expect(await advanceNotify({ now: at(1) })).toMatchObject({ digest: 1 });
    expect(sent[0].subject).toBe("[WS] Daily digest: 1 notification");
  });

  it("builds the digest without doubling the prefix", () => {
    const d = digestOf([{ subject: "[WS] A", text_body: "a", html_body: "<p>a</p>", created_at: NOON.toISOString() }]);
    expect(d.text).toContain("== A (12:00) ==");
    expect(d.html).not.toContain("[WS]");
  });
});

describe("Send test email", () => {
  it("sends whatever the switches, and logs a failure without retrying it", async () => {
    await saveNotifySettings({ enabled: { system: false, auto_run: false }, digest: true });
    expect(await sendTestEmail(NOON)).toEqual({ sent: true });
    expect(sent[0].subject).toBe("[WS] Test email");
    failNext = ["EAUTH 535 bad login for alerts@example.test s3cret-pass"];
    const r = await sendTestEmail(at(1));
    expect(r.sent).toBe(false);
    expect(r.reason).not.toContain("s3cret-pass");
    expect(rows().map((x) => x.status)).toEqual(["sent", "gave_up"]);
  });

  it("overview shows the mailer without any value", async () => {
    const o = await notifyOverview();
    expect(o).toMatchObject({ configured: true, mailer: "smtp", port: 465, recipients: 1, fromSet: false });
    expect(JSON.stringify(o)).not.toMatch(/s3cret|alerts@example|me@example|mail\.example/);
    expect(o.kinds.find((k) => k.id === "hijacker")?.planned).toBe(false);
    expect(o.kinds.find((k) => k.id === "listing")?.planned).toBe(false);
  });
});
