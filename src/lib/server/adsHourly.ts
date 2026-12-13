import "server-only";
import { gunzipSync } from "node:zlib";
import { isReportUrl, parseHourlyReport, REPORT_SENDER, reportLinkExpiry, reportLinkFromEmail, senderAddress, type ParsedHourly } from "../ads/hourly";
import { chunks, db, must, selectAll } from "./db";

/** A report CSV is a few hundred KB for 7 days; anything this big isn't one. */
export const MAX_REPORT_BYTES = 10_000_000;

export type HourlyImport = {
  id: string; source: "email" | "upload"; file_name: string | null; status: "imported" | "failed" | "skipped";
  rows: number; campaigns: number; date_from: string | null; date_to: string | null; error: string | null; received_at: string;
  /** The email it came from (Reprocess reads it again) and when its signed report link stops working. */
  email_id: string | null; link_expires_at: string | null;
};

export type HourlyStatus = {
  /** Set up on the server: the Resend webhook secret (and the API key that reads the email). */
  inbound: { webhookSecret: boolean; apiKey: boolean };
  coverage: { days: number; from: string | null; to: string | null; campaigns: number; linked: number; missingDays: string[] };
  imports: HourlyImport[];
};

type Stored = { importId: string; rows: number; campaigns: number; dateFrom: string | null; dateTo: string | null; warnings: string[] };

async function logImport(row: Partial<HourlyImport> & { source: HourlyImport["source"]; status: HourlyImport["status"] }): Promise<string> {
  const r = await db().from("ads_hourly_imports").insert(row).select("id").single();
  return (must(r, "Recording the hourly import") as { id: string }).id;
}

/**
 * Stores a parsed report: each campaign, date and hour is replaced (a later report restates the last 7 days, so
 * late clicks and orders land), and hours of those campaigns and dates the new report no longer has are removed.
 */
export async function storeHourly(p: ParsedHourly, meta: { source: HourlyImport["source"]; fileName?: string | null; emailId?: string | null; linkExpiresAt?: string | null }): Promise<Stored> {
  if (!p.rows.length) {
    const error = p.warnings[0] ?? "No hourly rows in the file.";
    const importId = await logImport({ source: meta.source, email_id: meta.emailId ?? null, link_expires_at: meta.linkExpiresAt ?? null, file_name: meta.fileName ?? null, status: "failed", error });
    throw Object.assign(new Error(error), { importId });
  }
  const importId = await logImport({
    source: meta.source, email_id: meta.emailId ?? null, link_expires_at: meta.linkExpiresAt ?? null, file_name: meta.fileName ?? null, status: "imported",
    rows: p.rows.length, campaigns: p.campaigns, date_from: p.dateFrom, date_to: p.dateTo, error: p.warnings.join(" ") || null,
  });
  const at = new Date().toISOString();
  const d = db();
  for (const c of chunks(p.rows, 500)) {
    const r = await d.from("ads_hourly").upsert(c.map((x) => ({
      campaign_id: x.campaignId, date: x.date, hour: x.hour, campaign_name: x.campaignName,
      impressions: x.impressions, clicks: x.clicks, cost: x.cost, orders: x.orders, sales: x.sales, import_id: importId, updated_at: at,
    })), { onConflict: "campaign_id,date,hour" });
    must(r, "Storing hourly rows");
  }
  const ids = [...new Set(p.rows.map((r) => r.campaignId))];
  for (const c of chunks(ids)) {
    const r = await d.from("ads_hourly").delete().in("campaign_id", c).gte("date", p.dateFrom!).lte("date", p.dateTo!).neq("import_id", importId);
    if (r.error) console.error(`[hourly] removing restated hours failed: ${r.error.message}`);
  }
  console.log(`[hourly] ${meta.source}: ${p.rows.length} rows, ${p.campaigns} campaigns, ${p.dateFrom}…${p.dateTo}`);
  // New hours: the proposed dayparting schedules follow (a failure there never fails the import).
  await import("./daypart").then((m) => m.refreshSchedules()).catch((e: Error) => console.error(`[hourly] dayparting schedules: ${e.message}`));
  return { importId, rows: p.rows.length, campaigns: p.campaigns, dateFrom: p.dateFrom, dateTo: p.dateTo, warnings: p.warnings };
}

