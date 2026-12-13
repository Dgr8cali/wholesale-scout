import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hourOf, isReportUrl, parseHourlyReport, reportLinkExpiry, reportLinkFromEmail, senderAddress, unwrapTracker } from "./hourly";

/** Rows from the real 11 Dec 2026 scheduled report (Amazon Ads console, Campaign template with Hour). */
const REAL = readFileSync(join(__dirname, "__fixtures__/hourly-report.csv"), "utf8");

describe("hourly campaign report", () => {
  it("reads Amazon's scheduled report: BOM, =\"…\" IDs, 'Dec 09, 2026' dates, hours 0–23", () => {
    const p = parseHourlyReport(REAL);
    expect(p.warnings).toEqual([]);
    expect(p.rows).toHaveLength(11);
    expect(p.dateFrom).toBe("2026-12-04");
    expect(p.dateTo).toBe("2026-12-10");
    expect(p.campaigns).toBe(5);
    expect(p.rows.find((r) => r.campaignId === "254836379175667" && r.hour === 15)).toEqual({
      campaignId: "254836379175667", campaignName: "B0H9ZKYYHZ - PillOrganiser - PAT - Competitors", date: "2026-12-09", hour: 15,
      impressions: 22, clicks: 1, cost: 0.51, orders: 0, sales: 0,
    });
    expect(p.rows.find((r) => r.orders > 0)).toMatchObject({ campaignId: "233187811208767", date: "2026-12-09", hour: 19, clicks: 2, cost: 1, orders: 1, sales: 6.99 });
  });

  it("adds up a repeated campaign/date/hour; skips other ad products, currencies and broken rows", () => {
    const csv = [
      "Ad product,Campaign ID,Campaign name,Budget currency,Date,Hour,Impressions,Clicks,Total cost,Purchases,Sales",
      'Sponsored Products,"=""1""",A,GBP,"Dec 01, 2026",9,10,1,0.40,0,0',
      'Sponsored Products,"=""1""",A,GBP,"Dec 01, 2026",9,5,1,0.35,1,9.99',
      'Sponsored Brands,2,B,GBP,"Dec 01, 2026",9,5,1,0.35,0,0',
      'Sponsored Products,3,C,EUR,"Dec 01, 2026",9,5,1,0.35,0,0',
      'Sponsored Products,,D,GBP,"Dec 01, 2026",9,5,1,0.35,0,0',
      'Sponsored Products,4,E,GBP,"Dec 01, 2026",24,5,1,0.35,0,0',
    ].join("\n");
    const p = parseHourlyReport(csv);
    expect(p.rows).toEqual([{ campaignId: "1", campaignName: "A", date: "2026-12-01", hour: 9, impressions: 15, clicks: 2, cost: 0.75, orders: 1, sales: 9.99 }]);
    expect(p.warnings).toEqual([
      "1 rows for other ad products (not Sponsored Products) skipped.",
      "1 rows in another currency (not GBP) skipped.",
      "2 rows without a campaign ID, date or hour skipped.",
    ]);
  });

  it("a report without an hour column is refused with what it needs", () => {
    const p = parseHourlyReport("Campaign ID,Date,Clicks,Total cost\n1,2026-12-01,3,1.2\n");
    expect(p.rows).toEqual([]);
    expect(p.warnings[0]).toMatch(/^Not an hourly campaign report: no hour column\. It needs Date, Hour/);
  });

  it("hours as Amazon may write them", () => {
    expect([hourOf("0"), hourOf("15"), hourOf("15:00"), hourOf("15:00 - 15:59"), hourOf("12 AM"), hourOf("3 pm"), hourOf("12 PM")]).toEqual([0, 15, 15, 15, 0, 15, 12]);
    expect([hourOf("24"), hourOf(""), hourOf("noon"), hourOf("13 pm")]).toEqual([null, null, null, null]);
  });
});

