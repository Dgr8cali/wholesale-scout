---
title: "Ads: direct edits"
summary: Change a bid, state, budget, placement, bidding strategy, ad group or negative at Amazon straight from WS, previewed first, with the same limits as Apply now, a change log and undo.
synonyms: [edit bid, change bid, pause keyword, enable keyword, archive keyword, change budget, daily budget, placement, top of search, product pages, rest of search, bidding strategy, dynamic bids, fixed bids, ad group, default bid, add negative, negative asin, archive negative, bulk edit, recent edits, manual edit, one-off change]
workspace: ads
order: 14
---
Direct edits are one-off changes you make yourself, sent to Amazon Ads through the API (the same path as **Apply now**). For changes that should keep happening, use the rules instead.

## What you can edit, and where

- **All products**, each product:
  - **Campaigns**: the pencil opens the campaign: daily budget, state, bidding strategy and the three placement adjustments (top of search, product pages, rest of search); its ad groups (default bid, state); its keywords and targets (bid, state, with ticks for bulk); its negatives (add, archive).
  - **Keywords**: the pencil on a row (bid, state); tick rows to set a bid in £ or by ± %, pause or enable them together.
  - **Recent edits**: the product's last edits, each with **Undo**.
- **Advertising → Keywords → Search terms**: **Negative** on a term adds it as a negative exact or phrase keyword, or a negative ASIN, in that term's campaign (an ad group or the whole campaign).
- **Advertising → Keywords**: the pencil on a keyword you already run edits its bid and state, in every campaign that has it.

## How an edit goes

1. Fill in the form and press **Preview**. WS reads Amazon's live values and checks every rule: you see each change as old → new, and whether it's ready, needs a tick, or is refused (and why).
2. Tick what needs ticking, then **Send to Amazon**. What passes is sent; the rest isn't.

## The rules (checked on the server, the same as Apply now)

- **The Apply kill switch** (Rules → Ad settings → Apply) must be on to send. The preview works with it off.
- **Stale check**: if Amazon's value isn't the one the form showed (changed in the console, by another tool, or since the last import), the edit is refused and Amazon's value is shown. Edit again from it.
- **Bids** (keywords, targets, ad group default bids) must sit within the product's bid floor and ceiling: outside them the edit is refused, never quietly changed. There's no 25% limit for a hand edit, but a move of more than 50% needs a tick.
- **Budgets**: a rise can't take the product's enabled campaigns over its daily budget cap (enabling a paused campaign counts its budget). With no cap set, every budget change needs the tick **I understand there's no cap**, each time.
- **Archiving** a keyword, target, campaign, ad group or negative needs a tick: Amazon can't undo it.

## Afterwards

- Every edit is in **Proposals → Change log** with source *manual*, with **Undo** (the old value back; stale if Amazon has moved since). An added negative is deleted by its undo; something archived can't be brought back.
- WS's own copy of the account (bids, states, budgets, placements, negatives) follows at once, so the rules and the next proposals start from it.
- **Auto-apply cool-off**: an entity you edit by hand is left alone by the scheduled auto-apply for 7 days, so your change isn't undone by the next run.
- **Dayparting**: a bid dayparting has moved right now is edited as its base: your value becomes the new base, Amazon gets the window's bid worked out from it, and when the window ends your new base goes back (never the old one). If the window's cut would take your new bid below the floor, the window ends for that bid and your value is sent as it is.
