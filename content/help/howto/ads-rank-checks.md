---
title: "Ads: rank checks (removed)"
summary: Rank checks were removed in Step 7.8. WS never fetches Amazon search pages. Search visibility from Brand Analytics replaces them.
synonyms: [rank check, organic rank, keyword rank, position, page one, serp, sparkline, extension, ranked ease off, slipping]
workspace: ads
order: 3
---
**Rank checks were removed in Step 7.8 (extension 0.10.0).** They opened amazon.co.uk search pages in your browser. WS never fetches Amazon search pages, from the app, a script or the extension.

Use **product page → Keywords → Visibility** instead: your weekly share of search impressions, clicks and purchases for each search term, from Brand Analytics. See [Search visibility](/help/howto/search-visibility).

## What stays

- Checks already saved stay in the database. The keyword bank's **Last rank check** column shows the latest one.
- The **Ranked — ease off** and **Slipping** rules ([Ads: rules and proposals](/help/howto/ads-rules-and-proposals)) only use checks from their lookback (30 days for Ranked, 14 for Slipping). No new checks come in, so they stop proposing anything once the last check is older than that.
- An older extension that still has **Check ranks** gets an error from the app ("Rank checks were removed"). Update the extension to 0.10.0.