describe("the report link in Amazon's email", () => {
  const S3 = "https://decorated-reports-prod-dub.s3.eu-west-1.amazonaws.com/2026/12/11/x/AdPilotPro_hourly_SP.csv?reportId=1&X-Amz-Signature=abc";
  it("takes Amazon's report bucket link from the HTML (with &amp;) or the text", () => {
    expect(reportLinkFromEmail(`<a href="https://advertising.amazon.co.uk/reports">Reports</a> <a href="${S3.replace(/&/g, "&amp;")}">Download</a>`, null)).toBe(S3);
    expect(reportLinkFromEmail(null, `Download: ${S3}.`)).toBe(S3);
  });
  it("refuses anything else: other hosts, http, look-alikes, userinfo, non-CSV", () => {
    expect(reportLinkFromEmail('<a href="https://evil.example/report.csv">x</a>', "https://decorated-reports-prod-dub.s3.eu-west-1.amazonaws.com.evil.example/a.csv")).toBeNull();
    expect(isReportUrl(S3.replace("https", "http"))).toBe(false);
    expect(isReportUrl("https://user:pw@decorated-reports-prod-dub.s3.eu-west-1.amazonaws.com/a.csv")).toBe(false);
    expect(isReportUrl("https://decorated-reports-prod-dub.s3.us-east-1.amazonaws.com/a.csv")).toBe(false);
    expect(isReportUrl("https://decorated-reports-prod-dub.s3.eu-west-1.amazonaws.com:8443/a.csv")).toBe(false);
    expect(isReportUrl("https://other-bucket.s3.eu-west-1.amazonaws.com/a.csv")).toBe(false);
  });
});

describe("Amazon's real report email (Step 7.4a): HTML only, link behind the click tracker", () => {
  const HTML = readFileSync(join(__dirname, "__fixtures__/report-email.html"), "utf8");
  it("unwraps the tracker in the HTML when the text part is empty, and prefers the Download report link", () => {
    const link = reportLinkFromEmail(HTML, "");
    expect(link).toMatch(/^https:\/\/decorated-reports-prod-dub\.s3\.eu-west-1\.amazonaws\.com\/2026\/12\/13\/.+\/AdPilotPro_hourly_SP\.csv\?reportId=/);
    expect(new URL(link!).searchParams.get("X-Amz-Credential")).toBe("FAKEKEY/20261213/eu-west-1/s3/aws4_request");
    expect(reportLinkExpiry(link!)).toBe("2026-12-15T12:28:00.000Z");
  });
  it("a link encoded twice is decoded until it's a URL; an untracked link passes as it is", () => {
    const s3 = "https://decorated-reports-prod-dub.s3.eu-west-1.amazonaws.com/a/b.csv?X-Amz-Expires=60";
    expect(unwrapTracker(`https://eu.r.ads.amazon.com/CL0/${encodeURIComponent(encodeURIComponent(s3))}/1/abc=1`)).toBe(s3);
    expect(unwrapTracker(s3)).toBe(s3);
    expect(reportLinkFromEmail(`<a href="${s3}">Download report</a>`, null)).toBe(s3);
  });
  it("a tracked link to any other host is rejected; an email without a report link gives none", () => {
    const evil = `https://eu.r.ads.amazon.com/CL0/${encodeURIComponent("https://decorated-reports-prod-dub.s3.eu-west-1.amazonaws.com.evil.example/a.csv")}/1/x=1`;
    expect(reportLinkFromEmail(`<a href="${evil}">Download report</a><a href="https://eu.r.ads.amazon.com/CL0/${encodeURIComponent("https://evil.example/r.csv")}/1/y=1">x</a>`, "")).toBeNull();
    expect(reportLinkFromEmail("<p>Your report failed.</p>", "")).toBeNull();
  });
  it("the sender's bare address", () => {
    expect(senderAddress("Amazon Ads <no-reply@ads.amazon.com>")).toBe("no-reply@ads.amazon.com");
    expect(senderAddress("NO-REPLY@ads.amazon.com")).toBe("no-reply@ads.amazon.com");
    expect(senderAddress("Evil <no-reply@ads.amazon.com.evil.example>")).toBe("no-reply@ads.amazon.com.evil.example");
  });
});
