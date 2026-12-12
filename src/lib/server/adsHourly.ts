import "server-only";
import { isReportUrl, parseHourlyReport, reportLinkFromEmail, type ParsedHourly } from "../ads/hourly";
import { chunks, db, must, selectAll } from "./db";

/** A report CSV is a few hundred KB for 7 days; anything this big isn't one. */
export const MAX_REPORT_BYTES = 10_000_000;

export type HourlyImport = {
  id: string; source: "email" | "upload"; file_name: string | null; status: "imported" | "failed" | "skipped";
  rows: number; campaigns: number; date_from: string | null; date_to: string | null; error: string | null; received_at: string;
};

export type HourlyStatus = {
  /** Set up on the server: the Resend webhook secret (and the API key that reads the email). */
  inbound: { webhookSecret: boolean; apiKey: boolean };
  coverage: { days: number; from: string | null; to: string | null; campaigns: number; linked: number; missingDays: string[] };
  imports: HourlyImport[];
};

type Stored = { importId: string; rows: number; campaigns: number; dateFrom: string | null; dateTo: string | null; warnings: string[] };

async function logImport(row: Partial<HourlyImport> & { source: HourlyImport["source"]; status: HourlyImport["status"]; email_id?: string | null }): Promise<string> {
  const r = await db().from("ads_hourly_imports").insert(row).select("id").single();
  return (must(r, "Recording the hourly import") as { id: string }).id;
}

/**
 * Stores a parsed report: each campaign, date and hour is replaced (a later report restates the last 7 days, so
 * late clicks and orders land), and hours of those campaigns and dates the new report no longer has are removed.
 */
export async function storeHourly(p: ParsedHourly, meta: { source: HourlyImport["source"]; fileName?: string | null; emailId?: string | null }): Promise<Stored> {
  if (!p.rows.length) {
    const error = p.warnings[0] ?? "No hourly rows in the file.";
    const importId = await logImport({ source: meta.source, email_id: meta.emailId ?? null, file_name: meta.fileName ?? null, status: "failed", error });
    throw Object.assign(new Error(error), { importId });
  }
  const importId = await logImport({
    source: meta.source, email_id: meta.emailId ?? null, file_name: meta.fileName ?? null, status: "imported",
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

/**
 * An email Resend received (webhook email.received): reads it through Resend's API, takes the report link from
 * Amazon's "Your report is ready" email, downloads the CSV and stores it. Each email once (Resend retries).
 * Emails without a report link are recorded as skipped. The link is never logged (it is a signed URL).
 */
export async function ingestReceivedEmail(emailId: string, opts: { fetchFn?: Fetch } = {}): Promise<{ status: HourlyImport["status"] | "duplicate"; detail: string }> {
  const f = opts.fetchFn ?? fetch;
  const seen = await db().from("ads_hourly_imports").select("id").eq("email_id", emailId).limit(1);
  if ((seen.data ?? []).length) return { status: "duplicate", detail: "already imported" };
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    await logImport({ source: "email", email_id: emailId, status: "failed", error: "RESEND_API_KEY isn't set: can't read the email." });
    return { status: "failed", detail: "no RESEND_API_KEY" };
  }
  const res = await f(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    // Not recorded: Resend retries the webhook, and the next try may read it.
    throw new Error(`Resend: reading the received email gave ${res.status}`);
  }
  const email = (await res.json()) as { subject?: string | null; html?: string | null; text?: string | null; from?: string | null };
  const subject = (email.subject ?? "").slice(0, 200);
  const link = reportLinkFromEmail(email.html, email.text);
  if (!link) {
    await logImport({ source: "email", email_id: emailId, file_name: subject || null, status: "skipped", error: "No Amazon report link in this email." });
    return { status: "skipped", detail: "no report link" };
  }
  const name = decodeURIComponent(new URL(link).pathname.split("/").pop() ?? "report.csv");
  const text = await downloadReport(link, f);
  try {
    const r = await storeHourly(parseHourlyReport(text), { source: "email", fileName: name, emailId });
    return { status: "imported", detail: `${r.rows} rows, ${r.dateFrom}…${r.dateTo}` };
  } catch (e) {
    return { status: "failed", detail: (e as Error).message };
  }
}

async function downloadReport(url: string, f: Fetch): Promise<string> {
  if (!isReportUrl(url)) throw new Error("Not an Amazon report link");
  // No redirects: the allow-listed host must be the one answering.
  const res = await f(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Downloading the report gave ${res.status} (the link lasts 48 hours)`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_REPORT_BYTES) throw new Error("The report is over 10 MB");
  const text = await res.text();
  if (text.length > MAX_REPORT_BYTES) throw new Error("The report is over 10 MB");
  return text;
}

const DAY = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Hourly data on hand (last 120 days), gaps, and the latest imports: for Automation → Dayparting. */
export async function hourlyStatus(now = new Date()): Promise<HourlyStatus> {
  const since = isoDay(now.getTime() - 120 * DAY);
  const [rows, imports, linked] = await Promise.all([
    selectAll<{ campaign_id: string; date: string; hour: number }>("ads_hourly", "campaign_id, date, hour", ["date", "hour", "campaign_id"], (q) => q.gte("date", since)),
    db().from("ads_hourly_imports").select("id, source, file_name, status, rows, campaigns, date_from, date_to, error, received_at").order("received_at", { ascending: false }).limit(10),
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
