import "server-only";
import nodemailer from "nodemailer";

/**
 * The app's one mailer. SMTP (your cPanel mailbox) when SMTP_HOST, SMTP_USER and SMTP_PASS are set:
 * implicit TLS on 465 with the certificate verified, falling back to STARTTLS on 587 only when 465
 * can't be reached. Otherwise Resend when RESEND_API_KEY is set. ALERT_EMAIL_TO receives the
 * notifications; ALERT_EMAIL_FROM is the sender (else SMTP_USER). Nothing is sent without them.
 * Every subject starts "[WS]". Error messages never carry the password or key.
 */

export interface Mail { from: string; to: string[]; subject: string; text: string; html: string }
export type Transport = (m: Mail) => Promise<void>;

export const SUBJECT_PREFIX = "[WS]";
export const withPrefix = (s: string) => (s.startsWith(SUBJECT_PREFIX) ? s : `${SUBJECT_PREFIX} ${s}`);

const smtpSet = () => !!process.env.SMTP_HOST && !!process.env.SMTP_USER && !!process.env.SMTP_PASS;
export function mailerKind(): "smtp" | "resend" | null {
  return smtpSet() ? "smtp" : process.env.RESEND_API_KEY ? "resend" : null;
}

/** Notifications can go: a mailer and somebody to send them to. */
export function emailConfigured(): boolean {
  return !!mailerKind() && !!process.env.ALERT_EMAIL_TO;
}

/** Sign-in links need only a mailer (they go to the address signing in). */
export function signInEmailConfigured(): boolean {
  return !!mailerKind();
}

/** The app's public address, for links in emails. */
export function appUrl(): string {
  const u = process.env.APP_URL ?? "https://ws.dgr8cali.co.uk";
  return u.replace(/\/$/, "");
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Strip anything secret from an error before it's logged or shown. */
export function scrub(msg: string): string {
  let out = msg;
  for (const k of ["SMTP_PASS", "SMTP_USER", "RESEND_API_KEY"]) {
    const v = process.env[k];
    if (v && v.length >= 4) out = out.split(v).join(`[${k}]`);
  }
  return out.slice(0, 500);
}

let testTransport: Transport | null = null;
/** Tests replace the transport (nothing leaves the machine). */
export function __setTransportForTests(t: Transport | null) { testTransport = t; }

/** Once 465 has been unreachable, this process uses 587 (STARTTLS). */
let use587 = false;
export function __resetSmtpFallbackForTests() { use587 = false; }

const UNREACHABLE = new Set(["ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ECONNECTION", "ESOCKET"]);
type SmtpErr = Error & { code?: string; responseCode?: number };
/** 465 can't be reached at all (not a login or message refusal, which has an SMTP response code). */
export const unreachable = (e: SmtpErr) => !e.responseCode && !!e.code && UNREACHABLE.has(e.code);

export function smtpOptions(port: number) {
  const host = process.env.SMTP_HOST!;
  return {
    host, port, secure: port === 465, requireTLS: port !== 465,
    auth: { user: process.env.SMTP_USER!, pass: process.env.SMTP_PASS! },
    tls: { rejectUnauthorized: true, servername: host, minVersion: "TLSv1.2" as const },
    connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 30_000,
  };
}

type Factory = (opts: ReturnType<typeof smtpOptions>) => { sendMail: (m: Record<string, unknown>) => Promise<unknown> };
let factory: Factory = (o) => nodemailer.createTransport(o);
/** Tests swap nodemailer's createTransport to check the 465 → 587 fallback. */
export function __setSmtpFactoryForTests(f: Factory | null) { factory = f ?? ((o) => nodemailer.createTransport(o)); }

async function smtpSend(m: Mail) {
  const port = Number(process.env.SMTP_PORT || 465);
  const send = (p: number) => factory(smtpOptions(p)).sendMail({ from: m.from, to: m.to.join(", "), subject: m.subject, text: m.text, html: m.html });
  if (port !== 465 || use587) { await send(port === 465 ? 587 : port); return; }
  try { await send(465); } catch (e) {
    if (!unreachable(e as SmtpErr)) throw e;
    // 465 is blocked: STARTTLS on 587, still with the certificate checked.
    await send(587);
    use587 = true;
  }
}

async function resendSend(m: Mail) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: m.from, to: m.to, subject: m.subject, html: m.html, text: m.text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

const defaultFrom = () => process.env.ALERT_EMAIL_FROM || (smtpSet() ? `Wholesale Scout <${process.env.SMTP_USER}>` : "Wholesale Scout <onboarding@resend.dev>");

/**
 * Send one email now. `to`: a sign-in link's address; else the alert recipients (ALERT_EMAIL_TO).
 * Returns why it wasn't sent instead of throwing. The subject gets the "[WS]" prefix.
 */
export async function sendEmail(msg: { subject: string; html: string; text: string; to?: string; from?: string }): Promise<{ sent: boolean; reason?: string }> {
  const kind = mailerKind();
  if (!testTransport && !kind) return { sent: false, reason: "Email isn't set up: SMTP_HOST, SMTP_USER and SMTP_PASS (or RESEND_API_KEY)" };
  const to = msg.to ? [msg.to] : (process.env.ALERT_EMAIL_TO ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!to.length) return { sent: false, reason: "ALERT_EMAIL_TO isn't set" };
  const mail: Mail = { from: msg.from || defaultFrom(), to, subject: withPrefix(msg.subject), text: msg.text, html: msg.html };
  try {
    if (testTransport) await testTransport(mail);
    else if (kind === "smtp") await smtpSend(mail);
    else await resendSend(mail);
    return { sent: true };
  } catch (e) {
    return { sent: false, reason: scrub((e as Error).message || String(e)) };
  }
}
