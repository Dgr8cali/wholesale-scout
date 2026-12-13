---
title: "Ads: rules and proposals"
summary: The thirteen Ads rules, how proposals are raised, approved, skipped and snoozed, how to apply them through the Amazon Ads API (with limits, a change log and undo), and how to export them as a bulk sheet instead.
synonyms: [apply now, apply selected, change log, undo, kill switch, bid floor, bid ceiling, budget cap, stale, ads api, ads rules, proposals, discard, never uploaded, delete batch, smoothed conversion, smoothing, bayesian, lookback, window, whitelist, blacklist, keyword lists, listing health, tacos mode, n-gram, ngram, stock guard, days of cover, inventory, organic rank, revert, rollback, snapshot, restore, harvest, negative keywords, negative exact, negative phrase, bid down, bid up, pause keyword, placement adjustment, budget, revive, bulk sheet, bulk upload, bulk operations, approve, snooze]
workspace: ads
route: /ads/automation
order: 2
---
**Advertising → Automation** turns the data you've imported (see [Ads: importing reports](/help/howto/ads-importing-reports)) into proposed changes on **Advertising → Proposals**. Nothing changes in Amazon Ads until you apply a proposal (see [Applying through the Amazon Ads API](#applying-through-the-amazon-ads-api)) or upload the bulk sheet yourself.

## The rules

Each product's **target ACoS** is its own (launch or steady, on its product page), else Advertising → Automation → Ad settings (30%); in [TACoS mode](/help/howto/ads-tacos-mode) it's the ACoS the product's target TACoS allows, and the reasons say "TACoS mode". Its **price** is the one the product page uses. Every threshold below is a default you can change on **Advertising → Automation**, and every proposal's reason gives the figures it used.

**Smoothed conversion.** A keyword's own conversion is noisy on few clicks: 3 orders from 12 clicks reads as 25%. So the bids use a smoothed one: (orders + k × the product's conversion) ÷ (clicks + k), with k = 20 clicks (Advertising → Automation → Ad settings → Conversion smoothing; 0 turns it off). The product's conversion is over the latest import, else the account's, else 7%. A keyword with lots of clicks keeps close to its own figure; one with few is pulled towards the product's. Bid down, Bid up's ceiling, Harvest's bid cap and the launcher's starting bid (the higher of it and the account CPC × 0.8) use it, and each reason shows both: "3 orders / 18 clicks raw 17%, smoothed 11% (towards the product's 6.7%)".

**Each rule's window.** On Advertising → Automation every rule has **Looks back over** 7, 14, 30 or 60 days (defaults: Harvest, Negative, Bid down, Pause, Placement and the n-gram rules 60; Bid up and Revive 14; Budget 7; the two visibility rules read weeks of Brand Analytics, not a window), ending at the latest import. Search terms count only the imports that reach into the window; one that starts before it counts in full (a range can't be split into days) and the rule says so: import a search term report of just those days for an exact window. Keywords, targets and placements carry the latest bulk export's range: a rule whose window is shorter says so too. Daily rows are counted inside the window. The dry run uses each rule's window. Bid up still compares impressions week on week.

