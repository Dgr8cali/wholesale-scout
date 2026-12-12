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

/**
 * The CSV link in Amazon's "Your report is ready" email. Only Amazon's report bucket is accepted
 * (decorated-reports-*.s3.*.amazonaws.com, https), so a forged email can't make WS fetch anything else.
 */
export function reportLinkFromEmail(html: string | null | undefined, text: string | null | undefined): string | null {
  const body = `${html ?? ""}\n${text ?? ""}`.replace(/&amp;/g, "&");
  for (const m of body.matchAll(/https:\/\/[^\s"'<>()]+/g)) {
    const url = m[0].replace(/[.,;]+$/, "");
    if (isReportUrl(url)) return url;
  }
  return null;
}

export function isReportUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && /^decorated-reports-[a-z0-9-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname) && /\.csv$/i.test(u.pathname) && !u.username && !u.password;
  } catch {
    return false;
  }
}
