import "server-only";
/**
 * Email notifications (Step 6.4) on top of the one mailer (email.ts). Each kind can be switched off
 * in Settings → Notifications; with the daily digest on, notifications wait for one email at 18:00
 * UK. Every send is logged in notify_outbox; a failed one is retried at most 3 times (10 min, 30 min,
 * 2 h), then given up and shown in Settings. A notification never throws to its caller.
 */
import { ukDate, ukMinutes } from "../adsapi/reports";
import { db, must } from "./db";
import { appUrl, emailConfigured, escapeHtml, mailerKind, scrub, sendEmail, withPrefix } from "./email";

export const KINDS = ["auto_run", "apply_results", "review_alerts", "system", "watchlist", "hijacker", "listing", "dayparting", "ads_goals", "reimbursements", "restock", "amazon_changes", "competitors", "visibility", "backups"] as const;
export type NotifyKind = (typeof KINDS)[number];
export const KIND_LABEL: Record<NotifyKind, { label: string; about: string; planned?: boolean }> = {
  auto_run: { label: "Auto-run summary", about: "What a scheduled Ads auto-apply run changed, skipped or stopped on." },
  apply_results: { label: "Apply results", about: "What Apply now (or an undo) sent to Amazon Ads, item by item." },
  review_alerts: { label: "Review alerts", about: "A star rating down 0.1 or more, or a new 1- or 2-star rating." },
  system: { label: "System problems", about: "Amazon rejecting a token, a report pull failing, auto-apply switching itself off. At most once a day each." },
  watchlist: { label: "Watchlist alerts", about: "Shortlist → Watching: price, rank and offer changes." },
  hijacker: { label: "Hijacker / Buy Box", about: "Another seller on your own-brand listing, the Buy Box lost or back, a competitor undercutting a wholesale price, no Buy Box at all. At most one email per product and alert type every 6 hours." },
  listing: { label: "Listing alerts", about: "The Listing guard: errors Amazon reports on a listing, a listing suppressed or not buyable, its status changing, its price missing, and changes to its title, brand, main image, bullet points or category. At most one email per product and alert type every 6 hours." },
  ads_goals: { label: "Goal suggestions", about: "A launch plan reaching a new phase (weeks 1–7 Launch, then Grow): the Ads goal change it suggests. Nothing is switched until you set it." },
  reimbursements: { label: "Reimbursements", about: "Once a week (Monday morning): the possible FBA reimbursement claims open, their estimated value and the deadlines in the next 7 days. Off until you switch it on." },
  restock: { label: "Restock", about: "Once a day (08:00 UK): the SKUs that turned to Send now, Reorder now or Out of stock in the restock plan since the day before. Nothing when none did. WS never creates a shipment or an order." },
  amazon_changes: { label: "Amazon changes", about: "Once a day (06:00 UK), only when something changed: what Amazon changed in the SP-API deprecation schedule, the SP-API release notes, the Ads API release notes or the Product Type Definitions of the product types you sell, with the lines added and removed. Check whether a rule in Settings → Amazon → Rules we depend on moved." },
  competitors: { label: "Competitors", about: "Once a day, after the competitor snapshot (from 07:00 UK), only when something changed: per product, the tracked competitors' price changes, coupons and deals starting or ending, out of stock or back, Best Sellers Rank moves, review jumps, rating changes, new titles or main images, each with before and after. Off until you switch it on. WS never changes a bid from these." },
  visibility: { label: "Visibility", about: "Once a week, when Brand Analytics' Search Query Performance week is in (from Monday): each own-brand product's visibility score (impression share weighted by search volume) and change, and its alerts: a pinned term's impression share down 30% or more, or a term with 1% purchase share or more down to 0. Amazon doesn't share organic rank. Off until you switch it on." },
  backups: { label: "Backups", about: "The nightly offsite backup (Cloudflare R2) or the local copy failing or more than 36 hours old, and the monthly restore test failing or overdue. Sent straight away, once a day per problem until it's fixed." },
  dayparting: { label: "Dayparting", about: "Once a day (17:50 UK, so it joins the 18:00 digest): the bids dayparting cut, raised and put back in the last 24 hours, and the estimated saving. A bid it can't put back is emailed straight away as a System problem." },
};

export const DIGEST_AT = 18 * 60;
/** Waits before each retry; after the last, the send is given up. */
export const RETRY_AFTER_MIN = [10, 30, 120];
export const MAX_ATTEMPTS = RETRY_AFTER_MIN.length + 1;

