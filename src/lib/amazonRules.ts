/**
 * Amazon rules WS depends on (Step 7.6): one row per limit, window, API version or removal date that code relies on,
 * with its source, value and the date it was last checked. docs/AMAZON_RULES.md is the readable copy;
 * Settings → Amazon → Rules we depend on shows this list. Every hardcoded Amazon limit in code carries an
 * `@amazon-rule <id>` tag naming its row (amazonRules.test.ts scans for it).
 *
 * Never fill a row from memory: check Amazon's current page, cite it and the date (AGENTS.md).
 */

export type RuleArea = "Listings" | "Reviews" | "Reimbursements" | "SP-API" | "Ads API" | "Reports" | "Anthropic" | "Policy";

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
    id: "api.ads-reporting-v3", area: "Ads API", rule: "Ads reporting v3 (/reporting/reports)", value: "Deprecated (September 2026); stops delivering data 30 Jun 2027, all regions and marketplaces; replaced by Ads API v1 reporting (/adsApi/v1/…)",
    source: "Amazon Ads API Deprecations page, \"September 2026 - Deprecation of Amazon Marketing Stream Version 1, v3 reporting, and Sponsored Ads v2 reporting\": \"All v3 reporting endpoints and associated report types are also deprecated … These deprecations apply to all regions (EU, NA, FE) and all marketplaces globally\"; \"Hard shutoff date: … v3 reporting … will stop delivering data on June 30, 2027.\" Read as markdown from Amazon's docs CDN on 13 Dec 2026.",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/en-us/release-notes/deprecations.md", checked: "2026-12-13", how: "docs", usedIn: "Ads reports (campaigns, search terms, placements, targets); the impression share report already comes from v1 (Step 7.9)", confirmed: "confirmed",
    note: "Portal page: https://advertising.amazon.com/API/docs/en-us/release-notes/deprecations",
  },
  {
    id: "ads.sb-campaign-id", area: "Ads API", rule: "Sponsored Brands v1 campaign.id in reporting and Marketing Stream", value: "From 6 Dec 2026: the 18-digit campaign-management ID instead of the 13-digit one; a campaign.id filter accepts both",
    source: "Amazon Ads API release notes, 6 Dec 2026",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/rss/en-us/ad-api-rss.xml", checked: "2026-12-13", how: "docs", usedIn: "SB reports (none stored on 13 Dec 2026)", confirmed: "confirmed",
  },
  {
    id: "reports.retention", area: "Reports", rule: "How far back Amazon's FBA reports go (ledger, reimbursements, returns)", value: "Ledger: 18 months. Reimbursements and customer returns: no limit stated. WS backfills 18 months (548 days) of all three",
    source: "FBA report type values page (updated 13 Oct 2026), Inventory Ledger Report - Detailed View: \"You can view all historical movements of your inventory for 18 months in this report.\" The FBA Reimbursements and FBA Returns entries on the same page say only \"Content updated daily\", with no look-back limit.",
    sourceUrl: "https://developer-docs.amazon/sp-api/docs/report-type-values-fba", checked: "2026-12-24", how: "docs", usedIn: "Reimbursements backfill (BACKFILL_DAYS)", confirmed: "partly confirmed (ledger 18 months; no limit stated for reimbursements or returns)",
    note: "Amazon accepted and completed WS's backfill requests back to 13 Jun 2025 for all three reports (a report completing doesn't prove Amazon still holds data that old).",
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
    sourceUrl: "https://developer-docs.amazon.com/sp-api/docs/report-type-values-analytics", checked: "2026-12-13", how: "docs", usedIn: "Keyword finder: weeks asked for. Search Terms: 12-week backfill, then each week from the Monday after it closes, asked for and read only between 02:00 and 05:00 UK. Search Query Performance: 13-week backfill, then each week from the Monday after it closes. A week Amazon hasn't published yet is asked again a day later", confirmed: "confirmed",
    note: "The same page states the same WEEK rule for the Search Query Performance report (re-checked 13 Dec 2026).",
  },
  {
    id: "ba.sqp.asin-option", area: "Reports", rule: "Search Query Performance report (GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT): the asin option", value: "Required; a space-separated list of ASINs, at most 200 characters (18 ASINs: 18 × 10 + 17 spaces = 197); reportPeriod WEEK, MONTH or QUARTER; can only be requested; JSON",
    source: "Report type values: Analytics (updated 18 Nov 2026), Search Query Performance Report: \"asin (Required) - A space-separated list of ASINs for which you can request the report. There is a 200 character limit.\" Re-checked 13 Dec 2026.",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/docs/report-type-values-analytics", checked: "2026-12-13", how: "docs", usedIn: "Search visibility: your own-brand ASINs asked for in batches of at most 200 characters", confirmed: "confirmed",
  },
  {
    id: "ba.sqp.fields", area: "Reports", rule: "Search Query Performance report: fields", value: "dataByAsin: startDate, endDate, asin; searchQueryData (searchQuery, searchQueryScore, searchQueryVolume); impressionData, clickData, cartAddData, purchaseData, each with the total count, the ASIN's count and the ASIN's share (plus rates, median prices and shipping-speed counts). No rank field: Amazon doesn't give organic rank",
    source: "Report type values: Analytics (updated 18 Nov 2026), Search Query Performance Report attribute list; schema sellingPartnerSearchQueryPerformanceReport.json. Rank fields on that page are only in the Market Basket (purchasedWithRank) and Amazon Search Terms (searchFrequencyRank, clickShareRank) reports. Re-checked 13 Dec 2026.",
    sourceUrl: "https://developer-docs.amazon.com/sp-api/docs/report-type-values-analytics", checked: "2026-12-13", how: "docs", usedIn: "Search visibility (impression, click and purchase share per search query and week); keyword finder's SQP columns", confirmed: "confirmed",
    note: "Schema: https://github.com/amzn/selling-partner-api-models/blob/main/schemas/reports/sellingPartnerSearchQueryPerformanceReport.json",
  },
  {
    id: "ads.sp-search-term.columns", area: "Ads API", rule: "Ads reporting v3 spSearchTerm: no top-of-search impression share", value: "spSearchTerm has no impression-share column; topOfSearchImpressionShare is only in spCampaigns, sbCampaigns and sbTargeting (a campaign or target figure, not per search term). Search term reports only include impressions that led to at least one click",
    source: "Amazon Ads API docs, Search term reports (spSearchTerm base metrics list) and the v3 columns page (topOfSearchImpressionShare: \"Report types: spCampaigns, sbCampaigns, sbTargeting\"), read as markdown from Amazon's docs CDN on 13 Dec 2026.",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/reporting/v3/columns.md", checked: "2026-12-13", how: "docs", usedIn: "Search visibility: the Ads column says Amazon gives no top-of-search share per search term", confirmed: "confirmed",
    note: "Portal pages: https://advertising.amazon.com/API/docs/en-us/guides/reporting/v3/report-types/search-term and …/guides/reporting/v3/columns",
  },
  {
    id: "ads.v1.impression-share", area: "Ads API", rule: "Sponsored Products search term impression share and rank (Ads API v1 reporting)", value: "metric.impressionShare (PERCENTAGE; the v3/console \"Search Term Impression Share\") and metric.impressionShareRank (LONG; \"Search Term Impression Rank\"), Sponsored Products, Sponsored Brands and Full-Funnel. Required fields adProduct.value, advertiserAccount.id, searchTerm.value; not compatible with campaign, ad group, advertised product, placement or hour, so the share is the whole account's per search term. Exactly one time dimension must be in fields (Amazon answers 400 / 400016 \"fields must contain exactly one time-related dimension (e.g. date.value)\" otherwise); compatible: year, month, week.value, date.value, day of month, day of week, dateRange.value. WS sends dateRange.value with the Sunday–Saturday period (one row per term for exactly that week; week.value's start day isn't documented). Scale, observed in the live files (13–14 Dec 2026): a percentage, 25 = 25% (values such as 20, 33.3333, 100 and 0.2558). adProduct.value on Sponsored Products rows in the live file: \"Sponsored Products\" (with a space; the docs' enum is SPONSORED_PRODUCTS). Not in v3: v3 has no impression share report type. Refresh frequency not stated. UK: v1 reporting covers all regions and marketplaces",
    source: "Amazon Ads API docs, Reporting API v1 metrics library, Impression share → Search (read as markdown from Amazon's docs CDN on 13 Dec 2026); the v3 report types list has no impression share report; the Deprecations page (SB v2 searchTermImpressionShare/Rank switched off 10 Nov 2026, replaced by metric.impressionShare / metric.impressionShareRank). The time dimension: Amazon's 400016 answer to WS's first request (13 Dec 2026), the metric's Compatible dimensions list and the Date range dimension page (dateRange.value, used by the v1 quickstart). The scale and the adProduct label: WS's own live reports for the weeks of 18 Oct to 6 Dec 2026 (pulled 13–14 Dec 2026; all read as percent; the 6 Dec file's 59 rows labelled \"Sponsored Products\").",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/reporting/ads-v1/metrics/impression-share/search.md", checked: "2026-12-14", how: "docs", usedIn: "Market share (product → Keywords): the paid share and rank per search term, pulled weekly", confirmed: "partly confirmed (fields and compatibility are documented; the scale (25 = 25%) and the \"Sponsored Products\" label are observed in live files, not documented, so WS still reads the scale from each file and logs the labels; the refresh frequency isn't stated)",
    note: "Portal page: https://advertising.amazon.com/API/docs/en-us/guides/reporting/ads-v1/metrics/impression-share/search · Date range dimension: https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/reporting/ads-v1/dimensions/time/date-range.md · Week: https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/reporting/ads-v1/dimensions/time/week.md",
  },
  {
    id: "ads.v1.reporting-limits", area: "Ads API", rule: "Ads API v1 reporting: endpoints, limits and retention", value: "POST /adsApi/v1/create/reports, /retrieve/reports (PENDING, PROCESSING, COMPLETED with pre-signed completedReportParts, FAILED); concurrency as low as 1 report generating and rate as low as 1 request/s, per client ID (429 over it); week.value data kept 24 months, up to 15 months a report; date.value 24 months, up to 120 days",
    source: "Ads API v1 reports OpenAPI (AmazonAdsAPIALLReportsContract_prod_3p.json), the v1 Limits page (\"The concurrency limit restricts the number of simultaneously running report generation requests to as low as 1, while the rate limit can be as low as 1 request per second (both limits are applied per client ID…)\") and Dates and historical data retention; read 13 Dec 2026.",
    sourceUrl: "https://d1y2lf8k3vrkfu.cloudfront.net/openapi/en-us/dest/AmazonAdsAPIALLReportsContract_prod_3p.json", checked: "2026-12-13", how: "docs", usedIn: "Market share: one impression share report at a time, a week each, checked once a minute; a 13-week backfill", confirmed: "confirmed",
    note: "Limits: https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/reporting/ads-v1/limits.md · Dates: https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/reporting/ads-v1/dates.md. The spec names the client id header Amazon-Ads-ClientId, the limits page Amazon-Advertising-API-ClientId: WS sends both.",
  },
  {
    id: "ads.v1.advertiser-accounts", area: "Ads API", rule: "Advertiser account id for v1 reports", value: "POST /adsApi/v1/query/advertiserAccounts returns advertiserAccountId with alternateIds (countryCode, entityId, profileId for Sponsored Ads); paginated with nextToken (pages may be empty); /adsAccounts/list is deprecated in its favour",
    source: "Amazon Ads API docs, Query advertiser accounts (read as markdown from Amazon's docs CDN on 13 Dec 2026).",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/account-management/query-advertiser-accounts.md", checked: "2026-12-13", how: "docs", usedIn: "Market share: finds the account holding the UK profile, the account v1 reports are asked for", confirmed: "confirmed",
  },
  {
    id: "ads.profiles.selected-accounts", area: "Ads API", rule: "Advertisers can share only selected ad accounts with an app", value: "GET /v2/profiles returns 200 with only the shared profiles; a call with a profile that isn't shared returns 401; authorizations granted before the choice existed are unchanged",
    source: "Amazon Ads API docs, Selective account access (read as markdown from Amazon's docs CDN on 24 Dec 2026).",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/account-management/authorization/selective-account-access.md", checked: "2026-12-24", how: "docs", usedIn: "After a 401 the profiles are checked once: login refused, account not shared, or that call only. Pulls and writes stop while the account isn't shared", confirmed: "confirmed",
  },
  {
    id: "ads.sp-campaigns.top-of-search", area: "Ads API", rule: "topOfSearchImpressionShare in the v3 spCampaigns report", value: "Decimal; report types spCampaigns, sbCampaigns, sbTargeting only (a campaign figure, none per search term). In v1: metric.topOfSearchImpressionShare, compatible with campaign and search term",
    source: "Amazon Ads API docs, v3 columns page (topOfSearchImpressionShare: \"Report types: spCampaigns, sbCampaigns, sbTargeting\") and the v3 Campaign reports page (SP, group by campaign); read 13 Dec 2026.",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/en-us/guides/reporting/v3/columns.md", checked: "2026-12-13", how: "docs", usedIn: "Daily campaign pull stores it (ads_campaign_daily.top_of_search_share); Market share's top-of-search column and Losing the top slot", confirmed: "partly confirmed (documented as a decimal; whether 25% comes as 0.25 or 25 isn't stated: WS reads the scale from the values)",
  },
  {
    id: "policy.no-search-pages", area: "Policy", rule: "WS never fetches amazon.co.uk search pages (no scraping)", value: "No code (app, scripts, extension) loads an Amazon search results page (/s?k=…, /s/…, field-keywords); search visibility comes from Brand Analytics instead. The extension's rank checks, which opened search pages in a tab, were removed on 13 Dec 2026",
    source: "Your instruction (Step 7.8, 13 Dec 2026). Amazon's Conditions of Use (robots and data mining) couldn't be read: amazon.co.uk answers automated requests with 403.",
    sourceUrl: null, checked: "2026-12-13", how: "you", usedIn: "A test scans the code for Amazon search-page URLs (src/lib/noSearchPages.test.ts)", confirmed: "partly confirmed (your rule; Amazon's Conditions of Use page couldn't be read)",
    note: "Conditions of Use (UK): https://www.amazon.co.uk/gp/help/customer/display.html?nodeId=201909000",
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
