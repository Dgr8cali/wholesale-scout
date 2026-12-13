---
title: Advertising
summary: Proposals, Campaigns and launch, Keywords and Automation: running Sponsored Products, Brands and Display from rules and proposals you approve.
synonyms: [ads, automation, rules, dashboard, sponsored products, ppc, acos, advertising, campaigns, bids, negative keywords]
route: /ads
order: 20
---
**Advertising** is the sidebar group for running and tuning Sponsored Products (and Sponsored Brands and Display). It works from the Amazon Ads API, or from the bulk export (or CSV reports) you download from Amazon Ads: see [Ads: importing reports](/help/howto/ads-importing-reports). **Automation** turns that data into proposals you review on **Proposals**: see [Ads: rules and proposals](/help/howto/ads-rules-and-proposals). Each product's own figures are on its page, from [All products](/help/pages/my-products).

## The pages

| Page | What it does |
|---|---|
| **Proposals** | The changes your rules suggest, listed by product and rule, with the reason in real numbers and a confidence. Approve, skip or snooze on **To review**; apply through the API or export the approved ones as a bulk sheet. **Exports** lists every sheet, **Change log** every change sent to Amazon (with Undo), **Auto runs** what Auto-apply did. The sidebar badge counts the proposals waiting. |
| **Campaigns and launch** | **Launch**: a new product's launch campaigns and its 60-day plan (see [Ads: launching a product](/help/howto/ads-launching-a-product)). **Launches**: every launch and its state. **SB / SD**: Sponsored Brands and Display campaigns. **Imports**: every bulk file or report imported, each undoable; **Import** (top right) opens the import. |
| **Keywords** | One page, four tabs, for one product or all: **Search terms** (each term with its campaign, spend, ACoS, break-even and a status chip), **Keyword finder** (new terms worth adding; see [Ads: keyword finder](/help/howto/ads-keyword-finder)), **N-grams** (the words and word pairs across search terms, with their waste) and **Negatives check** (negatives that block terms that sell). A product's keyword bank and listing keywords are on the **Keywords** tab of its page. |
| **Automation** | How the app acts on your ads. **Rules**: the thirteen rules, thresholds, on/off, mode and a dry run. **Ad settings**: the Apply kill switch, Auto-apply, the safety limits, per-product caps, default target ACoS, the keyword lists and the AI review schedule. **Goals**: each product's goal and the goal presets (see [Ads goals](/help/howto/ads-goals)). **Dayparting**: hour-by-hour bids (see [Dayparting](/help/howto/dayparting)). **Monthly AI review**: whether last month's applied batches worked, with three recommendations mapped to rules (see [Ads: AI review](/help/howto/ads-ai-review)). |

**Profit** (under Money) is profit per product after fees, costs and ads: see [Ads: profit](/help/howto/ads-profit). **Settings → Amazon → Connections** keeps only the connection: Ads API, SP-API, the profile and the pulls.

Old addresses still work: /ads/dashboard opens [All products](/help/pages/my-products) (or a product's page with `?asin=`), /ads/rules, /ads/dayparting and /ads/review open Automation, and /ads/search-terms opens Keywords.

## Target ACoS and break-even

**Advertising → Automation → Ad settings** holds the default target ACoS, 30%. Each product can have its own, for launch and steady state, on its product page. **Break-even ACoS** is a product's margin before ads ÷ its price: spend more than that per ad sale and each ad sale loses money. Keep the target below it.

On [Today](/help/pages/home), **Ad spend, 7 days** shows the spend with its ACoS, and **Proposals** how many wait for review; Ads steps say when a bulk file is due or a launch milestone comes up.