export interface NotifySettings { enabled: Record<NotifyKind, boolean>; digest: boolean; lastDigestOn: string | null; instant: Record<NotifyKind, boolean> }
/** Kinds sent straight away even with the daily digest on, until you say otherwise. */
export const INSTANT_DEFAULT: NotifyKind[] = ["hijacker", "listing", "backups"];
/** Kinds off until you switch them on. */
export const DEFAULT_OFF: NotifyKind[] = ["reimbursements", "competitors", "visibility"];
export type NotifyResult = { state: "sent" | "queued" | "failed" | "off" | "not configured" | "duplicate"; reason?: string };
export interface Msg { subject: string; text: string; html: string }

const iso = (d: Date) => d.toISOString();
const plusMin = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

export async function notifySettings(): Promise<NotifySettings> {
  let r = await db().from("notify_settings").select("enabled, digest, last_digest_on, instant").eq("id", 1).maybeSingle();
  if (r.error) r = await db().from("notify_settings").select("enabled, digest, last_digest_on").eq("id", 1).maybeSingle(); // before the instant column
  const row = (r.error ? null : r.data) as { enabled: Record<string, boolean> | null; digest: boolean | null; last_digest_on: string | null; instant?: Record<string, boolean> | null } | null;
  const enabled = Object.fromEntries(KINDS.map((k) => [k, typeof row?.enabled?.[k] === "boolean" ? row.enabled[k] : !DEFAULT_OFF.includes(k)])) as Record<NotifyKind, boolean>;
  const instant = Object.fromEntries(KINDS.map((k) => [k, typeof row?.instant?.[k] === "boolean" ? row.instant[k] : INSTANT_DEFAULT.includes(k)])) as Record<NotifyKind, boolean>;
  return { enabled, digest: !!row?.digest, lastDigestOn: row?.last_digest_on ? String(row.last_digest_on).slice(0, 10) : null, instant };
}

export async function saveNotifySettings(x: { enabled?: Partial<Record<string, unknown>>; digest?: unknown; instant?: Partial<Record<string, unknown>> }): Promise<NotifySettings> {
  const cur = await notifySettings();
  const enabled = { ...cur.enabled };
  for (const k of KINDS) if (typeof x.enabled?.[k] === "boolean") enabled[k] = x.enabled[k] as boolean;
  const instant = { ...cur.instant };
  for (const k of KINDS) if (typeof x.instant?.[k] === "boolean") instant[k] = x.instant[k] as boolean;
  const digest = typeof x.digest === "boolean" ? x.digest : cur.digest;
  must(await db().from("notify_settings").upsert({ id: 1, enabled, digest, ...(x.instant ? { instant } : {}), updated_at: iso(new Date()) }, { onConflict: "id" }), "notification settings");
  return notifySettings();
}

async function log(row: Record<string, unknown>): Promise<string | null> {
  const r = await db().from("notify_outbox").insert(row).select("id").single();
  if (r.error) { console.warn(`[notify] couldn't log a notification: ${r.error.message}`); return null; }
  return (r.data as { id: string }).id;
}

/**
 * Send (or queue for the digest) one notification of a kind. dedupeKey: the same key isn't sent
 * again within dedupeHours (system problems repeat on every tick until fixed).
 */
export async function notify(kind: NotifyKind, msg: Msg, opts: { dedupeKey?: string; dedupeHours?: number; now?: Date; /** Send now even with the digest on (urgent: a bid dayparting can't put back). */ urgent?: boolean } = {}): Promise<NotifyResult> {
  const now = opts.now ?? new Date();
  try {
    if (!emailConfigured()) return { state: "not configured" };
    const s = await notifySettings();
    if (!s.enabled[kind]) return { state: "off" };
    if (opts.dedupeKey) {
      const since = iso(new Date(now.getTime() - (opts.dedupeHours ?? 24) * 3_600_000));
      const dup = await db().from("notify_outbox").select("id").eq("dedupe_key", opts.dedupeKey).gte("created_at", since).limit(1);
      if (!dup.error && (dup.data ?? []).length) return { state: "duplicate" };
    }
    const base = { kind, subject: withPrefix(msg.subject), text_body: msg.text, html_body: msg.html, dedupe_key: opts.dedupeKey ?? null, created_at: iso(now) };
    if (s.digest && !s.instant[kind] && !opts.urgent) { await log({ ...base, status: "digest" }); return { state: "queued" }; }
    const r = await sendEmail(msg);
    await log(r.sent
      ? { ...base, status: "sent", attempts: 1, sent_at: iso(now) }
      : { ...base, status: "failed", attempts: 1, last_error: r.reason ?? "not sent", next_attempt_at: iso(plusMin(now, RETRY_AFTER_MIN[0])) });
    if (!r.sent) console.warn(`[notify] ${kind} not sent (will retry): ${r.reason}`);
    return r.sent ? { state: "sent" } : { state: "failed", reason: r.reason };
  } catch (e) {
    console.warn(`[notify] ${kind}: ${scrub((e as Error).message)}`);
    return { state: "failed", reason: scrub((e as Error).message) };
  }
}

