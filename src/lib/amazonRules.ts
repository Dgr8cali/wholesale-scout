/**
 * Amazon rules WS depends on (Step 7.6): one row per limit, window, API version or removal date that code relies on,
 * with its source, value and the date it was last checked. docs/AMAZON_RULES.md is the readable copy;
 * Settings → Amazon → Rules we depend on shows this list. Every hardcoded Amazon limit in code carries an
 * `@amazon-rule <id>` tag naming its row (amazonRules.test.ts scans for it).
 *
 * Never fill a row from memory: check Amazon's current page, cite it and the date (AGENTS.md).
 */

export type RuleArea = "Listings" | "Reviews" | "Reimbursements" | "SP-API" | "Ads API" | "Reports" | "Anthropic";

export interface AmazonRule {
  id: string;
  area: RuleArea;
  rule: string;
  value: string;
  /** Where it's stated. A URL when there is a public page; otherwise what was read (an API response, a Seller Central notice). */
  source: string;
  sourceUrl: string | null;
  /** YYYY-MM-DD it was last checked against the source; null: not yet checked against a source. */
  checked: string | null;
  /** How it was checked: docs (a public page), api (Amazon's own API response), notice (Seller Central), you (given by you). */
  how: "docs" | "api" | "notice" | "you";
  /** Where WS uses it. */
  usedIn: string;
  /** How far the source confirms the value: "confirmed", "partly confirmed (…why…)" or "not confirmed (…why…)". */
  confirmed: string;
  note?: string;
}

/** A row not checked for this many days is flagged "re-check". */
export const RECHECK_DAYS = 90;