**Keyword lists.** Advertising → Automation → Ad settings → **Keyword lists** has a **whitelist** (terms never negatived or paused: your brand, the product's exact head terms) and a **blacklist** (words never right for the product, like "free", "used", "replacement"), for the whole account and per product (a product's add to the account's, or replace them when "Also use the account's lists" is off). Negative, N-gram negative, Pause and Harvest's negative skip anything touching a whitelisted term, and **What the rules couldn't check** says so ("is on the whitelist: never negatived"). The blacklist is added as negative phrases to every new campaign (the launcher's), and proposed (under Negative) as campaign-level negative phrases for the product's broad and auto campaigns that lack them.

**Listing health** (on each product's page) compares the product's ad CTR and conversion with its niche. While it says the listing is the problem, **Bid up** is held back for the product, and its note says why. See [Ads: TACoS mode](/help/howto/ads-tacos-mode#listing-health).

1. **Harvest.** A search term with 2+ orders at or under the target ACoS, found by an auto, broad or phrase target, becomes an exact keyword in the product's harvest campaign (bid = the term's CPC × 1.1, capped at target ACoS × price × smoothed conversion), plus a negative exact where it was found. It goes to the product's newest enabled Exact campaign, never a paused or archived one. To choose it yourself, set **Harvest into campaign** (the product's page → Price, costs and target). Each proposal says where it **Goes to**. If that campaign has the term as a **paused** exact keyword, the proposal re-enables it at the proposed bid instead, with no negative where it was found; an archived one counts as absent, so a new keyword is proposed. (N-gram winner works the same way.) **No destination** means the product has no enabled Exact campaign, or the one you set has since been paused: nothing can be approved until you enable, launch or pick one.
2. **Negative.** A search term with 15+ clicks and no order, or no order after spending half the price, becomes a negative exact in its campaign. (Words that waste money across several terms are Rule 9's.)
3. **Bid down.** A keyword or target with 10+ clicks and ACoS over 1.2 × the target gets the bid that would hit the target: target ACoS × price × its smoothed conversion, at least £0.10.
4. **Bid up.** A keyword under 0.7 × the target with 2+ orders, in a campaign out of budget on 3 of the last 7 days or with impressions down 10%+ week on week (daily Campaign report), gets +15%, up to £1.50 and never over the bid for the target at its smoothed conversion. Held back while the product's listing health is poor.
5. **Pause.** A keyword with 25+ clicks and no order is paused.
6. **Placement.** A placement with 10+ clicks whose ACoS is 25%+ better than its campaign's, and itself no more than 1.2 × the target, gets +20 points of bid adjustment (up to 100%); one 25%+ worse than its campaign gets −20 (down to 0), whatever the target.
7. **Budget.** A campaign out of budget on 3 of the last 7 days at or under the target gets +20% budget; over 1.5 × the target for 14 days, −25%.
8. **Revive.** An exact keyword with 3+ lifetime orders whose running campaign had no impressions in the last 14 days (daily Campaign report), or which had none in a short bulk export, gets +10% bid.
9. **N-gram negative.** A word or word pair with 20+ clicks (or the product's price spent) and no order, in 3+ distinct search terms and in none with an order, becomes a negative phrase in every ad group where it has served for that product. See [N-grams](#n-grams).
10. **N-gram winner.** A word or word pair with 5+ orders at or under the target across 3+ terms puts its top 5 terms forward for harvest (as Rule 1 would), even when each term alone is under the harvest threshold.
11. **Stock guard.** Under 10 days of FBA cover (FBA sellable ÷ the faster of the last 14 and 30 days' FBA sales), the product's campaigns get budget −50% and bids −30%; under 3 days they're paused; back over 21 days, the values from before the guard are restored. See [Stock guard](#stock-guard).
12. **Strong organic visibility — ease off.** For an exact keyword you advertise: when Brand Analytics (Search Query Performance) shows your impression share **and** purchase share on that search both at or over the thresholds (10% and 10% by default, editable) for 2 weeks running, its bid goes down 20% (25% in TACoS mode). The listing already wins that search, so the ad pays for visibility you'd get anyway. The bid stays within the product's floor, ceiling and move limit (Apply's limits).
13. **Visibility slipping.** On a pinned search term (product page → Keywords → Visibility) or one of the product's top 10 by searches: when your impression share falls 30% or more below its average over the 4 weeks before, the keywords you bid on for that search go up 10%, within the bid ceiling and move limit. Held (with a note) while the campaign ran out of budget on enough of the last 14 days: a higher bid would only spend the budget sooner.

Both visibility rules are weekly. They skip a product with no Brand Analytics data (the rule says "no Brand Analytics data"), never act on a week with fewer than 50 impressions for the search, and show the shares by week on each proposal. Two guards stop them acting on noise: a search whose average impression share over 4 weeks is under the **Minimum average impression share** (1% by default, editable) is left alone ("share too small to act on"), and Visibility slipping needs 4 full weeks of stored data before it can fire ("needs 4 weeks of history"). An open proposal a guard now holds back is dismissed with the reason, for example "noise – share under 1% (rule guard added)". They replaced **Ranked — ease off** and **Slipping** in Step 7.8b, when the rank checker was removed; old proposals from those rules keep their name in the history. See [Search visibility](/help/howto/search-visibility).

When two rules want to change the same keyword's bid, one wins: pause, then bid down, ranked, slipping, bid up, revive. A campaign under the stock guard gets only the guard's changes (and negatives and harvests) until stock recovers. During a product's [launch](/help/howto/ads-launching-a-product) weeks 1–2, only harvests and negatives are proposed.

**What the bulk export can't tell.** It has totals for one range: nothing day by day. **Bid up**, **Budget** and **Revive** read the **daily Campaign report** as well. A rule whose window is shorter than the bulk export's range says so: export about as many days as the window for it.

### The daily reports (for Bid up, Budget and Revive)

In Amazon Ads: **Measurement & reporting → Sponsored ads reports → Create report**, Sponsored Products, report type **Campaign**, time unit **Daily**, the last 30 days (at least 14), download the CSV and drop it on **Advertising → Campaigns and launch → Imports** with the bulk export. Each row is one campaign on one day. The **Placement** report with time unit **Daily** is read and kept too.

From the daily rows the rules work out:

- **Days out of budget**: days in the rule's window (Budget 7, Bid up 14 by default) when the spend reached 95% of the campaign's daily budget.
- **7- and 14-day windows**: spend, sales and ACoS over the last week and the last two weeks.
- **The impressions trend**: impressions over the last 7 days against the 7 before.

Then **Bid up** fires for a keyword under 0.7 × the target when its campaign was out of budget on 3+ of the last 7 days, or its impressions fell 10%+ week on week (impression share itself needs the Amazon Ads API, so these stand in). **Budget** raises a campaign out of budget on 3+ days at or under target, and cuts one over 1.5 × target for 14 days. **Revive** raises an exact keyword with 3+ lifetime orders when its running campaign had no impressions in the last 14 days (a keyword gone quiet inside a busy campaign needs keyword-level daily data, which needs the API). Daily data whose last day is more than 10 days old isn't acted on: the rule says so. With daily data in, **What the rules couldn't check** lists only what needs the Amazon Ads API (impression share, hourly data, keyword-level days).

On **Advertising → Automation**, each rule has its thresholds, an on/off switch and a mode. **Propose** (the default) waits for your approval. **Auto** also proposes, and its proposals are applied by the scheduled run for products with Auto-apply on (see **Automatic applying** below). With Auto-apply off they wait for review like Propose's. **Dry run** shows how many proposals each rule would make now, per product, with the settings on screen, before you save.

## N-grams

**Advertising → Keywords → N-grams** splits every search term into single words and adjacent word pairs, leaving out words like "for", "with" and "the" but keeping numbers ("7 day", "3 times"). It sums the terms' impressions, clicks, spend, orders and sales per product and gram, with the ACoS, the number of distinct terms it appears in (and how many of them have an order) and the **waste**: spend in terms with no order. Sort by spend or waste. A gram Rule 9 or 10 acts on is marked. Proposals shows the grams wasting most in a card at the top.

## Stock guard

The app reads FBA stock from Amazon (SP-API, getInventorySummaries) with the nightly orders sync, and on demand with **Fetch stock** on its product page. The guard reads **FBA cover**: FBA sellable units only (Amazon's fulfillable count, so units reserved for customer orders, FC transfers and FC processing are left out, as are inbound units and your own stock) ÷ Amazon's FBA units a day, the faster of the last 14 and 30 days. An ad can only sell what's at FBA, so 900 units at home don't keep the ads on when FBA is nearly empty, and a recent rise in sales brings the guard in sooner. All products and the product page show it next to **total cover** (everything you hold ÷ the last 30 days' sales), e.g. "721 d total · 47 d at FBA". When the orders sync is more than two days old the chip's tooltip says so. The product page's header chip is amber under 10 days at FBA and red under 3; otherwise it follows total cover.

When a guard batch is exported, the budgets, bids and states it changes are saved. After you mark it uploaded and stock is back over 21 days, the guard proposes putting exactly those values back.

## Proposals

Each proposal shows the entity (keyword, target, search term, placement or campaign) and its campaign, the current and proposed value, the reason with the real numbers ("23 clicks, 0 orders, £12.76 spent = 142% of the £8.99 price"), the expected effect where it can be estimated, and a confidence:

| Confidence | When |
|---|---|
| **High** | 30+ clicks, or 3+ orders |
| **Medium** | 10–29 clicks |
| **Low** | Under 10 clicks |

They're grouped by product, then rule, and filtered by rule, confidence or campaign. The rules run again after every import and whenever you open Proposals, so the numbers are current. A rule raises at most one open proposal per entity.

- **Approve**: queued for the next bulk sheet. **Approve all high-confidence** approves every high-confidence proposal shown.
- **Skip**: not raised again for 30 days.
- **Snooze 14d**: not raised again for 14 days.

## Applying through the Amazon Ads API

With Amazon Ads connected (Settings → Amazon → Connections, the UK profile), a proposal can go straight to Amazon:

- **Apply now** on a proposal sends it at once. Pressing it approves the proposal.
- Tick proposals and press **Apply selected** to send a batch.
- **Export bulk sheet** still works as the fallback.

Applying is **off** until you turn it on: **Advertising → Automation → Ad settings → Apply → Allow applying to Amazon Ads**. While it's off, Apply and Undo send nothing.

Before anything is sent, the server checks every change against these limits, whatever the rule proposed:

| Limit | Default | What happens |
|---|---|---|
| **Bid floor and ceiling** (per product, else the defaults) | £0.20 and £0.80 | A bid outside them is set at the floor or ceiling. |
| **Largest bid move** | 25% of the live bid | A bid moves at most this far in one run (£0.40 can go to £0.30–£0.50). A bigger move is applied at the limit, and the result says "limited". A bid the limits can't move towards the proposal is **blocked**. |
| **Changes per product per run** | 25 | Proposals past the limit are **waiting**: apply them again next run. |
| **Daily budget cap** (per product) | not set | With no cap, budget changes for the product are **blocked**. With a cap, a rise that takes the product's enabled campaigns' total over it is **blocked**. A cut always goes. |

Just before applying, the app reads each value from Amazon again. If it differs from the value the proposal was built on (the import), the change is **stale** and isn't sent. A proposal goes whole or not at all: one stale or blocked change holds all of it.

Each result shows per change: **applied**, **stale**, **blocked by limit**, **waiting**, or **error** with Amazon's own message. A harvest's negative is sent only after its keyword went through. A change Amazon refused stays approved: apply it again once the cause is fixed. Changes that already went through aren't sent twice. A fully applied proposal isn't raised again for 30 days.

After each run the app emails you a summary (Settings → Notifications → Auto-run summary).

**Proposals → Change log** lists every change sent, with its old and new value and Amazon's answer. **Undo** sends the old value back through the same call, and deletes anything that was created. An undo works only while applying is on, and only if Amazon still has the value that was applied; otherwise it's stale and nothing is sent. The bid limits don't apply to an undo, because it puts back what was there. Each undo is its own row in the log.

Not yet sent through the API, so use the bulk sheet for these: ad-group default bids, new campaigns from the launcher, archiving negatives, and Amazon Business placements.

## Automatic applying

Off by default, at every level. A scheduled run needs all of these:

1. **The kill switch** on: **Advertising → Automation → Ad settings → Apply → Allow applying to Amazon Ads**. Off blocks everything, manual and automatic.
2. **Auto-apply** on, the switch just below it. Off stops only the scheduled runs: **Apply now** still works.
3. **Auto-apply for this product** on, in the product's **Price, costs and target** panel (All products), with its **days** (Saturday unless you pick others).
4. The rule set to **Auto** on Advertising → Automation. Rules in Propose keep making proposals for you to review.

On a product's day, after the daily Ads pull (06:30 UK), the rules run again at about 06:45, and at 07:00 UK (British Summer Time in summer) the run applies the open and approved proposals from Auto rules for that product. It goes through exactly the same path as **Apply now**: the same limits (bid floor and ceiling, 25% move, 25 changes per product, budget cap, the stale check), the same change log (source **auto**), the same Undo and the same refresh of the app's records. With no budget cap set, budget changes are skipped.

Two more guards apply to automatic runs:

- **Changed elsewhere.** If Amazon's value differs from what WS last recorded (another tool such as AdPilotPro or Adspirer, or a hand edit), it's skipped, never overwritten.
- **Cooling off.** A keyword, target or campaign WS changed in the last 7 days (applied or undone) is left alone, so the same thing isn't moved every run.

**Proposals → Auto runs** lists each run: when, each product, what was applied and what was skipped (stale, changed elsewhere, cooling off, limit, budget cap) or failed, with a link to that run's change-log rows. The summary is emailed too, once email is set up on the server (RESEND_API_KEY and ALERT_EMAIL_TO); until then the page says it isn't.

If a run hits **3 or more API errors**, or Amazon rejects the token, the run stops and **Auto-apply switches itself off**. The reason shows in Ad settings and on Auto runs. Fix the cause, then switch it on again.

## Exporting and uploading the bulk sheet

1. On **Proposals**, click **Export bulk sheet**. The approved proposals become a batch (named by date, e.g. "2026-10-02 #1"), and its .xlsx downloads. The sheet has one tab, **Sponsored Products Campaigns** (Amazon rejects the whole file if any other tab doesn't start Product, Entity, Operation, so don't add one), with Amazon's own columns in the bulk export's order: **Update** rows for bids, states, budgets and placement percentages, and **Create** rows for new keywords, negatives and campaigns.
2. In Amazon Ads, go to **Campaign manager → Bulk operations**, choose **Upload**, and pick the file. Amazon checks it and lists any row it rejects.
3. Back on **Proposals → Exports**, click **Mark uploaded**. Its changes won't be proposed again for 30 days, which gives the next export time to show their effect.

**Exports** (a tab of Proposals, next to **To review**; the old `/ads/proposals/exports` address opens it) lists every batch (click its name for the change list), the file to download again, and when it was uploaded. Import a fresh bulk export after the changes have run for a while, and the rules work from the new figures.

## Reverting a batch, and snapshots

Before any batch is written, the current value of everything it changes (bid, state, budget, placement percentage) is saved with it. **Revert this batch** writes the inverse sheet as a new batch, linked to the original: Update rows putting the saved values back. A bulk file can't delete, so keywords and campaigns the batch created are paused and negatives it created are archived (a negative can't be paused). Those are found by their text in the latest import; until a bulk export made after the upload has been imported, they can't be found, and the revert batch's notes list them.

**Discard (never uploaded)** is for a batch whose file you didn't upload to Amazon (check Campaign manager first). It needs no Amazon data: the batch is deleted here, and what writing it did here is undone. A proposals batch's proposals go back to open, refreshed with the latest numbers, or dropped when their rule no longer fires. A launch's plan and the product's phase go back to what they were before it; for a launch made before 18 Oct 2026 nothing was recorded, so the plan is deleted and the product goes to its steady phase. A batch marked uploaded can't be discarded (Undo the mark first if it really wasn't), nor one with a revert sheet (discard that first). Use **Revert this batch** for anything you did upload.

**Snapshot now** (on Exports) saves every keyword's bid and state, every budget, ad-group bid, target and placement percentage as last imported, with a label. **Restore snapshot** compares it with the latest import and writes the sheet back to it: values that differ are put back, and keywords, targets and campaigns added since are paused. The last 20 snapshots are kept. Both compare against the data last imported, so import a fresh bulk export first if you've uploaded changes since.
