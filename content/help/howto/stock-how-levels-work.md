---
title: "Stock: how levels work"
summary: How the Stock workspace counts what you hold (a ledger of movements per bucket, FBA from SP-API, Amazon sales from the orders sync), days of cover, low and out, and the reorder suggestions.
synonyms: [stock, inventory, stock levels, buckets, self-ship, fba, tiktok fbt, movements, ledger, days of cover, reorder point, low stock, receive, adjust, transfer, return]
workspace: stock
order: 1
---
**Stock** (the fourth workspace: the Stock group in the sidebar) tracks what you hold of your own items, in three **buckets**:

| Bucket | Where it comes from |
|---|---|
| **Self-ship** (at home) | The movements you record |
| **TikTok FBT** | The movements you record |
| **Amazon FBA** | SP-API's fulfillable units, synced nightly with the orders (and on demand with **Fetch stock** on the Ads dashboard). Never entered by hand: Levels shows "from SP-API, synced …" |

## The ledger

Self-ship and TikTok levels are the **sum of their movements**. Every change is a dated movement with a sign:

- **Received**: goods in, at a unit cost. Marking a purchase **Received** in the [Purchases](/help/pages/tracker) asks where the goods arrived (Home, **Amazon FBA** or TikTok FBT) and adds the receipt. The choice starts at the supplier's **Goods arrive at** (on its page): Amazon FBA for a wholesaler (sent direct or through a prep centre), Home for anyone else. A receipt into Amazon FBA is **FBA inbound**: it doesn't add to the FBA level, which stays SP-API's count, and the restock plan counts it as on its way until Amazon's inbound or sellable figure shows it.
- **Sale**: out, when you record a sale outside Amazon.
- **Return**: units of a sale back into a bucket.
- **Adjustment**: a signed correction with a reason (stock count, damage, loss, sample).
- **Transfer out / in**: between your own buckets (e.g. self-ship to TikTok FBT).

**Possible duplicate**: a receipt typed by hand that matches a Tracker receipt on item, supplier and quantity within 14 days is flagged on **Movements** and on Today. **Remove the manual copy** records an adjustment of the same quantity with the reason "Duplicate receipt"; press **Undo** (or delete that adjustment) to put it back. **Already corrected** is for when you've already fixed it with an adjustment of your own: pick that adjustment (WS suggests one for the same quantity from the last 60 days) and WS links the two, so the flag clears on Movements and Today without moving any stock. Undo unlinks them. WS never removes one on its own.

A bucket can't go below 0: a sale, transfer or negative adjustment larger than what's there is refused. **Movements** lists them all with filters and **Export CSV**.

**Amazon's sales** come from the orders sync, never typed: Stock records sales on other channels (eBay, TikTok Shop, Shopify, Etsy, your website, in person, wholesale). Recording one checks the bucket holds it, takes the units out, and keeps the **cost at that moment**: unit cost + packaging + the listing's fee % of the price, so later cost changes don't rewrite past profit.

## Days of cover, low and out

**Demand** is units a day over the last 30 days: Amazon's orders (by the item's ASIN) for FBA, and the sales recorded here for the other buckets. **Days of cover** = units ÷ units a day, per bucket and in all ("—" when nothing sells). The status shows **Out** at 0 in all buckets, **Low** at or under the item's reorder level (else Settings → Stock's low-stock default, 10), and **In stock** above.

## Reorder

For each item:

- **Reorder point** = (lead time + buffer) × units a day. The lead time is the item's, else its supplier's delivery days, else 14; the buffer is Settings → Stock's (7 days).
- **Suggested quantity** = 30 days of demand (Settings → Stock's days-of-cover target).
- **Due** at or under the reorder point; **soon** within a week of it; **ok** otherwise; **no demand** when nothing sold.

**Create purchase** opens Purchases's purchase form with the item, its supplier and the suggested quantity filled in. When it arrives, mark it **Received** and choose the bucket.

## With Ads and Private label

An item with an ASIN is the same product as its **Ads product** and a **private-label candidate**'s listing: setting a candidate's listing ASIN makes the stock item if there isn't one. **Days of cover per product** come as two figures. **Total** (All products, the product page, Stock, Reorder and the Clear stock goal) counts FBA sellable, reserved and inbound plus every bucket here, over the last 30 days' sales (Amazon's orders and Stock's other sales). **At FBA** (the Ads stock guard) counts FBA sellable only, over Amazon's FBA sales a day, the faster of the last 14 and 30 days.