/** A system problem: once a day per key at most, with a link to where it's fixed. */
export function notifySystem(key: string, title: string, detail: string, path: string) {
  const url = `${appUrl()}${path}`;
  return notify("system", {
    subject: title,
    text: `${detail}\n\n${url}`,
    html: `<p>${escapeHtml(detail)}</p><p><a href="${escapeHtml(url)}">Open in Wholesale Scout</a></p>`,
  }, { dedupeKey: `system:${key}` });
}

/** The digest's one email: each notification's subject and body, oldest first. Pure. */
export function digestOf(rows: { subject: string; text_body: string; html_body: string; created_at: string }[]): Msg {
  const n = rows.length;
  const time = (s: string) => new Date(s).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
  const strip = (s: string) => s.replace(/^\[WS\]\s*/, "");
  return {
    subject: `Daily digest: ${n} notification${n === 1 ? "" : "s"}`,
    text: rows.map((r) => `== ${strip(r.subject)} (${time(r.created_at)}) ==\n${r.text_body}`).join("\n\n"),
    html: rows.map((r) => `<h3 style="margin:16px 0 4px">${escapeHtml(strip(r.subject))} <small style="color:#666">${time(r.created_at)}</small></h3>${r.html_body}`).join("<hr>"),
  };
}

/**
 * The watchdog's tick: retry failed sends that are due (at most 3 retries each), and from 18:00 UK
 * send the day's digest (or straight away when the digest was switched off with some waiting).
 */
export async function advanceNotify(opts: { now?: Date } = {}): Promise<{ retried: number; sent: number; gaveUp: number; digest: number | null } | { state: "not configured" }> {
  const now = opts.now ?? new Date();
  const d = db();
  const probe = await d.from("notify_outbox").select("id").limit(1);
  if (probe.error) return { state: "not configured" }; // before the migration
  if (!emailConfigured()) return { state: "not configured" };
  const out = { retried: 0, sent: 0, gaveUp: 0, digest: null as number | null };
  const due = must(await d.from("notify_outbox").select("id, subject, text_body, html_body, attempts").eq("status", "failed").lte("next_attempt_at", iso(now)).order("next_attempt_at").limit(5), "notifications") as { id: string; subject: string; text_body: string; html_body: string; attempts: number }[];
  for (const r of due) {
    out.retried++;
    const s = await sendEmail({ subject: r.subject, text: r.text_body, html: r.html_body });
    const attempts = r.attempts + 1;
    if (s.sent) { out.sent++; must(await d.from("notify_outbox").update({ status: "sent", attempts, sent_at: iso(now), last_error: null, next_attempt_at: null }).eq("id", r.id), "notification"); continue; }
    const gaveUp = attempts >= MAX_ATTEMPTS;
    if (gaveUp) out.gaveUp++;
    must(await d.from("notify_outbox").update({ status: gaveUp ? "gave_up" : "failed", attempts, last_error: s.reason ?? "not sent", next_attempt_at: gaveUp ? null : iso(plusMin(now, RETRY_AFTER_MIN[attempts - 1])) }).eq("id", r.id), "notification");
  }
  const settings = await notifySettings();
  const today = ukDate(now);
  const time = settings.digest ? ukMinutes(now) >= DIGEST_AT && settings.lastDigestOn !== today : true;
  if (time) {
    const waiting = must(await d.from("notify_outbox").select("id, subject, text_body, html_body, created_at").eq("status", "digest").order("created_at"), "digest") as { id: string; subject: string; text_body: string; html_body: string; created_at: string }[];
    if (waiting.length) {
      const msg = digestOf(waiting);
      const s = await sendEmail(msg);
      const id = await log({
        kind: "digest", subject: withPrefix(msg.subject), text_body: msg.text, html_body: msg.html, created_at: iso(now), attempts: 1,
        ...(s.sent ? { status: "sent", sent_at: iso(now) } : { status: "failed", last_error: s.reason ?? "not sent", next_attempt_at: iso(plusMin(now, RETRY_AFTER_MIN[0])) }),
      });
      must(await d.from("notify_outbox").update({ status: "digested", digest_id: id }).in("id", waiting.map((w) => w.id)), "digest");
      out.digest = waiting.length;
    }
    if (settings.digest) must(await d.from("notify_settings").upsert({ id: 1, last_digest_on: today, updated_at: iso(now) }, { onConflict: "id" }), "digest day");
  }
  return out;
}

