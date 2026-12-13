---
title: "Competitors: track rivals' price, rank and reviews"
summary: The product page → Competitors tracks up to 10 competitor ASINs per product that you approve, takes one snapshot a day from Amazon (and Keepa if set), shows them side by side with your product, and flags price, stock, coupon, rank, review, title and image changes. WS only suggests; it never changes bids from them.
synonyms: [competitor, competitors, rival, rivals, competitor tracker, competitive summary, buy box, was price, bsr, best sellers rank, coupon, deal, out of stock, price change, product targeting, clicked asins]
workspace: ads
order: 21
---
**Product page → Competitors.** All products shows how many you track in its **Competitors** column.

## Choosing competitors

Up to **10 per product**. WS suggests candidates and you approve each one (**Approve** or **Not a competitor**); a decision is remembered. Suggestions come from:

- **Product targeting**: ASINs your Sponsored Products campaigns for this product target.
- **Clicked on your top search terms**: the ASINs Brand Analytics shows winning clicks on your 10 top converting search terms (latest week), with their click share.

Keepa's related products aren't used: Keepa only fills them with its costly offers option. **Add** takes any ASIN by hand; the bin removes one.

## The daily snapshot

One run a day from 07:00 (UK), in small steps that respect Amazon's rate limits (listed in **Settings → Amazon → Rules we depend on**):

- **Prices** (Product Pricing getCompetitiveSummary, up to 20 ASINs a request): featured offer (Buy Box) price, seller and FBA/FBM, lowest FBA and FBM offers, number of offers (Amazon returns up to 20), and reference prices including the **Was price**. If Amazon can't answer for an ASIN, the older getItemOffers is used for it; the run line says when.
- **Catalog**: title, main image, brand, Best Sellers Rank per category, variations.
- **Keepa**, if its key is set: rating, review count, coupon and deal flags, monthly sold. The run line shows Keepa tokens used per day.

Anything Amazon or Keepa didn't give shows **—**. Nothing is estimated. If Amazon says "too many requests" the run waits (2, 4, 8 minutes…) and carries on.

## Changes

Each change shows before → after:

| Change | When |
|---|---|
| Price | Moved 5% or more (you can change the %) |
| Coupon or deal | Started or ended |
| Stock | Out of stock, or back in stock |
| Best Sellers Rank | Moved 30% or more over 7 days |
| Reviews | 10 or more new in 7 days, or the rating moved 0.2 or more |
| Title or main image | Changed |

Next to a competitor going **out of stock** or **raising its price**, **Opportunity** links to the product's Ads tab. WS only suggests: no bid changes come from competitor events.

Today shows one line per product with new changes. The **Competitors** email (Settings → Notifications, off by default) sends one daily digest.

## Comparison

Your product first, then each competitor: price, a 90-day price line from the stored snapshots (Keepa's history fills it if set), Was price, rank, rating, reviews, offers, Buy Box, in stock, coupon or deal and monthly sold.

## Keywords it wins

Below the table, pick a competitor to see every search term where it's one of Amazon's top 3 clicked products, and how you stand on each (Brand Analytics, weekly). Opportunities and defence alerts are on Advertising → Keywords → Reverse ASIN. See [Reverse ASIN](/help/howto/reverse-asin).

## Claude

`get_competitors` returns the same view, read-only. Titles and brands are wrapped as untrusted text. Nothing is ever sent to Amazon.
