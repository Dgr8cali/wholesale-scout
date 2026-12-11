---
title: "Profit per order"
summary: How Ads → Profit works out profit per order, per product per week and for the account from Amazon's own financial events, and how to read it.
synonyms: [profit, net profit, margin, payouts, settlement, finances, fees, refunds, reimbursements, accountant, csv, vat, break-even acos, tacos]
workspace: ads
order: 9
---
**Ads → Profit** shows what each order, product and week actually made, from Amazon's own financial events (SP-API Finances, read-only: nothing is changed at Amazon).

## Where the numbers come from

- **Orders, fees, refunds, reimbursements and account costs**: Amazon's financial events, per order line: sale price, shipping and gift wrap, promotions, referral fee, FBA fulfilment fee and every other fee, refunds with the fees Amazon gives back and its refund admin fee, and reimbursements. Nothing about the buyer is read or kept.
- **Ad spend**: the Ads data the app already pulls, per product per day (a campaign counts for the product it's mapped to on the Dashboard).
- **Landed cost**: the product's **Landed cost a unit** (Dashboard → Price, costs and target), else the stock item's unit and packaging cost. With neither, the product shows **Landed cost missing** instead of a profit, and a notice at the top lists it.
- **Payouts**: Amazon's settlements, with the date the money reached your bank.

The first read covers the last 180 days and runs in the background a week at a time. After that, every morning from 06:50 (after the Ads pull) the last 14 days are read again, because fees and refunds post late. **Refresh now** does the same at once.

## How profit is worked out

- **Per order line**: sale − promotions − referral − FBA fee − other fees − landed cost × units = contribution before ads. Its **ad cost** is its share of the product's ad spend that day (by units); profit is what's left.
- A day with ad spend and no orders is listed under **Days with ad spend and no orders**, as a loss for the product.
- **Refunds** count against the product in the week they post. Finances doesn't say whether a returned unit went back to stock, so it's taken as unsellable: its landed cost isn't given back.
- **Per product per week**: units, sales, Amazon fees (with promotions), refunds (less reimbursements), ad spend, landed cost, profit, margin, profit per unit, **TACoS** (ad spend ÷ all sales) and **break-even ACoS** (profit before ads ÷ sales: above it, ads lose money).
- **Account per month**: net profit = the products' profit − account costs (subscription, storage, long-term storage, inbound and placement, removal and disposal, coupon and deal fees, adjustments, and ad spend in campaigns not mapped to a product). Ad charges Amazon takes from your balance are listed but not counted again, since the ad spend already is.
- **Reconciliation**: **Amazon proceeds** is everything the events add to or take from your balance in the month; **Payouts** is what reached your bank. Settlements run every two weeks, so a month seldom matches to the penny; a big, lasting difference means something isn't counted.
- Orders Amazon fulfilled for another channel (multi-channel fulfilment, e.g. TikTok) are under **Other channels**, and get no ad spend.

## VAT

The business isn't VAT registered from 21 Oct 2026. While not registered, sales count in full, and Amazon's fees and the ad spend count with their 20% VAT, since it can't be reclaimed. While registered, sales and fees count without VAT. Change it at the bottom of the page (**VAT registered** and **From**; before that date the opposite applies).

The fee amounts in Amazon's events are what it takes from your balance, so they're read as VAT included. If they turn out to be net (the monthly difference against payouts would show it), switch off **Amazon's fee amounts include VAT** and 20% is added. The Ads API reports spend without VAT, so 20% is added while not registered.

## For your accountant

**Orders CSV** and **Weekly CSV** download the order and weekly tables.
