---
title: "Market share: paid and total share per search term"
summary: Product page → Keywords → Market share puts your paid impression share and rank (Amazon Ads), your total impression, click and purchase share (Brand Analytics), the top 3 clicked products and your campaigns' top-of-search share side by side for each search term, with a 13-week summary and plain-English insights. Nothing here changes Amazon.
synonyms: [market share, impression share, search term impression share, impression rank, paid share, top of search, top-of-search impression share, organic share, ads carry you, under-exposed winner, losing the top slot, ads api v1]
workspace: ads
order: 24
---
**Product page → Keywords → Market share.**

WS never opens Amazon search pages. Every figure here comes from a report Amazon sends.

## Where each figure comes from

| Column | Source | How often |
|---|---|---|
| **Ad impressions** | Your ad impressions on the term for this product, last 4 weeks (search term report) | Daily |
| **Paid share**, **Paid rank** | Amazon Ads' Sponsored Products **search term impression share** and rank (Ads API v1 reporting) | Weekly, Sunday to Saturday |
| **Impression, click and purchase share** | Brand Analytics' Search Query Performance (see [Search visibility](/help/howto/search-visibility)) | Weekly |
| **Organic (est.)** | Impression share minus paid share | Weekly |
| **Top 3 clicked** | Brand Analytics' Top Search Terms; yours are in bold | Weekly |
| **Top of search** | `topOfSearchImpressionShare` from the daily campaign report | Daily, shown by week |

Things to know:

- **Paid share is your whole ads account's share, not one product's.** Amazon gives it per search term only: it can't be split by campaign or product. Two of your products on the same term show the same paid share.
- **Top of search is a campaign figure.** Amazon has none per search term. A term shows the share of the product's campaigns that matched it in the last 4 weeks, weighted by impressions.
- **Organic is an estimate.** The two shares come from different reports with different totals.
- **The share scale.** Amazon sends the share as a percentage: 25 means 25%, and 0.26 means 0.26%. That's what WS's own reports showed (December 2026), but Amazon's docs don't say it, so WS still checks each file. Settings → Amazon → Rules we depend on lists this as partly confirmed.
- **Order.** Terms are listed by your ad impressions on them over the last 4 weeks, then by searches (Brand Analytics). A 100% share on a term searched a handful of times sits below a 12% share on a term you get hundreds of impressions on.
- **Product targets.** When an ad targets a product, Amazon reports the ASIN it matched as if it were a search term. These are listed apart under **Product targets**, not among the search terms, and are left out of the summary and insights.

## The pull

- WS asks Amazon for one week at a time, newest first, until it holds the last 13 weeks. After that it asks for each new week from the Monday after the week closes.
- Amazon allows as few as one report generating at a time. WS checks the report once a minute and gives up after 2 hours.
- A failed or refused week is asked for again a day later. **Pull now** on the section asks straight away.
- The status line under the section's heading shows the last check: its time, what happened (requested, waiting, done, failed, retrying) and Amazon's status code and words when it refused. When Amazon is busy (429) or down (5xx), WS waits before trying again: Amazon's own wait when it gives one, otherwise 1, 2, 4 minutes and so on, up to an hour. The line shows the retry count and the next try.
- This is the first report WS reads through Ads API v1. Amazon stops v3 reporting on 30 Jun 2027; the other reports move to v1 before then.

## Summary

- **Weighted paid share** and **weighted total share** for the latest week. Each term is weighted by its searches that week; without Brand Analytics, by your ad impressions on it.
- Two sparklines show the 13-week trend.

## Insights

Insights are plain-English notes. They never change anything.

- **Ads carry you**: paid share of 10% or more, but organic under 5%. Work on the listing and SEO for that term.
- **Organic strong, ads redundant**: purchase share at or above the Strong organic visibility rule's threshold (10% by default), paid share of 10% or more, and an exact keyword on the term. A candidate for the [Strong organic visibility rule](/help/howto/ads-rules-and-proposals).
- **Under-exposed winner**: your conversion on the term is at or above the search's over 4 weeks (at least 10 of your clicks), but paid share is under 5%. **Propose a bid** raises an open proposal on Ads → Proposals:
  - the product's live keywords on the term, +15% within your bid limits;
  - or, with no keyword on the term, an exact keyword.

  It's never approved or applied automatically, even when Bid up is on Auto.
- **Losing the top slot**: a campaign's top-of-search share is down 20 points or more on the week before.

The same guard as the visibility rules applies: a term whose average share over 4 weeks is under the **Minimum average impression share** (Ads → Rules, 1% by default) is skipped. So is a campaign whose top-of-search share was under it the week before. The skipped terms are listed under the table.

## Brands without Brand Analytics

A brand that isn't in Brand Registry (for example KALOOCARE, until it's registered) has no Brand Analytics. Its products show **paid share only**, with "Brand Analytics unavailable for this brand – needs Brand Registry". Only **Losing the top slot** can fire for them.

## Claude (MCP)

`get_market_share(product)` returns the same view. It's read-only.
