---
title: "FBA reimbursements"
summary: How Money → Profit → Reimbursements finds units Amazon may owe you for (lost, damaged, refunded but not returned, short on inbound, fee rises), and how to file the case yourself.
synonyms: [reimbursement, reimbursements, claim, claims, lost, damaged, inventory ledger, refund not returned, return, inbound shortfall, shipment, fba fee, case, seller central, safe-t]
workspace: ads
order: 10
---
**Money → Profit → Reimbursements** lists possible claims: units Amazon may owe you for, with the evidence from its own reports. It's read-only: WS never files a case or changes anything at Amazon. You copy the case text, file the case in Seller Central yourself, and mark it **Filed**.

## Where the data comes from

- **Inventory ledger** (GET_LEDGER_DETAIL_VIEW_DATA): lost, damaged and found adjustments, receipts and customer returns per FNSKU.
- **Reimbursements** (GET_FBA_REIMBURSEMENTS_DATA): what Amazon has already paid or put back, with its reimbursement and case IDs.
- **Customer returns** (GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA): each returned unit's disposition and reason. The customer's comments are never read.
- **Refunds**: Profit's financial events (the last 180 days).
- **Inbound shipments** (Fulfillment Inbound API): units shipped per shipment. Shipments made with Amazon's newer inbound workflow come from v2024-03-20; the rest (most shipments sent the older way) from v0, which also gives the units Amazon received per SKU. If Amazon allows neither, the page says so and the inbound check doesn't run.

The first read covers the last 18 months, a few reports every 5 minutes in the background (about an hour). After that, every morning from 05:45 UK the recent weeks are read again. Rows are stored once, keyed on Amazon's own IDs, so reading a window again never doubles them. **Refresh now** starts a read at once.

## The checks

1. **Lost or damaged in a warehouse**: units the ledger marks lost or damaged, less units found later and warehouse reimbursements for the same FNSKU (the oldest loss first; a partial reimbursement leaves the rest).
2. **Refunded, not returned**: an order refunded with no return received and no reimbursement, once the waiting period is over.
3. **Return marked damaged (review)**: returns whose disposition or reason points to the carrier or the warehouse, from 45 days after the refund or replacement (the date of the order's earliest refund, else the return date) until 105 days after it, Amazon UK's customer-return window (checked 13 Dec 2026), so Amazon has time to rule on it first. A return Amazon marked **customer-damaged** shows as **For review**, not Open, and isn't counted in the open £: Amazon usually rules those ineligible. Check the unit in Amazon's portal before filing.
4. **Inbound shortfall**: a closed shipment with fewer units received than shipped, less inbound reimbursements. Amazon's reimbursements report has no shipment ID, so reimbursements are matched by FNSKU (oldest shortfall first); the row says "matched by FNSKU".
5. **FBA fee changed (flag)**: a SKU's FBA fee per unit rising between months. It has no deadline: check Fee Preview in Seller Central for the size Amazon measured. Amazon's yearly fee changes raise it too.

The **£ estimate** is units × your average sale price for the SKU (the fee check: the fee rise × units). The unit cost from Stock is shown with it. The table is sorted by value, then deadline.

## Deadlines

Amazon changes its waiting periods and claim windows, so WS doesn't hardcode them: they're in **Settings → Amazon → Reimbursements**, with a link to Amazon's current policy. The starting values follow Amazon UK's policy as checked on 13 Dec 2026: customer returns (refunded and not returned, or returned damaged) 45 to 105 days after the refund or replacement; lost or damaged in a warehouse within 60 days of the reported loss. Settings still on the old 10 to 60 days for damaged returns were moved to 45 to 105. Check them there before relying on a deadline. The **Deadline** of each row is the event date plus its claim window; a claim shows once its waiting period is over. An open claim past its deadline is removed; a filed one stays.

## Amazon's verdict and the TRID

Amazon decides many defects itself in the **Inventory Defect and Reimbursement** portal (Seller Central → Inventory → Inventory Defect and Reimbursement): reconciled, reimbursed or ineligible, each with a **transaction item ID (TRID)**. No SP-API report or endpoint gives the portal's status or the TRID, so WS can't read Amazon's verdict. Every claim row has a **Check in Amazon's portal** link: look there first, and dismiss the claim if Amazon has already resolved it.

The ledger's Reference ID looks like a TRID (14 digits) but isn't one: for a damaged Biotene unit the ledger said 20020787920698 and the portal 20020787920701. For lost or damaged and damaged-return claims, **Copy case text** asks for the TRID from the portal and saves it with the claim; the case text then includes it. Without one, the text says to fetch it from the portal before filing.

## Filing and statuses

- **Copy case text** copies a short, factual message with the IDs (reference, order, shipment, reimbursement). Paste it into a Seller Central case.
- **Mark filed** keeps the case ID if you have one. WS marks the claim **Reimbursed** by itself when a reimbursement with that case ID appears, or one that settles its units.
- **Dismiss** needs a reason; the claim stays dismissed. **Reopen** puts it back to Open (For review, for a customer-damaged return).
- A filed claim whose units turn up (found or returned) without a reimbursement is dismissed automatically, with the reason.

## Today and email

Today shows one line when the open claims are worth more than £10 or a deadline is within 7 days. **Reimbursements** in Settings → Notifications sends a weekly summary on Monday morning; it's off until you switch it on.
