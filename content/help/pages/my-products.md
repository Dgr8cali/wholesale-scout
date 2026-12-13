---
title: All products
summary: Your own Amazon products in one table (stock and days of cover, Buy Box, ACoS, profit, goal, open alerts, Auto-apply), and each product's page with its tabs.
synonyms: [my products, all products, catalogue, dashboard, ads dashboard, listings, product page, product switcher, buy box, days of cover, explain this product]
route: /products
workspace: ads
order: 3
---
**All products** (under Your products in the sidebar) lists the products you sell on Amazon: every ASIN with ads, a launch plan or FBA stock. It replaces the old Ads Dashboard product picker and Ads → Listings. Products you only screened for wholesale are on [Sourced products](/help/pages/products).

## The table

| Column | What it shows |
|---|---|
| **Product** | Image, title and ASIN; click to open its page. |
| **Goal** | The product's ads goal (Launch, Grow, Profit, Defend, Clear stock or Custom). See [Ads goals](/help/howto/ads-goals). |
| **Stock · cover** | Units held (FBA sellable, reserved and inbound, plus your own self-ship and TikTok stock) and two days-of-cover figures, e.g. "721 d total · 47 d at FBA". **Total**: those units ÷ units sold a day over the last 30 days (Amazon's orders plus Stock's sales); Stock, Reorder and the Clear stock goal use it. **At FBA**: FBA sellable alone (not reserved, inbound or your own stock) ÷ Amazon's FBA units a day, the faster of the last 14 and 30 days; the Ads stock guard uses it, so the chip turns amber under 10 days at FBA and red under 3 however much you hold at home. The product page's header chip and Stock tab show both. |
| **Buy Box · offers** | Who has the Buy Box at the last listing check, and how many sellers are on the listing. |
| **ACoS · all ad days** | Advertising cost of sales over every imported ad day, against the product's target and break-even. |
| **Profit · *range*** | Profit after fees, landed cost and ads from Amazon's settlements, over the range in **Profit over** (the last 30 days unless you change it), from [Profit](/help/howto/ads-profit). The product page's Profit tab has the same picker and shows the same figure for the same range. |
| **Open alerts** | Listing alerts not yet resolved or dismissed (also counted on Today). |
| **Auto-apply** | Whether the rules apply this product's proposals on their own. |

**Needs attention** keeps the products with an open listing alert, no Buy Box, someone else holding your own brand's Buy Box, or a wholesale Buy Box share under your minimum. **Import ads data** opens the import on [Campaigns and launch](/help/pages/ads). Below the table, campaigns without a product, and archived campaigns.

## A product's page

Each product's page, at `/products/<ASIN>`, has a product switcher in its header and eight tabs:

- **Overview**: the key numbers, the goal, the launch plan, listing health, **Explain this product** and the product's next steps.
- **Ads**: Sponsored Products, Brands and Display split, the campaigns, the keywords table with its edit pencils, placements and recent edits. See [Ads: direct edits](/help/howto/ads-direct-edits).
- **Keywords**: the product's listing keywords, its [keyword bank](/help/howto/ads-keyword-bank) and its search terms, with links to the Keyword finder, N-grams and Negatives check.
- **Listing & Buy Box**: [Listing optimiser](/help/howto/listing-optimiser), [Listing watch](/help/howto/listing-watch) and [Listing guard](/help/howto/listing-guard).
- **Reviews**: rating, ratings count and review requests. See [Review requests](/help/howto/review-requests).
- **Stock**: FBA sellable, reserved and inbound, and **Fetch stock**.
- **Profit**: the product's slice of Profit.
- **History**: the change log for this product, with Undo.

The old address `/ads/dashboard?asin=<ASIN>` opens this page, and `/products/<ASIN>` for a product you don't sell opens its sourcing page instead.
