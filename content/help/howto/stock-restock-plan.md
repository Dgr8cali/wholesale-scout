---
title: "Restock plan: when to send to FBA and when to reorder"
summary: Stock → Restock and purchases → Plan works out, per SKU, demand without the sold-out days, when to send stock from home to FBA, when to reorder from the supplier, how many, by when and the cash needed, with overstock and £ at risk. WS never creates a shipment or an order.
synonyms: [restock, replenish, send to fba, inbound, shipment, reorder, order by, send by, lead time, transit, check-in, safety stock, target cover, case pack, moq, overstock, storage fees, stock-out, sold out, at risk, mark sent]
workspace: stock
order: 2
---
**Stock → Restock and purchases → Plan** (the first tab) has a row for every active stock item, and for every Amazon SKU with stock or sales but no stock item yet. It reads WS's own data (Stock, Amazon's orders and inventory as synced, the inventory ledger, Profit's fees). It never calls Amazon and never creates a shipment or an order: you do that in Seller Central or with your supplier.

## Demand

**Units a day** weights three windows: the last 14 days ×0.5, 30 days ×0.3 and 90 days ×0.2, all channels (FBA, self-ship and the sales recorded in Stock). FBA's own rate (the faster of its 14 and 30 days) is shown under it.

Days when FBA had nothing to sell are **left out** of the rate, so a sell-out doesn't look like low demand. WS works out FBA's sellable balance on each day from today's count and Amazon's inventory ledger. A day FBA sold something always counts as in stock. The row says how many days were left out; hover the rate for each window.

## Lead times

Each product has a **supplier lead time**, **supplier → home** transit, **home → FBA** transit and **FBA check-in** days, plus a **case pack** and **MOQ**. **Lead times** on the row edits them, for the product or as its supplier's defaults. A blank field uses the supplier's value, then Settings → Stock (supplier lead time 14 days, supplier → home 0, home → FBA 3, check-in 7). **Safety stock** (14 days) and **target cover** (60 days) are in Settings → Stock too.

## The two recommendations

- **Send to FBA**: when FBA's cover (counting what's inbound and what you marked sent) is under home → FBA + check-in + safety days, and there's stock at home. It sends enough for the target cover at FBA, rounded up to whole cases, and no more than home holds. **Send by** is the last day that still arrives in time.
- **Reorder**: when total cover (every bucket, plus what's on order in Purchases) is under the full lead time (supplier + transit, and for FBA products home → FBA + check-in) + safety days. It orders enough to reach the target cover after the lead time, rounded up to the case pack and MOQ. **Order by** is the last day in time; **cash** is the landed unit cost × the quantity.

**Soon** means due within 7 days; **now** means due today or overdue.

## Status and order

**Out of stock (selling)**, **Send now**, **Reorder now**, **Send soon**, **Reorder soon**, **Overstock** (over 180 days of total cover), **OK** and **No sales**. The table is sorted by urgency, then **£ at risk**: the days likely without stock if nothing is done × units a day × profit a unit (from Profit's last 30 days).

**Overstock** shows the estimated FBA storage a month for the units at FBA. Amazon's storage fee in Profit is one sum for the account, so WS shares it per unit. In October to December the latest peak-season month is used when there is one. The row links to the product, where the **Clear stock** goal can be set.

## Actions (WS only)

- **Add to purchase** opens a purchase in Purchases, ready filled with the quantity and supplier. An Amazon SKU with no stock item gets one first.
- **Order planner**: for a wholesale supplier, pins the product into the [order planner](/help/pages/plan) with the quantity.
- **Mark sent to FBA** records a stock movement, home → FBA, counted as inbound until Amazon's inventory shows it.

## Today and email

Each SKU to act on now is a line on [Today](/help/pages/home). The **Restock** email (on by default, in Settings → Notifications) lists the SKUs that turned to a "now" status since the day before; see [Email notifications](/help/howto/email-notifications). Claude can read the plan with the MCP tool `get_restock_plan`.
