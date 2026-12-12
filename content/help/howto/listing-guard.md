---
title: "Listing guard: errors, suppression and changes to your listings"
summary: How the app reads each of your listings once a day, what raises an alert, and how it tells a change made by someone else.
synonyms: [listing guard, suppressed listing, listing issues, listing error, title changed, image changed, bullets changed, listing hijack, inactive listing, buyable, listing health]
workspace: ads
order: 13
---
Every day from 07:30 UK time the app reads each of your listings from Amazon: anything you have a SKU for, plus everything Listing watch watches. It's read-only: SP-API's **Listings Items** (your status, issues, price and last update) and **Catalog Items** (the title, brand, main image, bullet points and category buyers see). **Check now** on a product reads it straight away.

## Where to see it

**Listing guard** on each product in **Ads → Dashboard** (open any product from **Ads → Listings**): the main image, title, brand, category, your price, status, bullet points, Amazon's issues with their severity, and the history of changes with before and after.

## The alerts

| Alert | When | Closes |
|---|---|---|
| **Listing error** | Amazon lists an issue with severity ERROR. Warnings are shown but don't alert. | When the errors are gone; a different set of errors raises a new alert. |
| **Listing suppressed or inactive** | An enforcement action (listing, search or attribute suppressed, catalog item removed), or the listing isn't BUYABLE. | When it's buyable again. |
| **Status changed** | The listing's status changed since the last read (e.g. BUYABLE → not buyable). | When you dismiss it. |
| **Title / brand / main image / bullets / category changed** | Since the last read, with before and after. | When you dismiss it. |
| **No price** | Your listing has no price. | When it has one again. |

The first read of a product is the baseline: changes are reported from the second read on.

## Changed, not by you

Amazon doesn't say who made a change. When the title, brand, image, bullets or category changed but **your listing's last update date didn't**, you didn't submit anything, so the change came from somewhere else (another seller, a vendor or Amazon's catalog). On an own-brand product that's the main hijacking risk, so the alert leads with **Changed, not by you**. Check it in Seller Central and, if it's wrong, report it through Brand Registry.

## Emails

**Listing alerts** in Settings → Notifications: straight away by default, at most one email per product and alert type every 6 hours. The app never edits your listings.
