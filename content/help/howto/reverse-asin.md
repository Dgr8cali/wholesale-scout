---
title: "Reverse ASIN: the keywords a product wins"
summary: Advertising → Keywords → Reverse ASIN, and each competitor on the Competitors tab, shows every search term where an ASIN is one of Amazon's top 3 clicked products (Brand Analytics), how you stand on each, the terms your competitors convert on that you miss, and alerts when a competitor moves into the top 3 on your best terms.
synonyms: [reverse asin, reverse lookup, competitor keywords, keywords it wins, top search terms, brand analytics, click share, conversion share, search frequency rank, keyword opportunities, defence, defense, top 3]
workspace: ads
order: 22
---
**Advertising → Keywords → Reverse ASIN** (pick your product at the top, then any ASIN), and **product page → Competitors → Keywords it wins** for each competitor you track.

**Amazon's top-3 clicked products only. Positions below 3 and ad-only wins aren't shown.** The source is Brand Analytics' Amazon Search Terms report: for each search term and week, the three products most clicked, with their share of clicks and of conversions.

## The data

WS asks Amazon for the report for each week (Sunday to Saturday) from the Monday after the week closes, and only between 02:00 and 05:00 UK (the server is shared, so the big read runs at night). A week Amazon hasn't published yet is asked for again the next night. The first time, it also fetches the 12 weeks before, one at a time. Each file covers the whole UK marketplace, so it's read as it downloads, never saved to disk, with a pause after every 8 MB so it uses at most about half a CPU core, and only these rows are kept:

- terms your products care about: their Brand Analytics queries, ads search terms, ads keywords, keywords that had rank checks and Amazon's recommended keywords;
- any term where one of your ASINs, a competitor you track, or one suggested and waiting for your decision, is in the top 3.

The status line at the top of the tab shows each week: rows kept, rows read and the file's size. Each read's peak memory, CPU time and time paused are saved with the report. A competitor you start tracking now shows from the next week fetched.

## Keywords an ASIN wins

For the newest week: each search term with its **search frequency rank** (1 = the most searched on Amazon.co.uk), the ASIN's click rank (1–3), **click share** and **conversion share**, the change from the week before (new, up, down, same), and you:

- **You in top 3**: your product's rank on the term, if it's there;
- **You target it**: the match types of your product's live keywords for exactly that term;
- **In your listing**: whether every word of it is in your title, Item Highlights, bullets or backend.

## Opportunities

Terms where a competitor you track has a **conversion share of 10% or more**, that your product doesn't target in its ads and doesn't have in its listing. Most searched first.

- **Add as keyword proposal** adds an exact keyword proposal in Propose mode on [Proposals](/ads/proposals). It's **never applied automatically**, even with Harvest on Auto: Apply now or the bulk sheet only.
- **Mark not relevant** asks why (for example "14-day; this is a 7-day box"). It's the same list as the listing optimiser's: the term leaves coverage, Scout's drafts and opportunities. Restore it on the Listing tab.

## Defence

Each week, on your product's top 10 converting terms, WS raises an alert when a product that isn't yours newly enters the top 3, or when your product drops out of it. You get one line per product on Today, and the alerts are in the **Competitors** email (Settings → Notifications, off by default).

## Amazon Ads suggestions

Amazon Ads' keyword recommendations are shown for a competitor only if Amazon accepts an ASIN that isn't yours. WS tested this once; the panel says what Amazon answered. The older v2 suggested-keywords endpoint is deprecated and isn't used.

## Claude

`get_reverse_asin` and `get_keyword_opportunities` return the same data, read-only. Search terms are wrapped as untrusted text.
