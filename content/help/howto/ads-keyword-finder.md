---
title: "Ads: keyword finder"
summary: One table per product of every keyword worth knowing, from your ads' search terms, Amazon's keyword recommendations and Brand Analytics, each marked targeted, harvested, negative or new; Add as exact, Add to listing keywords, and a check for negatives that block buyers.
synonyms: [keyword finder, listing keywords, too broad, negatives blocking buyers, add as exact, keywords, brand analytics, search query performance, sqp, top search terms, keyword recommendations, suggested bid, search volume, click share, new keywords]
workspace: ads
order: 7
route: /ads/keywords
---
**Advertising → Keywords** shows, for one product, every keyword from three places, merged by keyword (case and punctuation ignored). Nothing on the page sends anything to Amazon: **Add as exact** queues a proposal for you to apply on Proposals, and **Add to listing keywords** keeps a list in the app.

The box at the top says which sources are on and how fresh each is: the Brand Analytics weeks covered, the Top Search Terms week, the first and last day of the ad search terms, and when Amazon's recommendations were fetched.

## Where the keywords come from

| Source | What | How often |
|---|---|---|
| **My search terms** | Every customer search that triggered the product's ads (the Amazon Ads search term report), with impressions, clicks, orders and ACoS over the last **7, 30 or 60 days** (the toggle). Searches that are ASINs (product targeting) are left out. | Daily, with the Ads pull |
| **Amazon recommends** | Sponsored Products keyword recommendations for the ASIN: Amazon's rank and suggested bid (hover for the range and match type). | Weekly per product, or **Refresh recommendations** |
| **Brand Analytics** | Search Query Performance for the ASIN's latest complete week (Sunday to Saturday): the query's searches that week, and impressions, clicks, cart adds and purchases, in all and yours, with your share. | Weekly; the last 13 weeks are fetched, for your own-brand ASINs, several ASINs to a request |

**Top clicked** is Brand Analytics' Top Search Terms for the same week: the three ASINs most clicked for the search, with their share of its clicks and of its purchases (conversion share). Your own ASINs show as "(yours)". It's kept for the searches that matter to your products (their Brand Analytics queries, ad search terms, ads keywords, keywords that had rank checks and Amazon's recommended keywords) and, since Step 7.7, for any search where your ASIN or a tracked competitor is in the top 3, for 12 weeks: see [Reverse ASIN](/help/howto/reverse-asin).

Brand Analytics needs Amazon Brand Registry. It covers all traffic, organic and paid; the ad columns cover only your ads.

## Marks

| Mark | Means |
|---|---|
| **Already targeted** | A live keyword (not paused or archived) in the product's campaigns, with its match types: exact, phrase, broad. "negatived too" flags one that's also negatived somewhere. |
| **Harvested** | Queued, exported or uploaded as a harvest (Rule 7 or an n-gram winner) but not a live keyword yet. |
| **Negative** | A negative exact on it, or a negative phrase inside it. |
| **New opportunity** | None of those. |

## Acting on a keyword

Each row has **Exact** and **Listing**; tick rows to do several at once.

- **Add as exact** queues an approved **harvest** proposal on **Advertising → Proposals**: an exact keyword in the product's harvest destination campaign (the one picked in "Harvest into campaign", else its newest enabled Exact campaign), at Amazon's suggested bid (the exact match type's if there is one), kept within the product's bid floor and ceiling (Rules → Ad settings → Apply; the account's if the product has none). With no suggestion it gets the keyword bank's bid (target ACoS × price × smoothed conversion). Nothing is sent to Amazon until you press **Apply now** (with all its safety limits) or export the bulk sheet. A keyword already exact in the destination, or already queued from here or the keyword bank, is skipped.
- **Add to listing keywords** copies it to the product's **Listing keywords** on All products, for the title, bullets and backend search terms. **Copy** or **Download .txt** there gives one keyword a line. The Amazon listing isn't changed.

Add as negative is on **Search terms → Keywords** (the keyword bank). Weekly impression, click and purchase share over 13 weeks is on the product page → Keywords → **Visibility** ([Search visibility](/help/howto/search-visibility)).

## Too broad? Negatives that block buyers

Under the table, each negative phrase or exact in the product's campaigns that blocks a search with purchases in Brand Analytics (any stored week; everyone's, and yours) or orders from your ads (any stored day: from before the negative was added, or in another campaign). A negative phrase blocks any search with its words in that order; a negative exact only that search.

Each blocked search is **Still reached** when a live keyword in a campaign without that negative can match it (the usual routing: a negative exact in the broad and auto campaigns sends the search to its exact keyword), or **Lost** when nothing else of yours can show for it. Negatives with lost searches come first; those whose searches are all still reached are folded under **Routing negatives**. A lost search with purchases is the one to look at.

## When the data arrives

- The ad windows end yesterday. Days from Amazon's API count day by day; an older bulk export counts only when its whole range sits inside the window and before the API's first day, so nothing is counted twice. The line above the table says where each window's data starts.
- Brand Analytics publishes a week a day or two after it ends. One report is asked for at a time (newest week first). Search Query Performance asks for up to 18 of your own-brand ASINs in one request (Amazon's asin option takes at most 200 characters), so the 13 weeks take 13 requests for up to 18 ASINs the first time. Top Search Terms (one large file for the whole marketplace) is asked for, downloaded and read only between 02:00 and 05:00 UK, from the Monday after its week closes, at low priority because the server is shared. A week Amazon has no data for is noted and not asked for again. When Amazon refuses a new week because it hasn't published it yet, WS asks again once a day for up to 7 days after the week closes. Meanwhile the status line says **waiting for Amazon (day N of 7)** with the next try; the week is marked failed only after day 7. The status line also shows Amazon's status code and words when it refuses a request, and any retry after Amazon was busy (429) or down (5xx), with the count and the next try.
- Top Search Terms is large (the whole UK marketplace), so it's read as it downloads and only the rows for your searches are kept.