export async function importHourlyCsv(text: string, fileName: string): Promise<Stored> {
  return storeHourly(parseHourlyReport(text), { source: "upload", fileName });
}

type Fetch = typeof fetch;

/** The parts of a received email WS reads (Resend's webhook data or its received-emails API). */
export type ReceivedEmail = { from?: string | null; subject?: string | null; html?: string | null; text?: string | null };

/**
 * An email Resend received (webhook email.received): takes the report link from Amazon's "Your report is ready"
 * email, downloads the CSV and stores it. The body comes from the webhook when it carries one, otherwise from
 * Resend's received-emails API by id. Only email from no-reply@ads.amazon.com is read. Each email once (Resend
 * retries); `reprocess` tries an email again whose earlier try was skipped or failed (never one imported).
 * Emails without a report link are recorded as skipped. The link is never logged (it is a signed URL).
 */
export async function ingestReceivedEmail(emailId: string, opts: { fetchFn?: Fetch; email?: ReceivedEmail | null; reprocess?: boolean } = {}): Promise<{ status: HourlyImport["status"] | "duplicate"; detail: string }> {
  const f = opts.fetchFn ?? fetch;
  const d = db();
  const seen = (must(await d.from("ads_hourly_imports").select("id, status").eq("email_id", emailId), "Earlier imports of the email") ?? []) as { id: string; status: HourlyImport["status"] }[];
  if (seen.some((r) => r.status === "imported")) return { status: "duplicate", detail: "already imported" };
  if (seen.length && !opts.reprocess) return { status: "duplicate", detail: "already seen (Reprocess to try again)" };
  const hasBody = !!(opts.email && (opts.email.html || opts.email.text) && opts.email.from);
  let email: ReceivedEmail;
  if (hasBody) email = opts.email!;
  else {
    const key = process.env.RESEND_API_KEY;
    if (!key) {
      await replace(seen, { source: "email", email_id: emailId, status: "failed", error: "RESEND_API_KEY isn't set: can't read the email." });
      return { status: "failed", detail: "no RESEND_API_KEY" };
    }
    const res = await f(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      // Not recorded: Resend retries the webhook, and the next try may read it.
      throw new Error(`Resend: reading the received email gave ${res.status}`);
    }
    email = (await res.json()) as ReceivedEmail;
  }
  const subject = (email.subject ?? "").slice(0, 200);
  const sender = senderAddress(email.from);
  if (sender !== REPORT_SENDER) {
    await replace(seen, { source: "email", email_id: emailId, file_name: subject || null, status: "skipped", error: `Not from ${REPORT_SENDER} (from ${sender.slice(0, 100) || "nobody"}).` });
    return { status: "skipped", detail: "not from Amazon Ads" };
  }
  const link = reportLinkFromEmail(email.html, email.text);
  if (!link) {
    await replace(seen, { source: "email", email_id: emailId, file_name: subject || null, status: "skipped", error: "No Amazon report link in this email." });
    return { status: "skipped", detail: "no report link" };
  }
  const expires = reportLinkExpiry(link);
  const name = decodeURIComponent(new URL(link).pathname.split("/").pop() || "report.csv");
  let text: string;
  try {
    text = await downloadReport(link, f);
  } catch (e) {
    const error = (e as Error).message;
    await replace(seen, { source: "email", email_id: emailId, file_name: name, status: "failed", error, link_expires_at: expires });
    return { status: "failed", detail: error };
  }
  await clear(seen);
  try {
    const r = await storeHourly(parseHourlyReport(text), { source: "email", fileName: name, emailId, linkExpiresAt: expires });
    return { status: "imported", detail: `${r.rows} rows, ${r.dateFrom}…${r.dateTo}` };
  } catch (e) {
    return { status: "failed", detail: (e as Error).message };
  }
}

