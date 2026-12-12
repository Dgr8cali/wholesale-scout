---
title: "Dayparting: hourly data"
summary: How hourly Sponsored Products data gets into the app (Amazon's scheduled hourly report, by email or upload), what it holds and how to set it up.
synonyms: [dayparting, hourly, hour of day, time of day, schedule, bid schedule, hourly report, marketing stream, ad schedule]
workspace: ads
order: 13
---
Dayparting means bidding less in the hours that waste money and, optionally, more in the hours that sell. It starts from **hourly data per campaign**: impressions, clicks, spend, orders and sales for each hour, in UK time.

## Where the data comes from

The Ads API's own reports don't give hours. The app reads the **scheduled hourly campaign report** you can set up in the Amazon Ads console. Amazon emails a link to it every day, and the app imports it by itself. You can also upload the same CSV by hand.

Each daily report covers the **last 7 days**, so late clicks and orders that Amazon adds after the day are picked up: a newer report replaces those hours.

## See it

**Ads → Dayparting** (under More) shows the days of hourly data on hand, the campaigns covered (and how many are linked to a product), any missing days, whether the report email is set up, and the latest imports. **Upload an hourly campaign report** takes a CSV: use it for a backfill or a day the email didn't come.

## Set up the report in Amazon Ads (once)

1. Amazon Ads → **Measurement & reporting → Reporting → Create report**.
2. Template **Campaign**, ad product **Sponsored Products**.
3. Columns: **Date, Hour, Campaign ID, Campaign name, Impressions, Clicks, Total cost, Purchases, Sales**.
4. Date range **Last 7 days**, schedule **Daily**.
5. Recipients: the app's report address (below). A report can go to more than one address, so an existing schedule (for another tool) can simply have this address added.

For a backfill, run the same report once with a longer date range, download the CSV and upload it on **Ads → Dayparting**.

## The report address (on the server, once)

The app receives email through **Resend**:

1. Resend → Emails → **Receiving**: use the Resend-provided address (`anything@<id>.resend.app`), or turn on receiving for a subdomain (add the MX record Resend shows).
2. Resend → **Webhooks → Add webhook**: URL `https://ws.dgr8cali.co.uk/api/inbound/resend`, event **email.received**. Copy its signing secret (`whsec_…`).
3. On the server, in `~/wholesale-scout/.env`: `RESEND_INBOUND_SECRET=whsec_…`. `RESEND_API_KEY` must be allowed to read received emails (a full-access key). Then `make deploy`.

Only signed webhook calls are accepted, and only a link to Amazon's own report storage is downloaded; any other email is listed as Skipped. Amazon's link lasts 48 hours.
