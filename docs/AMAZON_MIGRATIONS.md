# Amazon API migrations

The Amazon APIs WS calls that Amazon is retiring, in deadline order: what calls them, what replaces them, and the plan.
Dates come from the register (docs/AMAZON_RULES.md), checked 13 Dec 2026 against the
[SP-API Deprecation Schedule](https://developer-docs.amazon/sp-api/docs/sp-api-deprecations) unless marked otherwise.
The daily Amazon changes job emails when that page changes.

## 1. Orders API v0 → v2026-01-01 (v0 removed 27 Mar 2027): built, running side by side

Register row `api.orders-v0`. Deprecated 28 Jan 2026; v0's `getOrders`, `getOrder`, `getOrderBuyerInfo`, `getOrderAddress`,
`getOrderItems` and `getOrderItemsBuyerInfo` stop on 27 Mar 2027.

**Every WS call to Orders v0** (13 Dec 2026; nothing else calls Orders, including the orders sync and profit, which read Finances and reports):

| Caller | v0 operation | Client method |
|---|---|---|
| Review requests: finding shipped orders (`addOrders`, src/lib/server/reviewRequests.ts) | `getOrders` (GET /orders/v0/orders) | `SpApiClient.shippedOrders` |
| Review requests: an order's ASIN (`checkOrder`) | `getOrderItems` (GET /orders/v0/orders/{id}/orderItems) | `SpApiClient.orderAsins` |

**Replacement** (reference pages read 13 Dec 2026, updated 1 Dec 2026):

- `searchOrders` GET /orders/2026-01-01/orders with `createdAfter`, `fulfillmentStatuses=SHIPPED`, `includedData=FULFILLMENT`,
  `maxResultsPerPage` (≤ 100) and `paginationToken`; returns `orders[]` and `pagination.nextToken`. 0.0056 requests/s, burst 20.
- `getOrder` GET /orders/2026-01-01/orders/{orderId}; items always included (`orderItems[].product.asin`). 0.5/s, burst 30.
- Delivery window: `fulfillment.deliverByWindow.earliestDateTime` / `latestDateTime` (v0's `EarliestDeliveryDate` / `LatestDeliveryDate`).

**Built (Step 7.6), behind a switch** in Settings → Amazon → Review requests → Orders API:

- `v0`: v0 only.
- `side_by_side` (the default): v0 decides; v2026 is called too and compared (orders only in one, and any purchase or delivery
  date that differs), each run stored in `orders_api_compare` and listed under the switch. A v2026 failure is recorded and
  changes nothing.
- `v2026`: v2026 only (`shippedOrdersV2026`, `orderAsinsV2026`).

**Plan:** leave it side by side for at least a week of daily runs (from the deploy of Step 7.6). Switch to `v2026` when
the comparisons show no orders only in one list and no date mismatches, and well before 27 Mar 2027. Then remove the v0
methods and the switch.

**Not yet verified against a live response:** whether `getOrder` wraps the order in `{ order }` (the client accepts either).

## 2. Finances API v0 → v2024-06-19 (v0 removed 27 Aug 2027): planned, build after #1

Register row `api.finances-v0`. Deprecated 21 Jul 2025. Amazon's removal list names `listFinancialEvents`,
`listFinancialEventsByGroupId` and `listFinancialEventsByOrderId`. **`listFinancialEventGroups` is not on it** (13 Dec 2026),
so WS's payouts call can stay for now; the deprecation email will say if that changes.

**Every WS call to Finances v0:**

| Caller | v0 operation | Client method | Moves? |
|---|---|---|---|
| Profit: order lines, fees, refunds, account events (src/lib/server/profit.ts:69), parsed by `parseFinancialEvents` (src/lib/profit/finances.ts) | `listFinancialEvents` (GET /finances/v0/financialEvents) | `SpApiClient.financialEvents` | Yes, by 27 Aug 2027 |
| Profit: payouts (src/lib/server/profit.ts:88), parsed by `parseEventGroups` | `listFinancialEventGroups` (GET /finances/v0/financialEventGroups) | `SpApiClient.financialEventGroups` | Not listed for removal |

What depends on those rows: Money → Profit (order profit, fees, refunds, payouts), and Reimbursements' refund-based checks
(Refunded, not returned; Damaged return), which date from the refund's posted date.

**Replacement:** Finances v2024-06-19 `listTransactions` (GET /finances/2024-06-19/transactions, `postedAfter` / `postedBefore`,
`marketplaceId`, `nextToken`). It returns one transaction per event with `transactionType`, `postedDate`, `totalAmount`,
`relatedIdentifiers` (order id, financial event group id…), `items[]` with their `breakdowns` (fees, principal, tax…) and
`contexts` (ASIN, SKU, quantity). The reference page couldn't be read on 13 Dec 2026 ("Page Not Found" at the URL tried);
the field names above are from the Nov 2026 release notes and must be checked against the reference before building.

**Plan:**

1. Read the `listTransactions` reference and one live page of transactions (read-only) for a period already in WS.
2. Write `parseTransactions` next to `parseFinancialEvents`, returning the same `OrderLine[]` and `AccountEvent[]`, with a
   mapping table from `transactionType` and breakdown types to WS's fee kinds (`feeKind`, `adjustmentKind`).
3. Same switch pattern as Orders: `v0` / `side_by_side` / `v2024`, side by side comparing per day and order the principal,
   fees, refunds and counts; differences listed in Settings.
4. A week side by side with no unexplained differences, then switch; remove `financialEvents` before 27 Aug 2027.

## 3. Ads reporting v3 → Ads API v1 reporting (v3 stops 30 Jun 2027): plan only

Register row `api.ads-reporting-v3`. The 30 Jun 2027 date was given by you on 13 Dec 2026 and isn't yet confirmed in
Amazon's own notice; the Ads API release notes say the new reporting API (POST /adsApi/v1/retrieve/reports…) became
generally available on 30 Sep 2026.

**Every WS call to v3 reporting:** src/lib/adsapi/client.ts:133 (POST /reporting/reports, create) and :150
(GET /reporting/reports/{id}, status and download link), used by the daily pull (src/lib/server/adsApiPulls.ts) for
campaigns, search terms, placements, targets and SB purchased products, stored by src/lib/server/adsApiStore.ts.

**Plan:**

1. Read the Ads API v1 reporting docs (the page needs JavaScript; read it in a browser or from the API's OpenAPI file) and
   list, per report WS pulls, the v1 report type, columns and filters.
2. **Attribution windows:** v3 reports name the window in each column. WS reads `purchases7d` / `sales7d` for the
   Sponsored Products reports and `orders14d` / `sales14d` / `unitsSold14d` for SB purchased products
   (src/lib/adsapi/reports.ts). Check how v1 names and chooses its attribution window before mapping, so ACOS
   and sales don't change silently when the source changes. Not verified yet.
3. Campaign ids: v1 uses the campaign-management ids; SB campaigns already moved to the 18-digit id on 6 Dec 2026
   (`ads.sb-campaign-id`). Map ids so stored history stays joined (no SB history is stored as of 13 Dec 2026).
4. Same switch pattern: pull both for a week, compare per campaign and day (cost, clicks, sales, orders), then switch.
