import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { __resetSmtpFallbackForTests, __setSmtpFactoryForTests, __setTransportForTests, emailConfigured, mailerKind, scrub, sendEmail, smtpOptions, unreachable, withPrefix } from "./email";

const ENV = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "RESEND_API_KEY", "ALERT_EMAIL_TO", "ALERT_EMAIL_FROM"] as const;
const saved: Record<string, string | undefined> = {};
const smtp = () => Object.assign(process.env, { SMTP_HOST: "mail.example.test", SMTP_USER: "alerts@example.test", SMTP_PASS: "s3cret-pass", ALERT_EMAIL_TO: "me@example.test, you@example.test" });
const err = (code: string, responseCode?: number) => Object.assign(new Error(`${code} talking to mail.example.test as alerts@example.test with s3cret-pass`), { code, responseCode });

beforeEach(() => { for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; } __resetSmtpFallbackForTests(); });
afterEach(() => { for (const k of ENV) { if (saved[k] == null) delete process.env[k]; else process.env[k] = saved[k]; } __setSmtpFactoryForTests(null); __setTransportForTests(null); });

/** A mocked nodemailer: records the port of each attempt and fails the ports listed. */
function fakeSmtp(fail: Record<number, Error> = {}) {
  const calls: { port: number; opts: ReturnType<typeof smtpOptions>; mail: Record<string, unknown> }[] = [];
  __setSmtpFactoryForTests((opts) => ({
    sendMail: async (mail) => { calls.push({ port: opts.port, opts, mail }); if (fail[opts.port]) throw fail[opts.port]; return { messageId: "x" }; },
  }));
  return calls;
}

describe("the mailer", () => {
  it("prefers SMTP, else Resend, else nothing", () => {
    expect(mailerKind()).toBeNull();
    expect(emailConfigured()).toBe(false);
    process.env.RESEND_API_KEY = "re_test";
    expect(mailerKind()).toBe("resend");
    smtp();
    expect(mailerKind()).toBe("smtp");
    expect(emailConfigured()).toBe(true);
    delete process.env.SMTP_PASS;
    expect(mailerKind()).toBe("resend");
  });

  it("prefixes the subject once with [WS]", () => {
    expect(withPrefix("Ads applied")).toBe("[WS] Ads applied");
    expect(withPrefix("[WS] Ads applied")).toBe("[WS] Ads applied");
  });

  it("sends over 465 with TLS and the certificate checked, to every ALERT_EMAIL_TO address", async () => {
    smtp();
    const calls = fakeSmtp();
    expect(await sendEmail({ subject: "Hello", text: "t", html: "<p>h</p>" })).toEqual({ sent: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].opts).toMatchObject({ port: 465, secure: true, tls: { rejectUnauthorized: true, servername: "mail.example.test" } });
    expect(calls[0].mail).toMatchObject({ subject: "[WS] Hello", to: "me@example.test, you@example.test", from: "Wholesale Scout <alerts@example.test>", text: "t", html: "<p>h</p>" });
  });

  it("falls back to 587 STARTTLS only when 465 can't be reached, and stays there", async () => {
    smtp();
    const calls = fakeSmtp({ 465: err("ETIMEDOUT") });
    expect((await sendEmail({ subject: "a", text: "", html: "" })).sent).toBe(true);
    expect(calls.map((c) => c.port)).toEqual([465, 587]);
    expect(calls[1].opts).toMatchObject({ secure: false, requireTLS: true, tls: { rejectUnauthorized: true } });
    await sendEmail({ subject: "b", text: "", html: "" });
    expect(calls.map((c) => c.port)).toEqual([465, 587, 587]);
  });

  it("doesn't fall back on a login or message refusal, and never shows the password or user", async () => {
    smtp();
    const calls = fakeSmtp({ 465: err("EAUTH", 535) });
    const r = await sendEmail({ subject: "a", text: "", html: "" });
    expect(calls.map((c) => c.port)).toEqual([465]);
    expect(r.sent).toBe(false);
    expect(r.reason).not.toContain("s3cret-pass");
    expect(r.reason).not.toContain("alerts@example.test");
    expect(r.reason).toContain("[SMTP_PASS]");
  });

  it("uses SMTP_PORT=587 directly", async () => {
    smtp(); process.env.SMTP_PORT = "587";
    const calls = fakeSmtp();
    await sendEmail({ subject: "a", text: "", html: "" });
    expect(calls.map((c) => c.port)).toEqual([587]);
  });

  it("says why when nothing is set up, and sends a sign-in link to its own address", async () => {
    expect(await sendEmail({ subject: "a", text: "", html: "" })).toMatchObject({ sent: false });
    smtp(); delete process.env.ALERT_EMAIL_TO;
    expect(await sendEmail({ subject: "a", text: "", html: "" })).toEqual({ sent: false, reason: "ALERT_EMAIL_TO isn't set" });
    const calls = fakeSmtp();
    expect((await sendEmail({ subject: "Sign in", text: "", html: "", to: "me@example.test" })).sent).toBe(true);
    expect(calls[0].mail.to).toBe("me@example.test");
  });

  it("knows unreachable from refused", () => {
    expect(unreachable(err("ECONNREFUSED"))).toBe(true);
    expect(unreachable(err("ESOCKET"))).toBe(true);
    expect(unreachable(err("EAUTH", 535))).toBe(false);
    expect(unreachable(err("EENVELOPE", 550))).toBe(false);
    expect(scrub("x".repeat(600))).toHaveLength(500);
  });
});
