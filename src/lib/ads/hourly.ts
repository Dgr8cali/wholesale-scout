/**
 * Hourly Sponsored Products data for dayparting, pure: the Amazon Ads console's scheduled campaign report with
 * an Hour column (Measurement & reporting → Reporting, Campaign template, columns Date, Hour, Campaign ID,
 * Campaign name, Impressions, Clicks, Total cost, Purchases, Sales). Amazon emails a link to the CSV; the
 * same file can be uploaded by hand. Date and hour are the marketplace's own time (UK: Europe/London).
 */
import { date, num, parseCsv, unwrap } from "./parse";

export type HourlyRow = {
  campaignId: string;
  campaignName: string | null;
  date: string;
  hour: number;
  impressions: number;
  clicks: number;
  cost: number;
  orders: number;
  sales: number;
};

export type ParsedHourly = {
  rows: HourlyRow[];
  dateFrom: string | null;
  dateTo: string | null;
  campaigns: number;
  warnings: string[];
};

type Field = "campaignId" | "campaignName" | "date" | "hour" | "impressions" | "clicks" | "cost" | "orders" | "sales" | "adProduct" | "currency";

/** Column names per field (lower case). A new export's name is one entry here. */
const ALIASES: Record<Field, string[]> = {
  campaignId: ["campaign id"],
  campaignName: ["campaign name", "campaign"],
  date: ["date", "day"],
  hour: ["hour", "hour of day", "time"],
  impressions: ["impressions"],
  clicks: ["clicks"],
  cost: ["total cost", "spend", "cost"],
  orders: ["purchases", "orders", "7 day total orders (#)", "14 day total orders (#)"],
  sales: ["sales", "7 day total sales", "14 day total sales", "7 day total sales (£)"],
  adProduct: ["ad product", "ad type"],
  currency: ["budget currency", "currency"],
};
const REQUIRED: Field[] = ["campaignId", "date", "hour", "clicks", "cost"];

export const HOURLY_COLUMNS_HINT = "Date, Hour, Campaign ID, Campaign name, Impressions, Clicks, Total cost, Purchases, Sales";

/** "15", "15:00", "3 PM", "15:00 - 15:59" → 15; anything else → null. */
export function hourOf(v: string | undefined | null): number | null {
  const s = unwrap(v).toLowerCase();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})(?::00)?(?:\s*-.*)?$/);
  if (m) { const h = Number(m[1]); return h >= 0 && h <= 23 ? h : null; }
  m = s.match(/^(\d{1,2})(?::00)?\s*(am|pm)$/);
  if (m) { const h = Number(m[1]); if (h < 1 || h > 12) return null; return (h % 12) + (m[2] === "pm" ? 12 : 0); }
  return null;
}

