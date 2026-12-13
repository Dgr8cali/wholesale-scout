---
title: "Listing optimiser: audit, draft and send your listing"
summary: The product page → Listing & Buy Box scores each listing 0–100 against Amazon's own limits for its product type, lists what to fix in plain English, drafts a better title, bullets and backend search terms with Scout, and sends them to Amazon only when you approve, checked by Amazon first and undoable.
synonyms: [listing, title, bullets, bullet points, backend, search terms, generic keyword, images, a+, listing issues, suppressed, product type definitions, optimise, optimize, listing score, seo, keyword coverage, send to amazon, validation preview, patch listing]
workspace: ads
order: 20
---
**Product page → Listing & Buy Box → Listing optimiser.** All products shows the score in its **Optimise** column.

## What's read

Each morning, with the listing guard, WS reads your listing from Amazon (getListingsItem: title, bullets, description, backend search terms, brand, product type and Amazon's listing issues) and the catalog (images and their sizes, browse node), plus whether A+ content is published. **Refresh from Amazon** reads it now. Nothing is changed by reading.

Amazon's limits come from **Product Type Definitions** for the listing's product type (title characters, bullet characters and count, backend bytes), re-read weekly. WS has no limits of its own: until they're read, those checks show as "not scored yet".

## The score

100 points over six groups: **Title** 20, **Bullets** 20, **Backend search terms** 15, **Images** 15, **Keyword coverage** 15, **Amazon's listing issues** 15. In each group the checks that are decided share the points (an error-level check counts double); a group with nothing decided yet is left out and the rest scaled up. An Amazon error on the listing empties the issues group.

| Check | Passes when |
|---|---|
| Title length | Within Amazon's limit for the product type, and using at least half of it |
| Main keyword | Your top converting search term is in the first 80 characters (what mobile shows) |
| Banned characters, promotional words | None of `! $ ? _ { } ^ ¬ ¦ ~ # < > *` outside the brand; no "best", "free", "sale", "guaranteed"… |
| Bullets | 5 of them, each within Amazon's limit, each opening with a benefit rather than a spec or the brand |
| Backend | Within Amazon's byte limit for the product type (over it, Amazon ignores the lot); a warning past 250 bytes, as Amazon UK indexes only about the first 250; no title words, ASINs, or brand names (yours or others') |
| Images | 7 or more; the main one at least 1000px on its longest side; no image issues from Amazon. You upload images yourself. |
| Keyword coverage | The top converting search terms of the last 90 days (your ads' search terms and Brand Analytics Search Query Performance), each in the title, bullets or backend. Impressions, clicks and purchases are shown per term. |
| Listing issues | Amazon reports no errors or warnings; each one is listed with its severity and Amazon's own fix text |

**Fix first** lists the three that matter most: Amazon's errors, then other errors, then warnings.

## Your brand only

Drafts and sending are for **your own brand**: the listing's brand is on **Settings → Business → My brands** and the product is typed **Own brand** (Listing watch). A wholesale listing gets the audit read-only: only the brand owner can change its content.

## Draft with Scout

Scout writes a new title, bullets and backend that keep your brand first and the listing's facts (it adds none), work in the converting terms it's missing, and fit Amazon's limits. WS then trims anything over a limit and cleans the backend (no title words, brands, ASINs or repeats, and at most 249 bytes). The byte count shows next to the backend field. The checks re-run on the draft (one more try if any fail), shown with the old and new side by side. Edit any field inline: the checks re-run as you type. **Save draft** keeps it.

## Send to Amazon

Nothing goes to Amazon until you press it, and never from Auto-apply, a rule or the MCP server.

1. **Send to Amazon** lists exactly the fields that change and their new values.
2. **Check with Amazon** runs patchListingsItem in **VALIDATION_PREVIEW** mode: Amazon checks the change and changes nothing. Its answer and any issues are shown.
3. **Submit to Amazon** (only after a valid preview in the last 30 minutes, and only if the listing hasn't changed since) sends the same change for real. The submission ID and Amazon's status are kept; WS re-reads the listing until the new values show (**live**) or Amazon reports a problem (**invalid**).

The **Apply** kill switch (Rules → Ad settings → Apply) blocks the check and the submit. Every field sent is in the product's **History** (change log, source manual).

**Undo** puts the previous values back the same way: shown, checked by Amazon, then submitted.

## Results

After a change, WS asks Amazon's Sales and Traffic report for the 14 days before and the 14 days after (once those have passed), and shows sessions, conversion (units ÷ sessions) and Brand Analytics impression share side by side. Ads, price, stock and Buy Box changes in the same weeks move these too, so read them as a guide.

## Today and Claude

Today has one line per own-brand listing with an Amazon listing issue or a score under 60. In Claude, `get_listing_audit` returns the audit and `draft_listing` returns a draft; neither changes anything.
