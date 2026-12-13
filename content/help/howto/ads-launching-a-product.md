---
title: "Ads: launching a product"
summary: Build a new product's four launch campaigns on Advertising → Campaigns and launch and launch them in Amazon through the Ads API (paused first), or as one bulk Create sheet, with the 60-day plan the rules follow.
synonyms: [launch, launcher, new product, campaign structure, auto campaign, broad, exact, product targeting, launch plan, 60 days, bulk create, launch in amazon, enable launch, archive launch, launches, create paused]
workspace: ads
order: 4
---
**Advertising → Campaigns and launch** builds a new product's launch campaigns and either creates them in Amazon through the Ads API (**Launch in Amazon**) or writes them as one bulk sheet to upload (**Create launch sheet**), with a 60-day plan.

## What you enter

Start from an **Ads product** or a **private-label candidate**:

| Field | Filled from |
|---|---|
| ASIN and SKU | The product's product ads or FBA stock. A new listing (a 2-pack, say) has its own SKU: type it |
| Sale price | The product, or the candidate's sell price |
| Head terms | A candidate's Gate 5: its top 8 Opportunity Explorer search terms by volume |
| Competitor ASINs | A candidate's page-one list |
| Daily budget, all four | A candidate's Gate 7 launch advertising ÷ 60 (else £10) |
| Launch target ACoS | The product's launch target, else Advertising → Automation → Ad settings |
| Starting bid | The higher of the launch target ACoS × price × the smoothed conversion (the product's conversion, else the account's, else 7%) and the account's CPC × 0.8 (Advertising → Automation → Ad settings). Both figures show under the field, with the one used marked, and follow the price and target as you change them |

## The campaigns

| Campaign | Targets | Bid | Budget |
|---|---|---|---|
| **<ASIN> Auto - <date>** | Close match and substitutes on; loose match and complements off | × 1.0 | 30% |
| **<ASIN> Broad - <date>** | The head terms, broad | × 0.8 | 20% |
| **<ASIN> Exact - <date>** | The head terms, exact | × 1.0 | 40% |
| **<ASIN> PT - <date>** | The competitor ASINs (product targeting) | × 0.9 | 10% |

Each has one ad group with the product ad, "Dynamic bids - down only", and a top-of-search adjustment of 0% to start ("Placement Top"). Names and Amazon's fixed values are written in plain ASCII, with a hyphen, not a dash: Amazon rejects any other character there ("invalid characters"), and the sheet isn't written if one slips in. With no head terms or no competitors, that campaign is left out and its share of the budget goes to the others. Amazon's minimum is £1 a day per campaign.

**Create launch sheet** saves it under [Proposals → Exports](/help/howto/ads-rules-and-proposals) as a Launch batch, to download and upload in Campaign manager → Bulk operations → Upload. New campaigns have no IDs yet, so the sheet links its rows by the campaign's and ad group's names, as Amazon's bulk format allows.

## Launch in Amazon

**Launch in Amazon** creates exactly what the sheet would, through the Ads API. It opens a preview first; nothing is sent until you press the button in it:

- the full tree: each campaign (budget, bidding strategy, top-of-search adjustment, start date), its ad group (default bid), the product ad with your SKU, keywords with their match types and bids, product targets, the auto campaign's four targeting groups, and the blacklist as negative phrases;
- counts per type and the total daily budget, beside what the product's enabled campaigns spend a day now;
- every bid checked against the product's floor and ceiling (Rules → Ad settings): a bid outside them stops the launch (change the starting bid or the limits);
- the product's daily budget cap: if the launch would take the total over it, it's refused. With no cap set, tick **I understand there's no cap**;
- duplicates: campaigns with the same names already running, or keywords this product already has enabled with the same match type. These are warnings: you can still launch.

**Create paused** is on by default: everything is created paused (negatives can't be paused, and do nothing while the campaign is paused), so you can check it in Amazon Ads first. Untick it to create it enabled.

The launch goes in order: campaigns, ad groups, product ads, keywords and targets, then negatives. If a step fails, it stops there and the launch shows what was created and what failed, with Amazon's message. Then:

- **Retry** sends only what isn't there yet. Anything sent without an answer from Amazon is looked up first, so a retry never makes a duplicate.
- **Archive everything created by this launch** archives its campaigns in Amazon (and everything under them).

Each item is logged in Proposals → Change log, marked "launch". It has no Undo there: archive the launch instead. WS's own campaign, ad group, keyword and target tables get the new campaigns straight away, so the rules, proposals, dayparting and direct edits work on them at once.

### Launches

The **Launches** list on Advertising → Campaigns and launch shows each launch, its items and their status:

- **Enable launch** switches a paused launch on. The ads, keywords, targets and ad groups go first and the campaigns last, so nothing runs half made. The auto campaign's loose match and complements stay paused. The cap is checked again first.
- **Archive this launch** archives its campaigns in Amazon. Archiving is permanent in Amazon, so tick to confirm.

Nothing is sent while applying is switched off (Rules → Ad settings → Apply).

Sponsored Brands and Sponsored Display campaigns are created from the same page: see [Ads: Sponsored Brands and Display](/help/howto/ads-sponsored-brands-display).

## The 60-day plan

Saved with the launch and shown on the product's dashboard tile. A launch made through the API starts its plan the day it's **enabled**, not the day it's created paused; a launch sheet's plan starts on its start date.

- **Weeks 1–2: harvest only.** The rules propose harvests and negatives only; bid changes wait.
- **Week 3: first bid-downs.** Bid-down proposals start.
- **Week 5: lower the target.** Lower the launch target ACoS by 5 points (dashboard → the product's targets).
- **Week 8: steady state.** Switch the product's phase to steady.

Creating a launch sheet, or enabling a launch made in Amazon, puts the product in its **launch** phase. After a launch sheet, import a bulk export once the campaigns have run a few days, so the rules can work on them. A launch made in Amazon is already in WS.
