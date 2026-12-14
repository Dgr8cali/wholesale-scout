---
title: "Email notifications"
summary: Which emails the app sends, how to switch each off, the daily digest, Send test email, and what happens when a send fails.
synonyms: [email, notifications, alerts, digest, smtp, mailbox, test email, failed send, notify]
workspace: general
order: 6
---
The app emails you through **Resend**, from `alerts@notify.dgr8cali.co.uk`. Every email's subject starts with **[WS]** and the email links to the page it's about. Emails never carry tokens, keys or buyer details.

## What's emailed

Each kind has its own switch in **Settings → Notifications**. All are on until you switch them off.

| Kind | When |
|---|---|
| **Auto-run summary** | After each scheduled Ads auto-apply run: what changed, what was skipped, and why it stopped if it did. |
| **Apply results** | After **Apply now** or an undo sends changes to Amazon Ads. |
| **Review alerts** | A star rating down 0.1 or more, or a new 1- or 2-star rating. |
| **System problems** | Amazon rejecting the Ads or Seller Central token, an Ads report or the daily pull failing, the profit pull failing, auto-apply or dayparting switching itself off. Each problem is emailed at most once a day while it lasts. A bid dayparting can't put back is emailed at once, even with the digest on, and again every hour until it's fixed. |
| **Watchlist alerts** | Shortlist → Watching: a watched product now passes, or a supplier was found. |
| **Hijacker / Buy Box** | Another seller on an own-brand listing (and when they've gone), the Buy Box lost for 2 checks in a row on own brand (and won back), a low or falling Buy Box share on wholesale, a competitor undercutting a wholesale price, no Buy Box at all. At most one email per product and alert type every 6 hours; see [Listing watch](/help/howto/listing-watch). |
| **Dayparting** | One line a day (17:50 UK, so it lands in the 18:00 digest): the bids dayparting cut, raised and put back in the last 24 hours, and the estimated saving; see [Dayparting](/help/howto/dayparting). |
| **Restock** | On by default. Once a day from 08:00 UK: the SKUs the [restock plan](/help/howto/stock-restock-plan) turned to **Send now**, **Reorder now** or **Out of stock (selling)** since the day before, with the quantity and date. Nothing when none did; the first day only records where each stands. |
| **Visibility** | Off by default. Once a week, when Brand Analytics' Search Query Performance week is in (from Monday): each own-brand product's visibility score and its change, and its alerts (a pinned term's impression share down 30% or more, or a term with 1% purchase share or more down to 0); see [Search visibility](/help/howto/search-visibility). |
| **Listing alerts** | From the daily Listing guard: a listing error, a suppressed or inactive listing, a status change, the title, brand, main image, bullets or category changed, or no price. At most one email per product and alert type every 6 hours; see [Listing guard](/help/howto/listing-guard). |
| **Backups** | A nightly backup or the monthly restore test failing, or the newest backup more than 36 hours old. Always sent straight away, at most once a day per problem; see [Backups](/help/howto/backups). |

## Daily digest

Every alert email has the product's short name and ASIN in the subject, and starts with the full title, the ASIN, **View on Amazon** and **See all offers**. Where a seller is involved it shows their name (from Keepa; "Seller name unknown" when Keepa has none), seller ID, storefront link, FBA or FBM, and price. It ends with the link to the product in the app.

Switch on **Daily digest** to get one email at 18:00 UK time with everything from the day, instead of one email each. Switching it off sends anything waiting straight away. With the digest on, each kind has a **Send straight away, not in the digest** switch; it's on for Hijacker / Buy Box and Listing alerts until you change it.

## Send test email

**Send test email** sends one email to the `ALERT_EMAIL_TO` address now, whatever the switches. If it doesn't arrive, the reason shows in a message and in the list below.

## When a send fails

A failed send is tried again up to 3 times: after 10 minutes, 30 minutes and 2 hours. After that it's listed under **Failed sends** as **Not sent**, with the mail server's reason. A test email isn't retried.

## Setting it up

The active mailer is Resend: `RESEND_API_KEY`, `ALERT_EMAIL_TO` and `ALERT_EMAIL_FROM` (`alerts@notify.dgr8cali.co.uk`, a domain verified in Resend) on the server. Your own mailbox over SMTP was tried first, but the Netcup server can't reach any mail server: Netcup blocks outgoing mail ports (465 and 587 time out), and Resend sends over HTTPS instead.

SMTP is still supported if that changes: set `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS` (`SMTP_PORT` optional) and the app uses SMTP in preference to Resend. See [Add an environment variable](/help/howto/add-an-env-var).