export function parseHourlyReport(text: string): ParsedHourly {
  const all = parseCsv(text);
  const warnings: string[] = [];
  const empty: ParsedHourly = { rows: [], dateFrom: null, dateTo: null, campaigns: 0, warnings };
  if (!all.length) { warnings.push("The file is empty."); return empty; }
  const header = all[0].map((h) => h.trim().toLowerCase());
  const col: Partial<Record<Field, number>> = {};
  for (const f of Object.keys(ALIASES) as Field[]) {
    const i = ALIASES[f].map((a) => header.indexOf(a)).find((x) => x >= 0);
    if (i != null) col[f] = i;
  }
  const missing = REQUIRED.filter((f) => col[f] == null);
  if (missing.length) {
    warnings.push(`Not an hourly campaign report: no ${missing.map((f) => ALIASES[f][0]).join(", ")} column. It needs ${HOURLY_COLUMNS_HINT}.`);
    return empty;
  }
  const at = (r: string[], f: Field) => (col[f] == null ? "" : r[col[f]!] ?? "");
  // One row per campaign, date and hour; a repeated one (a split report) adds up.
  const byKey = new Map<string, HourlyRow>();
  let otherProduct = 0, otherCurrency = 0, bad = 0;
  for (const r of all.slice(1)) {
    const product = unwrap(at(r, "adProduct")).toLowerCase();
    if (product && product !== "sponsored products") { otherProduct++; continue; }
    const cur = unwrap(at(r, "currency")).toUpperCase();
    if (cur && cur !== "GBP") { otherCurrency++; continue; }
    const id = unwrap(at(r, "campaignId"));
    const d = date(at(r, "date"));
    const h = hourOf(at(r, "hour"));
    if (!id || !d || h == null) { bad++; continue; }
    const key = `${id}|${d}|${h}`;
    const row = byKey.get(key) ?? { campaignId: id, campaignName: unwrap(at(r, "campaignName")) || null, date: d, hour: h, impressions: 0, clicks: 0, cost: 0, orders: 0, sales: 0 };
    row.impressions += Math.round(num(at(r, "impressions")) ?? 0);
    row.clicks += Math.round(num(at(r, "clicks")) ?? 0);
    row.cost = round2(row.cost + (num(at(r, "cost")) ?? 0));
    row.orders += Math.round(num(at(r, "orders")) ?? 0);
    row.sales = round2(row.sales + (num(at(r, "sales")) ?? 0));
    byKey.set(key, row);
  }
  if (otherProduct) warnings.push(`${otherProduct} rows for other ad products (not Sponsored Products) skipped.`);
  if (otherCurrency) warnings.push(`${otherCurrency} rows in another currency (not GBP) skipped.`);
  if (bad) warnings.push(`${bad} rows without a campaign ID, date or hour skipped.`);
  if (col.orders == null) warnings.push("No Purchases column: orders are 0. Add Purchases and Sales to the report.");
  if (col.sales == null) warnings.push("No Sales column: sales are 0.");
  const rows = [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour || a.campaignId.localeCompare(b.campaignId));
  const dates = rows.map((r) => r.date);
  return {
    rows,
    dateFrom: dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : null,
    dateTo: dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null,
    campaigns: new Set(rows.map((r) => r.campaignId)).size,
    warnings,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The only sender whose email WS will take a report link from. */
export const REPORT_SENDER = "no-reply@ads.amazon.com";

/** The bare address of a From header ("Amazon Ads <no-reply@ads.amazon.com>" → "no-reply@ads.amazon.com"). */
export function senderAddress(from: string | null | undefined): string {
  const m = /<([^<>]+)>\s*$/.exec(from ?? "");
  return (m ? m[1] : from ?? "").trim().toLowerCase();
}

const entities = (s: string) => s.replace(/&amp;/gi, "&").replace(/&#x2F;/gi, "/").replace(/&#47;/g, "/").replace(/&quot;/gi, '"');

/**
 * Amazon's click tracker: https://eu.r.ads.amazon.com/CL0/<the link, URL-encoded>/1/<message id>/<hash>=<n>.
 * Takes the encoded segment after /CL0/ and decodes it once, again while it still starts with https%3A
 * (encoded twice). Anything else is returned as it is.
 */
export function unwrapTracker(url: string): string {
  const i = url.indexOf("/CL0/");
  if (i < 0) return url;
  let seg = url.slice(i + 5).split("/")[0];
  try {
    seg = decodeURIComponent(seg);
    for (let n = 0; n < 3 && /^https%3A/i.test(seg); n++) seg = decodeURIComponent(seg);
  } catch {
    return url;
  }
  return seg;
}

/**
 * The CSV link in Amazon's "Your report is ready" email. Reads the HTML's links (the text part may be empty), unwraps
 * Amazon's click tracker, and keeps only Amazon's report bucket (isReportUrl), so a forged email can't make WS fetch
 * anything else. The link labelled "Download report" wins; then the first other report link, then the text part's.
 */
export function reportLinkFromEmail(html: string | null | undefined, text: string | null | undefined): string | null {
  const found: { url: string; label: string }[] = [];
  for (const m of (html ?? "").matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    found.push({ url: unwrapTracker(entities(m[2]).trim()), label: entities(m[3].replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim() });
  }
  for (const m of `${entities(html ?? "")}\n${text ?? ""}`.matchAll(/https:\/\/[^\s"'<>()]+/g)) {
    found.push({ url: unwrapTracker(m[0].replace(/[.,;]+$/, "")), label: "" });
  }
  const ok = found.filter((f) => isReportUrl(f.url));
  return (ok.find((f) => /download report/i.test(f.label)) ?? ok[0])?.url ?? null;
}

/** When a signed report link stops working (X-Amz-Date + X-Amz-Expires), or null if it doesn't say. */
export function reportLinkExpiry(url: string): string | null {
  try {
    const q = new URL(url).searchParams;
    const d = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(q.get("X-Amz-Date") ?? "");
    const secs = Number(q.get("X-Amz-Expires"));
    if (!d || !Number.isFinite(secs) || secs <= 0) return null;
    return new Date(Date.UTC(+d[1], +d[2] - 1, +d[3], +d[4], +d[5], +d[6]) + secs * 1000).toISOString();
  } catch {
    return null;
  }
}

export function isReportUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && /^decorated-reports-[a-z0-9-]+\.s3\.eu-west-1\.amazonaws\.com$/.test(u.hostname) && !u.port && !u.username && !u.password;
  } catch {
    return false;
  }
}