/** A retry's result takes the place of the earlier skipped or failed rows of that email. */
async function clear(seen: { id: string }[]) {
  if (seen.length) must(await db().from("ads_hourly_imports").delete().in("id", seen.map((r) => r.id)), "Replacing the earlier try");
}
async function replace(seen: { id: string }[], row: Parameters<typeof logImport>[0]) {
  await clear(seen);
  await logImport(row);
}

/** Reprocess (Dayparting → Latest imports): read a skipped or failed email again by its id and retry. */
export async function reprocessImport(importId: string, opts: { fetchFn?: Fetch } = {}) {
  const row = must(await db().from("ads_hourly_imports").select("id, email_id, status").eq("id", importId).maybeSingle(), "The import") as { id: string; email_id: string | null; status: HourlyImport["status"] } | null;
  if (!row) throw new Error("That import wasn't found");
  if (!row.email_id) throw new Error("Only an emailed report can be reprocessed: upload the file instead");
  if (row.status === "imported") throw new Error("That report is already imported");
  return ingestReceivedEmail(row.email_id, { fetchFn: opts.fetchFn, reprocess: true });
}

async function downloadReport(url: string, f: Fetch): Promise<string> {
  if (!isReportUrl(url)) throw new Error("Not an Amazon report link");
  // No redirects: the allow-listed host must be the one answering.
  const res = await f(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Downloading the report gave ${res.status} (the link has expired, or Amazon refused it)`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_REPORT_BYTES) throw new Error("The report is over 10 MB");
  let buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_REPORT_BYTES) throw new Error("The report is over 10 MB");
  // A gzipped CSV (by its magic bytes, whatever the name says).
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf, { maxOutputLength: MAX_REPORT_BYTES });
  return buf.toString("utf8");
}

const DAY = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Hourly data on hand (last 120 days), gaps, and the latest imports: for Automation → Dayparting. */
export async function hourlyStatus(now = new Date()): Promise<HourlyStatus> {
  const since = isoDay(now.getTime() - 120 * DAY);
  const [rows, imports, linked] = await Promise.all([
    selectAll<{ campaign_id: string; date: string; hour: number }>("ads_hourly", "campaign_id, date, hour", ["date", "hour", "campaign_id"], (q) => q.gte("date", since)),
    db().from("ads_hourly_imports").select("id, source, file_name, status, rows, campaigns, date_from, date_to, error, received_at, email_id, link_expires_at").order("received_at", { ascending: false }).limit(10),
    db().from("ads_campaigns").select("campaign_id, asin").not("asin", "is", null),
  ]);
  const days = [...new Set(rows.map((r) => r.date))].sort();
  const campaigns = new Set(rows.map((r) => r.campaign_id));
  const withAsin = new Set(((linked.data ?? []) as { campaign_id: string | null }[]).map((c) => c.campaign_id).filter(Boolean));
  const missingDays: string[] = [];
  if (days.length) {
    const have = new Set(days);
    for (let t = Date.parse(days[0]); t <= Date.parse(days[days.length - 1]); t += DAY) if (!have.has(isoDay(t))) missingDays.push(isoDay(t));
  }
  return {
    inbound: { webhookSecret: !!process.env.RESEND_INBOUND_SECRET, apiKey: !!process.env.RESEND_API_KEY },
    coverage: { days: days.length, from: days[0] ?? null, to: days[days.length - 1] ?? null, campaigns: campaigns.size, linked: [...campaigns].filter((c) => withAsin.has(c)).length, missingDays },
    imports: (imports.data ?? []) as HourlyImport[],
  };
}
