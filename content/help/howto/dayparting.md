---
title: "Dayparting"
summary: Hourly Sponsored Products data, the heatmap, the Dayparting rule (Propose first), how WS moves bids and always puts them back, the switches, and setting up Amazon's hourly report.
synonyms: [dayparting, heatmap, bid cut, revert dayparting, base bid, hourly, hour of day, time of day, schedule, bid schedule, hourly report, marketing stream, ad schedule]
workspace: ads
order: 13
---
Dayparting means bidding less in the hours that waste money and, optionally, more in the hours that sell. It starts from **hourly data per campaign**: impressions, clicks, spend, orders and sales for each hour, in UK time.

## The heatmap

**Advertising → Automation → Dayparting → Heatmap**: pick a product (all its campaigns) or one campaign and 14, 30 or 60 days. Each cell is an hour of a day of the week; show spend, orders, ACoS or conversion. Faded cells have under 5 clicks: too little to judge. A warning shows when there are under 14 days of data. On one campaign, the hours its schedule would cut are outlined red, and raised hours green.

## The Dayparting rule

For each campaign, from the last 30 days (14, 30 or 60 in Settings) of its hourly data:

- **Cut**: an hour with at least 10 clicks, at most 1 order and an ACoS at least 1.5 × the product's target ACoS gets its bids cut by **30%** (up to 50%).
- **Raise** (off by default): an hour with 2+ orders, an ACoS under 70% of the target and a conversion rate at or above the campaign's gets **+X%** (up to 20%).
- Not proposed with under 14 days of data or under 50 clicks, nor when nearly every hour is poor (more than 16): that campaign needs fixing as a whole, not by hour.

Each campaign shows its windows (e.g. 01:00–04:00 −30%), what the cuts would have saved over the last 30 days, and the sales those hours brought.

## Propose and Apply

**Propose** (the default) changes nothing: it only shows the schedule and the saving. **Apply** lets WS's own hourly job move bids. Nothing moves unless all of these are on: Apply mode, the Apply kill switch (Ads → Settings) and the product's **Dayparting** switch (off for every product until you turn it on). No Amazon schedule rules are used.

At the start of a window the job cuts (or raises) each enabled keyword and target bid in the campaign **from its base bid**, within the product's bid floor and ceiling, and records the base first. At the window's end it puts the **exact base bid** back.

## The safety rules

- **Always put back.** Every minute, before anything else, WS puts back every bid whose window has ended, including windows missed while WS was down. Turning off Apply, the kill switch or a product's switch puts its bids back straight away.
- **Can't put it back?** You get an email at once (even with the digest on), and again every hour while it lasts. WS keeps trying every minute.
- **Never compounds.** A bid dayparting has already moved is never moved again; the next window works from the stored base.
- **Your change wins.** If you change a bid in Amazon during a window, WS keeps your value as the new base instead of putting the old one back, and leaves that campaign alone for 7 days.
- **Other tools.** WS reads the bids of every campaign with a schedule once a day. A campaign whose bids changed outside WS (AdPilotPro, another tool, or by hand) is left alone for 7 days, with a warning on the page; a new campaign is watched for 7 days before it's touched.
- **The other rules use the base bid.** Proposals, the stale check and the 7-day cool-off ignore dayparting's temporary bids; a proposal on a bid that's moved right now waits until it's put back.
- Every move and restore is in the change log (source *dayparting*). A cut can be undone there; a restore can't.
- **Revert all dayparting now** puts every moved bid back at once and sets dayparting to Propose.
- 3 API errors in one run switch dayparting back to Propose and email you.

## Where the data comes from

The Ads API's own reports don't give hours. The app reads the **scheduled hourly campaign report** you can set up in the Amazon Ads console. Amazon emails a link to it every day, and the app imports it by itself. You can also upload the same CSV by hand.

Each daily report covers the **last 7 days**, so late clicks and orders that Amazon adds after the day are picked up: a newer report replaces those hours.

## See it

**Advertising → Automation → Dayparting** (under More) shows the days of hourly data on hand, the campaigns covered (and how many are linked to a product), any missing days, whether the report email is set up, and the latest imports. **Upload an hourly campaign report** takes a CSV: use it for a backfill or a day the email didn't come.

## Set up the report in Amazon Ads (once)

1. Amazon Ads → **Measurement & reporting → Reporting → Create report**.
2. Template **Campaign**, ad product **Sponsored Products**.
3. Columns: **Date, Hour, Campaign ID, Campaign name, Impressions, Clicks, Total cost, Purchases, Sales**.
4. Date range **Last 7 days**, schedule **Daily**.
5. Recipients: the app's report address (below). A report can go to more than one address, so an existing schedule (for another tool) can simply have this address added.

For a backfill, run the same report once with a longer date range, download the CSV and upload it on **Advertising → Automation → Dayparting**.

## The report address (on the server, once)

The app receives email through **Resend**:

1. Resend → Emails → **Receiving**: use the Resend-provided address (`anything@<id>.resend.app`), or turn on receiving for a subdomain (add the MX record Resend shows).
2. Resend → **Webhooks → Add webhook**: URL `https://ws.dgr8cali.co.uk/api/inbound/resend`, event **email.received**. Copy its signing secret (`whsec_…`).
3. On the server, in `~/wholesale-scout/.env`: `RESEND_INBOUND_SECRET=whsec_…`. `RESEND_API_KEY` must be allowed to read received emails (a full-access key). Then `make deploy`.

Only signed webhook calls are accepted, only email from no-reply@ads.amazon.com is read, and only a link to Amazon's own report storage (decorated-reports, eu-west-1) is downloaded; any other email is listed as Skipped. Amazon's email may have no plain-text part and puts its link behind its click tracker: the app reads the HTML, unwraps the tracker and takes the **Download report** link. Amazon's link lasts 48 hours.

**Reprocess** (on a Skipped or Failed row in Latest imports) reads the email again and retries. The row shows when the link stops working; after that, download the report from the Amazon Ads console and upload it instead.
