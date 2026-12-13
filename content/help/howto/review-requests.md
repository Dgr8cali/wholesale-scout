---
title: "Automatic review requests"
summary: How the app sends Amazon's own Request a Review for every eligible order, once a day, and what the counts on Settings → Review requests mean.
synonyms: [request a review, review request, solicitations, product review, seller feedback, reviews, feedback]
workspace: general
order: 5
---
**Settings → Review requests** sends Amazon's **Request a Review** for your orders automatically. It's the same request as the button in Seller Central: Amazon's own email, with no text of ours and no incentive.

## Turning it on

Switch on **Send review requests automatically**. It's off until you do. While it's off, nothing is sent and Amazon isn't asked anything. **Run now** runs the job once straight away; it only works while the switch is on.

## What it does each day

From 10:00 UK time (summer time included), the app:

1. Asks Amazon for your shipped orders from the last 35 days.
2. For each order not already sent or expired, asks Amazon whether Request a Review is available for it.
3. Sends it if Amazon offers it. The window runs from 5 days after the order's earliest delivery date to 30 days after its latest delivery date. Before the window opens WS doesn't ask Amazon at all (the order stays **Waiting for their window**); inside it, WS asks Amazon's getSolicitationActionsForOrder first, every time, and sends only when Amazon lists Request a Review.

Every order Amazon offers it for gets it. Nothing is filtered: the product, a rating, a return, a refund or a message makes no difference. Only orders Amazon itself says aren't eligible are skipped. An order is never sent twice.

The app waits at least a second between requests to Amazon. A long run carries on in the background, a batch a minute.

## The counts

| Count | Meaning |
|---|---|
| **Sent, last 7 days** and **Sent this month** | Requests Amazon accepted. |
| **Waiting for their window** | Orders Amazon doesn't offer it for yet. They're checked again each day. |
| **Expired** | Amazon's window has closed (30 days after delivery) or Amazon said it's no longer available. Not checked again. |
| **Errors** | Amazon refused or failed, with its message. Tried again on the next run. |

**Last run** shows when the job last ran, whether it ran daily or from Run now, and what it did.

## Did the requests bring reviews?

The **Reviews gained since requests started** tile counts the ratings your products gained since the first request was sent. Each product's own figures are on **All products**, under **Reviews**:

- the star rating and the ratings count today, with 90-day sparklines;
- the last 8 weeks: requests sent that week, ratings gained and the star rating's change;
- alerts when the star rating drops by 0.1 or more, or when a new 1- or 2-star rating comes in. They also show in **Next steps** on Today, and are emailed (Settings → Notifications → Review alerts).

Amazon doesn't say which buyer left which rating or review, so the requests and the ratings are a correlation, not a match.

The figures come from Keepa once a day, after the 10:00 review-request run (from 10:30 UK time): one call for all your products, about 1–2 Keepa tokens each, with Keepa's history filled in back as far as it goes. Amazon's own SP-API doesn't give ratings. Keepa has the star rating and the ratings count but not how many of each star, so a new 1- or 2-star rating is worked out from the two. It's flagged only when the numbers leave no other way, so a low rating that barely moves the average can go unflagged.

## Needs reconnect

If Amazon rejects the app's SP-API token, the job stops and the tab shows **Needs reconnect**. To fix it:

1. Authorise the app again in Seller Central.
2. Put the new refresh token in `SPAPI_REFRESH_TOKEN` on the server (see [Add an environment variable](/help/howto/add-an-env-var)).
3. Press **Run now**.

No buyer names, emails or addresses are read or kept. The app stores only the order ID, its ASIN and dates.

## Orders API (Settings → Amazon → Review requests)

Amazon removes the Orders API version WS used to find shipped orders (v0) on 27 Mar 2027. **Orders API** chooses where the orders come from: **v0**, **Side by side** (the default: v0 decides, the new v2026-01-01 is asked too and the two lists compared), or **v2026-01-01**. Under it, the last runs' comparisons: orders only one version found, and any purchase or delivery date that differs. When a week of runs shows no differences, switch to v2026-01-01.
