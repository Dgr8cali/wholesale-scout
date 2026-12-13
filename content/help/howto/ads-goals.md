---
title: "Ads: goals"
summary: Give each product one goal (Launch, Grow, Profit, Defend, Clear stock or Custom). The goal sets the target ACoS from the product's break-even ACoS, which rules act and how, budgets and dayparting.
synonyms: [goal, goals, goal mode, launch goal, grow, profit goal, defend, brand defence, clear stock, overstock, break-even, target acos, presets]
workspace: ads
order: 9
---
## What a goal does

Each product has one **goal**. It's shown as a badge on All products, on All products and on the product's own section.

A goal works everything out from the product's **break-even ACoS** (BE: the ACoS at which an ad sale makes £0). It sets:

- the target ACoS;
- the rules' bid ceiling;
- which rules act, and how;
- which way the Budget rule may move;
- dayparting.

Every product starts on **Custom**, which keeps the target, rules and limits you already set. Nothing changes until you pick a goal.

| Goal | Target ACoS | What the rules do |
|---|---|---|
| **Launch** | BE × 1.3 (at most 80%) | Harvest, N-gram winner and Bid up on, with a bid ceiling × 1.25. Bid down only when ACoS is over target × 1.5. Pause off. Budgets may only rise, within the cap. Dayparting off. |
| **Grow** | BE × 1.0 | Harvest, N-gram winner, Bid up and Placement on. Bid down when ACoS is over target × 1.2. |
| **Profit** | BE × 0.65 | Bid down, Negative, N-gram negative and Pause on. Bid up only for keywords under target × 0.6. Budgets may only be cut. Dayparting may cut bids, but not raise them. |
| **Defend** | BE × 1.1 for brand keywords, Profit's elsewhere | Exact keywords with your brand name in them, and the top 10 converting search terms, run at the higher target and may be bid up. A product-targeting campaign on your own ASINs is proposed if there isn't one. |
| **Clear stock** | BE × 1.5 while total days of cover (everything you hold, at the last 30 days' sales) are over 120 | Below 120 days it runs as Profit. When FBA stock reaches 0, every campaign is proposed paused. |

If the product has no break-even ACoS yet (no price or fees), the goal's rules apply but its own target stays.

## Change a goal

1. Open the product on All products.
2. Pick the goal and select **Preview change**.
3. Check the preview. It shows the old and new values side by side: the target ACoS, the bid floor and ceiling, which rules act and how, the budget and dayparting behaviour, and the proposals the rules would make right now.
4. Select **Set goal**.

Nothing is sent to Amazon when you change a goal. It only changes what the rules propose and what Auto applies from then on. The change is in the change log, and Undo there puts the old goal back.

## The safety limits always win

A goal never goes past the limits under Rules → Ad settings → Apply:

- the kill switch;
- the bid floor and ceiling;
- the daily budget cap;
- the largest move;
- the 7-day cool-off.

A Launch bid of £1.15 under a £1.10 ceiling is sent as £1.10.

A goal can switch on a rule you switched off in Rules. That rule then only proposes, even if its mode is Auto. The goal's own proposals are never applied automatically: Defend's new campaign and Clear stock's pause-all.

## Change the presets

Every number in the table can be changed under **Advertising → Automation → Ad settings → Goals**. **Back to the defaults** restores the values above.

## Launch plans

A launch plan's weeks 1–7 match **Launch**, and its steady state matches **Grow**. When a plan reaches a new phase, WS suggests the matching goal:

- on Today;
- on the product's section;
- by email, under the Goal suggestions notification.

The goal isn't switched for you. Preview it, then set it or dismiss the suggestion.

## With Claude

Claude can read each product's goal. It can also set one with **set_product_goal**, in two steps: first a preview, then the set. Setting a goal through Claude changes Wholesale Scout only. See [Connect Claude](/help/howto/connect-claude).
