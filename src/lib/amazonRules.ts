/**
 * Amazon rules WS depends on (Step 7.6): one row per limit, window, API version or removal date that code relies on,
 * with its source, value and the date it was last checked. docs/AMAZON_RULES.md is the readable copy;
 * Settings → Amazon → Rules we depend on shows this list. Every hardcoded Amazon limit in code carries an
 * `@amazon-rule <id>` tag naming its row (amazonRules.test.ts scans for it).
 *
 * Never fill a row from memory: check Amazon's current page, cite it and the date (AGENTS.md).
 */

export type RuleArea = "Listings" | "Reviews" | "Reimbursements" | "SP-API" | "Ads API" | "Reports";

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
  note?: string;
}

/** A row not checked for this many days is flagged "re-check". */
export const RECHECK_DAYS = 90;

export const AMAZON_RULES: AmazonRule[] = [
  {
    id: "listing.title.max", area: "Listings", rule: "Item name (title) maximum, all categories except Media", value: "75 characters including spaces (from 27 Jul 2026); longer titles may be replaced by Amazon's AI recommendation or suppressed",
    source: "Seller Central notice shown 13 Dec 2026; Product Type Definitions' Item Highlight description: \"Information will appear only when the item name is under 75 characters\" (PERSONAL_PILL_DISPENSER, ANIMAL_HARNESS, read 13 Dec 2026). The schema's own item_name maxLength is still 200.",
    sourceUrl: null, checked: "2026-12-13", how: "notice", usedIn: "Listing optimiser: title check, Draft with Scout, Send to Amazon refuses",
    note: "Add the public policy page's URL when Amazon publishes one.",
  },
  {
    id: "listing.highlights.max", area: "Listings", rule: "Item Highlights (attribute title_differentiation)", value: "125 characters; shown only with a title of 75 characters or fewer; don't repeat the title",
    source: "Product Type Definitions (getDefinitionsProductType, en_GB, LISTING) for PERSONAL_PILL_DISPENSER and ANIMAL_HARNESS: title_differentiation \"Item Highlight\", maxLength 125",
    sourceUrl: "https://developer-docs.amazon/sp-api/docs/product-type-definitions-api", checked: "2026-12-13", how: "api", usedIn: "Listing optimiser: Item highlights check, draft, send",
  },
  {
    id: "listing.backend.max-bytes", area: "Listings", rule: "Backend search terms (generic_keyword)", value: "249 bytes; over it the whole field can be ignored",
    source: "Given by you 13 Dec 2026 (Amazon's search terms guidance). Product Type Definitions says maxUtf8ByteLength 2000, so the smaller applies.",
    sourceUrl: null, checked: "2026-12-13", how: "you", usedIn: "Listing optimiser: backend check (error over 249), Draft with Scout, Send to Amazon refuses",
    note: "Add the Seller Central help page's URL.",
  },
  {
    id: "listing.image.min-px", area: "Listings", rule: "Image size for zoom", value: "1,000 to 10,000 px on the longest side",
    source: "Amazon's own text in listing issue 20015 (getListingsItem issues, read 13 Dec 2026)",
    sourceUrl: null, checked: "2026-12-13", how: "api", usedIn: "Listing optimiser: main image check",
  },
  {
    id: "solicitations.review-window", area: "Reviews", rule: "Request a Review window (productReviewAndSellerFeedback)", value: "5 days after the earliest delivery date to 30 days after the latest; ask getSolicitationActionsForOrder first",
    source: "Given by you 13 Dec 2026. The Solicitations reference page couldn't be read on 13 Dec (Page Not Found at the URL tried).",
    sourceUrl: "https://developer-docs.amazon/sp-api/docs/solicitations-api", checked: "2026-12-13", how: "you", usedIn: "Review requests: no call before the window opens; expired after it closes",
    note: "Confirm the window against the Solicitations docs.",
  },
  {
    id: "reimb.customer-return", area: "Reimbursements", rule: "Customer-return claims (UK): refunded or replaced and not returned, or returned damaged", value: "45 to 105 days after the refund or replacement",
    source: "Given by you 13 Dec 2026 (FBA inventory reimbursement policy, UK)",
    sourceUrl: "https://sellercentral.amazon.co.uk/help/hub/reference/external/G200213130", checked: "2026-12-13", how: "you", usedIn: "Reimbursements: Refunded, not returned and Damaged return windows (Settings → Amazon → Reimbursements)",
  },
  {
    id: "reimb.lost-damaged", area: "Reimbursements", rule: "Lost or damaged in Amazon's warehouse (UK)", value: "Claim within 60 days of the reported loss",
    source: "Given by you 13 Dec 2026 (FBA inventory reimbursement policy, UK)",
    sourceUrl: "https://sellercentral.amazon.co.uk/help/hub/reference/external/G200213130", checked: "2026-12-13", how: "you", usedIn: "Reimbursements: Lost or damaged window",
  },
  {
    id: "api.orders-v0", area: "SP-API", rule: "Orders API v0 (getOrders, getOrderItems…)", value: "Deprecated 28 Jan 2026, removed 27 Mar 2027; replaced by v2026-01-01 searchOrders / getOrder",
    source: "SP-API Deprecation Schedule; Orders API migration guide",
    sourceUrl: "https://developer-docs.amazon/sp-api/docs/sp-api-deprecations", checked: "2026-12-13", how: "docs", usedIn: "Review requests (the only Orders caller): side by side now, switch before 27 Mar 2027",
  },
  {
    id: "api.orders-v2026-rate", area: "SP-API", rule: "Orders v2026-01-01 rate limits", value: "searchOrders 0.0056/s burst 20; getOrder 0.5/s burst 30",
    source: "searchOrders and getOrder reference pages (updated 1 Dec 2026)",
    sourceUrl: "https://developer-docs.amazon/sp-api/reference/searchorders.md", checked: "2026-12-13", how: "docs", usedIn: "SP-API client rate buckets",
  },
  {
    id: "api.finances-v0", area: "SP-API", rule: "Finances API v0 (listFinancialEvents, listFinancialEventsByGroupId, listFinancialEventsByOrderId)", value: "Deprecated 21 Jul 2025, removed 27 Aug 2027; replaced by v2024-06-19 listTransactions",
    source: "SP-API Deprecation Schedule",
    sourceUrl: "https://developer-docs.amazon/sp-api/docs/sp-api-deprecations", checked: "2026-12-13", how: "docs", usedIn: "Profit (financial events), Reimbursements (refunds and sales)",
  },
  {
    id: "api.ads-reporting-v3", area: "Ads API", rule: "Ads reporting v3 (/reporting/reports)", value: "Stops 30 Jun 2027; replaced by Ads API v1 reporting (/adsApi/v1/…), generally available 30 Sep 2026",
    source: "Removal date given by you 13 Dec 2026 (not found in the part of the Ads API release notes read). GA date: Ads API release notes RSS, 30 Sep 2026.",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/rss/en-us/ad-api-rss.xml", checked: "2026-12-13", how: "you", usedIn: "Ads reports (campaigns, search terms, placements, targets)",
    note: "Confirm the 30 Jun 2027 date in Amazon's own notice.",
  },
  {
    id: "ads.sb-campaign-id", area: "Ads API", rule: "Sponsored Brands v1 campaign.id in reporting and Marketing Stream", value: "From 6 Dec 2026: the 18-digit campaign-management ID instead of the 13-digit one; a campaign.id filter accepts both",
    source: "Amazon Ads API release notes, 6 Dec 2026",
    sourceUrl: "https://d3a0d0y2hgofx6.cloudfront.net/rss/en-us/ad-api-rss.xml", checked: "2026-12-13", how: "docs", usedIn: "SB reports (none stored on 13 Dec 2026)",
  },
  {
    id: "reports.retention", area: "Reports", rule: "How far back Amazon's FBA reports go (ledger, reimbursements, returns)", value: "WS backfills 18 months",
    source: "Not yet checked against a source.",
    sourceUrl: null, checked: null, how: "you", usedIn: "Reimbursements backfill (BACKFILL_DAYS)",
    note: "Check each report type's retention in the Reports API docs.",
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
