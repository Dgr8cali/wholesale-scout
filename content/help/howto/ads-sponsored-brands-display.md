---
title: "Ads: Sponsored Brands and Display"
summary: Sponsored Brands and Sponsored Display beside Sponsored Products — their spend and sales on All products, Profit and Keywords, how a brand ad's spend is split between its products, rules that propose on them, direct edits, and creating them from WS.
synonyms: [sponsored brands, sponsored display, sb, sd, headline search, brand ad, video ad, product collection, brand logo, headline, store page, moderation, display ads, remarketing, views audience, product targeting, competitor asin, ad type]
workspace: ads
order: 16
---
WS reads Sponsored Brands (SB) and Sponsored Display (SD) through the same Amazon Ads connection as Sponsored Products (SP). Nothing about SB or SD is pulled until your account has such campaigns.

## Where they show

- **Dashboard, Profit, Keywords**: SB and SD spend and sales count with SP's, and an **ad type** filter (All, SP, SB, SD) shows one at a time. Each product shows its spend, sales and ACoS split by SP, SB and SD.
- **A brand ad showing several products**: its spend and sales are split between them by each product's share of the ad's attributed sales (Amazon's purchased-product report). When none of them sold, the split is equal. The page says which.
- The structure (campaigns, ad groups, keywords, targets and their states) is read from Amazon once a day, before the report pull, and when you press **Pull now**.

## Rules and edits

**Negative**, **Bid down**, **Bid up**, **Pause** and **Budget** propose on SB keywords and targets and SD targets. Other rules (harvest, placements, n-grams…) don't run on them. SB and SD proposals are **Apply now only**: Auto never applies them and they never go in a bulk sheet. Apply now uses the same kill switch, floor and ceiling, budget cap, stale check, change log and Undo as SP.

[Direct edits](/help/howto/ads-direct-edits) work on SB and SD too: bid, state and budget, SB negative keywords (ad group, exact or phrase) and SD negative targets (an ASIN).

## Creating them

On **Advertising → Campaigns and launch**, under **Sponsored Brands and Sponsored Display**, for the product picked at the top. Every launch is previewed first, created **paused** by default (the campaign is paused, what's under it ready), and archived to undo. Its budget is checked against the product's daily budget cap, counting all its SP, SB and SD campaigns.

**Sponsored Brands** uses your brand from Brand Registry.

- **Product collection**: your logo, a headline, 3 of your products, and a landing page: a product list (3 or more ASINs) or your Amazon Store page.
- **Video**: one product and a video.
- Keywords with match types and bids: WS suggests harvested winners (★), terms that sold, and Amazon's recommendations from the [keyword finder](/help/howto/ads-keyword-finder).

Upload the logo or video in the form: WS checks it, then puts it in your Amazon asset library for the brand. The headline is checked against Amazon's rules before anything is sent:

- at most 50 characters;
- not in capitals;
- no repeated punctuation ("!!") and no more than one "!";
- no links.

Claims ("#1", "best seller") and offers ("20% off") are flagged because moderation usually refuses them.

**Amazon moderates every Sponsored Brands ad** before it serves. This usually takes about a day and can take up to 72 hours. The launch shows the status; **Check moderation** reads it again. A rejected ad shows Amazon's reason, and it can't be enabled: archive it and launch a corrected one.

**Sponsored Display** bids cost per click.

- **Product targeting**: competitor ASINs (suggested from Top Search Terms) and categories (Amazon's category ID).
- **Views remarketing**: shoppers who viewed this product or similar ones in the last 7 to 90 days.

Each of the two gets its own campaign, with the daily budget you give.

Nothing is sent while applying is switched off (Rules → Ad settings → Apply).
