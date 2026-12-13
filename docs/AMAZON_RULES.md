# Amazon rules WS depends on

Every Amazon limit, window, API version and removal date that WS's code relies on. The source of truth is
`src/lib/amazonRules.ts` (Settings → Amazon → Rules we depend on shows it); this page is its readable copy, and
`src/lib/amazonRules.test.ts` fails when they disagree.

**Rules for changing this list** (also in AGENTS.md):

- Never use an Amazon limit, rule or API version from memory. Check Amazon's current docs, cite the URL and date, and
  add or update the row here and in `amazonRules.ts`.
- Every hardcoded Amazon limit in code carries an `@amazon-rule <id>` tag naming its row. The test fails on a tag with
  no row, a row no code uses, or a `…_CHARS` / `…_BYTES` / `…_PX` constant in `src/lib` without a tag.
- A row not checked for 90 days shows **re-check** in Settings and on Today; a row with no public URL shows **add source**.
- The daily Amazon changes job (06:00 UK) diffs the SP-API deprecation schedule, the SP-API release notes, the Ads API
  release notes and the Product Type Definitions of every product type you sell, and emails the diff when one changes.

"How": docs = a public Amazon page; api = Amazon's own API response; notice = a Seller Central notice; you = given by
you (still to be confirmed against an Amazon page).

| Id | Area | Rule | Value | Source | Checked | Used in |
|---|---|---|---|---|---|---|
| `listing.title.max` | Listings | Item name (title) maximum, all categories except Media | 75 characters including spaces (from 27 Jul 2026); longer titles may be replaced by Amazon's AI recommendation or suppressed | Seller Central notice shown 13 Dec 2026; Product Type Definitions' Item Highlight description: "Information will appear only when the item name is under 75 characters" (PERSONAL_PILL_DISPENSER, ANIMAL_HARNESS, read 13 Dec 2026). The schema's own item_name maxLength is still 200. | 2026-12-13 (notice) | Listing optimiser: title check, Draft with Scout, Send to Amazon refuses. Add the public policy page's URL when Amazon publishes one. |
| `listing.highlights.max` | Listings | Item Highlights (attribute title_differentiation) | 125 characters; shown only with a title of 75 characters or fewer; don't repeat the title | [Product Type Definitions (getDefinitionsProductType, en_GB, LISTING) for PERSONAL_PILL_DISPENSER and ANIMAL_HARNESS: title_differentiation "Item Highlight", maxLength 125](https://developer-docs.amazon/sp-api/docs/product-type-definitions-api) | 2026-12-13 (api) | Listing optimiser: Item highlights check, draft, send |
| `listing.backend.max-bytes` | Listings | Backend search terms (generic_keyword) | 249 bytes; over it the whole field can be ignored | Given by you 13 Dec 2026 (Amazon's search terms guidance). Product Type Definitions says maxUtf8ByteLength 2000, so the smaller applies. | 2026-12-13 (you) | Listing optimiser: backend check (error over 249), Draft with Scout, Send to Amazon refuses. Add the Seller Central help page's URL. |
| `listing.image.min-px` | Listings | Image size for zoom | 1,000 to 10,000 px on the longest side | Amazon's own text in listing issue 20015 (getListingsItem issues, read 13 Dec 2026) | 2026-12-13 (api) | Listing optimiser: main image check |
| `solicitations.review-window` | Reviews | Request a Review window (productReviewAndSellerFeedback) | 5 days after the earliest delivery date to 30 days after the latest; ask getSolicitationActionsForOrder first | [Given by you 13 Dec 2026. The Solicitations reference page couldn't be read on 13 Dec (Page Not Found at the URL tried).](https://developer-docs.amazon/sp-api/docs/solicitations-api) | 2026-12-13 (you) | Review requests: no call before the window opens; expired after it closes. Confirm the window against the Solicitations docs. |
| `reimb.customer-return` | Reimbursements | Customer-return claims (UK): refunded or replaced and not returned, or returned damaged | 45 to 105 days after the refund or replacement | [Given by you 13 Dec 2026 (FBA inventory reimbursement policy, UK)](https://sellercentral.amazon.co.uk/help/hub/reference/external/G200213130) | 2026-12-13 (you) | Reimbursements: Refunded, not returned and Damaged return windows (Settings → Amazon → Reimbursements) |
| `reimb.lost-damaged` | Reimbursements | Lost or damaged in Amazon's warehouse (UK) | Claim within 60 days of the reported loss | [Given by you 13 Dec 2026 (FBA inventory reimbursement policy, UK)](https://sellercentral.amazon.co.uk/help/hub/reference/external/G200213130) | 2026-12-13 (you) | Reimbursements: Lost or damaged window |
| `api.orders-v0` | SP-API | Orders API v0 (getOrders, getOrderItems…) | Deprecated 28 Jan 2026, removed 27 Mar 2027; replaced by v2026-01-01 searchOrders / getOrder | [SP-API Deprecation Schedule; Orders API migration guide](https://developer-docs.amazon/sp-api/docs/sp-api-deprecations) | 2026-12-13 (docs) | Review requests (the only Orders caller): side by side now, switch before 27 Mar 2027 |
| `api.orders-v2026-rate` | SP-API | Orders v2026-01-01 rate limits | searchOrders 0.0056/s burst 20; getOrder 0.5/s burst 30 | [searchOrders and getOrder reference pages (updated 1 Dec 2026)](https://developer-docs.amazon/sp-api/reference/searchorders.md) | 2026-12-13 (docs) | SP-API client rate buckets |
| `api.finances-v0` | SP-API | Finances API v0 (listFinancialEvents, listFinancialEventsByGroupId, listFinancialEventsByOrderId) | Deprecated 21 Jul 2025, removed 27 Aug 2027; replaced by v2024-06-19 listTransactions | [SP-API Deprecation Schedule](https://developer-docs.amazon/sp-api/docs/sp-api-deprecations) | 2026-12-13 (docs) | Profit (financial events), Reimbursements (refunds and sales) |
| `api.ads-reporting-v3` | Ads API | Ads reporting v3 (/reporting/reports) | Stops 30 Jun 2027; replaced by Ads API v1 reporting (/adsApi/v1/…), generally available 30 Sep 2026 | [Removal date given by you 13 Dec 2026 (not found in the part of the Ads API release notes read). GA date: Ads API release notes RSS, 30 Sep 2026.](https://d3a0d0y2hgofx6.cloudfront.net/rss/en-us/ad-api-rss.xml) | 2026-12-13 (you) | Ads reports (campaigns, search terms, placements, targets). Confirm the 30 Jun 2027 date in Amazon's own notice. |
| `ads.sb-campaign-id` | Ads API | Sponsored Brands v1 campaign.id in reporting and Marketing Stream | From 6 Dec 2026: the 18-digit campaign-management ID instead of the 13-digit one; a campaign.id filter accepts both | [Amazon Ads API release notes, 6 Dec 2026](https://d3a0d0y2hgofx6.cloudfront.net/rss/en-us/ad-api-rss.xml) | 2026-12-13 (docs) | SB reports (none stored on 13 Dec 2026) |
| `reports.retention` | Reports | How far back Amazon's FBA reports go (ledger, reimbursements, returns) | WS backfills 18 months | Not yet checked against a source. | not yet (you) | Reimbursements backfill (BACKFILL_DAYS). Check each report type's retention in the Reports API docs. |

