---
title: "Listing watch: hijackers and the Buy Box"
summary: How the app checks every active listing's sellers and Buy Box each hour, what raises an alert, and what to do about a possible hijacker.
synonyms: [hijacker, hijack, buy box, buybox, suppressed buy box, undercut, competitor price, other sellers, brand registry, report a violation, listing watch]
workspace: ads
order: 12
---
Every hour the app reads the New offers on each of your **active** listings from Amazon: anything with FBA stock, or ads in the last 30 days. It's read-only (SP-API's item offers), 20 listings a request. For each it keeps who's selling, FBA or FBM, the landed price (item + shipping), who has the Buy Box, and which offer is yours. Amazon lists at most 20 offers per listing.

## Where to see it

**Listing watch** on each product in **Ads → Dashboard**: the sellers on the listing now, who has the Buy Box, your price against the lowest other, the last check, your Buy Box share over 7 days (of the checks where you had an offer), every alert, and a history of sellers arriving and leaving. **Check now** reads the offers once straight away. A wholesale product with no ads is shown when you open it from an alert (`/ads/dashboard?asin=…`). Open alerts also appear in **Today → Next steps**.

## Own brand or wholesale

Set in **Price, costs and target** (or under Listing watch for a product without ads). Automatic is **own brand** when the product has a launch plan or Brand Analytics data (which Amazon gives only for your Brand Registry brands), otherwise **wholesale**.

## The alerts

| Alert | When | Follow-up |
|---|---|---|
| **Possible hijacker** | Own brand: any seller other than you on the listing. With their seller ID, price, FBA/FBM, when first seen, and their storefront (`amazon.co.uk/sp?seller=…`). Once per seller while they stay. | **Seller gone**, once they've been missing for 2 checks in a row. |
| **Buy Box lost** | Any product: you have an offer but someone else has had the Buy Box for 2 checks in a row. With who has it and their price. | **Buy Box back** when you win it again. |
| **Undercut by a competitor** | Wholesale: the cheapest other offer is more than X% below yours (5% unless set per product). | Closes by itself when it's no longer that far below. |
| **No Buy Box** | The listing has offers but nobody has the Buy Box (suppressed). | Closes by itself when there's a Buy Box again. |

Emails go out as **Hijacker / Buy Box** in Settings → Notifications: straight away by default, even with the daily digest on, and at most one email per product and alert type every 6 hours. Everything is listed in the app.

## A possible hijacker: what to do

1. **Test-buy** one unit from that seller to see what they actually ship.
2. **Report it** in Brand Registry: [Report a violation](https://brandregistry.amazon.co.uk).
3. **Keep the evidence**: screenshots of the offer and storefront, the order, photos of what arrives.

The app never contacts sellers.

## Limits

- Amazon's offers list holds at most 20 offers; a seller outside the cheapest 20 isn't seen.
- A seller who leaves and later comes back is alerted again.
- Checks need `SPAPI_SELLER_ID` on the server (to tell your offer from others).