export const AMAZON_RULES: AmazonRule[] = [
  {
    id: "listing.title.max", area: "Listings", rule: "Item name (title) maximum, all categories except Media", value: "75 characters including spaces (from 27 Jul 2026); longer titles may be replaced by Amazon's AI recommendation or suppressed",
    source: "Seller Central notice shown 13 Dec 2026; Product Type Definitions' Item Highlight description: \"Information will appear only when the item name is under 75 characters\" (PERSONAL_PILL_DISPENSER, ANIMAL_HARNESS, read 13 Dec 2026). The schema's own item_name maxLength is still 200.",
    sourceUrl: null, checked: "2026-12-13", how: "notice", usedIn: "Listing optimiser: title check, Draft with Scout, Send to Amazon refuses", confirmed: "partly confirmed (a Seller Central notice and the Item Highlight description; no public policy page yet)",
    note: "Add the public policy page's URL when Amazon publishes one.",
  },
  {
    id: "listing.highlights.max", area: "Listings", rule: "Item Highlights (attribute title_differentiation)", value: "125 characters; shown only with a title of 75 characters or fewer; don't repeat the title",
    source: "Product Type Definitions (getDefinitionsProductType, en_GB, LISTING) for PERSONAL_PILL_DISPENSER and ANIMAL_HARNESS: title_differentiation \"Item Highlight\", maxLength 125",
    sourceUrl: "https://developer-docs.amazon/sp-api/docs/product-type-definitions-api", checked: "2026-12-13", how: "api", usedIn: "Listing optimiser: Item highlights check, draft, send", confirmed: "confirmed",
  },
  {
    id: "listing.backend.max-bytes", area: "Listings", rule: "Backend search terms (generic_keyword)", value: "249 bytes; over it the whole field can be ignored",
    source: "Amazon staff (Manny_Amazon) in the UK Seller Forums: \"Currently, the length limit for generic keywords is 249 Bytes, as shown in the Keyword attributes explained page.\" The help page it cites (sellercentral.amazon.com/gp/help/10471) needs a Seller Central login and couldn't be read. Product Type Definitions says maxUtf8ByteLength 2000, so the smaller applies.",
    sourceUrl: "https://sellercentral.amazon.co.uk/seller-forums/discussions/t/d73f6ef2-6a10-4ae5-b2bf-140066b8b299", checked: "2026-12-13", how: "docs", usedIn: "Listing optimiser: backend check (error over 249), Draft with Scout, Send to Amazon refuses", confirmed: "confirmed (Amazon staff, citing the Keyword attributes explained page)",
    note: "Help page (login): https://sellercentral.amazon.com/gp/help/10471",
  },
  {
    id: "listing.image.min-px", area: "Listings", rule: "Image size for zoom", value: "1,000 to 10,000 px on the longest side",
    source: "Amazon's own text in listing issue 20015 (getListingsItem issues, read 13 Dec 2026)",
    sourceUrl: null, checked: "2026-12-13", how: "api", usedIn: "Listing optimiser: main image check", confirmed: "confirmed (Amazon's own issue text)",
  },
  {
    id: "solicitations.review-window", area: "Reviews", rule: "Request a Review window (productReviewAndSellerFeedback)", value: "5 days after the earliest delivery date to 30 days after the latest; ask getSolicitationActionsForOrder first",
    source: "Set up the Solicitations API (updated 9 Sep 2026): \"You can request solicitation within a time frame of five days after the EarliestDeliveryDate to 30 days after the LatestDeliveryDate.\"",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/docs/set-up-the-solicitations-api", checked: "2026-12-13", how: "docs", usedIn: "Review requests: no call before the window opens; expired after it closes", confirmed: "confirmed",
  },
  {
    id: "reimb.customer-return", area: "Reimbursements", rule: "Customer-return claims (UK): refunded or replaced and not returned, or returned damaged", value: "45 to 105 days after the refund or replacement",
    source: "Amazon's announcement \"Update to FBA inventory reimbursement claim windows\" (US Seller Forums): \"Customer returns: Between 45-105 days after customer refund or replacement\". The UK policy page G200213130 needs a Seller Central login and couldn't be read.",
    sourceUrl: "https://sellercentral.amazon.com/seller-forums/discussions/t/d8f9a56c-882f-437c-ad34-cccd11cfa465", checked: "2026-12-13", how: "notice", usedIn: "Reimbursements: Refunded, not returned and Damaged return windows (Settings → Amazon → Reimbursements)", confirmed: "partly confirmed (US announcement; UK page not yet found)",
    note: "UK policy (login): https://sellercentral.amazon.co.uk/help/hub/reference/external/G200213130",
  },
  {
    id: "reimb.lost-damaged", area: "Reimbursements", rule: "Lost or damaged in Amazon's warehouse (UK)", value: "Claim within 60 days of the reported loss",
    source: "Amazon's announcement \"Update to FBA inventory reimbursement claim windows\" (US Seller Forums): \"Lost or damaged items: Within 60 days of reported loss or damage\". The UK policy page G200213130 needs a Seller Central login and couldn't be read.",
    sourceUrl: "https://sellercentral.amazon.com/seller-forums/discussions/t/d8f9a56c-882f-437c-ad34-cccd11cfa465", checked: "2026-12-13", how: "notice", usedIn: "Reimbursements: Lost or damaged window", confirmed: "partly confirmed (US announcement; UK page not yet found)",
    note: "UK policy (login): https://sellercentral.amazon.co.uk/help/hub/reference/external/G200213130",
  },
  {
    id: "api.orders-v0", area: "SP-API", rule: "Orders API v0 (getOrders, getOrderItems…)", value: "Deprecated 28 Jan 2026, removed 27 Mar 2027; replaced by v2026-01-01 searchOrders / getOrder",
    source: "SP-API Deprecation Schedule; Orders API migration guide",
    sourceUrl: "https://developer-docs.amazon/sp-api/docs/sp-api-deprecations", checked: "2026-12-13", how: "docs", usedIn: "Review requests (the only Orders caller): side by side now, switch before 27 Mar 2027", confirmed: "confirmed",
  },
  {
    id: "api.orders-v2026-rate", area: "SP-API", rule: "Orders v2026-01-01 rate limits", value: "searchOrders 0.0056/s burst 20; getOrder 0.5/s burst 30",
    source: "searchOrders and getOrder reference pages (updated 1 Dec 2026)",
    sourceUrl: "https://developer-docs.amazon/sp-api/reference/searchorders.md", checked: "2026-12-13", how: "docs", usedIn: "SP-API client rate buckets", confirmed: "confirmed",
  },
  {
    id: "api.finances-v0", area: "SP-API", rule: "Finances API v0 (listFinancialEvents, listFinancialEventsByGroupId, listFinancialEventsByOrderId)", value: "Deprecated 21 Jul 2025, removed 27 Aug 2027; replaced by v2024-06-19 listTransactions",
    source: "SP-API Deprecation Schedule",
    sourceUrl: "https://developer-docs.amazon/sp-api/docs/sp-api-deprecations", checked: "2026-12-13", how: "docs", usedIn: "Profit (financial events), Reimbursements (refunds and sales)", confirmed: "confirmed",
  },
  {
    id: "api.ads-reporting-v3", area: "Ads API", rule: "Ads reporting v3 (/reporting/reports)", value: "Stops 30 Jun 2027; replaced by Ads API v1 reporting (/adsApi/v1/…), generally available 30 Sep 2026",
    source: "Removal date given by you. The Ads API release notes RSS (all 100 items, 7 May to 10 Dec 2026, read 13 Dec 2026) has no v3 reporting deprecation entry; it does have \"Reporting API v1\" generally available (30 Sep 2026) and legacy account management APIs returning 404 from July 2027 (20 Jul 2026). Press reports (ppc.land, bebolddigital.com) cover only the console's legacy report pages: read-only 18 Jan 2027, deleted 31 Jan 2027, not the API.",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/rss/en-us/ad-api-rss.xml", checked: "2026-12-13", how: "you", usedIn: "Ads reports (campaigns, search terms, placements, targets)", confirmed: "not confirmed (no deprecation entry in the release notes RSS)",
    note: "Find Amazon's own notice for the v3 end date; the daily Amazon changes job watches the RSS.",
  },
  {
    id: "ads.sb-campaign-id", area: "Ads API", rule: "Sponsored Brands v1 campaign.id in reporting and Marketing Stream", value: "From 6 Dec 2026: the 18-digit campaign-management ID instead of the 13-digit one; a campaign.id filter accepts both",
    source: "Amazon Ads API release notes, 6 Dec 2026",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/rss/en-us/ad-api-rss.xml", checked: "2026-12-13", how: "docs", usedIn: "SB reports (none stored on 13 Dec 2026)", confirmed: "confirmed",
  },
  {
    id: "reports.retention", area: "Reports", rule: "How far back Amazon's FBA reports go (ledger, reimbursements, returns)", value: "WS backfills 18 months",
    source: "Not yet checked against a source.",
    sourceUrl: null, checked: null, how: "you", usedIn: "Reimbursements backfill (BACKFILL_DAYS)", confirmed: "not confirmed (no source yet)",
    note: "Check each report type's retention in the Reports API docs.",
  },
  {
    id: "ba.search-terms.fields", area: "Reports", rule: "Brand Analytics Amazon Search Terms report (GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT): fields", value: "dataByDepartmentAndSearchTerm: departmentName, searchTerm, searchFrequencyRank, clickedAsin, clickShareRank, clickShare, conversionShare; shares are fractions (×100 for %); Amazon's top 3 clicked ASINs per term; about 12 million items; JSON; can only be requested",
    source: "Report type values: Analytics (updated 18 Nov 2026), Amazon Search Terms Report; schema sellingPartnerSearchTermsReport.json (clickShare: \"The fraction of clicks… Multiply the value by 100\"). Re-checked 13 Dec 2026: the Brand Analytics reports attributes page now redirects (301) to the report type values page; the field list is the same; clickedItemName (read if present) isn't in the documented list.",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/docs/brand-analytics-reports-attributes", checked: "2026-12-13", how: "docs", usedIn: "Keyword finder and Reverse ASIN: the streamed Top Search Terms read (rows kept for your terms, your ASINs and tracked competitors)", confirmed: "confirmed",
    note: "The URL now redirects to https://developer-docs.amazon.com/sp-api/docs/report-type-values-analytics (served from developer-docs.amazon). Schema: https://github.com/amzn/selling-partner-api-models/blob/main/schemas/reports/sellingPartnerSearchTermsReport.json",
  },
  {
    id: "ba.search-terms.periods", area: "Reports", rule: "Brand Analytics report periods: WEEK runs Sunday to Saturday", value: "reportPeriod DAY, WEEK, MONTH or QUARTER (Search Terms); for WEEK dataStartTime must be a Sunday and dataEndTime a Saturday; a request can't span two periods",
    source: "Report type values: Analytics (updated 18 Nov 2026): \"dataStartTime must be a Sunday and dataEndTime must be a Saturday when reportPeriod=WEEK\"; \"Requests cannot span multiple reporting periods\". No publication time is stated for this report (the 48-hour Monday SLA on that page is for the vendor reports).",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/docs/report-type-values-analytics", checked: "2026-12-13", how: "docs", usedIn: "Keyword finder: weeks asked for (12-week backfill, then each week from 08:00 UK the Sunday after it closes; a week Amazon hasn't published yet is asked again a day later)", confirmed: "confirmed",
  },
  {
    id: "api.reports", area: "SP-API", rule: "Reports API 2021-06-30 rate limits", value: "createReport 0.0167 requests/s, burst 15; getReport 2/s, burst 15; getReportDocument 0.0167/s, burst 15",
    source: "createReport, getReport and getReportDocument references (updated 10 Sep 2026), Usage Plan tables.",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/reference/createreport", checked: "2026-12-13", how: "docs", usedIn: "Every report WS asks for (Brand Analytics, FBA, settlement); WS asks for one Brand Analytics report a watchdog tick and reads at most one Top Search Terms file at a time", confirmed: "confirmed",
    note: "getReport: https://developer-docs.amazon.com/sp-api/reference/getreport; getReportDocument: https://developer-docs.amazon.com/sp-api/reference/getreportdocument",
  },
  {
    id: "api.pricing-competitive-summary", area: "SP-API", rule: "Product Pricing v2022-05-01 getCompetitiveSummary (batch)", value: "0.033 requests/s, burst 1; up to 20 ASINs a request; up to 20 lowest offers per input (no total offer count)",
    source: "getCompetitiveSummary reference (updated 10 Sep 2026): rate 0.033, burst 1; requests maxItems 20. Product Pricing rate limits page.",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/docs/product-pricing-api-rate-limits", checked: "2026-12-13", how: "docs", usedIn: "Competitors: daily snapshot (featured offer, lowest offers, reference prices)", confirmed: "confirmed",
    note: "Operation reference: https://developer-docs.amazon.com/sp-api/reference/getcompetitivesummary",
  },
  {
    id: "api.pricing-item-offers-v0", area: "SP-API", rule: "Product Pricing v0 getItemOffers (fallback only)", value: "0.5 requests/s, burst 1; one ASIN a request",
    source: "getItemOffers reference, read 13 Dec 2026",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/reference/getitemoffers", checked: "2026-12-13", how: "docs", usedIn: "Competitors: fallback when the batch call fails for an ASIN (the snapshot says so)", confirmed: "confirmed",
  },
  {
    id: "api.catalog-items", area: "SP-API", rule: "Catalog Items v2022-04-01 getCatalogItem / searchCatalogItems", value: "getCatalogItem 2/s burst 2; searchCatalogItems 2/s burst 2, up to 20 identifiers a request",
    source: "getCatalogItem and searchCatalogItems reference pages, read 13 Dec 2026",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/reference/searchcatalogitems", checked: "2026-12-13", how: "docs", usedIn: "Competitors: title, main image, brand, sales ranks, variations (searchCatalogItems by ASIN, 20 at a time); listing optimiser (getCatalogItem)", confirmed: "confirmed",
  },
  {
    id: "ai.anthropic-prices", area: "Anthropic", rule: "Claude API prices WS uses for the cost line (per million tokens)", value: "Opus 5.5 $4 in / $20 out, cache read $0.20, 5-min cache write $5; Sonnet 5.5 $2 / $10, $0.10, $2.50; Haiku 5.5 (prompts up to 100k) $0.10 / $0.50, $0.01, $0.125; Haiku 4.5 $1 / $5, $0.10, $1.25",
    source: "Anthropic pricing page (platform docs), read 13 Dec 2026",
    sourceUrl: "https://platform.claude.com/docs/en/about-claude/pricing", checked: "2026-12-13", how: "docs", usedIn: "AI cost lines (Ad settings → AI, Draft with Scout, Listing Writer, reviews, Ask Scout, supplier search)", confirmed: "confirmed",
    note: "Not an Amazon rule; kept here so it's re-checked like one.",
  },
];

export const ruleById = (id: string) => AMAZON_RULES.find((r) => r.id === id);

/** "re-check" when older than 90 days or never checked; "add source" when it has no public URL. */
export function ruleFlags(r: AmazonRule, now = new Date()): ("re-check" | "add source")[] {
  const out: ("re-check" | "add source")[] = [];
  if (!r.checked || now.getTime() - Date.parse(`${r.checked}T12:00:00Z`) > RECHECK_DAYS * 86_400_000) out.push("re-check");
  if (!r.sourceUrl) out.push("add source");
  return out;
}