/** Settings → Notifications: "Send test email". Sent now, whatever the switches; logged, not retried. */
export async function sendTestEmail(now = new Date()): Promise<{ sent: boolean; reason?: string }> {
  if (!emailConfigured()) return { sent: false, reason: "Email isn't set up on the server (SMTP_HOST, SMTP_USER, SMTP_PASS and ALERT_EMAIL_TO)" };
  const url = `${appUrl()}/settings?tab=notifications`;
  const msg = {
    subject: "Test email",
    text: `This is a test from Wholesale Scout. If you can read it, notifications reach you.\n\nSent ${now.toLocaleString("en-GB", { timeZone: "Europe/London" })} UK time.\n\n${url}`,
    html: `<p>This is a test from Wholesale Scout. If you can read it, notifications reach you.</p><p>Sent ${escapeHtml(now.toLocaleString("en-GB", { timeZone: "Europe/London" }))} UK time.</p><p><a href="${escapeHtml(url)}">Settings → Notifications</a></p>`,
  };
  const r = await sendEmail(msg);
  await log({ kind: "test", subject: withPrefix(msg.subject), text_body: msg.text, html_body: msg.html, created_at: iso(now), attempts: 1, ...(r.sent ? { status: "sent", sent_at: iso(now) } : { status: "gave_up", last_error: r.reason ?? "not sent" }) });
  return r;
}

export interface OutboxRow { id: string; kind: string; subject: string; status: string; attempts: number; lastError: string | null; createdAt: string; sentAt: string | null; nextAttemptAt: string | null }
export interface NotifyOverview {
  configured: boolean; mailer: "smtp" | "resend" | null; port: number | null; recipients: number; fromSet: boolean;
  settings: NotifySettings; kinds: { id: NotifyKind; label: string; about: string; planned: boolean }[];
  recent: OutboxRow[]; problems: OutboxRow[]; waitingForDigest: number;
}

export async function notifyOverview(): Promise<NotifyOverview> {
  const d = db();
  const [settings, recent, problems, waiting] = await Promise.all([
    notifySettings(),
    d.from("notify_outbox").select("id, kind, subject, status, attempts, last_error, created_at, sent_at, next_attempt_at").neq("status", "digested").order("created_at", { ascending: false }).limit(25),
    d.from("notify_outbox").select("id, kind, subject, status, attempts, last_error, created_at, sent_at, next_attempt_at").in("status", ["failed", "gave_up"]).order("created_at", { ascending: false }).limit(25),
    d.from("notify_outbox").select("id").eq("status", "digest"),
  ]);
  const map = (rows: unknown): OutboxRow[] => ((rows ?? []) as Record<string, unknown>[]).map((r) => ({
    id: String(r.id), kind: String(r.kind), subject: String(r.subject), status: String(r.status), attempts: Number(r.attempts ?? 0),
    lastError: (r.last_error as string | null) ?? null, createdAt: String(r.created_at), sentAt: (r.sent_at as string | null) ?? null, nextAttemptAt: (r.next_attempt_at as string | null) ?? null,
  }));
  const mailer = mailerKind();
  return {
    configured: emailConfigured(), mailer, port: mailer === "smtp" ? Number(process.env.SMTP_PORT || 465) : null,
    recipients: (process.env.ALERT_EMAIL_TO ?? "").split(",").filter((s) => s.trim()).length, fromSet: !!process.env.ALERT_EMAIL_FROM,
    settings, kinds: KINDS.map((k) => ({ id: k, label: KIND_LABEL[k].label, about: KIND_LABEL[k].about, planned: !!KIND_LABEL[k].planned })),
    recent: map(recent.error ? [] : recent.data), problems: map(problems.error ? [] : problems.data), waitingForDigest: waiting.error ? 0 : (waiting.data ?? []).length,
  };
}
