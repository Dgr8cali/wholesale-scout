---
title: Sourced products
summary: Every product the app has screened for wholesale, and each one's sourcing page: everything the app knows about it: Buy, Check or Skip with reasons and confidence, its history, every supplier's price, and the paperwork.
synonyms: [product, asin page, decision, buy check skip, buy wait skip, confidence, product history, find a product, search]
route: /sourced-products
order: 5
---
**Sourced products** (Find products → Wholesale → Sourced products) lists every product the app has screened, one per ASIN, newest screening first, on the same results table as a run (see [Runs](/help/pages/runs#the-results-table)): the figures are from each product's latest result, and the verdict is the latest on your default profile (**Buy**, **Check**, **Skip**, or **Not scored** when it was never priced). The filter bar is the same too, plus **Bought** (products you've recorded a purchase of); the filters are in the address, so `/sourced-products?verdict=buy` is a bookmarkable list of your Buy products (⌘K has it as **Buy products**). Search, verdict, brand and supplier are instant; **Profit**, **ROI**, **Sales/mo**, **BSR**, **Gated** and the rest are answered from each product's latest result too, in well under a second. The supplier filter keeps products any supplier offers. 50 a page (10 on a phone, where each product is a card, with **Next** and a page picker); a column sort orders the page shown. Click a product to open its details beside the list (**↑** / **↓** step, **Esc** closes); **Product page** in its **⋯** menu opens its page. Tick products for **Add to Shortlist**, **Re-screen selected** (a new run of their latest offers on your default profile) and **Export selected (xlsx)**, in the same format as a run's export; the selection is kept as you change pages.

These are sourcing results, not your catalogue: the products you sell on Amazon are on [All products](/help/pages/my-products). An old `/products?…` link with filters opens this list, and `/products/<ASIN>` opens the sourcing page of a product you don't sell.

Each product's page, at `/sourced-products/<ASIN>`, brings together every run, supplier price, Keepa history and document the app has for it. You can also reach it from **Product page →** in a row's details, the product's name in the details drawer, the Brands, Shortlist, Plan and Purchases pages, the extension's **Open in app**, or the search box in the top bar (an ASIN or Amazon link opens the page; an EAN or words of the name list matches).

**Record a purchase** (on Sourced products and the [Purchases](/help/pages/tracker)) asks which product (ASIN, Amazon link, EAN or name) and opens its page with the purchase form ready. A product the app hasn't seen yet is checked first (a few Keepa tokens; it appears in Runs as an ASIN check).

## The decision

A badge says **Buy**, **Check** or **Skip**, with the reasons:

| Decision | When |
|---|---|
| **Buy** | The latest screening passes every gate, a supplier cost is known, and you can list it (open, or the brand is marked approved). Confidence isn't low. |
| **Check** | It only warns (each warning is listed), needs approval or is blocked, has no supplier price yet, or the data is too thin to trust. |
| **Skip** | It fails a gate: which one and why. |

**Confidence** (high, medium, low) says how far to trust the figures, and **Why not more confident** lists what lowered it:

- no Keepa history, or under 90 days (low) or 6 months (medium);
- the three sales signals (rank drops, Keepa's 30-day count, Amazon's "bought in past month") differ by more than 2× (medium) or 4× (low). This is only checked when every signal is mid-range (10 to 300 a month) and the listing isn't a fast seller. A handful of sales make big ratios by chance, and a fast seller is explained below;
- the FBA seller count moved by more than half in 90 days;
- Keepa data over 7 days old (medium) or 30 (low); screened over 14 days ago;
- Amazon's fee estimate and the rate card differing by more than 15%;
- a [dormant](/help/reference/glossary#dormant) listing.

**Fast sellers.** When the 90-day average rank in the top-level category is under 5,000, the rank hardly moves between sales, so rank-drop counts undercount them. A gap between the rank drops and Amazon's "bought in past month" is expected there, not a disagreement. The bought-in-past-month figure is used for sales, and a note under the confidence says so, for example: "1,114 average rank (90 days): rank drops undercount at this velocity, so Amazon's bought-in-past-month (2000+) is used".

Under it, the key figures each say where they came from and how old they are: profit at the landed cost, [max landed](/help/reference/glossary#max-landed), sell price, sales and [your share](/help/reference/glossary#your-share) a month, fees per unit, Amazon, and when it was screened. **Re-check** screens it again now.

When it needs approval, **Apply kit** gathers the brand's documents and the cheapest supplier's invoices (see [Apply for brand approval](/help/howto/apply-for-brand-approval)).

## Your purchases

Record what you buy here (see [Purchases](/help/pages/tracker)): the prediction is frozen with it, and once the stock is live the actual sell price, fees, profit and sales appear beside it.

## Last 12 months

Charts from the latest Keepa history the app holds (no tokens spent): the Buy Box and Amazon's own price, the sales rank (log scale, better is higher), and the number of new offers. Hover for the values on a day. Links to Amazon and Keepa are in the header.

## Suppliers

The newest price from each supplier that has offered it, landed on your default profile (VAT, duty, inbound and prep), and the **Room** under max landed (green: it clears the floors; red: it doesn't). With no priced offer, **Find on Qogita** looks the EAN up.

## Screened

Every finished screening, newest first: the run (linked), its profile, verdict, score, sell price and profit, so you can see a product improve or decline.

## Approval and paperwork, and the latest screening

Your approval status for the brand, its documents and any gates you've waived. At the bottom, the latest screening in full: gates (waive from here), the per-unit money (with **Set your cost**, see [Override a cost](/help/howto/override-a-cost)), score groups, your note, the watchlist and what the extension read.
