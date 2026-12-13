---
title: "Search visibility: your share of searches"
summary: Product page → Keywords → Visibility shows, for each search term, your weekly share of Amazon's search impressions, clicks and purchases from Brand Analytics over 13 weeks, a visibility score per product, what your listing and ads do on each term, listing and ad changes as markers, and alerts when a share drops.
synonyms: [visibility, search visibility, organic rank, rank, impression share, click share, purchase share, search query performance, sqp, brand analytics, visibility score, pinned terms, pin, sparkline, markers, visibility digest]
workspace: ads
order: 23
---
**Product page → Keywords → Visibility.**

> Amazon doesn't share organic rank. This is your share of search impressions, clicks and purchases from Brand Analytics.

WS never opens Amazon search pages to find a position. It uses Brand Analytics' **Search Query Performance** report. For each search term (query) and week (Sunday to Saturday), the report gives the searches that week, and the impressions, clicks, cart adds and purchases for all products and for yours.

## The data

- WS reads it for your **own-brand ASINs**. Amazon takes at most 200 characters of ASINs a request, so up to 18 ASINs go in one request.
- A week is asked for from the Monday after it closes. The first time, WS also fetches the 12 weeks before, one request at a time.
- Your account needs Brand Analytics (a registered brand). A product with no rows for a week shows nothing for that week.

## What the table shows

**Tracked terms** are your top 20 terms of the latest week by searches, where you had impressions, plus any term you **pin**. Pin a term with the pin button on its row, or type it under the table. Pins stay when a term drops out of the top 20.

For each term:

- **Searches**: how many times it was searched that week.
- **Impression share, click share, purchase share**: your impressions, clicks and purchases as a percentage of all of them for that search. Each share has an arrow for the change from the week before. "Same" means a change of less than 0.1 point; "new" means you had no row for it the week before.
- **13 weeks**: a sparkline of your impression share. Dashed lines are markers:
  - orange: listing changes sent from the [listing optimiser](/help/howto/listing-optimiser);
  - grey: big ad changes, such as a campaign or keyword paused, enabled or created, or a bid, budget or placement change of 30% or more.
  Hover a marker to see what changed. Several changes in one week share one marker.
- **In your listing**: whether the term is in your title, Item Highlights, bullets or backend search terms.
- **Your ads**: the keywords you bid on for it, with match type and bid.

## The visibility score

One number per product, for the latest week:

**Visibility score = Σ (searches × your impression share) ÷ Σ (searches)**, over the tracked terms.

This is your impression share, weighted by how often each term is searched. A term searched 10,000 times counts ten times as much as one searched 1,000 times. The arrow compares it with the week before, and the small sparkline shows it over 13 weeks.

## Top-of-search impression share

Amazon Ads doesn't give a Top-of-search impression share per search term. The Sponsored Products search term report has no such column; Amazon gives it only per campaign (and for Sponsored Brands campaigns and targets). The search term report also only includes searches whose ads were clicked at least once. So the Visibility table shows no Top-of-search share.

## Alerts

For the latest complete week (or the one before), WS raises an alert when:

- a **pinned** term's impression share falls by **30% or more** from the week before (for example from 10% to 7%); or
- a term with **1% purchase share or more** last week falls to **0** (a term that drops out of the report counts as 0).

Alerts need both weeks to be in. Weeks fetched in the first 13-week backfill raise no alerts. Unseen alerts show in a box above the table (**Mark seen** clears them), and as one line per product on **Today**.

The **Visibility** email ([Email notifications](/help/howto/email-notifications)) is weekly and **off by default**. When it's on, it sends each product's score, the change, and the week's alerts, once a week when the week's data is in.

## Rules that use it

Two Ads rules read these shares every week: **Strong organic visibility — ease off** (lowers an exact keyword's bid when you already win its search) and **Visibility slipping** (raises the bid when a pinned or top-10 term's impression share drops 30% or more under its 4-week average). See [Ads: rules and proposals](/help/howto/ads-rules-and-proposals).

## Claude

The MCP tool `get_visibility(product)` returns the same view as the page. It only reads data.
