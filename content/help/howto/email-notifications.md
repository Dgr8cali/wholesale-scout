---
title: "Email notifications"
summary: Which emails the app sends, how to switch each off, the daily digest, Send test email, and what happens when a send fails.
synonyms: [email, notifications, alerts, digest, smtp, mailbox, test email, failed send, notify]
workspace: general
order: 6
---
The app emails you through your own mailbox (SMTP on `mail.dgr8cali.co.uk`). Every email's subject starts with **[WS]** and the email links to the page it's about. Emails never carry tokens, keys or buyer details.

## What's emailed

Each kind has its own switch in **Settings → Notifications**. All are on until you switch them off.

| Kind | When |
|---|---|
| **Auto-run summary** | After each scheduled Ads auto-apply run: what changed, what was skipped, and why it stopped if it did. |
| **Apply results** | After **Apply now** or an undo sends changes to Amazon Ads. |
| **Review alerts** | A star rating down 0.1 or more, or a new 1- or 2-star rating. |
| **System problems** | Amazon rejecting the Ads or Seller Central token, an Ads report or the daily pull failing, the profit pull failing, auto-apply switching itself off. Each problem is emailed at most once a day while it lasts. |
| **Watchlist alerts** | Shortlist → Watching: a watched product now passes, or a supplier was found. |
| **Hijacker and Buy Box**, **Listing alerts** | Coming later; the switches are there but do nothing yet. |

## Daily digest

Switch on **Daily digest** to get one email at 18:00 UK time with everything from the day, instead of one email each. Switching it off sends anything waiting straight away.

## Send test email

**Send test email** sends one email to the `ALERT_EMAIL_TO` address now, whatever the switches. If it doesn't arrive, the reason shows in a message and in the list below.

## When a send fails

A failed send is tried again up to 3 times: after 10 minutes, 30 minutes and 2 hours. After that it's listed under **Failed sends** as **Not sent**, with the mail server's reason. A test email isn't retried.

## Setting it up

On the server, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` and `ALERT_EMAIL_TO` must be set (`SMTP_PORT` and `ALERT_EMAIL_FROM` are optional). Port 465 is used with TLS and a checked certificate; if 465 can't be reached the app tries 587 with STARTTLS. See [Add an environment variable](/help/howto/add-an-env-var). Resend (`RESEND_API_KEY`) still works instead, when SMTP isn't set.
