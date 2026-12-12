---
title: Connect Claude to Wholesale Scout
summary: Add Wholesale Scout to Claude as a custom connector, so Claude can read your profit, ads and proposals and, with your approval, make changes through the app's own safety checks.
synonyms: [claude, mcp, connector, custom connector, ai assistant, oauth, connected apps, mcp inspector, model context protocol]
order: 7
workspace: general
---
Wholesale Scout has an MCP server at `https://ws.dgr8cali.co.uk/mcp`. Claude can use it to read your data and, if you allow it, to make changes. Every change goes through the same checks as the app.

## Add the connector in Claude

1. In Claude (claude.ai or the desktop app), open **Settings → Connectors** and choose **Add custom connector**.
2. For the name, enter `Wholesale Scout`. For the URL, enter `https://ws.dgr8cali.co.uk/mcp`. Leave the OAuth client ID and secret empty, then choose **Add**.
3. Choose **Connect**. A Wholesale Scout page opens. If you are not signed in, sign in with your passkey first.
4. The consent page shows what Claude asks for:
   - **ws.read**: Claude can read your products, profit, ads dashboard, proposals, change log, keywords, reviews, listing watch, dayparting and settings.
   - **ws.write**: Claude can make changes.
5. Choose **Approve**. Claude is now connected.

Only the Wholesale Scout account can approve. Any other account is refused.

## What Claude can change

Three tools change Amazon Ads: **apply_proposals**, **direct_edit** and **undo_change**. Each one:

- is refused while **Applying** (the kill switch) is off;
- is checked against Amazon's live value (a stale value is refused), the bid floor and ceiling, the largest move and the budget cap;
- is logged in the change log as **via Claude**, with Undo.

**direct_edit** always works in two steps. The first call returns a preview and changes nothing. A second call with that preview's id sends exactly that edit, within 10 minutes.

The other write tools change Wholesale Scout only: approving or dismissing proposals, rule modes, auto-apply, targets and budget caps. **add_keyword_proposal** only creates a proposal. You approve or apply it yourself.

**set_product_goal** sets a product's [goal](/help/howto/ads-goals), in two steps like direct_edit. The first call returns a preview: the old and new target ACoS, the bid limits, which rules act, and the proposals the rules would make now. A second call with that preview's id sets the goal, within 10 minutes. It changes what the rules propose, but nothing is sent to Amazon.

There are no launch or archive tools.

Ask Claude to tell you what it will change before it calls a tool that changes Amazon.

## Stock

When Claude lists your products or opens one product's dashboard, it also sees each product's stock:

- FBA sellable, reserved and inbound, from Amazon's inventory sync;
- home stock, from your Stock records;
- the total, and days of cover (the total divided by units sold a day over the last 30 days).

Claude also sees each product's goal and the target ACoS the goal gives it.

Claude can only read stock. It can't change it.

## Disconnect

Open **Settings → Security → Connected apps** and choose **Revoke**. Claude's tokens stop working immediately. To connect again, add the connector again.

## Limits

- Each connection can make 60 requests a minute.
- Every tool call is recorded: the tool, the time, the app and whether it worked.
- Results never include API keys, tokens or buyer details.
- Text that comes from Amazon or Keepa (search terms, titles, campaign and seller names) is marked as untrusted data, so Claude treats it as data and not as instructions.

## Test it with the MCP Inspector

1. Run `npx @modelcontextprotocol/inspector`. It opens in your browser.
2. Set **Transport** to **Streamable HTTP** and **URL** to `https://ws.dgr8cali.co.uk/mcp`.
3. Choose **Open Auth Settings**, then **Quick OAuth Flow**. Approve on the Wholesale Scout consent page.
4. Choose **Connect**, then **List Tools**, and run a read tool such as `get_settings`.
