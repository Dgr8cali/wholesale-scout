# Wholesale Scout: status

Read this first in a new session. Keep it current: every commit that changes a feature updates
it (what's built, the backlog, the rough edges). Last updated: 24 Dec 2026 (Ads account not shared: a 401 is told apart from a dead login by one profiles check, and pulls and writes wait until the account is back; before that, step 8.0: nightly encrypted backups to Cloudflare R2 with restic (03:15 UK, user systemd timers, 7-day bucket lock), the local copy in `~/backups` widened to the whole database set and cut to 7 days, every run reported to `backup_runs`, failures and a backup older than 36 h emailed to ALERT_EMAIL_TO and shown on Today, a monthly restore test into a throwaway container, docs/RESTORE.md; before that, step 7.9a fixes: search terms merge on NFKC with zero-width characters stripped; the Brand Analytics waiting line gives each report's own next try (Top Search Terms 02:00 UK); before that, step 7.9a follow-up: Market share ranks terms by ad impressions then searches and lists ASIN product targets apart; the impression share scale (25 = 25%) and Amazon's "Sponsored Products" label recorded in the register and used by the filter; a Brand Analytics FATAL for a new week is "waiting for Amazon (day N of 7)", asked again daily, failed only after day 7; before that, step 7.9a: the impression share report now carries exactly one time dimension (`dateRange.value`, the Sunday–Saturday week; Amazon had refused it with 400 / 400016 "fields must contain exactly one time-related dimension"), and every scheduled tick of the weekly Amazon jobs (impression share, Brand Analytics, keyword recommendations) stores its outcome (requested, waiting, done, failed, retrying, idle) with Amazon's HTTP status, code and message in `amazon_job_status`, shown as a "Last check" line on Market share and Keyword finder; 429/5xx retries are recorded with their count and next time, the SP-API client's in-request retries included; before that, step 7.9: market share: the Sponsored Products search term impression share and rank pulled weekly through Ads API v1 reporting (the first v1 report; v3 confirmed to stop 30 Jun 2027 on Amazon's Deprecations page), topOfSearchImpressionShare stored from the daily campaign pull, a Market share section on the product page's Keywords tab merging paid share, Brand Analytics total share, the top 3 clicked products and campaign top-of-search share per normalised term with a 13-week summary, four plain-English insights behind the visibility rules' minimum-share guard (Under-exposed winner's Propose a bid raises an open proposal only, never Auto), paid share only for brands without Brand Analytics, and get_market_share in the MCP server; before that, step 7.8b guards: the visibility rules skip a search whose 4-week average impression share is under an editable minimum (1%: "share too small to act on"), Visibility slipping needs 4 full weeks of history ("needs 4 weeks of history"), and open proposals a guard now holds back are dismissed with the reason (status dismissed, dismiss_reason); the Pill Organiser's 4 "pill box" slipping proposals were dismissed as "noise – share under 1% (rule guard added)"; before that, step 7.8b: the rank rules rebuilt on Brand Analytics: Strong organic visibility — ease off (an exact keyword whose search has your impression and purchase share both ≥ 10% for 2 weeks: bid −20%) and Visibility slipping (a pinned or top-10 term's impression share ≥ 30% under its 4-week average: bid +10%, held while out of budget), both in Propose mode within Apply's floor, ceiling and move limit, skipping products with no SQP data and weeks under 50 search impressions, with the shares by week on each proposal; the old rank rules' proposals keep their names, read-only; before that, step 7.8: search visibility, replacing organic rank: Brand Analytics Search Query Performance for every own-brand ASIN, up to 18 ASINs a request (the asin option's 200 characters), 13 weeks; product page → Keywords → Visibility with weekly impression, click and purchase share, 13-week sparklines with listing and big ad change markers, the listing and ads on each term, pins, a volume-weighted visibility score, alerts on Today and a weekly Visibility email (off by default), get_visibility in the MCP server; no Top-of-search share per term (Ads v3 has none); the extension's rank checks and Track rank removed and a test that fails on any Amazon search-page URL in the code; Top Search Terms asked for, downloaded and read only 02:00–05:00 UK from the Monday after the week, paced to half a core with its peak memory and CPU saved; before that, step 7.7: Reverse ASIN keywords: Brand Analytics Top Search Terms kept for 12 weeks (a one-off backfill, then each week from 08:00 UK the Sunday after it closes), streamed and cut to your terms, your ASINs and tracked or suggested competitors, with each week's file size and rows kept; Keywords it wins per competitor on the Competitors tab and a Reverse ASIN tab on Advertising → Keywords; opportunities per product (Add as keyword proposal in Propose mode, never applied automatically; Mark not relevant on the shared list); defence alerts on Today and in the Competitors email; the Amazon Ads suggestions test for a competitor's ASIN; get_reverse_asin and get_keyword_opportunities in the MCP server; before that, step 7.5: register sources cited (backend 249 bytes, the review window and competitor pricing confirmed; reimbursement windows partly confirmed; the Ads v3 end date not found in the release notes) with a Confirmed column; AI model per job: a Listing drafts model (Opus 5.5) beside the main model (Sonnet 5.5), one checked price table, each draft's model and cost shown; listing score fixes: proportional keyword coverage, an Amazon image issue counted once, converting terms marked Not relevant with a reason and Restore; the competitor tracker: a Competitors tab per product (up to 10 approved ASINs, suggestions from product targeting and Brand Analytics clicked ASINs), a daily snapshot from getCompetitiveSummary, Catalog Items and Keepa, change alerts with before → after, a Today line, a Competitors digest email (off by default), a side-by-side comparison with 90-day price lines, Opportunity links to Ads, a Competitors column on All products and get_competitors in the MCP server; before that, step 7.6: the Amazon compliance pass: titles held to 75 characters and Item Highlights (125) in the listing optimiser and the Private-label Listing Writer, backend search terms a hard 249 bytes, Send to Amazon refusing either, out-of-date drafts, Resolved – stale listing issues; UK reimbursement windows 45–105 days for customer returns; the review-request window opening 5 days after the earliest delivery; the Orders API v2026-01-01 side by side with v0; the Amazon rules register (docs/AMAZON_RULES.md, Settings → Amazon → Rules we depend on) with a test tying every hardcoded limit to a row; the daily Amazon changes watch with a Today line and email; before that, step 7.4a: the hourly report email read from its HTML with Amazon's click tracker unwrapped, the sender checked, Reprocess and the link's expiry on Latest imports; the backend's 250-byte indexing warning and 249-byte drafts; before that, step 7.4: the listing optimiser on the product page's Listing & Buy Box tab and an Optimise column on All products: content read daily with the listing guard, Amazon's limits from Product Type Definitions, a 0–100 audit with plain-English fixes, Draft with Scout, Send to Amazon only on approval with VALIDATION_PREVIEW first and Undo, before/after results, get_listing_audit and draft_listing in the MCP server, a Today line per weak own-brand listing; and Already corrected for possible duplicate receipts; before that, step 7.3c: stock receipts accuracy: each supplier and receipt chooses where goods arrive (Home, Amazon FBA as inbound that SP-API's count owns, TikTok FBT; wholesalers default to FBA), the duplicate-receipt guard on Movements and Today with an undoable Remove the manual copy, and stock matched to products by ASIN or by SKU on the product page, All products and the restock planner; before that, step 7.3b: restock planner accuracy: in-stock days and confidence per row, the 90-day rate when the last 30 days had under 14 in stock, days before launch and days with no ledger data no longer counted as sold out, wholesale Buy Box share, a cautious cap on first and low-confidence reorders, £ at risk on the margin before ads, and a banner of suppliers with no lead time; before that, step 7.3: the restock planner in Stock → Restock and purchases → Plan: demand without sold-out days, send to FBA and reorder recommendations with dates, cash and £ at risk, overstock with FBA storage, Mark sent to FBA and Add to purchase (WS only, nothing to Amazon), one Today line per "now" SKU, the daily Restock email and get_restock_plan in the MCP server; before that, step 7.2d: sidebar readability: sentence-case coloured section headings, 16px between sections, Find products collapsible and remembered, "Your products" and no ampersands in nav labels; the cover chips follow the stock guard's saved thresholds; before that, step 7.2c: days of cover split into total cover and FBA cover, the stock guard reading FBA cover at the faster of 14 and 30 days; the date-range picker on Profit; Reimbursements respect Amazon's verdict: customer-damaged returns For review, a 10-day wait, a portal link and the TRID; before that, step 7.2b: one days of cover and one profit figure on All products and the product page, a date-range picker, the sidebar fits 1366×700, the target ACoS's source in the product header, and the inbound shortfall check reading Fulfillment Inbound v0 for shipments v2024-03-20 doesn't return; before that, step 7.2: the FBA reimbursement finder, read-only, in Money → Profit → Reimbursements, with get_reimbursements in the MCP server; the Profit goal harvests; Defend only for your own brand, with My brands in Settings → Business; before that, navigation reorganised: daily use first, one home per concept, 15 sidebar links, every old address redirected; before that, Ads goal modes, step 7.1: one goal per product from its break-even ACoS, every product on Custom, previews, launch-plan suggestions, set_product_goal in the MCP server; before that, stock in the MCP product tools; the MCP server: Claude, as a claude.ai custom connector, uses WS at /mcp with OAuth 2.1; 13 read tools and 11 write tools through the UI's own functions, logged as source 'mcp'; Settings → Security → Connected apps).

Wholesale Scout is a single-user Amazon UK seller's workbench: Next.js 16 (App Router, `proxy.ts`
sign-in gate: passkeys, email links, extension tokens), self-hosted Supabase (Postgres, RLS on, service-role access from the server only),
hosted on the Netcup server at https://ws.dgr8cali.co.uk (`infra/`, `make deploy`), a Chrome extension (`extension/`, 0.9.0), and the Help centre in `content/help`. It has
four workspaces, each a labelled group in one sidebar (main pages, then a collapsible More); Today
(Home), Settings and Help are shared.

**Hosting cutover, closed out** (19 Oct 2026): the app moved from Vercel + Supabase Cloud to the Netcup server on 17 Oct (cutover dump 06:28:33 BST), but wholesale-scout.vercel.app kept running against Supabase Cloud and was used by mistake on 17 Oct evening. A read-only three-way diff (the cutover dump restored locally vs Cloud vs self-hosted, every table, by primary key and row content) found Cloud-only: two Private label candidates ("Electrolyte sachets", "Women's probiotic") with their ASINs, fields, waivers, review dumps, POE snapshots, niches and hunt ASINs; two AI review summaries (£0.052); the deletion of three draft candidates (tackle box, raised dog bowl, cat water fountain); and the Vercel crons' Qogita nightlies (18, 19 Oct), Watchlist re-check (18 Oct) and an ASIN check. All of it was copied into self-hosted in one transaction (IDs kept, foreign-key order), after a backup (`~/backups/supabase-pre-merge-20261019T145918.dump` on the server); the brand map was rebuilt there, not copied. Kept self-hosted on conflicts: Amazon sync data (same values both sides), one proposal's refresh time. The re-run diff shows Cloud ⊆ self-hosted. All the Ads launch work (B0HM8FBX3T's "2026-10-18 #1", uploaded; "2026-10-02 #3" discarded) was on self-hosted all along. Supabase Cloud is untouched, as the rollback. To stop it recurring: `vercel.json` now 308-redirects every path to https://ws.dgr8cali.co.uk and has no crons, and `proxy.ts` redirects any `*.vercel.app` host as a backstop; the extension's default App URL is the server and a saved vercel.app address is moved to it. The server's crons had failed since the cutover (`.cron.env` held the secret unquoted and still `$$`-escaped): fixed, and both run by hand returned JSON. The server's `.env` has every key the Vercel environment pull had; missing: `RESEND_API_KEY`, `ALERT_EMAIL_TO` (email alerts off) and optionally `ALERT_EMAIL_FROM`.

**Logo** (18 Oct 2026): the master mark is `public/logo.svg` (teal tile, magnifier, amber bars), drawn by `<Logo size>` (`src/components/Logo.tsx`, alt "Wholesale Scout") in the sidebar header, the Help centre header, and as the default mark of an `EmptyState` given no icon. Favicon and app icons by Next's file conventions: `src/app/favicon.ico` (16/32/48), `icon.svg`, `apple-icon.png` (180, full-bleed teal: iOS rounds it), and `manifest.ts` (Wholesale Scout / Scout, theme #2F7F8C, `public/icon-192.png` and `icon-512.png`). The proxy serves those files without the password (a browser fetches the manifest without credentials). The extension (0.6.0 on) uses the same mark: `extension/icons/` 16/32/48/128 for its icon and toolbar button, the popup's heading, and a 16 px mark in every panel heading (built as SVG nodes, so no page's CSP blocks it). The sign-in page (`/login`, 28 Oct) shows it above the form.

**UI redesign** ("Calm Workbench", from `docs/ui-audit.md`; complete, summary in `docs/ui-redesign-summary.md`). Phase 1, the audit, done (19 Oct 2026). Phase 2, foundations, done (19 Oct 2026):
tokens in `src/app/globals.css` (one source of truth: the logo teal #2F7F8C as primary with hover/soft/ink, the amber #F2B544 as
`highlight` (shadcn's `accent` stays the hover surface), warn/danger/success soft+ink pairs, light and dark; the old names
pass/warn/fail/empty, brand, surface-2, ink-2, line-strong are aliases of the new ones); IBM Plex Sans for all text and IBM Plex Mono
(`.num`, tabular) for figures, Bricolage removed; a 12/13/14/15/18/22/28 type scale (`text-xs/meta/sm/base/lg/xl/2xl`, nothing else);
radius 10px inputs and buttons, 14px cards (`panel`), chips round. The extension (0.7.0) uses the same teal and Plex.
Building blocks (`src/components/ui`): Button primary/secondary/ghost/danger (default/outline/destructive alias them), 40px / 32px
(`sm`), `loading` = spinner + "…"; `PageHeader` (crumbs, title = the menu label, one subtitle line, `info` InfoTip, the primary
action); `InfoTip`; `DataTable` (TanStack v9 sorting + pagination, 50 a page, phone cards); `EmptyState` (`States.tsx`);
`StatusChip`/`Verdict` (`verdictTone()` maps every verdict word to good/warn/bad/neutral, with an icon); `Kpi`.
Sidebar (`AppShell.tsx`, `src/lib/workspaces.ts`, `NavItem.more`): one grouped, labelled sidebar (the workspace switcher and
Alt+Shift+W are gone): Home → Today; each workspace's main pages, then "More" (closed by default, remembered per workspace in
localStorage, opened while you're on one of its pages); Settings and Help pinned at the bottom; every item its own lucide icon
(`NAV_ICON`, "?" only for Help); active = primary-soft + primary-ink; open proposals as a badge; collapses to a 64px icon rail
with tooltips; a drawer on phones. Not in the menu because they aren't pages: Supplier Scout (the extension's Alibaba panel)
and the Listing writer (a section of each candidate). Top bar: the page title, one status chip ("All systems OK" or "n issues")
with a popover of Database, SP-API, Keepa tokens, Ads API (connected or not, and the chosen profile) and the last nightly cron
(`/api/shell`, which also carries the sidebar counts), the cart, Help and a light/dark button. The breadcrumb sits above each
page's title.
⌘K / Ctrl+K command palette (`CommandPalette.tsx`, cmdk via `ui/command.tsx`; "Search or jump to…" at the top of the sidebar):
every page (More included), quick actions (Check an ASIN → `/check?asins=`, Import ads bulk file, New candidate →
`/pl/candidates?new=1`, New run → Upload; an ASIN typed opens its product), and products (ASIN, EAN, title), candidates and
suppliers from `/api/search` (debounced, 8 each). It replaces the top bar's product search box.
Proof pages (everything above applied): Today (Home, titled as its menu item; Kpi tiles, two a row on phones; New run in the
header), Ads → Proposals (one DataTable instead of a table per product and rule, confidence as StatusChip, Approve/Skip/Snooze
per row, Export bulk sheet as the header's primary action with a loading state), Private label → Candidates (a DataTable of
candidates with Verdict chips, score, stage, landed · multiple and Keepa age, Show parked; the chosen candidate below; New
candidate in the header) and Settings (a vertical tab list on desktop, a dropdown on phones, `?tab=` kept in the address, a new
Appearance tab with System / Light / Dark, every section's explanation in an InfoTip via `SectionTitle`; IP-risk removal now
confirms). Every other page keeps its old layout inside the new shell until phase 3. Checked: at 390px no page (all 57 views) is wider than
the screen (Bulk exports' snapshots table was the last; it scrolls in its card now). After-screenshots go to
`docs/ui-audit/after/` (gitignored, local only).
Phase 3a, merge overlapping pages, done (19–20 Oct 2026; one commit per merge, UI only: no table, data or bulk-export change). The sidebar went from 36 items to 27. Old addresses answer with a permanent (308) redirect
to the new page and tab, keeping their query string: `src/lib/moved.ts` (`MOVED`, `movedTo()`), applied first thing in
`src/proxy.ts`; tabs are links (`?tab=`, `useTab()` in `src/lib/ui/useTab.ts`).

| Old | New |
|---|---|
| `/upload` | `/new-run?tab=upload` |
| `/check` | `/new-run?tab=check` (`?asins=` prefills) |
| `/qogita` | `/new-run?tab=qogita` |
| `/hunt` | `/new-run?tab=hunt` |
| `/sellers/scan` | `/new-run?tab=seller` (`?seller=` prefills) |
| `/favourites` | `/shortlist?tab=products` |
| `/watchlist` | `/shortlist?tab=watching` |
| `/pl/niche-hunt` | `/pl/niches?tab=find` (`/private-label?tab=hunt` gets there via it) |
| `/ads/imports` | `/ads/dashboard?tab=imports` (`?import=1` opens the Import sheet) |
| `/settings?tab=ads` | `/ads/rules?tab=settings` |
| `/ads/proposals/exports` | `/ads/proposals?tab=exports` |
| `/ads/ngrams` | `/ads/search-terms?tab=ngrams` |
| `/tracker` | `/stock/purchases` (`?new=stock&item=…` kept) |
| `/stock/orders` | `/stock/purchases` |
| `/pl/quotes` | `/pl/suppliers?tab=quotes` (`/pl/suppliers?candidate=…` filters the Suppliers tab) |

New run (`src/app/new-run`, the sources in `src/components/newrun/`) is one page with a tab per source; Runs has a New run
button; ⌘K's Check an ASIN opens its tab prefilled.
Shortlist (`src/app/shortlist`, `src/components/shortlist/`): Favourites and Watchlist were the same records (the `favourites` table; the old `watchlist` table is unused), so one page with two tabs of tools: Products (latest result, re-screen, export) and Watching (condition, weekly re-check, alerts). The alert email links to the Watching tab.
Niches (`src/app/pl/niches`; My niches is `src/components/pl/MyNiches.tsx`, Find niches the unchanged `NicheHunt`): tabs My niches (Opportunity Explorer) and Find niches (Niche Hunt).
Ads Dashboard: **Import** in the header opens the import in a sheet (`ImportFlow` in `src/components/ads/ImportFlow.tsx`: the old Imports page's reading and `/api/ads/import` calls, unchanged), and an Imports history tab (`ImportsHistory`, undo confirms).
Ads → Rules has tabs Rules (`src/components/ads/RulesTab.tsx`) and Ad settings (`src/components/ads/AdSettingsTab.tsx`, the old Settings → Ads, unchanged); Settings has no Ads tab, only a link there; "Settings → Ads" in copy now reads "Ads → Rules → Ad settings".
Proposals has tabs To review and Exports (`src/components/ads/ExportsTab.tsx`: batches and snapshots on DataTable, so phone rows are cards; a batch's change list opens in a dialog). Exporting switches to Exports. The bulk sheet itself (`/api/ads/proposals/export`, `/api/ads/exports/…`) is untouched.
Ads → Search terms (`src/app/ads/search-terms`): tabs Keywords (the keyword bank), N-grams (`NgramsTab`, now paginated) and All search terms (`SearchTermsTable`: the Dashboard's per-product term table, which the Dashboard now links to); one `?asin=` picker at the top for every tab.
Stock → Purchases (`src/app/stock/purchases`, the old Tracker page): Tracker and Stock → Orders read the same `purchases` records, so a true merge, shown once (no Type column needed); order number, tracking and expected date sit on each row, Received fills a Stock bucket. The Wholesale group no longer has Tracker.
Private label → Suppliers & quotes (`src/app/pl/suppliers`): tabs Suppliers and Quotes. The Alibaba supplier table is one component, `AlibabaSupplierTable` (`src/components/pl/AlibabaSupplierTable.tsx`, via `SuppliersPanel`), on the Suppliers tab and in each candidate's Suppliers section; the Quotes tab no longer repeats it (it links to the Suppliers tab filtered to that candidate).
One `FileDrop` (`src/components/ui/file-drop.tsx`: drop or click/Enter to choose; large or compact) behind every drop zone: New run → Upload file, the Ads Import sheet, Stock → Import and Niches' Opportunity Explorer CSV. One `DocumentUploader` (`src/components/documents/Documents.tsx`, the old `Documents`) on Brand and Supplier pages, its Attach files now a FileDrop; the Product page only lists documents (`DocumentLine`), it never had an uploader.
Checked: every old address above answers 308 and lands on its page and tab (query kept; `/private-label?tab=hunt` goes via
`/pl/niche-hunt`, two hops); the extension's links (`/pl/candidates?c=…#suppliers`, `/pl/niches`, `/products/…`, `/runs/…`) are
unchanged pages; at 390px none of the merged pages is wider than the screen. Screenshots: `docs/ui-audit/after/3a/` (gitignored).
Phase 3b, restyle every remaining page, done (20 Oct 2026; look and consistency only: no data, schema, route or bulk-export
change). One verdict vocabulary (display only; stored values, exports and the API keep pass/warn/fail etc.), in
`src/components/ui/status-chip.tsx`, sentence case with an icon: wholesale product decision **Buy / Check / Skip**
(`ProductDecision`; pass/warn/fail and the product page's buy/wait/skip), gate result **Pass / Check / Fail** (`GateResult`;
the results drawer's gates, Private label's gates and checks), candidate decision **Order samples / Check / Drop**
(`CandidateDecision`; Gatekeeper's longer title on hover), stock level **In stock / Low / Out** (`StockLevel`), and
**Not scored**. Help uses the same words. Every page in Wholesale, Private label (not the candidate detail), Ads, Stock,
Settings and Help now has a PageHeader (title = its menu label: Plan, Review, Launch checklist…; one primary action; intros in
InfoTips), DataTable tables (50 a page, 25 on a phone; `paged={false}` where the server pages, e.g. Products and My niches;
`pinEnd` keeps row actions in view on wide tables), quiet row actions, danger deletes that confirm naming the thing, and
EmptyStates. The Ad settings keyword-list placeholders show real line breaks. Heights at 1440 → after (10 longest before):
Brand detail 19,938 → 1,570; Candidates 14,741 → 8,649 (the candidate detail below the list is phase 4); My niches 10,323 →
1,487; Find niches 9,398 → 2,013; Brands 8,244 → 1,063; Settings (Gates) 7,752 → 2,820; Suppliers & quotes 7,213 → 1,151;
Products 3,464 → 1,063; Help article 6,312 and Help 4,038 unchanged (article length). No page is wider than 390px.
Screenshots: `docs/ui-audit/after/3b/` (gitignored).
Phase 4a, Today becomes Next steps, done (20 Oct 2026). The engine: `src/lib/server/nextSteps.ts` (rule-based, no AI;
`buildSteps()` is pure and unit-tested per rule, `gatherFacts()` reads the data, `todaySteps()` ranks by priority then age and drops
what you snoozed or dismissed), served by `GET /api/today`; `POST /api/today/steps` saves Later (24 h) or Done in `today_step_state`
(migration 20261020000100). A dismissed step comes back only when its condition's fingerprint changes. Rules: System first (failed or
missed nightly cron, Keepa under 100 tokens, SP-API unset / failed / no sync for 48 h); Ads (no bulk import since a launch started, or
the last one over 7 days old; open proposals; launch milestones: week-1 review on day 7, bid changes day 14, lower target day 28, steady
day 49, each shown until the next); Stock (open purchases with no supplier price or landed cost; Reorder due or soon); Private label
(each active candidate's next action: the next launch checklist step, order samples on a pass, fix or drop on a failed gate, else the
first gate with no answers; Alibaba leads scoring 60+ not messaged; messaged suppliers with no quote after 7 days); Wholesale (applied
brand approvals over 7 days old, the best brand to apply for with a Buy product, one at a time; Shortlist items over a week old).
Today's layout (`src/app/page.tsx`, `src/components/today/`): PageHeader "Today" with the date, New run in the header; numbered step
cards (number, "WORKSPACE · n min", title, why, the button that does it, Show me how, Later, Done with Undo in a toast), the top five
then "Show all (n)"; when nothing's left, "You're all caught up" with the next launch milestone. Under the steps one row of six key
numbers (ad spend over 7 days with ACoS, open proposals, candidates in progress, stock to reorder, Keepa tokens, brands to approve with
a Buy product), each its own icon, wrapping instead of truncating. Open orders missing costs are one step. The old tiles, Recent runs,
Qogita overnight, Favourites and Brands to chase cards are gone (Runs, New run → Qogita, Shortlist and Brands show them). App-wide:
the top bar leaves the page name out when the page has a PageHeader (`usePageHeaderMounted` in `Crumbs.tsx`).
Ask Scout (`src/lib/server/askScout.ts`, tools in `askScoutTools.ts`, UI `src/components/today/AskScout.tsx`, `GET/POST /api/ask`):
questions about your own data, answered by the Listing Writer's client, model and prices (Ads → Rules → Ad settings) with thinking off
(`leanThinking`: `between_tools` on Sonnet 5.5), 1,500 output tokens a request, `tool_choice` auto and at most 5 lookups a question
(then `none`: it must answer), the answer in a fixed JSON format (answer, figures with their page, links, what's missing), links kept
to the app's own pages. One empty answer gets one nudge. Six READ-ONLY tools: find_products, product_metrics (an ASIN's ad figures,
unit economics, Amazon orders by channel between dates), stock (levels, demand, cover, reorder, purchases), candidates (verdict, gates,
launch steps), suppliers (wholesale suppliers, Alibaba leads by status, quotes), proposals. `askScoutTools.test.ts` runs every tool on a
database that records writes (none allowed) and checks the module's source and imports. Each question is one row in the AI call log
(`ads_ai_calls`, feature `ask_scout`, tokens and £ over every round) and one in `ask_scout_history` (the newest 20 kept; migration
20261020000200). Under each answer: tokens in / out, £, lookups, time. On Today it's the right-hand panel at 1280 px and wider; narrower,
the header's Ask Scout button opens it in a sheet; ⌘K "Ask Scout…" from anywhere (a question typed there is asked straight away).
Checked on real data, 20 Oct: three questions at £0.025–£0.033 each. Screenshots: `docs/ui-audit/after/4a/` (gitignored).
**Ask Scout actions** (20 Oct 2026, migration 20261020000800, additive: `ask_scout_history.actions`, `ask_scout_actions`,
`pl_candidates.next_action_note`). Scout stays read-only: it can only PROPOSE, through the `propose_action` tool
(`src/lib/server/askScoutActions.ts`), which reads the record and makes a card; it isn't a lookup and is capped at 3 an answer. The
allowlist (`ALLOWED`, checked when proposed and again on Confirm): step_snooze, step_dismiss (Today's Later / Done),
proposal_dismiss (`decide(…, "skip")`, 30 days; nothing to Amazon), shortlist_add (a screened product's EAN + ASIN), lead_contacted
(a "new" Alibaba lead), candidate_note (≤ 300 characters, shown and editable on the candidate's Overview), open_page (an app page).
Never (`NEVER_RULES`, `neverAllowed`): approving or exporting Ads changes, Amazon writes, deletes, uploads, purchases, prices or
costs, settings; such a request gets a "can't" with the page (`cannot` in the answer, the model's or, when it gave none, the
server's). Confirm (`POST /api/ask/actions`, decision confirm / decline) re-resolves the action, claims the (run, action) row
(unique) so it runs once, runs it, and logs status, before / after, actor (how the proxy let the request in: "you
(passkey)", "you (email link)", never a secret), IP, browser and times; a repeat Confirm returns the first run. Undo (`POST /api/ask/actions/undo`)
within 2 minutes restores the "before" (the toast shows it for 10 s); open_page has none. `GET /api/ask/actions` is the log, shown
under Ask Scout ("Action log"). Cards render under the answer in the Today panel, the sheet (phones, narrower screens) and ⌘K's
Ask Scout…; a confirmed action fires `ask-scout:acted` and Today reloads. The tools now return ids (proposals, leads,
candidates with their note), a `today_steps` lookup (loose matching: a plural matches), and screened wholesale products in
find_products (EAN, on Shortlist or not). Answers decode a literal `\u00a3` the model sometimes writes. Tests:
`askScoutActions.test.ts` (one per rule: proposing writes nothing; the allowlist, re-checked on Confirm, a tampered stored action
refused; the never list; what and which record; once only, logged, undone; the "can't" with its page; the module's imports),
`who.test.ts`. Tried on real data, 20 Oct: four questions at £0.007–£0.044; a Today snooze confirmed and undone twice from the panel.
Phase 4b, Private label pipeline (20 Oct 2026). **Pipeline board** (`/pl`, Private label's home and first menu item "Pipeline";
`src/components/pl/PipelineBoard.tsx`, `GET /api/pl/pipeline`, `src/lib/server/plPipeline.ts`): columns Research (Gates 0–3) →
Validate (Gates 4–7) → Sourcing (quotes, samples, artwork, PO) → Launch (inbound, listing, first ads) → Live (selling). The column
(`src/lib/pl/pipeline.ts`, pure and tested): where you moved it (`pl_candidates.pipeline_stage`, the one new column, migration
20261020000300, backfilled from the records), else what the records prove (listing live or launched → Live; inspection to ads launched
→ Launch; samples status, a sourcing checklist step, a quote or a messaged supplier → Sourcing), else Gates 0–3 all passing → Validate,
else Research. A launch step, a quote, a lead's status or a status change moves a stored column forwards, never back
(`advanceStage()`). Each card: name, the next action in one line with the real figures, an 8-segment gate bar (passed teal, in progress
amber, not started grey; its aria-label reads every gate), the verdict chip, Open; Live cards link to Ads and Stock for the ASIN.
Products already selling without a candidate (Ads products with no `pl_candidate_id`) show in Live. Drag a card to another column, or
use its Move to… menu (keyboard); moving back asks first; a move keeps the status in line (Sourcing/Launch → samples, Live → launched,
Research/Validate → researching) so Today agrees (`POST /api/pl/candidates/[id]/stage`). Parked and dropped candidates hide behind
"Show parked (n)" and only unpark from the menu. Header: Import niches, New candidate (the dialog is now `NewCandidate.tsx`, shared
with Candidates). Phones: one column a screen, swiped, with a strip of column chips to jump. The Candidates table stays as
"Candidates". `/pl` no longer redirects to Candidates; Private label crumbs point at the board.
**Candidate page** (`/pl/candidates/[id]`, `src/components/pl/candidate/`): the detail below the Candidates list is gone (Candidates is
just the table now: 8,649 → 900 px at 1440); `/pl/candidates?c=<id>` answers 308 with the candidate's page (`movedTo()`; the
extension's `#suppliers` anchor survives the redirect and opens that tab). Header: breadcrumb Candidates / name, chips ("All 8
gates passed" or "Gates n/8", "Next: …", its column on the pipeline), Park (secondary; Unpark when parked) and the one primary
action: a launch step it ticks ("Mark samples received"), else a link to the tab and gate that does it ("Chase 1 supplier" →
Suppliers & quotes); the gate bar under it. Tabs (`?tab=`), each mounted only when open and loading its own data: **Overview**
(Gatekeeper in one line a gate with Pass/Check/Fail, linking to that gate; "The numbers": price, landed per unit, profit after ads,
first order, goods + freight from the chosen quote, break-even ACoS; the next action; then Details: notes, name, niche keyword,
category, status, page-one ASINs, Refresh from Keepa, Delete), **Gates (n/8)** (one gate at a time with a stepper, `?gate=0–7` or
`score` for the scorecard and waivers; every field, check, waiver and compliance rule as before; `useCandidate()` holds the
scoring and autosave the old Workspace had), **Reviews** (Gate 4's review miner, pasted and extension-captured, its boxes capped
in height, and each listing's critical reviews), **Suppliers & quotes** (the shared Alibaba supplier table for this candidate,
then its quotes), **Listing** (the Listing Writer, unchanged), **Launch**. `GET /api/pl/candidates/[id]` now also returns the
settings, rate card and ads CPC. Every link to a candidate (Today's steps, ⌘K, Ask Scout, Niches, the supplier table, the Ads
dashboard) goes to the page and, from Today, the right tab and gate. Heights at 1440 for Lens cleaning wipes: Overview 1,758,
Gates 1,226–1,446, Reviews 2,487, Suppliers & quotes 1,379, Listing 2,766 (the Listing Writer's own length), Launch 1,470.
**One launch flow**: the candidate's Launch tab is four steps (`?step=`): Checklist (the old launch checklist, listing ASIN and
budget against Gate 7) → Inbound / stock check (`GET /api/pl/candidates/[id]/stock`: the listing ASIN's stock item per bucket, cover,
its purchases and units inbound, the shipping steps ticked) → Ads launch plan (the Ads launch builder for that candidate, logic
unchanged) → Export bulk file (create and download the sheet). The builder is one component, `src/components/ads/LaunchBuilder.tsx`
(`useLaunchBuilder`, `LaunchForm`, `LaunchPlan`, `LaunchExport`; the same `/api/ads/launch` calls and bulk sheet as before), and
Ads → Launch stays in the Ads menu, rendering it with its product picker. The checklist's "Ads launched" links to step 3. The
Private label menu no longer has Launch checklist: `/pl/launch` redirects to the Launch tab of the candidate most recently worked
on that's launching (samples, launched or a checklist step done), else to the pipeline (today: the pipeline). Help updated
(getting started, Private label, launch checklist, writing the listing). Screenshots: `docs/ui-audit/after/4b/` (gitignored).
Phase 4b done.
Phase 4c, one results table for wholesale products (20 Oct 2026; UI only: no schema, scoring, export or stored-value change).
**ResultsTable** (`src/components/results/ResultsTable.tsx`, TanStack Table + Virtual, DataTable's header look): one default set of
columns on every page (Product = image, title, ASIN, EAN, supplier; Verdict Buy / Check / Skip / Not scored / Error with Dormant,
Waived and Cost overridden under it; Buy price; Sell price; Profit; ROI; Sales / mo; BSR; Offers; Gated Open / Approval / Blocked)
and the rest in a column picker (show, hide, reorder, density, reset; saved per page in `ws.results.columns.<page>`; the pure logic in
`tablePrefs.ts`, tested). Figures mono and right-aligned; sticky header, checkbox and product column; a pinned "⋯" row menu (Add to /
Remove from Shortlist, Re-screen, Product page, Open on Amazon, Copy ASIN); a row click opens the page's drawer (the inline chevron
details are gone). Paging: `virtual` (a run, scrolled in its card), `client` (50 a page) or `server`; on a phone (<640px) every row is
a card (image, title, verdict, profit, ROI, sales / mo, ⋯, Details) 10 a page (phase 5). The VAT basis of the profit figures is one tag above
the table. **ResultsFilterBar** (`src/components/results/ResultsFilterBar.tsx`): search (ASIN, EAN, title, brand), verdict chips Buy /
Check / Skip / Not scored (multi), Profit ≥, ROI ≥, Sales/mo ≥, BSR ≤, Gated any/yes/no, supplier, and More filters (Error, Dormant,
bands, On Shortlist, Waived, Amazon on listing, approval, failed gate, brand, every range's min and max, saved filter sets). The
filters live in the address (`filtersFromQuery` / `filtersToQuery` in `src/lib/filters.ts`, tested; `?verdict=buy,check&profit=3
&bsr=..50000&gated=no`; old `?verdict=pass` still reads), via `useUrlFilters()`. `useResultActions()` holds the star, note, watch,
waiver and cost-override calls the pages share. The bulk bar says Add to Shortlist / Remove from Shortlist / Export selected (xlsx).
Run detail (`src/app/runs/[id]/page.tsx`) is on it: virtual scrolling over every row, EAN groups with their other ASINs, the filters
in the address instead of remembered per run in the browser, the drawer, the full bulk bar (waive, cost, re-screen, export, remove).
Shortlist → Products (`src/components/shortlist/FavouritesTab.tsx`) is on it: 50 a page, its filters in the address beside
`?tab=products`, Remove from Shortlist in the row menu and bulk bar. The old results table and `FilterBar` are gone.
Brand detail (`src/app/brands/[key]/page.tsx`) is on it: `GET /api/brands/[key]` also returns each product's latest result (the
run's row shape); the verdict is the brand map's (default profile; Not scored when never priced); the best offer per EAN and the
latest run sit under the title; Re-screen goes through the new `POST /api/results/rescreen` (`runFromResults()`: results from any
runs as one new run, each on its own offer, default profile). Today's "Apply to sell" step opens the brand at `?verdict=buy,check`.
Products (`src/app/products/page.tsx`) is on it, still paged by the server (`listProducts()` in `src/lib/server/productPage.ts`): 50
a page, 10 on a phone (`?size=`), `?page=` in the address; it returns each product's latest result for the table and drawer. Search,
the plain verdicts (the brand map's priced verdict), brand and supplier (any supplier carrying it) go to the query; the other filters
(profit, ROI, sales, BSR, gated…) are answered by the `product_list` view (phase 5, below). Bought is the page's own toggle. Row and bulk actions: Add to
Shortlist, Re-screen (via `/api/results/rescreen`), Export selected (xlsx, the run export's format), the selection kept across
pages. ⌘K has "Buy products" (`/products?verdict=buy`).
The small comparison tables have the DataTable look: `DataTable dense` (tighter cells, a table at every width that scrolls sideways
instead of becoming cards, no pager or height limit) for the drawer's and product page's Fees by source and Qogita offers (sortable,
cheapest first; the sort is no longer remembered), a purchase's predicted vs actual and Stock → Purchases' accuracy table.
Heights at 1440 / 390, before → after: Run detail 1,296 → 1,296 / 1,464 → 3,383 (on a phone the rows are 20 cards a page instead of
a table scrolled in its own box); Shortlist → Products 1,004 → 1,009 / 1,028 → 1,196; Brand detail (Beter, 90 products) 1,570 → 1,838
/ 6,172 → 4,463 (no longer 1px wider than the screen); Products 1,063 → 1,271 / 9,464 → 2,718. Screenshots: `docs/ui-audit/after/4c/`
(gitignored).
Phase 4c done.
Phase 5, polish (20 Oct 2026). **Products' filters fast**: `product_filter_facts` (migration 20261020000400) keeps what the
results filters read of each product's latest result (the same `toFilterRow()`, `src/lib/server/productFacts.ts`), indexed on
profit, ROI, sales, BSR and approval; the `product_list` view joins it to the brand map, one row per ASIN (newest), with
`facts_fresh` false when the result's `updated_at` has moved on. Products refreshes stale facts first (normally none; the brand
map's refresh also refreshes them when it finishes), narrows in the database, then `matches()` decides as on a run's table.
A combined filter (profit, ROI, sales, BSR, not gated) went from ~4.1 s to ~0.3 s.
**Runs remember their filters again**: `useUrlFilters({ remember })` saves a run's last filters (`ws.filters.run.<id>`, the old key) and puts them back when the run opens with none in the address; filters in the address win, Clear all forgets them.
**Brand detail's drawer** pushes the page aside on wide screens (`xl:mr-[27rem]`, as on Run detail and Products) instead of covering the table's right edge.
**Results on a phone: 10 cards a page** (was 20; Run detail, Brand detail, Shortlist, and Products' server pages, `?size=10`), the pager under them worded Previous / Next (44px) with a page picker ("Page [n] of N"), and a new page scrolls back to its first card.
**My niches on a phone**: each niche is a card (need, its terms, score; SV 360d, growth 180d, average price; flags, shape, status; tap to open its detail), the table from 640px; no sideways scroll at 390px.
**Ads import previews** (a CSV report's rows, a bulk export's campaigns, in the Import sheet) are DataTables (sortable, 25 a page, cards on a phone) instead of hand-made tables; the reading and import calls are unchanged.
**Today's "Add costs"** opens the purchase itself: `/stock/purchases?edit=<id>` opens that purchase's edit dialog (`OrderEditDialog`, exported) with its row marked (each row has `id="purchase-<id>"`); with several missing, the oldest ("Add the first").
**Accessibility (WCAG 2.1 AA)**: axe (`@axe-core/playwright`) on every route (57 views: each tab, the detail pages with a real
record) in light and dark: 103 serious or critical page×rule violations (491 elements) before, 0 after. The causes: `cn()`
(tailwind-merge) read the app's `text-meta` size as a colour, so every small primary button lost its white text (now taught
the size, `src/lib/utils.ts`, tested); teal text was 4.0–4.3:1 on the page and tinted surfaces, so text and links use a new
`--link` token (#276C77 light, 4.5:1+ on every surface; the fill stays the logo's #2F7F8C); links in running text are
underlined (`link` utility, globals.css); inactive tabs at full muted colour; Settings' section list no longer holds a link
inside its tab list; selects, slider thumbs and textareas named; product thumbnails `role="img"`; Yes/No toggles, gate
squares, score bands and sonner's toasts in the soft + ink pairs instead of white on colour. Every control shows a focus ring
(a global `:focus-visible` outline unless the component draws its own). Keyboard: a results or DataTable row is a Tab stop
(Enter or Space opens it), the drawer takes focus when it opens and gives it back on close; the board's cards move with their
"Move to…" menu; menus and dialogs are Radix. On a phone every control is at least 44px (Button, inputs, selects, toggles, tabs,
the "About" InfoTips, the card's Details; checkboxes and switches by a larger tap area). `npm run test:a11y` (Playwright,
`e2e/`, against `next start` of the built app, read only) runs axe in both themes and the phone checks (`e2e/mobile.spec.ts`:
nothing wider than 390px, 44px targets, the primary action on the first screen, the menu drawer closing after a page is
chosen); `E2E_AUDIT=1` writes the full report to `test-results/axe.json`.
**Consistency sweep**: one-off buttons 65 → 0 (`TextButton` link / plain / quiet / danger, `ChipToggle`, `ChipRemove`,
`ListButton`, `StepButton`, `SortButton`, and ToggleGroup for the theme, hunt mode and Yes/No); hard-coded colours 16 → 0
(tokens `--media`, `--overlay`, `--edge-shadow`, `--link`); off-scale font sizes 2 → 0. `src/lib/ui/consistency.test.ts`
fails on any of them coming back. Loading: shaped skeletons (`ui/skeletons.tsx`: TableSkeleton, KpiSkeleton, PanelSkeleton,
FormSkeleton, ListSkeleton) instead of one grey block or "Loading…", with the page header kept. Errors: every ErrorState has
Try again (the given retry, else a reload); `compact` for a failure inside a working page. Empty: a DataTable with no rows
always says so. Forms: Save disabled until something changes (`useDirty`; Ad settings, AI review, keyword lists, Stock and
Private label settings, compliance rules, the rate card, a stock item's details, an Ads product's costs), plain-English
messages under the field (Stock and Private label settings, the rate card's JSON), and a toast naming what was saved.
Every page has a breadcrumb (Today, Settings and Help start at Home) and the browser tab follows it ("Beter · Brands ·
Wholesale · Wholesale Scout"; Today is "Today · Wholesale Scout").
**Phones**: `viewport-fit=cover` with the content clear of the home bar (`env(safe-area-inset-bottom)`), and the menu drawer
closes on any move to another page (a menu item, the logo, ⌘K).
**Speed** (local production build against the server's database, the same run and candidate both sides; ready = data
loaded, median of 5): Today 436 → 202 ms (its facts cached 60 s in `todaySteps()`, dropped by any successful API write in
`handle()`; Later and Done read fresh); Products 388 → 379 ms, and with profit / ROI / sales / BSR / not gated 3,987 → 484 ms;
Run detail (226 products) 469 → 486 ms; Pipeline 258 → 292 ms; Candidate 597 → 574 ms; Ads Dashboard 764 → 747 ms. JavaScript
each page loads (uncompressed): Products 1,504 → 991 KB, Run detail 1,522 → 1,021 KB, Candidate 1,070 → 944 KB, Ads Dashboard
1,377 → 889 KB, Today 739 → 766 KB, Pipeline 809 → 824 KB. How: SheetJS (about 500 KB) loads only when a file is picked or an
export clicked (`src/lib/ui/sheetjs.ts`; the run, product and plan exports, Upload, the DG report, the Ads bulk reader); the
results drawer's details, the candidate page's tabs other than Overview, and the Ads Import sheet and history load when opened
(`next/dynamic`). The Ads AI panels stay in the page (they're on the first screen: lazily, their request waited for their code,
+300 ms). All the app's client JS together: 3,294 → 3,784 KB raw (1,062 → 1,218 KB gzip), more files that load later.
**Dead code removed**: `ComingSoon` (the old placeholder page), shadcn's `ui/table.tsx` and `ui/card.tsx` (the old tables and
cards; DataTable and `panel` replaced them), `SortTableHead`, the pipeline's unused `Dot`, `sharedGet`, and the old results
table's `.table-scroll` / `.sticky-th` CSS. The workspace switcher, the old sidebar and the moved pages' components were
already gone; the redirects stay (`src/lib/moved.ts`, `LEGACY_REDIRECTS` in next.config).
Help no longer describes the old layout (Today, the extension's chips, Shortlist, New run's tabs, the drawer, ⌘K). On a phone a
select keeps its 44px height without overlapping the row below (a NativeSelect's wrapper grows). Screenshots of every route at
1440 and 390, light and dark: `docs/ui-audit/final/` (gitignored; `E2E_SCREENS=1`, `e2e/screens.ts`). What changed in each
phase, old → new addresses, the verdict words and where things are now: [`docs/ui-redesign-summary.md`](ui-redesign-summary.md).
**UI redesign complete** (20 Oct 2026).
**Extension 0.8.0**: the product panel and search results show the app's words, colours and icons (Buy / Check / Skip / Not scored as round chips; the panel lists each gate as Pass / Check / Fail), and candidate links open `/pl/candidates/<id>` (Suppliers & quotes, Reviews or Gate 3 tab) instead of the old `?c=` redirect.

**Supplier comparison** (20 Oct 2026, migration 20261020000500, additive): a candidate's Suppliers & quotes tab has a **List /
Compare** switch (remembered per browser, `ws.quotes.view`). Compare (`src/components/pl/QuoteCompare.tsx`) sets every quote as a
column: supplier, status, ★ chosen; unit price (currency + £), MOQ, next tier; extras (plate/setup, cards, shrink wrap, other) and
the EXW total; freight mode, DDP, freight £; landed per unit (ex import VAT when registered, as Gate 0 takes it), total cash, price
multiple, profit per unit after fees (`econ()` with the quote's landed cost and no ads); production + transit days and the FBA
arrival date if ordered today; samples (status, cost, received); six sample scores (1–5, editable there) with their average and a
note; spec notes. Each row's best value is tinted with a trophy icon and "best" for screen readers (`bestOf`, nothing marked with
one value or a tie of all). A phone shows one supplier at a time (a switch, or swipe the card). **Make this the chosen supplier**
confirms in a dialog listing Gate 0 landed / Gate 7 units old → new; the previous choice goes back to "received"; your own
(manual) values stay unless you tick "replace" (`/apply` takes `overwrite: ["landed","units"]`). New `pl_quotes` columns:
`freight_mode`, `ddp`, `transit_days`, `next_tier_qty`/`next_tier_price`, `extras` (jsonb, quote currency, now part of the landed
cost and duty base), `sample_status`, `sample_received_on`, `sample_scores`, `spec`; all in the quote form too. The quote form now
saves every change made within its 500 ms debounce (it used to send only the last one). Lens cleaning wipes' two quotes were
filled from their notes: both sea DDP; Tina cards $10, plate $0 (waived), 3-year shelf life, 200 sachets a box, samples ordered;
Sophia $90 plate + $55 cards + $15 shrink wrap ($1,610 EXW), production 25 and transit 45 days (the upper ends of 20–25 and
40–45), $2.85 at 1,000, samples received, spec; her currency corrected GBP → USD (the FX of 1.27 already treated it as dollars,
so her landed cost is unchanged). The extras moved out of each quote's calc "other", so both landed costs are unchanged
(£2.73, £3.67).
**Freight options** (migration 20261020000700, additive: `pl_quotes.freight_options` jsonb): up to six per quote, each { mode,
ddp (true / false / null = not said), cost, currency (the quote's or GBP), transit_days, used }; exactly one used (the server
keeps it so). The used option's cost (÷ the quote's FX) is the landed cost's freight (`landedInputs`, `usedFreight`, `freightGbp`),
its transit sets the arrival date, and `freight_mode` / `ddp` / `transit_days` follow it on save. No options: the single fields as
before. The quote form's Freight options editor (Add, Use for landed cost, Remove; using a DDP option turns duty and import VAT
off, a non-DDP one warns). Compare: "Used for landed cost", "Freight cost (used)", and a row per mode any quote offers (cost in its
currency and £, transit, DDP, ★ used), lowest cost marked. Filled: Sophia sea DDP $720 / 45 days (used), rail $830 / 35 days (the
upper end of 30–35), air $2,830 (no transit or DDP in her notes, so "not said"); Tina sea DDP $596 (used). Landed costs unchanged.
 (migration 20261020000600, additive: `pl_candidates.sample_criteria`, `spec_fields`, each
[{ k, label }]): the six sample-score criteria and four spec labels are the candidate's own, edited from **Score labels** in the
Quotes header (a dialog: labels above inputs, "Give it a name" inline, Save waits for a change, Reset to the generic set). Null is
the generic set (build quality / finish, works as described, materials / feel, size / fit, packaging, durability; product size,
materials, box size / weight, shelf life / warranty). Lens cleaning wipes was given the lens-wipe set. A label keeps its key when
renamed, so the scores and notes given under it stay (`checkLabels`, `labelsOf` in `quotes.ts`; `PUT
/api/pl/candidates/[id]/quote-labels`; `/extras` returns `labels`).

## Workspaces

**Wholesale: resell existing listings.** Supplier price lists (CSV/XLSX upload, column mappings
remembered per supplier, Qogita pulled nightly) are screened against Keepa and SP-API in
background runs: gates (compliance, gating, Amazon, sellers, demand, price), a score and a verdict,
with the fee engine on the active rate card, hurdle prices and first-order quantities. Pages: Runs
(results table, filters, drawer), Upload, Check ASINs, Qogita, Sellers (storefront scans), Brands,
Suppliers (a ledger with terms, VAT basis, MOV, ratings, a type: manufacturer / wholesaler /
marketplace seller / retailer, filters by type and Stock only, and each supplier's stock items,
orders and receipts), Favourites, Watchlist (weekly re-checks,
email alerts), Plan (an order plan per supplier from offers), Hunt (Keepa Product Finder for
wholesale), Products, and Tracker (purchases with the app's prediction frozen at purchase,
compared with Amazon's orders, FBA stock and fee estimates from the nightly SP-API sync; stock-item
purchases, Received into a Stock bucket). The extension shows the verdict on product and search
pages, reads competitor stock on request, looks up dangerous goods in Seller Central, captures
Opportunity Explorer niches. (Its manual rank checks were removed in 0.10.0, Step 7.8: WS never fetches Amazon search pages.)

**Business (Settings → Business).** `business_settings`: Launch capital (`launchCapital`, £1,000
default; moved from Private label's `budget` setting by migration 20261017000100) for Gate 7, scorecard
line 9 and the launch budget bar, overridden per candidate by Gate 7's "Capital for this launch (£)"
field (`capital`, `capitalFor()`; the check's label shows the figure and its source). Copy follows the
effective capital too (`gateBlurb()` fills Gate 1's "{capital}", `capitalText()`; the Candidates intro
uses the business figure). Gate 1's review depth (fill.ts reviewsBand) reads the newest third of page one by first_seen
(at least 3 listings; all listings, said in the caption, when > ⅓ lack first_seen), Gatekeeper's bands
and 150/month qualifier unchanged; the caption shows both reads; the check, dropdown labels and
scorecard line 1 say "newest third". A Keepa-filled band saved under the old read is refilled
from the stored ASINs when the candidate is opened (candidateDetail; never over a manual value), so
the candidate list shows the old band for a candidate until it's opened or Keepa-refreshed. The structural "Drop it" verdict names only the structural lines
scoring ≤ 1. Proposals in comments, not applied: max first order from capital × 0.6 ÷ landed (supplierScore.ts maxMoqOf), RFQ tiers from it (quotes.ts). VAT registered (default yes) and rate (20%),
written into every screening profile's fees and applied by loadProfile, and to Private label's
settings (Gate 6: revenue ÷ 1.2, fees ex-VAT with DSF, margins on revenue, VAT payable as info; a
quote's landed cost excludes the reclaimed import VAT). `profitOnVatBasis` is the rule; results store
their basis, input VAT and VAT payable in `fees`; profit, ROI and margin carry a VAT reg. / Non-VAT tag
(results table, breakdown, product page, plan, Tracker, Gate 6). Recalculate all re-screens every
finished run from stored data and lists the 20 biggest profit changes (`recalc_jobs`). The plan and
the Qogita cart show the VAT paid at checkout and the cash needed. Price basis for profit (business setting, mirrored into every profile's scoringPrice): current
Buy Box, 90-day median (new `medianBuyBox90d`, backfilled from stored Buy Box series), 12-month
median, or Conservative (lower of current and 90-day median, the default); no current Buy Box falls
back to the 90-day median. Each result stores `fees.priceBasis` and `fees.at` (profit at the current
Buy Box and at the 90-day median), shown side by side with "Gates use" on the card, the product page
and the extension; the price-regime gate tags a Price spike over 15% above the 90-day median
and no longer re-prices. Screenings on another price or VAT basis show a Stale banner with Re-check
(stored-only re-screen of those results). Qogita: the region (UK/EU) is a
business setting; suppliers "Qogita UK" (GBP, ex-VAT, shipping included) and "Qogita EU" (EUR, ECB
rate; the old "Qogita"), chosen by the prices' currency with a mismatch warning; a UK pull or file
archives the EU offers for its products (`offers.archived_at`, left out of plans and picks) and adds
offer count, pre-order and delivery weeks; the upload page reads Qogita's catalogue export
(`catalogFile.ts`: header row found, GTINs as text, HYPERLINK URLs, price per item with Unit as the
case size).

**Private label: launch your own product.** Candidates are scored through Gatekeeper's eight gates,
a 10-line scorecard and a verdict, with Keepa filling Gates 0–2, Opportunity Explorer captures
(via the extension) filling Gates 3 and 5, the fee engine Gate 6, ads-per-unit derived from the
Ads CPC, and waivers per check or gate. Demand (scorecard line 2 and Gate 2's demand check) is judged
on Amazon's bought-in-past-month when the reference shows it, rank drops otherwise; Gate 2's reference
is picked in a dropdown (default: the longest Keepa history, `reference_pinned` once you pick; a switch
re-runs Gate 2 only, reusing a 7-day Buy Box snapshot) with listing age and a 12-month rank sparkline
from stored series; Gate 0 has a target price band (default £18–35) that its sell-price check and Gate
1's price spread read; Gate 1 lists every page-one ASIN (brand, reviews, rating, bought, price, first
seen) with the two youngest and two least-reviewed marked; each has autosaved notes at the top and can be parked
(shelved with a reason, in a collapsed Parked section; unpark restores its status). Niche Hunt finds niches that already pass Gates 0–1: Direct
mode (one filtered Product Finder query per category, then detail grouped by leaf, an incumbent
check per niche with 3+ qualifying, off-niche incumbents by Keepa category) and Leaf mode (size
each leaf, then detail), with a hard token cap (estimate + 10%). Niche Import (Private label → Niches) reads Opportunity Explorer category
downloads (CSV: header found by "Customer Need", fuzzy column matching, apostrophe negatives,
duplicate niches merged as aliases), scores every niche 0–100 without Keepa (demand, growth, price,
fragmentation, units a product) with flags (spike, fading, low price, high returns, electrical,
regulated, big brand: an editable list in Settings → Private label, heavy/bulky, low units),
shortlists, runs a one-at-a-time Keepa incumbent check on a niche's search terms (up to ~83 tokens: one
Product Finder page a distinct term, up to 3, a term containing another skipped, restricted to the
niche's categories' Keepa roots, merged in turn to 25 detailed; only titles with any of the terms
as a phrase, else all its words within a 4-word window in any order (the matched term shown, phrase
preferred; a window match doesn't count with mat/cover/liner/replacement/holder/"stand only" or in
Feeding Mats), with the niche's Opportunity Explorer
capture's #1–#3 clicked ASINs per search term (deduped, up to 30) detailed first and counted on-niche
("POE top clicked"), not marked Not on-niche by hand (kept on the niche for reruns; the shape recomputed
from stored snapshots, no tokens), none of the off-niche words (editable in Settings → Private label,
`src/lib/pl/offNiche.ts`; cat/dog/toy/game allowed for pet niches, kids/children for Baby Products and Toys & Games, baby for Baby Products,
toy/game for Toys & Games; a term's own words and plurals never exclude) not an accessory for any of the terms ("for", "fits", "compatible with" just before one) and, for a bag/box niche, not in Keepa's Locking Carabiners or Bait Storage and without "dry" in the title count; the 10 best
sellers among them by monthly sold, else sales rank, decide open/contested/dominated; under 5 found
in the category, the same search runs on all of Amazon ("found outside <category>", +11 tokens a
term) and the on-niche products' Keepa categories show as chips; Rerun reuses
the finder list and 7-day snapshots, often 0 tokens) and creates candidates (seeded with the check's
on-niche top 10 as page-one ASINs, the best-converting captured term else the first as niche
keyword, and the average price as sell price); re-importing a category keeps status, notes and
shape. The category is picked from Opportunity Explorer's 25 top-level UK categories (or Other…),
each mapped to the rate card category candidates use for fees. Home has a Niches tile. The Niches table is filtered, flag-hidden,
sorted and paged in SQL (100 a page, 50–500, "showing X–Y of N"), with the summary strip counted
over every niche in scope. A niche sent from Opportunity Explorer (the extension's capture, linked by title = customer need or
alias, latest wins, relinked on every import, merge and re-read; the picker's "Niche only" links it
without any candidate) gets a sortable best search-term
conversion column and a BUYING (a term ≥ 4%) / BROWSE-ONLY (none ≥ 2.5%) chip, plus a reads-only
line under its score; candidates get Gate 3's "best search-term conversion" field and an unscored
eleventh scorecard line (outside the /30 and the verdict). A niche in several categories' downloads (identical search terms and search volume) is
one row with every category (`categories`, shown as chips), its status, notes, shape and ledgers merged,
on every import; the existing data was merged (233 niches across categories, 242 rows folded in). Quotes turns supplier quotes into
a landed cost per unit and total cash (FX, freight, duty, import VAT, inspection), writes it into
Gates 0 and 7, chooses a supplier and generates the RFQ. Supplier Scout (Private label → Suppliers, and a Suppliers section on each candidate): the extension
(0.5.0, `alibaba-parse.js`, selectors in one config, tested on a saved 60-card page) sends an alibaba.com
results page's listings, per click, to a candidate's `pl_supplier_leads` (one per listing URL; a
re-capture updates price/MOQ/sold and keeps status and notes); each is scored 0–100 by
`supplierScore.ts` (price per our unit vs Gate 6's target ex-works, default landed ÷ 1.4, 35; MOQ vs
max, default 1,000, 20; trust 25; relevance 20) with flags (not a factory, unit unclear, MOQ too high,
off product hidden by default, high price) and rescored when the targets change; Copy RFQ fills an
editable template (Settings → Private label, `pl_text_settings`); Add quote starts a prefilled quote;
Home counts the ones to contact. Gate 4's review miner takes pasted 1–3★ reviews per page-one ASIN, a box for every ASIN on the candidate (no cap; reviews for an ASIN not on it are kept: removed from candidate, add it / keep separate) (`pl_review_dumps`), or the extension's
capture from amazon.co.uk review pages (0.4.0: stars, date, title, body, variant, helpful votes over the
pages you click through, sent per click to the candidate with that ASIN, merged by review id, a hand
paste kept until you choose; rendered 1–3★ in Amazon's layout), splits
them, counts complaint phrases locally (stop words, bigrams/trigrams, an editable synonym list; plurals
folded for counting only by `singular()`, each theme shown in its commonest wording, e.g. "clean glasses",
marked under its folded `key`) into a
sortable Themes table, and the theme you pick fills the gate's share and a draft six words; an
optional Claude summary runs only on a click. The Listing Writer (a Listing section on each candidate,
`pl_listing_drafts`, `src/lib/pl/listing.ts`, `src/lib/server/plListing.ts`) writes the title, five
bullets, description, backend terms and a differentiation angle with Claude, only on a click (feature
`pl_listing` in `ads_ai_calls`, cached by input hash), from Gate 4's themes, pick and summary, the
attached POE capture's search terms and the linked Ads product's keyword bank, in an editable brand
voice, and the Listing section's facts (`pl_candidates.listing_brand/_specs/_suitable/_not_for/_avoid`;
brand required; key specs start from the spec field). Competitor brands = the Settings list plus the
page-one ASINs' brands. First-draft rules (`src/lib/pl/listingRules.ts`) are in the prompt and
enforced after the call (brand-first Title Case title cut at a word, promo words out, CAPITALISED
bullet headers, backend terms cleaned of title words/plurals, filler, health/body and not-for words,
claims to avoid, then filled to 200–249 bytes from search terms, bank and uses); the Checks list holds
it to every rule (title within its limit with brand, top term, pack size, Individually Wrapped and top three
uses, first 80 characters, bullets 150–250 answering Gate 4's pick and every real complaint ≥ 4%,
specs and suitable/not-for bullets, three-paragraph description with every spec, backend bytes and
words, claims), and anything failing gets ONE repair call (subject `<id>:repair`, logged and cached
like the first) before the version is saved ("generated + repaired"). No-repetition and spec-strength checks: each key spec in at most 2 bullets, bullet 4 only the specs no
other bullet states, bullet jobs (1 pick, 2 result, 3 size/feel, 4 new specs, 5 suitable/not for), no
3-word phrase in two bullets, no repeated title word but the product noun (a repeated one-word use is
swapped in code for the top search-term synonym, e.g. Glasses → Spectacles), every number/timing from
Key specs or Pack size, backend words linked to the inputs (dropped in code when not; PRODUCT_FORMS
adds other names for the product noun). Performance claims hedged unless Key specs
state them (absolute_claims: streak-free, without leaving streaks, never, always, guaranteed, 100%,
every time); a title word may repeat inside one of the top 3 search phrases (phraseAllowance, one
word between allowed); words inside the pack size phrase ("200 Wipes") or an exact top-3 search phrase
("Lens Wipes for Glasses") don't count toward the repeat limit at all (exemptPositions, first mention
of each); title length is a soft check (`soft: true`, amber warning below 100 characters, no hard
minimum; over the limit stays hard), and only hard failures go to the repair call; backend top-up in code under 200 bytes (search/bank/use words by volume, then
plural/singular variants of nouns, then PRODUCT_FORMS), repair only if still short; each run's calls,
tokens, £, repair reasons and top-up are saved in the version (inputs.run) and shown under Regenerate
all (listingView.lastRun). The old "N of 5 bullets answer a theme" editor note is gone (Checks owns
it). "Needs proof" highlights
performance promises without blocking, once, under its own field. Checked live in the browser: title limit (default 200, per candidate), lead term, ALL CAPS,
promo words, capitalised bullet openers, three bullets on complaint themes, backend ≤ 249 bytes
(cleaned of title words, brands from Settings → Private label, ASINs), compliance claims with
rewrites, and a sortable keyword-coverage table weighted by volume. Per-field Regenerate, Copy all,
a Seller Central flat-file row, and every generation/edit/restore kept as a version. Launch is a 13-step checklist (samples to
first review) moving the status, a budget tracker against Gate 7, and a listing ASIN that links
the candidate to its Ads product and stock item.

**Ads: run and tune Sponsored Products.** Data comes from files (files, or the Ads API pulled in the background, Settings → Amazon Ads; see External dependencies): the
bulk export (.xlsx, primary: campaigns, placements, ad groups, product ads, keywords, negatives,
targets, search terms with the matching keyword) and CSV reports (search term, campaign, the
Campaign Manager grid, daily Campaign and Placement reports). The dashboard is product-first
(tiles, break-even ACoS, profit after ads, days of cover, launch plan, campaigns with placements,
keywords with organic rank sparklines, search terms), with campaigns assigned or archived at the
bottom. Thirteen rules (harvest, negatives, bids, pause, placement, budget, revive, n-gram
negative/winner, stock guard, strong organic visibility, visibility slipping; the last two replaced ranked and slipping in Step 7.8b) raise proposals to approve, skip or snooze; the
approved export as a bulk sheet in Amazon's own column order, as batches that can be reverted
(or discarded when never uploaded: proposals reopen, a launch's plan and phase go back), with snapshots to restore. Also: n-grams, the launcher (Auto/Broad/Exact/PT Create sheet and a
60-day plan), extension rank checks (removed in Step 7.8). Phase 5: bids use a smoothed conversion ((orders + k × product's) ÷ (clicks
+ k), k = 20 in Settings → Ads), shown raw and smoothed in every reason (Bid down, Bid up's ceiling,
Harvest's cap, the launcher's starting bid: the higher of that and the account CPC × 0.8, both shown); each rule has its own lookback window (7/14/30/60 days);
whitelist and blacklist (account and per product: never negatived/paused; negative phrases in new
campaigns and proposed for broad/auto ones); TACoS mode per product (target TACoS → the ACoS it
allows, Ranked −25%, organic share on the tile, a switch suggestion); listing health (ad CTR/CVR vs
the niche; holds Bid up back when poor); the keyword bank (Ads → Keywords and per product: POE,
harvested, n-gram winners, rank-tracked and manual terms; Add as exact / negative queue approved
proposals; feeds the launcher's head terms). Help's first Ads article is "Ads: the playbook" (set up → launch → weekly
loop → 60-day arc → monthly → troubleshooting → the API), linked from the dashboard's empty state
and Home's Ads row. The AI research layer (Claude, on your click only): Explain this product (a cited
narrative per product), Recommend targets (launch and steady ACoS, Apply writes them) and the
monthly review on Ads → Review (per product, account-wide, did applied batches work, three ranked
recommendations mapped to rules; optional schedule on the 1st, off by default). Every call is
logged in `ads_ai_calls` with tokens and £ cost; answers are cached per data hash.
**Harvest destination** (11 Dec 2026, migration 20261211000100, additive: `ads_products.harvest_campaign_id`): Harvest, N-gram
winner and the keyword bank's Add as exact share `harvestDestination` (`src/lib/ads/destination.ts`): the product's Harvest into
campaign (Price, costs and target; an Amazon campaign ID), else its newest enabled Exact campaign (by start date, then first seen).
Paused and archived ones are never used. The choice is stored on the proposal (`entity.destination`) and shown as "Goes to"; with
none, or when the chosen one is paused, the proposal says "No destination", has no changes and can't be approved. This replaces
Harvest's "create an Exact campaign" proposal: new Exact campaigns come from Ads → Launch. A destination that has the term as a
**paused** exact keyword gets a re-enable (`keyword_state` enabled with the proposed `bid`) and no negative; archived counts as absent.
**Apply through the Ads API** (12 Dec 2026, migration 20261212000100: `ads_change_log`, `ads_products.apply_bid_floor/apply_bid_ceiling/apply_budget_cap`,
`ads_proposals.status` gains `applied`): Proposals has **Apply now** per row, a selection column and **Apply selected**, beside Export
bulk sheet (kept as the fallback), a per-item results panel, and a **Change log** tab (`?tab=log`) with a two-step Undo per applied row.
`src/lib/adsapi/sp.ts` is the SP v3 layer (keywords, targets, campaigns, negativeKeywords, campaignNegativeKeywords, negativeTargets:
campaignNegativeTargets: list and `/delete` take the entity's own ID filter (`keywordIdFilter`, `negativeKeywordIdFilter`, `campaignNegativeKeywordIdFilter`, `targetIdFilter`, `negativeTargetIdFilter`, `campaignNegativeTargetIdFilter`; checked against the v3 OpenAPI model after the first live undo of a negative failed with the old `keywordIdFilter` body, 12 Dec 2026), success ids per entity (`negativeKeywordId`, `campaignNegativeKeywordId`, `campaignNegativeTargetingClauseId`), PUT/POST/delete in chunks of 100, 207 multi-status read per item, retry only on 429/5xx honouring Retry-After, at most
3 tries and 30 s a wait). `src/lib/ads/apply.ts` is the pure safety plan: stale check (live vs imported value), bid move ≤ maxMovePct
of the live bid then floor/ceiling, ≤ maxChanges per product per run (rest "waiting"), budget cap (blank blocks budget changes; a
rise over the cap blocked; cuts go), all-or-nothing per proposal; then API items (updates merged per entity; placements merged into
the live `dynamicBidding`; ASIN-text negatives → negativeTargets `ASIN_SAME_AS`). `src/lib/server/adsApply.ts` runs it: kill switch
(`ads_settings.applyEnabled`, absent = off) checked first with no API call, live re-read, phase 1 then negatives only for proposals
whose phase 1 went through, every sent item logged (applied/error, Amazon's message, Amazon's new id for creates), fully applied
proposals → `applied` (held 30 days, `before` saved; stock guard's restore reads it), the local import updated to the applied values,
summary email (`notify("apply_results")`; see Email notifications). Undo: old value via the same PUT (creates: `/delete`), stale if
Amazon's value moved, needs the kill switch on, ignores the bid limits, logged as its own row (`undo_of`/`undone_by`). Not sent through
the API (bulk sheet only): ad-group bids, create_campaign, negative_state, Amazon Business placement, campaign-level ASIN negatives.
Limits UI: Ads → Rules → Ad settings → **Apply**.
After a successful apply, the app's own rows follow Amazon (`followLocally`): bid/state/budget/placement updated (a missing placement row
is inserted), and created keywords (`ads_keywords`, `source='api'`), negatives and ASIN negatives (`ads_negative_keywords`, the ASIN as
text, Amazon's target id as `keyword_id`) inserted under the ID Amazon returned. An undo puts values back the same way; undoing a create
archives the keyword here and removes the negative (`forgetLocally`).
**Automatic applying** (14 Dec 2026, migration 20261214000100: `ads_products.auto_apply` (default false) and `auto_apply_days`
(ISO weekdays, default `{6}` Saturday), `ads_auto_state` (one row: `rules_refreshed_on`, `last_run_on`, `off_reason`, lease), `ads_auto_runs`).
Everything off by default. Three switches: the kill switch (`applyEnabled`, blocks manual and auto), master **Auto-apply**
(`ads_settings.autoApplyEnabled`, Ad settings → Apply; off stops only scheduled runs) and per product **Auto-apply for this product** with
day toggles (Dashboard → Price, costs and target). Only rules in Auto mode are applied. `src/lib/server/adsAuto.ts`: `advanceAutoApply`
(watchdog, every minute) on a due day refreshes the rules from 06:45 UK (waits while the day's daily `ads_api_reports` are pending, until
08:00) and runs from 07:00 UK (`ukMinutes`/`ukWeekday` via Intl Europe/London, so BST is handled), once a UK day, not after 12:00.
`runAuto` calls `applyProposals` per product with `source:'auto'`, a shared `runId`, no per-call email, and guards: `changedElsewhere`
(live ≠ WS's record → `changed_elsewhere`, never sent) and a 7-day cool-off (`coolingSet`: keywords/targets/campaigns with an applied
change-log row in 7 days → `cooling`). Auto doesn't move unsent open proposals to approved. 3+ API errors (failed items, plus distinct
failures before sending) or a rejected token stop the run (later products "not run", phase 2 skipped via `stopAfterErrors`), switch
Auto-apply off and record `off_reason` (shown in Ad settings and Auto runs; switching on clears it). Each run → `ads_auto_runs` (per
product counts: applied, stale, changed_elsewhere, cooling, limit, cap, other, errors, and each proposal's result) and one summary email.
Proposals → **Auto runs** tab (`?tab=auto`, `GET /api/ads/auto-runs`) links each run to its change-log rows (`?tab=log&run=<id>`,
`GET /api/ads/change-log?run=`). Tests: `adsAuto.test.ts` (mocked Ads API in `src/test/adsAmazonMock.ts`).
The product picker on Dashboard, Proposals, Keywords, N-grams and Launch reads `?asin=` (the URL is the
source of truth; picking rewrites it; `useAdsProduct` in `src/components/ads/ProductPicker.tsx`); an `?asin=`
with no ads data is listed as "no ads data yet" rather than the picker showing another product. Keywords
lists launch-only products too (19 Oct 2026: `?asin=B0HM8FBX3T` showed B0H9ZKYYHZ in the picker).

**Stock: track what you hold.** Your own items (stock_items) in three buckets: self-ship and TikTok
FBT are ledgers of movements (received, sale, return, adjustment, transfer); Amazon FBA is SP-API's
fulfillable count and Amazon sales come from the orders sync, never typed. Pages: Levels (items ×
buckets, value at cost, days of cover, status, an item drawer with actions), Movements (filters,
CSV export), Sales (non-Amazon channels, stock-checked, cost snapshot at sale), Orders (every purchase of a stock item: Receive, Edit, Delete),
Reorder ((lead time
+ buffer) × daily demand, 30 days' quantity, Create purchase → the order form), Import (StockPilot's raw
table export or an items CSV, previewed, idempotent). Every purchase links to a stock item: a product-page purchase
finds or makes the item by ASIN from the catalogue (title, image, brand, package data, supplier),
so Tracker, product page and Stock show one record with one Edit (the receipt follows once
received); images come from the catalogue/Ads/SP-API free, Keepa (1 token) last. Record a new order (Levels, and the Tracker): item and
supplier picked or added inline, quantity, unit cost in any currency at a rate, the supplier's
order id and link, ordered/expected dates, tracking; it sits in the Tracker as Ordered and
Receive (the item drawer or the Tracker) puts it into a bucket as a receipt carrying the order.
+ New supplier on the item form, drawer, Receive and the order form. Correcting mistakes: edit or delete
any movement (a sale takes its sale, a transfer both halves, a receipt puts its order back to
Ordered), delete sales, open orders and listings, archive / restore / delete permanently items, bulk
delete and archive, red "negative" chips where a bucket goes below 0, and an audit log
(`stock_audit`, Movements → Audit log). The pill box account's
StockPilot data is imported (3 items). Ads days of cover and the stock guard count every bucket.

## Profit per order (15 Dec 2026)

**Ads → Profit** (`/ads/profit`), read-only against Amazon. Migration 20261215000100: `fin_order_lines` (one row per order item and
event: sale or refund, principal/shipping/giftwrap/tax/promotions/referral/FBA/refund admin/other fees/net, Amazon's signs),
`fin_account_events` (kind: subscription, storage, long_term_storage, inbound, removal, disposal, reimbursement, adjustment, ads,
coupon_deal, fulfilment, reserve, balance, other, unparsed), `fin_payouts` (settlement groups; no bank digits or trace IDs), `fin_sync` (cursor,
pass, backfill, daily, reconnect, lease), `profit_settings` (VAT registered + from date, default not registered from 2026-10-21;
fees_include_vat default true). SP-API **Finances v0** (`listFinancialEvents`, `listFinancialEventGroups`; client buckets finEvents/finGroups
0.5/s burst 30) rather than the 2024-06-19 transactions API: v0's per-item charge/fee/promotion lists by type are documented and stable,
every account-level event has its own list, and event groups give the payouts; v2024 carries the ASIN but its breakdown tree is looser. SKU →
ASIN comes from `amazon_inventory`, `stock_items` and `ads_product_ads`. `src/lib/profit/finances.ts` parses (pure; unknown event lists are
recorded as "unparsed", amount 0, and shown); `src/lib/profit/calc.ts` computes (pure): VAT treatment, order-line profit, ad spend per product
per UK day spread over that day's Amazon.co.uk units (`ads_campaign_daily` via `preferApi`, campaign → ASIN; unmapped spend is an account
cost; days with spend and no orders are loss days), refunds in the week they post (landed cost not given back), product reimbursements to the
product, account costs, weekly and monthly net profit, proceeds vs payouts. `src/lib/server/profit.ts`: `advanceProfit` (watchdog, every
minute) backfills 180 days a UTC day at a time (v0's ServiceFee and DebtRecovery events have no PostedDate, so each is dated to midday of the day read; `fin_payouts.beginning_balance` keeps each settlement's balance brought forward) (each window replaced whole: re-reads never double; the cursor makes it resumable), then from
06:50 UK re-reads the last 14 days once a day; settlements at the end of each pass; a rejected token sets needs_reconnect until **Refresh
now**. Page: tiles (net this month, last month, last 30 days, payouts this month), per product per week with drill-down to orders (losses
red), other channels (marketplace ≠ Amazon.co.uk), account per month and week with reconciliation (proceeds + ad charges deducted + card top-ups/transfers − payouts − unpaid balance change = unexplained; negative settlements aren't payouts), a settlements check (brought forward + events = Amazon's total), account costs per month, landed-cost-missing
and unparsed notices, VAT setting, CSV export (`/api/profit/export?table=orders|weekly`). Help: `content/help/howto/ads-profit.md`.

## Review requests (13 Dec 2026)

Settings → **Review requests** (`?tab=reviews`; help: `/help/howto/review-requests`), migration 20261213000100 (`review_requests`,
one row per order: order id, ASIN, purchase and latest delivery dates, first/last checked, sent_at, status
pending/sent/not_eligible/expired/error, last_error; `review_request_state`: the switch, default off, last run, needs_reconnect, lease).
`src/lib/server/reviewRequests.ts`, called by the watchdog's minute tick: from 10:00 UK (`ukMinutes`, so summer time is handled),
once a UK day, lists Shipped orders created in the last 35 days (`getOrders`, EU endpoint, UK marketplace, paged by NextToken,
≤20 pages; only order id, purchase and latest delivery dates are read), adds new ones, then checks every order not sent or expired
(≤40 s a tick; the next tick carries on): `getOrderItems` once for its ASIN, `getSolicitationActionsForOrder`, and when Amazon offers
`productReviewAndSellerFeedback`, `createProductReviewAndSellerFeedbackSolicitation`. Not offered: `not_eligible` (checked again on
the next run) until 30 days after the latest delivery date (37 after purchase without one), then `expired`; Amazon saying it's no
longer available → `expired`. No filtering of any kind, no custom text. A sent order is never selected or overwritten. Solicitations
calls share a token bucket of 1/s with burst 1 (≥1 s apart); `SpApiClient.request` now honours Retry-After (≤60 s) on 429/5xx and
accepts an empty 201 body. A rejected token (LWA refusal, 401, 403 naming the token) sets needs_reconnect and stops the job until
Run now. Run now works only while the switch is on.

## Review tracker (17 Dec 2026)

Read-only. Migration 20261217000100: `product_reviews_daily` (ASIN, UK day, star rating to one decimal, ratings count, source
keepa / keepa_history), `review_alerts` (rating_drop / low_rating, one per product, kind and day; emailed_at, dismissed_at),
`review_tracker_state`. `src/lib/server/reviewTracker.ts`, called by the watchdog: once a UK day from 10:30, after the review-request
run has finished (at the latest from 12:00), one batched Keepa lookup (`lookupByAsins`, `buyBox: false`, `rating: true`: about 1–2
tokens a product) for every Ads product and any ASIN a review request went to. Today's figures are upserted; every earlier day
Keepa's history covers (`KeepaProduct.ratingHistory`, csv 16, and `series.reviewCount`, csv 17) is filled in with days already
stored kept (the backfill rides on the daily call). No tokens or another failure: the error is kept and it tries again an hour later.
SP-API Catalog Items has no ratings, so Keepa is the source. Pure logic `src/lib/reviews/tracker.ts`: `historyDays` (step function a
UK day), `detectAlerts` (rating down ≥ 0.1; `newLowRatings`: the stars added sum to at most (r₁+0.05)·n₁ − (r₀−0.05)·n₀, flagged when
that can't reach 5·(k−1)+3), `weeklyReviews` (Monday weeks: review_requests sent that week by sent_at, ratings gained and rating change
from the counts at the week's ends), `gainedSince`. UI: **Reviews** on each product in Ads → Dashboard (`ReviewsPanel`: rating, count,
90-day sparklines, 8 weeks of requests vs ratings, alerts with dismiss, the correlation-not-match note); Settings → Review requests
tile "Reviews gained since requests started" (own products only: Ads products; wholesale ASINs a request went to are tracked but their ratings are the whole listing's, so not totalled); Today's next steps carry each open alert (`ads:review-alert:<id>`). Email: one digest of
unemailed alerts per run via `notify("review_alerts")`. `GET /api/reviews/tracker?asin=` / without asin (Settings);
`POST {action:"dismiss",id}`, `{action:"run"}` (takes today's snapshot now).

## Keyword finder (18 Dec 2026)

Read-only against Amazon. Access checked on 12 Dec 2026: one `GET_BRAND_ANALYTICS_SEARCH_QUERY_PERFORMANCE_REPORT` for B0H9ZKYYHZ
(week 29 Nov – 5 Dec, UK) was accepted (202) and DONE within 30 s with 56 queries, so Brand Analytics (Brand Registry) works for this
account. Migration 20261218000100: `kw_sqp_weekly` (ASIN, BA week from Sunday, query: volume, score, impressions/clicks/cart
adds/purchases in total and the ASIN's, shares as percentages, median prices), `kw_top_terms` (week, search term, click rank 1–3,
clicked ASIN and title, click and conversion share), `kw_recommendations` (ASIN, keyword, match type, rank, suggested bid and range;
replaced on each refresh), `kw_reports` (every BA report asked for: kind sqp/top_terms, ASIN or '', week, status, rows, error),
`kw_finder_state` (lease, errors, `recs_fetched` per ASIN). `src/lib/server/keywordFinder.ts`, called by the watchdog: checks open
reports (each at most once a minute, five a tick), asks for one missing report a tick: SQP per Ads product for the last 8 complete
weeks newest first (`lastCompleteWeek`: the Saturday at least 2 days back), then Top Search Terms for the latest week once its SQP has
settled. A CANCELLED report (no data) or FATAL is final for older weeks; the latest week is asked again after a day. Top Search Terms
(the whole UK marketplace) is streamed (`SpApiClient.reportStream`, gunzip, `TopTermsScanner`: flat objects, string/escape aware) in the
background (row PROCESSING; read again if stuck over 2 h) and only the rows for wanted terms kept (SQP queries, ad search terms, recommended
keywords). Amazon Ads `POST /sp/targets/keywords/recommendations` (KEYWORDS_FOR_ASINS, v5 media type, v4 if refused;
`src/lib/adsapi/recommendations.ts`; v5's bids are in pence, seen live, converted to pounds; v4's units unverified): one product a tick, once a week each (an error waits the week too). Pure logic
`src/lib/keywords/finder.ts`: `parseSqp`, `parseKeywordRecs` (v5 `keywordTargetList`/`bidInfo` or a flat list), `termWindows` (7/30/60
days ending yesterday; API daily rows, plus import ranges only when inside the window and before the API's first day; ASIN search terms
out), `markKeyword` (targeted with live match types / negative / harvested / new), `buildFinder`. UI: **Ads → Keywords**
(`src/app/ads/keywords`, replaces the old redirect to Search terms → Keywords): product picker, window toggle, mark filter, source chips,
search; columns keyword, source, mark, searches/wk, BA impressions/clicks/cart adds/purchases (mine of total, share), ad impressions,
clicks, orders, ACoS, Amazon rank, suggested bid, top 3 clicked ASINs. Sources notice at the top (SQP weeks covered, Top Search
Terms week, ad search terms' first and last day, recommendations fetched). Row and ticked-row actions (19 Dec 2026), nothing sent to
Amazon: **Add as exact** (`finderAddExact` → `queueExact` in `adsKeywords.ts`, shared with the keyword bank's Add as exact): an
approved `harvest` proposal (grp "keyword finder", key `bank:exact:<asin>:<term>` so the bank and the finder queue a term once) in the
harvest destination at Amazon's suggested bid (exact match type's, else best-ranked; the bank's formula when none), clamped to the
product's Apply floor/ceiling else the account's (`exactBid`); approved because a rules refresh deletes open proposals it didn't raise;
it goes out by Apply now or the bulk sheet. **Add to listing keywords**: migration 20261219000100 `listing_keywords` (asin, keyword,
norm, source), shown as **Listing keywords** on each product in Ads → Dashboard (`ListingKeywordsPanel`: add, remove, copy, download
.txt via `GET /api/ads/listing-keywords?asin=&format=txt`); the Amazon listing isn't touched. **Too broad?** (`tooBroad`,
`negativeBlocks`, `keywordReaches`): each negative phrase/exact of the product's campaigns with the searches it blocks that had SQP purchases
(any stored week) or ad orders (any stored day), each marked still reached (a live keyword in a campaign without the negative can match it:
the usual routing) or lost; routing-only negatives are folded away. Top Search Terms rows are de-duplicated by term and click rank
before storing (Amazon repeats some rows; the first read of 29 Nov failed on that). `GET /api/ads/keyword-finder` (status) / `?asin=`; `POST {action:"recs"|"exact"|"listing",asin,keywords}`,
`{action:"run"}`. Help: `ads-keyword-finder`.

## Email notifications (20 Dec 2026)

One mailer, `src/lib/server/email.ts` (`sendEmail`, never throws): SMTP through nodemailer when `SMTP_HOST`, `SMTP_USER` and
`SMTP_PASS` are set (port `SMTP_PORT`, default 465 with implicit TLS; `rejectUnauthorized`, servername = host, TLS ≥ 1.2), falling back
to 587 STARTTLS (`requireTLS`) only on a connection-level error (timeout, refused, reset, unreachable) and remembering that until
restart; else Resend (`RESEND_API_KEY`). Every subject gets `[WS] `; `ALERT_EMAIL_TO` (comma-separated), `ALERT_EMAIL_FROM` else the
SMTP user. Error text is scrubbed of the SMTP user/password and the Resend key. Sign-in links still call `sendEmail` directly (to the
address asked for). On top, `src/lib/server/notify.ts`: kinds auto_run, apply_results, review_alerts, system, watchlist (plus hijacker, the listing watch's, and
listing, a placeholder), each switchable in **Settings → Notifications** (`notify_settings.enabled`, missing = on; `instant`: kinds sent at once even with the digest on, hijacker by default); a
daily digest (one email from 18:00 UK of everything queued as `digest`; switching it off flushes the queue on the next tick); every
send logged in `notify_outbox` (sent / failed / gave_up / digest / digested). A failed send is retried by the watchdog
(`advanceNotify`) after 10 min, 30 min and 2 h, then `gave_up` and listed under Failed sends. System problems (`notifySystem`, deduped
per key for 24 h): Ads token rejected (`markNeedsReconnect`), SP-API token rejected (profit, review requests), profit pull error, an
Ads report failed or given up, the daily Ads pull not starting, auto-apply switching itself off. Callers: adsAuto `emailSummary`,
adsApply `emailRun`, reviewTracker `emailAlerts` (marks `emailed_at` when sent or queued), watchlist `sendDigest`. **Send test email**
(`POST /api/notifications {action:"test"}`) sends now, whatever the switches, logged and not retried. `GET /api/notifications`
(mailer kind, port, recipient count, never values), `POST {action:"save",enabled,digest}`. Migration
`20261220000100_notifications.sql`. Help: `email-notifications`.

**Active mailer: Resend** (21 Dec): `RESEND_API_KEY`, `ALERT_EMAIL_FROM=alerts@notify.dgr8cali.co.uk` (domain verified in
Resend), `ALERT_EMAIL_TO`; a test email from Settings → Notifications reached the Gmail inbox. The `SMTP_*` settings were removed from
the server: Netcup blocks outbound mail ports (from the host, `mail.dgr8cali.co.uk` timed out on 465 and 587 on 20 Dec), and Resend
sends over HTTPS. The SMTP path stays in the code and would be preferred again if `SMTP_HOST/USER/PASS` were set.

## Backups (15 Jan 2027)

Step 8.0. Scripts in `infra/backup/`, run on the server by user systemd timers (`infra/backup/install.sh`; linger is on, no sudo); restore steps and the offline secrets list in `docs/RESTORE.md`; help page `/help/howto/backups`.

- **Nightly, 03:15 UK** (`ws-backup.timer`, `nightly.sh`, nice 19, idle I/O): `pg_dump` (custom format) of `postgres` and `_supabase` run inside the live `supabase-db` container (never stopped), `pg_dumpall --globals-only` (roles), the Postgres config volume `/etc/postgresql-custom` (pgsodium's root key; checked present), row counts of every public table plus auth.users, storage.objects and cron.job taken just before and after the dump, and the config files: WS `.env` and `.cron.env`, the crontab, `~/supabase` (env, compose, volumes except the database data), the storage files, Caddy, fail2ban, KaliStudio's systemd units, `kalistudio-apply-schedules`, `~/kalistudio/web.env`, `~/kalistudio-shared` and `~/kalistudio-data`. Not `~/kalistudio-slots` (revisit at KaliStudio launch), not `~/.config/ws-backup`.
- **Offsite**: restic 0.16.4 (apt) to Cloudflare R2 bucket `dgr8cali-backups` (EU jurisdiction), prefix `restic/`, encrypted with a password kept offline. Bucket lock rules (7 days) on `restic/data/`, `restic/snapshots/`, `restic/keys/`, `restic/config`: nothing there can be deleted or overwritten for 7 days, even with the keys (tested: DELETE → 409 ObjectLockedByBucketPolicy). Retention: `forget --keep-within 8d --keep-daily 7 --keep-weekly 4 --keep-monthly 6`; `prune --max-unused unlimited` and `check --read-data-subset=5%` on Sundays only, so prune only removes packs older than the lock (a 409 there is a warning, not a failure).
- **Local copy**: the same set as one `ws-YYYY-MM-DD.tar.zst` in `~/backups`, kept 7 days (the old `backup.sh` crontab line, 02:30 Berlin, public/auth/storage only, 14 days, is retired).
- **Reporting**: each run POSTs to `/api/cron/backup-report` (CRON_SECRET) into `backup_runs` (kind r2, local or restore_test; ok, warning or failed; snapshot, bytes added, total, duration, detail). The watchdog emails a failed latest run, a newest good backup older than 36 h, or a restore test not passed for 35 days (notify kind **Backups**, always instant, once a day per problem); Today shows the same as System steps. "None recorded yet" is a Today line only, not emailed.
- **Restore test**: `ws-restore-test.timer`, first Sunday of the month 04:30 UK (`restore-test.sh`): the newest R2 snapshot restored into a scratch container from the same image with no network, the config volume copied in before it starts, roles then `pg_restore`, every table's restored count checked to be within the before/after counts, the vault decrypted, the time taken recorded; the container and the plaintext files removed. Failure is emailed and on Today.

## Market share (12 Jan 2027)

Step 7.9. Migration `20270112000100_market_share.sql`: `ads_campaign_daily.top_of_search_share`,
`ads_connection.ads_account_id`, `ads_share_reports` (one v1 report per Sunday–Saturday week, one pending at a time)
and `ads_search_term_share` (week, normalised term, share in %, rank, the raw value).
- **API findings (13 Dec 2026, register rows `ads.v1.impression-share`, `ads.v1.reporting-limits`,
  `ads.v1.advertiser-accounts`, `ads.sp-campaigns.top-of-search`, `api.ads-reporting-v3` now confirmed)**: the share
  is in Ads API v1 only (`metric.impressionShare`, `metric.impressionShareRank`; SP, SB, Full-Funnel; UK included),
  account-wide per search term (incompatible with campaign, ad group, product, placement, hour); v3 has no impression
  share report. `topOfSearchImpressionShare` is in v3 spCampaigns (a campaign figure). Retention 24 months (week:
  up to 15 months a report). Refresh frequency and the PERCENTAGE scale aren't documented.
- **Pull** (`src/lib/adsapi/v1reports.ts`, `advanceImpressionShare` in `src/lib/server/marketShare.ts`, run from
  `advanceAdsPulls` each watchdog minute): finds the advertiser account holding the UK profile
  (`/adsApi/v1/query/advertiserAccounts`), asks `/adsApi/v1/create/reports` for one week (GZIP_JSON, SP filter),
  checks `/retrieve/reports` once a minute (2-hour give-up), downloads the pre-signed parts, reads the scale from the
  file (all ≤ 1 → fraction ×100) and stores per normalised term. Newest week first until 13 are held; a failed or
  refused week waits a day (Pull now skips the wait). Both client id headers are sent (the docs disagree on the name).
  The campaigns report asks for `topOfSearchImpressionShare`; on a 400 it retries without it, then with the core columns.
- **Step 7.9a (13 Jan 2027, migration `20270113000100_job_status.sql`)**: v1 wants exactly one time dimension per
  report (400 / 400016 without one). The fields start with `dateRange.value` (`SHARE_TIME_FIELD`): one row per term
  for exactly the requested Sunday–Saturday week. Not `week.value`: its start day isn't documented, so a Sun–Sat
  request could split across two week buckets whose shares can't be added. The migration deletes the weeks refused
  with 400016 so they're asked for again at once. `v1Error()` keeps the HTTP status, Amazon's code and its message
  (plain body, `{error:[…]}` or a 207 error list). **Job logging**: `amazon_job_status` (one row per job:
  `market_share`, `brand_analytics`, `keyword_recs`; RLS on, no anon access) holds the last tick's time, outcome,
  HTTP status, Amazon code, message, retries and next retry time (`recordTick`/`touchTick` in
  `src/lib/server/jobStatus.ts`, never throws). `ads_share_reports` and `kw_reports` carry `http_status` and
  `amazon_code`; share reports also `retries` and `last_outcome`. A 429/5xx backs off with Amazon's Retry-After or
  1, 2, 4 … minutes (max 1 hour, `retryDelayS`), and the tick in between records "waiting to retry" without calling
  Amazon. The SP-API client's own retries are reported through `onRetry` and counted on the Brand Analytics row.
  The status line (`jobLine` in `src/lib/jobStatus.ts`) is on Market share and Keyword finder.
  First live run (13 Dec 2026): Amazon accepted the report and finished it in about 5 minutes, but 0 rows were stored
  and nothing said why. The done tick now logs the file's row count and field names (names only). A file whose rows
  WS can't read fails the week (asked for again) instead of holding it as done. `adProduct` "SP" is accepted as well
  as "SPONSORED_PRODUCTS", and flat names (`searchTerm`, `impressionShare`) are read too. Migration
  `20270113000200_share_empty_weeks.sql` asks for the 0-row weeks again.
  The next week (6 Dec) showed why: 59 rows in the file, all dropped as "another ad product". The report's filter
  already asks for SP only, so the parser now drops only rows plainly for Brands or Display and logs the `adProduct`
  labels it saw. Migration `20270114000100_share_empty_weeks_again.sql` asks for the 0-row weeks again.
  Result: 13 weeks held, 8 with terms (18 Oct–6 Dec 2026; 13 Sep–11 Oct came back as empty files). The scale is a
  percentage (25 = 25%). The Sponsored Products label is "Sponsored Products" (with a space: why the first filter
  dropped every row). `ads_share_reports.ad_products` and `file_rows` keep each file's labels and row count
  (migration `20270114000200_share_labels.sql`). The filter keeps `SP_AD_PRODUCT` and the docs' SPONSORED_PRODUCTS;
  for anything else, it drops only Brands/Display rows. Register row `ads.v1.impression-share` records both.
- **Ranking and product targets (14 Dec 2026)**: terms are ranked by the product's ad impressions on them (last 4
  weeks), then by SQP search volume, then by paid share, not by raw share. ASIN "terms" (product targeting matches,
  `isProductTarget`) are kept out of the terms, summary and insights, and listed under "Product targets" (panel) and
  `product_targets` (get_market_share). The table has an Ad impressions column.
- **Brand Analytics "not published yet" (14 Dec 2026)**: Amazon's FATAL for a week is treated as not published
  until 7 days after the week closes. Day 1 is the Sunday after it (`daySinceClose`, `BA_GRACE_DAYS`). WS asks again
  every 24 hours (`needsReport`, also for a week that's no longer the newest). The status line says "waiting for
  Amazon (day N of 7)" with the next try, between tries too. A FATAL on day 7 marks the week failed ("still FATAL
  7 days after the week closed"). WS failing to read a file ("Reading the report: …") keeps the old rule.
  Each report's next try follows its own schedule (`nextTryAt`): SQP on the first tick 24 hours after its request,
  Top Search Terms at the next 02:00 UK after that (its night window, BST-aware). The line names each report with its
  next try; the job row's next try is the soonest.
- **Ads account not shared (24 Dec 2026)**: every failed Ads call goes through `adsRefusal` (src/lib/server/adsConnection.ts). On a 401
  it checks `GET /v2/profiles` once per run: login refused = reconnect, as before; profile missing = `ads_connection.not_shared_at` is set;
  profile present = the 401 is that call's own error; check failed = nothing changes until the next run. While not shared, pulls stop and
  nothing is written (`adsSession` throws, `call()` in adsapi/sp.ts refuses a run already going), Auto-apply and dayparting stay on but
  wait, and nothing stored is deleted. Settings and the top bar say "Account not shared"; one email per start. It clears by itself:
  the pulls' tick checks at most every 15 minutes, and opening Settings → Amazon Ads checks too. A reconnect or profile switch clears
  `ads_account_id`; market share looks it up again or is skipped with the reason. Rule `ads.profiles.selected-accounts`.
- **One key per search term (14 Dec 2026)**: `normTerm` (src/lib/ads/lists.ts), the merge key for market share,
  SQP, Top Search Terms, ads search terms, keywords and reverse ASIN, now applies Unicode NFKC and strips zero-width
  and other format characters (\p{Cf}) before lower-casing, removing punctuation and collapsing spaces. The 2-pack's
  two "dog seat belts for cars uk" rows were two searches: "seat belts" (391 impressions) and "seatbelts" (27),
  plain ASCII both. They stay apart.
- **View** (`marketShare()` in `src/lib/keywords/marketShare.ts`, pure; product page → Keywords → Market share;
  `/api/products/market-share`): terms are the product's SQP terms with impressions in the latest week, its ad search
  terms of the last 4 weeks and its live keywords, merged by `normTerm`. Paid share is 0 for a stored week without the
  term. Organic = SQP impression share − paid. Top of search = the impression-weighted share of the product's
  campaigns that matched the term. Summary weighted by searches (ad impressions without Brand Analytics), 13-week trend.
- **Insights**: Ads carry you (paid ≥ 10%, organic < 5%); Organic strong (purchase share ≥ vis_strong's
  `minPurchaseShare`, paid ≥ 10%, an exact keyword); Under-exposed winner (4-week conversion ≥ the search's with ≥ 10
  of your clicks, paid < 5%); Losing the top slot (a campaign's top-of-search share down ≥ 20 points week on week).
  The guard is vis_strong's `minAvgShare` (same setting), on the 4-week average SQP impression share (paid without
  BA). **Propose a bid** (`proposeUnderExposed`): live keywords on the term +15% via `limitBid` as open `bid_up`
  proposals in group "Market share", else `queueExact` origin `market_share` (open). `PROPOSE_ONLY_GROUPS` in
  `adsAuto.ts` keeps Market share and Reverse ASIN out of Auto.
- **No Brand Analytics**: paid share only with "Brand Analytics unavailable for this brand – needs Brand Registry".
- MCP: `get_market_share(product)`, read-only. Help: content/help/howto/market-share.md.

## Visibility rules replace the rank rules (11 Jan 2027)

Step 7.8b. No migration. `RuleId` drops `ranked`/`slipping` (now `LegacyRuleId`, labelled "(rank checks, removed)" in
`RULE_LABEL` so their old approved, exported and applied proposals still read; open ones are dropped at the next
refresh as no rule raises them; saved settings for them are ignored by `mergeRules`) and adds:
- `vis_strong` "Strong organic visibility — ease off": exact keywords only; the search's SQP row in each of the last
  `weeks` (2) weeks, consecutive, ending at the product's latest stored week, with impression share ≥
  `minImpressionShare` (10) and purchase share ≥ `minPurchaseShare` (10); bid −`step` (20%, ×1.25 in TACoS mode).
- `vis_slipping` "Visibility slipping": terms = `trackedTerms` of the latest week (top `topTerms` (10) by volume with
  impressions, plus pins); latest share ≤ (1 − `drop` 30%) × the average of up to `avgWeeks` (4) earlier weeks (at least
  2 usable); every live keyword with that text (any match type) +`step` (10%); held when the campaign was out of
  budget on ≥ Budget's `hitDays` of the last 14 days.
- Both: `RulesInput.visibility` from `visibilityInput()` (`kw_sqp_weekly` incl. `impressions_total`, last 9 weeks, and
  `kw_visibility_pins`); a product with live keywords and no rows gets the note "no Brand Analytics data … skipped";
  a week under `minQueryImpressions` (50) search impressions never counts; bids through `limitBid` with
  `RuleProduct.limits` (Apply's product floor/ceiling, else the account's, and the move limit; `DEFAULT_LIMITS` when
  missing); `entity.evidence` holds the shares by week, shown as a small table under the reason on Proposals.
  Propose mode by default. Bid priority on one keyword: pause, bid down, vis_strong, vis_slipping, bid up, revive.
- **Guards** (same day, migration `20270111000100_proposal_dismissed.sql`): `minAvgShare` (1%) on both rules: the
  search's average impression share over 4 weeks (`AVG_WEEKS`; slipping: its `avgWeeks` before the latest) under it →
  note "share too small to act on"; slipping needs all `avgWeeks` weeks stored for the product and usable for the
  search → "needs 4 weeks of history". `RulesResult.guarded` lists each held search's keyword ids and reason
  (`runGoalRules` passes it through); `refreshProposals` dismisses those still-open proposals (`guardDismissals`,
  status `dismissed`, `dismiss_reason`) instead of deleting them; approved ones are left alone. `dismissGuardedNow()`
  does only that.

## Search visibility (10 Jan 2027)

Step 7.8, replacing "organic rank". Migration `20270110000100_search_visibility.sql`. Docs re-checked 13 Dec 2026: Report
type values: Analytics (updatedAt 2026-11-18): SQP has no rank field (rank fields exist only in Market Basket and Search
Terms); the `asin` option is a space-separated list with a 200-character limit (18 ASINs = 197 characters). Ads v3
columns (CDN markdown of the Ads docs): `topOfSearchImpressionShare` exists only for spCampaigns, sbCampaigns and
sbTargeting, **not spSearchTerm**, and search term reports only include searches with at least one click. Register rows
`ba.sqp.asin-option`, `ba.sqp.fields`, `ads.sp-search-term.columns`, `policy.no-search-pages` (plus `ba.search-terms.periods`
updated). Nothing is sent to Amazon.
- **No scraping**: AGENTS.md "# No scraping"; `lib/noSearchPages.ts` (`isSearchPage`) and `noSearchPages.test.ts` scan src,
  scripts, infra and extension for any Amazon search-page URL (`/s?k=`, `/s/`, `field-keywords`). Removed: the extension's
  `ranks.js`/`rankread.js` and Check ranks (0.10.0), Track rank in the keyword bank (`action: "track"` → 410),
  `POST /api/ads/ranks` (410), `/api/ads/ranks/keywords`, `recordRanks`/`setRankKeyword`. Seller links now use
  `/sp?seller=` (not the `/s?me=` storefront search). Saved checks stay (keyword bank's "Last rank check").
- **Data** (`keywordFinder.ts`): SQP for `sqpAsins` (ads_products ∪ guard ASINs, own-brand by `watchSettings`; a set
  type wins), 13 weeks, `sqpBatches` packs ASINs into requests of ≤ 200 characters (asserted before each request);
  `kw_reports.asins` and `asin_rows` (rows per ASIN; legacy rows backfilled). One request a tick as before. After
  each SQP week is stored: `checkVisibility(week)`; when the latest week has settled: `sendVisibilityDigest`.
- **Item 0 (7.7 housekeeping)**: report files are never written to disk (`reportStream`: fetch → gunzip →
  StringDecoder → scanner; the container's writable layer was 4.1 kB and /tmp 4 KB on 13 Dec, disk 176 G of 251 G
  used). Top Search Terms is requested, polled and read only 02:00–05:00 UK (`inTopTermsWindow`), due from the Monday
  after the week (`topTermsWeeks`). Low priority in-process (`lib/server/lowPriority.ts`): `makePacer` sleeps as long as
  it worked after every 8 MB (≤ half a core), since `nice` on the one Node process would slow the app; `measureRun`
  saves `peak_rss_mb`, `cpu_ms`, `wall_ms`, `paused_ms` on the report row. Local run of a 1.14 GB (67 MB gzipped,
  4M rows) synthetic file: peak RSS 138.5 MB (flat), scan buffer 64 KB, CPU 6.3 s over 11.3 s wall, 5.6 s paused.
- **Pure** `lib/keywords/visibility.ts`: `sqpBatches`/`asinOption`, `trackedTerms` (top 20 by volume with impressions,
  plus pins), `visibilityScore` = Σ(volume × impression share) ÷ Σ(volume), `arrow` (< 0.1 pt same), `visibilityAlerts`
  (pinned impression share down ≥ 30%; purchase share ≥ 1 → 0, a missing term counts as 0), `weekOf`, `bigAdChange`
  (state/create always; bid, budget, placement ±30%), `markersFor`.
- **Server** `lib/server/visibility.ts`: `visibilityView` (13 weeks, terms with series, listing match via storedContent,
  ads keywords with match type and bid, markers from `listing_changes` and applied `ads_change_log`, 35 days of alerts),
  `kw_visibility_pins`, `kw_visibility_alerts` (only for the latest week or the one before, both weeks covered by DONE
  reports, so the backfill raises none), `visibilityFacts` (Today `ads:visibility:<asin>`, one line per product),
  notify kind `visibility` (default off; once a week via `kw_finder_state.visibility_digest_week`).
  `GET/POST /api/products/visibility` (pin, unpin, seen).
- **UI**: `components/products/VisibilityPanel.tsx` at the top of the product page's Keywords tab, with the label
  "Amazon doesn't share organic rank. This is your share of search impressions, clicks and purchases from Brand
  Analytics."; `Sparkline` takes `markers`. MCP: `get_visibility` (read-only). Help: howto/search-visibility.

## Reverse ASIN keywords (9 Jan 2027)

Step 7.7. Migration `20270109000100_reverse_asin.sql`. Docs re-checked 13 Dec 2026: the Brand Analytics reports attributes
page now redirects (301) to Report type values: Analytics, whose Amazon Search Terms section lists the same fields
(no `clickedItemName`, still read if present), adds "limited to approximately 12 million items" and "can only be
requested"; WEEK = Sunday to Saturday is unchanged; the schema says shares are fractions. Register rows
`ba.search-terms.fields`, `ba.search-terms.periods`, `api.reports` (createReport 0.0167/s burst 15, getReport 2/s burst
15, getReportDocument 0.0167/s burst 15). Nothing is sent to Amazon.
- **Data** (`keywordFinder.ts`): Top Search Terms for `topTermsWeeks` (the latest closed week from 08:00 UK the Sunday
  after it, and the 11 before), newest first, one request a tick after the SQP queue, `assertWeek` before every
  request; a week Amazon hasn't published is asked again after a day. One file read at a time (the others wait as
  DONE). `TopTermsScanner` keeps a row when its term is wanted (SQP queries, ad search terms, ads keywords, rank-tracked
  keywords, recommendations) or its clicked ASIN is yours, tracked or suggested; `maxBuffered` stays a chunk plus one
  row. `kw_reports.bytes` (the downloaded file) and `scanned` (rows read); weeks read before 7.7 (no `scanned`) are read
  once more. Status: `finderStatus().ba.topWeeks`, shown on the Reverse ASIN tab.
- **Pure** `lib/keywords/reverseAsin.ts`: `assertWeek`, `topTermsWeeks`, `reverseAsin` (top-3 terms, week on week, your
  rank, targeting match types, `inListing` over title, Item Highlights, bullets and backend), `opportunities` (tracked
  competitor conversion share ≥ 10%, not targeted, not in the listing, not dismissed; by search frequency rank),
  `defenceAlerts` (a non-own ASIN newly in the top 3 on the product's top 10 converting terms, or the product dropping out).
- **Server** `lib/server/reverseAsin.ts`: `reverseAsinView`, `keywordOpportunities`, `addOpportunityProposals`
  (`queueExact` origin `reverse_asin`: an open harvest proposal, grp "Reverse ASIN", key `bank:…` so a rules refresh
  keeps it; `adsAuto` never applies grp "Reverse ASIN"), `dismissOpportunity` (the listing optimiser's
  `listing_term_dismissals`), `checkDefence` after each week is stored (only newest vs the week before),
  `kw_defence_alerts`, `defenceFacts` (Today `ads:defence:<asin>`), the Competitors digest (`emailDigest` adds unemailed
  defence alerts, also sent with nothing tracked). `GET/POST /api/ads/reverse-asin`.
- **Amazon Ads suggestions for a competitor**: a one-off probe on a watchdog tick (`competitor_recs_probe` in
  `kw_finder_state`): KEYWORDS_FOR_ASINS for one tracked or suggested competitor. If Amazon answers, "Amazon Ads
  suggestions" can be fetched per competitor (`kw_competitor_recs`); if not, the panel says so and it's skipped. The
  deprecated v2 `/sp/asins/suggested/keywords` isn't used.
- **UI**: `components/ads/ReverseAsin.tsx`: Advertising → Keywords → **Reverse ASIN** (`?tab=reverse-asin`; any ASIN,
  compared with the picked product; then Opportunities and Defence), Competitors tab → **Keywords it wins**. Every view
  says "Amazon's top-3 clicked products only. Positions below 3 and ad-only wins aren't shown." MCP:
  `get_reverse_asin`, `get_keyword_opportunities` (read-only; search terms as untrusted_text). Help: howto/reverse-asin.

## Register sources, AI model per job, score fixes, competitor tracker (8 Jan 2027)

Step 7.5. Migration `20270108000100_competitors_and_ai_models.sql`. Sources checked 13 Dec 2026. Nothing is sent to Amazon.
- **Register**: every row has `confirmed` ("confirmed", "partly confirmed (…)", "not confirmed (…)"), shown as a chip in
  Settings → Amazon → Rules we depend on and as a column in docs/AMAZON_RULES.md. Backend 249 bytes (UK forum staff
  answer citing help 10471), the review-request window (Solicitations setup page) confirmed; reimbursement windows
  partly confirmed (US announcement; UK page G200213130 needs a login); `api.ads-reporting-v3` not confirmed: the Ads
  API release notes RSS (100 items, 7 May–10 Dec 2026) has no deprecation entry. New rows:
  `api.pricing-competitive-summary` (0.033/s, burst 1, 20 ASINs), `api.pricing-item-offers-v0` (0.5/s, burst 1),
  `api.catalog-items` (2/s, burst 2, 20 identifiers), `ai.anthropic-prices` (platform.claude.com pricing page).
- **AI model per job** (`lib/ai/prices.ts`: the one price table, input/output/cache read/5-minute cache write per
  million; `ads/ai.ts` and `supplierSearch/extract.ts` both use it). Wrong before: Sonnet 5.5 at $3/$15 (is $2/$10),
  Opus 5.5 at $5/$25 (is $4/$20), cache reads at 10% (5% on both); the stored Opus $5/$25 overrides were removed by the
  migration. `AiSettings.draftModel` (default `claude-opus-5-5`; Ad settings → AI → Listing drafts model); `askModel`
  takes `job: "listing"` (Draft with Scout, the Listing Writer) else the main model (Sonnet 5.5; the migration put it
  back from Opus). Supplier search is fixed on Sonnet 5.5. The draft panel shows model and cost.
- **Listing score fixes** (`lib/listing/optimiser`): keyword coverage scores covered ÷ total × 15 (`share`); the Images
  check "No image issues from Amazon" is `info` (shown, not scored); `listing_term_dismissals` with a reason
  (`dismissTerm`/`restoreTerm`, POST `/api/listing/[asin]` `dismiss_term`/`restore_term`): out of coverage, the main
  keyword check and Scout's drafts; listed under the terms table with Restore. Pill Organiser (B0H9ZKYYHZ): 76 stored
  under the old scoring, 84 now, its Opus draft 89.
- **Competitor tracker** (`lib/competitors` pure: batches, parsing, alerts, candidates; `lib/server/competitors`):
  tables `competitor_tracked` (≤10 per product), `competitor_candidates` (suggested/approved/rejected),
  `competitor_snapshots` (asin+day), `competitor_keepa_history`, `competitor_alerts` (one per competitor, kind and
  day), `competitor_runs` (per day: pending, back-off, call counts, fallback ASINs, Keepa tokens),
  `competitor_settings`. The watchdog's `advanceCompetitors` from 07:00 UK: one batch a tick (getCompetitiveSummary,
  20 ASINs; a 429 backs off 2, 4, 8… minutes up to 60; other per-item failures fall back to v0 getItemOffers, 5 a
  tick; then Catalog Items; then Keepa with rating), snapshots upserted, alerts for competitors only, then one
  `competitors` notification (default off). Product page → Competitors (`CompetitorsPanel`, `?tab=competitors`), GET/POST
  `/api/competitors/[asin]`, a Competitors column on All products, a Today line per product with new alerts
  (`ads:competitors:<asin>`), `get_competitors` (read-only) in the MCP server. Help: howto/competitors.

## Amazon compliance pass (7 Jan 2027)

Step 7.6. Migration `20270107000100_amazon_compliance.sql`. Sources checked 13 Dec 2026, cited in code comments and the
register. Nothing is sent to Amazon by any of it.
- **Register**: `lib/amazonRules.ts` (`AMAZON_RULES`, one row per limit, window, API version or removal date, with source,
  URL, value, date checked and how; `ruleFlags`: re-check after 90 days or never checked, add source without a URL),
  `docs/AMAZON_RULES.md` (same rows), Settings → Amazon → **Rules we depend on** (`?tab=amazon-rules`,
  `AmazonRulesTab`, GET/POST `/api/amazon-rules`). Code using a rule carries `@amazon-rule <id>`;
  `amazonRules.test.ts` fails on a tag with no row, a row no code uses, an untagged `…_CHARS/_BYTES/_PX` constant in
  `src/lib`, a row missing from the doc, or AGENTS.md losing its rule. AGENTS.md: never use an Amazon rule from memory.
- **Listing optimiser** (`lib/listing/optimiser`; the limits in the leaf `lib/amazonLimits`, shared with the PL writer): `TITLE_MAX_CHARS` 75 (Seller Central notice 13 Dec; policy from 27
  Jul 2026; PTD still says 200), `HIGHLIGHTS_MAX_CHARS` 125 (PTD attribute `title_differentiation`, "Item Highlight",
  on PERSONAL_PILL_DISPENSER and ANIMAL_HARNESS), `BACKEND_MAX_BYTES` 249 (error; `backend_indexed` and the 250 warning
  gone), `MAIN_IMAGE_PX` 1000. `titleLimit`/`highlightsLimit`/`backendLimit` take the smaller of rule and schema.
  Title over 75 = error ("Amazon may rewrite or suppress it"); main keyword right after the brand; new `highlights`
  check (present, ≤ 125, no title words) when the product type has the attribute. Draft with Scout: title ≤ 75 brand
  first, highlights or bullets for the rest; `draftOutOfDate` marks older drafts "Out of date – title too long".
  `sendProblems` refuses title > 75, backend > 249 bytes, highlights over 125 or on a type without them, in the UI and
  in `previewPush`/`submitPush` before any Amazon call. An empty field is sent as a `delete` op.
- **Resolved – stale**: `listing_issue_resolutions` (asin, code, resolved_at, note); `resolve_issue`/`unresolve_issue`
  on `/api/listing/[asin]`; a resolved code leaves the issues group and the Today count and shows as a pass row;
  `reraiseResolved` deletes it when Amazon reports the code again after the date. Applied to issue 20015 on
  B0H9ZKYYHZ (an old rejected image submission; the listing was updated from outside WS on 12 Dec 07:12 and all 6 live
  images are 2048 px JPEGs).
- **Private-label Listing Writer** (`lib/pl/listing`, `listingRules`): `DEFAULT_TITLE_LIMIT` = 75, `titleLimitOf`
  caps any saved limit at 75 (settings accept 40–75), target 55–75, short warning under 45, the "first 80 characters"
  check dropped, and "names the top uses" a soft check (brand, term, pack size, wrapped and three uses can't fit 75).
- **Reimbursements**: defaults customer returns 45–105 days after the refund or replacement (damaged returns now dated
  from the order's earliest refund, else the return), lost or damaged 30/60; the migration moves saved 10/60 to 45/105.
- **Review requests**: window 5 days after EarliestDeliveryDate (`windowNotOpen`: no Amazon call before, status pending)
  to 30 days after LatestDeliveryDate; getSolicitationActionsForOrder still asked first every time.
  `review_requests.earliest_delivery_date`.
- **Orders API v2026-01-01**: `shippedOrdersV2026` (searchOrders) and `orderAsinsV2026` (getOrder) in the SP-API client
  with their rate buckets; `review_request_state.orders_api` v0 / side_by_side (default) / v2026, set in Settings →
  Amazon → Review requests; side by side stores each run's comparison in `orders_api_compare` (orders only in one,
  date mismatches) and lists the last 10. Plan and Finances / Ads v1 plans: `docs/AMAZON_MIGRATIONS.md`.
- **Amazon changes watch** (`lib/amazonWatch` pure, `lib/server/amazonWatch`): from 06:00 UK via the watchdog, the
  deprecation schedule and release notes (`.md` copies: the plain pages are 800 KB of HTML), the Ads API RSS, and PTD
  for each `listing_content.product_type`; normalised to lines, snapshot per source (`amazon_watch_snapshots`), set
  diff capped at 60 lines each way into `amazon_watch_changes`; first read is a baseline. Notify kind
  `amazon_changes` (on by default); Today: "Amazon changed …" (unread changes) and "Re-check N Amazon rules"; Check now
  and Mark read in Settings.
- **SB campaign ids** (6 Dec 2026, 18-digit): no SB campaigns or SB report rows are stored (13 Dec 2026), so no history
  splits; the SB report path is tagged with the rule.

## Hourly report email fix, backend indexing (6 Jan 2027)

Step 7.4a. Migration `20270106000100_hourly_link_expiry.sql` (`ads_hourly_imports.link_expires_at`).
- **Report email** (`lib/ads/hourly`, `lib/server/adsHourly`): Amazon's email can have an empty text part with the link
  only in the HTML, behind its click tracker (`eu.r.ads.amazon.com/CL0/<encoded link>/…`). `reportLinkFromEmail` reads
  the HTML's `<a href>`s, `unwrapTracker` decodes the segment after `/CL0/` (again while it still starts `https%3A`),
  and only `isReportUrl` links pass (https, `decorated-reports-*.s3.eu-west-1.amazonaws.com`, no port or userinfo);
  the one labelled "Download report" wins. The sender must be `no-reply@ads.amazon.com` (`senderAddress`; it wasn't
  checked before 7.4a). The webhook's body is used when it carries one, else Resend's received-emails API by id. A
  download failure is now recorded as Failed (with `link_expires_at` from X-Amz-Date + X-Amz-Expires), not retried
  by Resend. A gzipped report is unpacked.
- **Reprocess**: POST `/api/ads/hourly/reprocess` `{ importId }` (`reprocessImport`) reads a Skipped or Failed email
  again by id and retries; its result replaces the earlier row (`email_id` is unique). Dayparting → Latest imports
  shows the button and "Link works until …" / "Link expired …".
- **Backend terms**: PTD's maximum stays the hard limit (`backend_bytes`, error); `backend_indexed` warns past
  `BACKEND_INDEXED_BYTES` (250: Amazon UK indexes about that much); `tidyDraft` caps Scout's backend at
  `BACKEND_DRAFT_BYTES` (249) or PTD's limit if smaller. The byte count shows next to the backend in the content and
  the draft editor. (Replaced in step 7.6: 249 bytes is now the hard limit, an error.)

## Listing optimiser, Already corrected (5 Jan 2027)

Step 7.4. Migration `20270105000100_listing_optimiser.sql`: `listing_content`, `listing_ptd`, `listing_drafts`,
`listing_changes`; `ads_ai_calls` feature `listing_draft`.
- **Already corrected** (duplicate receipts): `linkCorrection` sets an existing negative adjustment's `cancels_id` to the
  manual receipt (audited; no stock moves) and the flag clears on Movements and Today; `unlinkCorrection` is Undo. The
  dialog lists the item's stock-out adjustments since the receipt, prefilled with one for the same quantity dated in
  the last 60 days or within 60 days of the receipt; Today offers it as a second one-click action when one is
  prefilled (`NextStep.actions`). POST `/api/stock/duplicates/link`, DELETE `/api/stock/duplicates/link/[id]`.
- **Content** (`lib/listing/optimiser`, `lib/server/listingOptimiser`): `guardOne` passes its getListingsItem and
  getCatalogItem payloads to `storeListingContent` (plus `aplusPublished`), so it's read daily with the guard; Refresh
  (POST `/api/listing/[asin]` `refresh`, POST `/api/listing/refresh` for every own-brand listing) reads it now.
- **Limits**: `productTypeSchema` (getDefinitionsProductType, then its schema link) → `parsePtdLimits` (item_name,
  bullet_point and product_description maxLength, bullet_point maxItems, generic_keyword maxUtf8ByteLength), stored in
  `listing_ptd` for 7 days. No limit is hardcoded; a check without its limit is "unknown" and not scored.
- **Audit** (`auditListing`): the checks in the help page, weighted 20/20/15/15/15/15, error checks double; terms from
  `termStats` (ads search terms of the product's campaigns, API by day or imports wholly before the API, plus
  `kw_sqp_weekly`, 90 days); brands kept out of the backend: My brands, the listing's, Private label's big-brand list,
  Amazon's own, other listings' brands. Score stored on `listing_content` for All products and Today.
- **Scope**: `listingScope`: edits only when the type is own brand and the listing's brand is on My brands.
- **Draft**: `draftListing` (askModel, feature `listing_draft`), then `tidyDraft` (brand first, trimmed to the limits,
  `cleanBackend`), checks re-run, one retry with the failures. `checkDraft` re-runs the checks as you edit.
- **Push**: `previewPush` (guard: own brand, Apply kill switch on, SKU and product type; `patchListingsItem` with
  `mode=VALIDATION_PREVIEW`) → `listing_changes` "previewed" / "preview_invalid"; `submitPush` (a VALID preview under
  30 minutes old, the listing unchanged since) sends the same body, stores the submission ID and Amazon's status,
  logs each field to `ads_change_log` (entity_type `listing`; the ads Undo refuses those rows); `undoPush` previews the
  old values (`undo_of`); `checkPushStatus` re-reads until live or invalid. `advanceListingOptimiser` (watchdog) checks
  statuses and requests the before/after GET_SALES_AND_TRAFFIC_REPORT (CHILD ASIN) windows.
- **UI**: `components/products/ListingOptimiser.tsx` on Listing & Buy Box (score, Fix first, checks, coverage, content,
  draft editor with counters and word diff, Send dialog, changes with status, Undo and results); All products → Optimise.
- **MCP**: `get_listing_audit`, `draft_listing` (not saved). **Today**: `listing:opt:<asin>` for own-brand listings with
  an Amazon issue or a score under 60.
- **Tests**: `lib/listing/optimiser.test.ts` (parsing, PTD limits, every check, score, diff, patch and undo payload,
  scope, terms, results), `lib/server/listingOptimiser.test.ts` (limits from PTD, no hardcoded limit, VALIDATION_PREVIEW
  before submit, invalid preview blocks, undo payload, kill switch, wholesale and brand blocks, stale preview),
  `lib/server/receipts.test.ts` (Already corrected), `nextSteps.test.ts`.

## Stock receipts accuracy and the ASIN lookup (4 Jan 2027)

Step 7.3c. Migration `20270104000100_receipts_destination.sql`: `suppliers.receive_into` (home / fba / tiktok_fbt,
null = by type) and `stock_movements.cancels_id`.
- **Where goods arrive** (`lib/stock/receipts`: `defaultReceiveInto`): the supplier's **Goods arrive at**, else Amazon FBA
  for a wholesaler (kind wholesaler, or a price-list / Qogita supplier), else Home. The receive dialog (Purchases, the
  item drawer) reads it from GET `/api/purchases/[id]` and offers Home / Amazon FBA (FBA inbound) / TikTok FBT.
  `receivePurchase` accepts `fba`: the receipt is noted "FBA inbound (SP-API owns the FBA level)"; `levelsByItem` lets
  SP-API's fulfillable override the ledger, so it isn't counted twice; the planner's `pendingToFba` counts FBA receipts
  as well as transfers in the transit + check-in window, less SP-API's inbound.
- **Duplicate guard** (`findDuplicateReceipts`, `lib/server/stockDuplicates`): a manual receipt (no purchase) matching a
  Tracker receipt on item, supplier and quantity within 14 days, each paired once, nearest first. Shown on Records →
  Movements (a banner and a chip on both rows) and as a Today step with a one-click action (`NextStep.action`, POST
  with Undo). **Remove the manual copy** = an adjustment of −quantity, reason "Duplicate receipt", `cancels_id` = the
  manual receipt; refused below 0; Undo deletes the adjustment (audited). GET/POST `/api/stock/duplicates`.
- **ASIN lookup** (`lib/stock/asin`: `resolveItemAsin`): an item's own ASIN, else SP-API's for its SKU. `stockLevels`
  returns `asin` and `asinFrom`; `stockForAsins` (All products, the product page) and the restock planner match on it.
  `/api/ads/dashboard` now computes stock for every ASIN Stock knows (`stockAsins`), not only those with ads data:
  the product header showed "Stock unknown" for B0H9ZH3RV5, B00IC4XC6K, B000LXUWU4 and B08Y5WCL4H.
- **Tests**: `lib/stock/receipts.test.ts` (default destination, pairing rules, ASIN resolution),
  `lib/server/receipts.test.ts` (FBA receipt not double counted and pending in the plan, the guard, remove and undo,
  the below-0 guard, SKU-only item matched on levels, per-ASIN stock, the planner and the dashboard list),
  `nextSteps.test.ts`.

## Restock planner accuracy (3 Jan 2027)

Step 7.3b. No migration (two new `stock_settings` keys).
- **Day states** (`fbaDayStates`): in stock / sold out / not launched / unknown. Launch = the first of the ASIN's first
  ledger `Receipts` (all time), first FBA sale, first day with sellable stock; empty days before it are not launched
  (left out of the rate, not counted as sold out). Days outside every done `reimb_reports` ledger window are unknown
  (counted in the rate, not in-stock days). A day with FBA sales is always in stock.
- **Confidence** (`demandRate`): in-stock days per window on each row. Under 14 in the last 30 → the 90-day in-stock
  rate (`basis: "90-day"`); under 7 in the last 14 → that window leaves the weighting (one day's sales was setting half
  of Lifeproof's rate); under 21 in 90 → Low; 90-day basis or thin 14 → Medium; else High.
- **Buy Box share** for wholesale listings (Listing watch's type): `buyBoxShare` over `listing_offer_snapshots` on
  in-stock days in the last 90, shown with "Rate assumes similar Buy Box share".
- **Cautious cap**: a reorder for a SKU with under 2 purchases recorded, or a Low-confidence rate, covers
  `cautiousReorderDays` (Settings → Stock, 30) after the lead time; `fullQty` is the uncapped "Full plan".
- **£ at risk** on `contributionMargin` (sale price after promotions − Amazon fees − landed cost; the item's unit cost
  when an order has none; last 90 days' Profit orders), shown on the row.
- **Lead times**: wholesale (a wholesaler supplier, or a wholesale listing) defaults to `wholesaleLeadDays` (5), private
  label to 14; the Plan tab's banner lists suppliers in use with no lead time, each with inline lead time and supplier →
  home transit. MCP `get_restock_plan` returns confidence, in-stock days, Buy Box share, full plan and the margin.
- **Tests**: `lib/stock/restock.test.ts` (day states, confidence and the 90-day rate, the thin 14-day window, the cap,
  the margin), `lib/server/restock.test.ts` (not launched, unknown, margin, Buy Box share, lead-time defaults and the
  banner's list, reordered SKUs uncapped), `mcpTools.test.ts`.

## Restock planner (3 Jan 2027)

Step 7.3. Migration 20270103000100 (stock_items and suppliers gain `transit_days`, `fba_transit_days`, `fba_checkin_days`,
`case_pack`, `moq`; table `restock_state`). Read-only towards Amazon: WS never creates a shipment or an order.
- **Pure** (`lib/stock/restock.ts`): `demandRate` (14 d ×0.5, 30 d ×0.3, 90 d ×0.2, all channels; FBA 14/30 alongside;
  sold-out days left out of units and days, windows with none counted drop out and the rest reweight), `fbaOutDays`
  (FBA sellable balance per day worked back from today's fulfillable + reserved through `reimb_ledger`'s SELLABLE rows; a
  day with FBA sales is never sold out), `roundToPack` / `orderQty` (case pack, MOQ rounded up to the case pack) /
  `sendQty` (capped by home, whole cases), `planSku` (the shared `cover()`; send when FBA cover with inbound + marked sent
  < home → FBA + check-in + safety and home > 0; reorder when total cover with on-order < full lead time + safety; soon =
  within 7 days; overstock > 180 days with storage a month; £ at risk = days out × units a day × profit a unit),
  `byUrgency`, `storageRate` (the account's storage fee ÷ units at FBA, the month charged = posted − 1, the latest Oct–Dec
  month in peak season).
- **Server** (`lib/server/restock.ts`): `restockPlan()` over active items plus Amazon-only ASINs with stock or sales (key
  `asin:X`); lead times item → supplier → Settings → Stock (`restockSafetyDays` 14, `restockTargetDays` 60,
  `supplierTransitDays` 0, `fbaTransitDays` 3, `fbaCheckinDays` 7; supplier lead default 14); `pendingToFba` = sends in the
  last transit + check-in days less SP-API inbound; profit a unit from Profit's last 30 days. `markSentToFba` (stock.ts):
  home −q / FBA +q sharing a transfer id. `/api/stock/restock` GET, POST actions sent / item / lead / supplier.
- **Page** `/stock/plan` (first tab of Restock and purchases; the menu item now opens it): KPIs (now, cash for reorders,
  £ at risk, overstock storage), the table, **Add to purchase** (Purchases prefill; an Amazon-only SKU gets its stock item
  first), **Order planner** for wholesale suppliers (`/plan?asin=&qty=&supplier=` pins the line with the quantity), **Mark
  sent to FBA**, **Lead times** (product or supplier defaults). Settings → Stock gains the five restock fields.
- **Today**: `stock.reorders` replaced by `stock.restock` (one priority-1 step per out / send now / reorder now SKU,
  `stock:restock:<key>`); the key number is **Restock now**. **Email** kind `restock` (on by default): `advanceRestock` from
  08:00 UK once a day (watchdog), statuses saved in `restock_state`, an email only for SKUs that turned "now"; the first run
  saves a baseline and sends nothing. **MCP** `get_restock_plan` (read-only).
- **Tests**: `lib/stock/restock.test.ts` (weighting, exclusion, rounding, both triggers, overstock, urgency, storage),
  `lib/server/restock.test.ts` (the plan from FakeDb, marked-sent and on-order, Mark sent's movements, the email's baseline
  and "turned now" rule, no SP-API calls and no Amazon client in the planner's files), nextSteps and mcpTools tests.

## Sidebar readability, cover chips on the guard's thresholds (3 Jan 2027)

Step 7.2d (replaces 7.2b's sidebar spacing).
- **Section headings**: sentence case, 12px, weight 500, no tracking (`SidebarGroupLabel`); 16px above each, 4px under,
  8px under Today; items 32px from `md` (44px on phones). "My products" is **Your products** (menu, breadcrumb, page title);
  nav labels have no ampersands: **Campaigns and launch**, **Restock and purchases** (⌘K, breadcrumbs, help).
- **Section colours** (heading text and item icons only; labels stay `--foreground`): tokens `--nav-mine` (teal, `--link`;
  dark #6BB4BF), `--nav-ads` (Tailwind violet 700 / 300), `--nav-money` (`--success`), `--nav-stock` (`--warn-ink`),
  `--nav-find` (`--muted-foreground`); 5.3–8.1:1 on the light sidebar, 7.0–10.7:1 on the dark. The selected item is
  neutral: `--sidebar-accent` is `--border` (a shade over the hover's `--subtle`).
- **Find products** collapses (`SidebarGroupToggle`, aria-expanded): closed by default, open/closed kept in
  `localStorage["ws.nav.find"]` (try/catch; `useSyncExternalStore`, so no hydration mismatch), open on its own pages (closing
  it there holds until you leave the page; the active item is scrolled into view), always shown in icon mode. Collapsed, the
  menu fits 1366×700 with no scroll at 32px items; open, it scrolls 39px.
- **Cover chips on the guard's thresholds**: `guardThresholds()` (adsOps) reads Automation → Rules → Stock guard's saved
  pause/slow days; `stockByAsin` puts them on each product's stock (`guard`), `myProducts` returns them, and
  `coverChipTone(total, fba, guard)` / `fbaCoverTone` colour All products, the product header and the Stock tab with them.
- **Tests**: `stockForAsins.test.ts` (saving the guard's thresholds changes the chip), `cover.test.ts`, and
  `e2e/sidebar.spec.ts` (axe on the sidebar alone in light and dark, the 1366×700 fit, Find products remembered and
  auto-opened; run it alone: `npm run test:a11y -- e2e/sidebar.spec.ts`).

## Total and FBA cover, Profit's range, Amazon's verdict on claims (2 Jan 2027)

Step 7.2c. Migration 20270102000100.
- **Two cover figures, one function** (`lib/stock/cover.ts` `cover()`): **total cover** = `COVER_STOCK` ÷ every sale a day over
  30 days (as 7.2b; All products, the product page, Stock, Reorder, Clear stock's "over 120 days"); **FBA cover** = FBA sellable
  only (SP-API `fulfillableQuantity`, which already leaves out reserved units: pending customer orders, FC transfers, FC
  processing) ÷ Amazon's FBA units a day (`amazon_sales.channel = 'Amazon'`), the faster of 14 and 30 days. `stockForAsins`
  returns `daysOfCover` (total), `fbaDaysOfCover` and `fbaPerDay`; Ads' `Stock` carries `fbaDaysOfCover`/`fbaUnitsPerDay`/`fbaSource`.
  7.2b had moved the stock guard to total cover (900 units at home kept the ads on): it now reads FBA cover when present (the old
  `daysOfCover` otherwise, so older fixtures behave as before), and its reason says what was counted. Clear stock's pause-all
  stays on FBA sellable 0. UI: "721 d total · 47 d at FBA" on All products and the product header chip (tone from FBA cover
  against the guard's defaults, amber under 10, red under 3, `fbaCoverTone`; else total's), a **Days at FBA** tile on the Stock
  tab; the MCP stock view adds `fba_units_per_day`. Rule labels say "days of FBA cover".
- **Profit's range**: `GET /api/profit?range=|from=&to=` (default 30 days); `profitPage` returns `picked` {range, totals,
  products}. Money → Profit has the same `DateRangePicker` ("Profit over") over a **Per product** table, and the third tile is
  Net profit over the picked range.
- **Reimbursements and Amazon's verdict**: no SP-API report or endpoint exposes the Inventory Defect and Reimbursement portal
  (status, resolution, TRID): the ledger, reimbursements, returns and removal reports were checked. The ledger's Reference ID
  is not the TRID (Biotene B00IC4XC6K: ledger 20020787920698, portal 20020787920701). So: a new status **review** ("For
  review", not in the open £, `totals.review`/`reviewValue`) for CUSTOMER_DAMAGED returns; the damaged-return wait defaults to
  10 days; every row links to the portal (`PORTAL_URL`); `reimb_claims.trid` is entered by hand (`POST …/claims/[id]`
  action `trid`, or with `file`; 10–20 digits) and the case text for lost/damaged and damaged-return claims includes it, or
  says to fetch it from the portal first (Copy asks for it). Reopen returns a review claim to review. MCP
  `get_reimbursements` takes status `review` and returns `trid`.
- **Tests**: `cover.test.ts` (both figures, the faster rate), `stockForAsins.test.ts` (FBA channel only, 14 vs 30 days),
  `rules.test.ts` (the guard fires on low FBA cover with 900 at home; the faster rate slows it), `adsGoals.test.ts` (Clear
  stock on total cover), `profit.test.ts` (picked range), `checks.test.ts` and `reimb.test.ts` (For review, the wait, TRID).

## Nav polish, one cover and profit figure, Inbound v0 (1 Jan 2027)

Step 7.2b. Migration 20270101000100.
- **Days of cover, one definition** (`lib/stock/cover.ts`): `COVER_STOCK` = FBA sellable + reserved + inbound + self-ship +
  TikTok FBT (negative own balances count as none) ÷ `COVER_RATE` = units a day over the last 30 days (Amazon's orders plus
  Stock's sales), to one decimal. `stockForAsins` computes it; `stockByAsin` (Ads: the product page's chip and Stock tab, the
  stock guard, Explain) now reads `stockForAsins` instead of its own sum (it used to count FBA sellable + own stock over a
  14-day Amazon-only rate, so the pill organiser showed 629 d on its page against 780 d on All products). No end (stock, no
  sales) stays `NO_END` for Ads; the old ads-units fallback is gone (the source says when the orders sync is over 2 days old).
- **Profit, one figure** (`myProducts.ts`): All products and the product page's Profit tab both call `profitForRange`
  (Profit's `profitByAsin` over the range) with the same rounding; `GET /api/my-products?range=|from=&to=` and
  `GET /api/products/[asin]/profit?…` (`lib/dateRange.ts`: presets 7/30/90 days, this month, last month, custom up to 548 days;
  default the last 30 days). The product page used to show "Profit after ads" (ads' own sales over every imported ad day,
  −£47.59) next to All products' settlement profit (−£77.60); both are now labelled with their range.
  `components/ui/date-range-picker.tsx` on All products and the product page's Profit tab (Profit got it in 7.2c).
- **Sidebar**: menu items 32px from `md` up (44px on phones, the drawer), group labels 20px, tighter group padding, Settings
  and Help side by side: about 671px at 1366×700, no scroll.
- **Product page**: History's intro is one line; the header says the target ACoS the rules use today and where it comes from
  (`AsinRow.targetSource`: the goal with break-even × multiple, TACoS mode, your launch/steady target, or the Ads settings
  default; plus the launch plan's week).
- **Inbound shortfall from v0** (`SpApiClient.inboundV0Shipments` / `inboundV0Items`: getShipments DATE_RANGE + NEXT_TOKEN for
  CLOSED shipments updated in 18 months, getShipmentItemsByShipmentId; op `inboundV0` 2/s burst 30, no in-call retry on 429).
  Shipments v2024 already has (by FBA15 confirmation ID) are skipped; v0 rows are `reimb_inbound.source = 'v0'` with no plan, and
  their items carry `received` (QuantityReceived). The check compares QuantityShipped with QuantityReceived per SKU for v0 and
  dates the claim from the ledger's last receipt for the shipment (none: left out). A 429 backs v0 off 30 minutes
  (`stats.throttled.inboundV0`, Amazon's message in `last_error`); `stats.inboundV0At` once read through. Between passes, a
  v0 never read runs once on the next tick. Reimbursements are matched by FNSKU (shown on the row and in the case text).
  Amazon's deprecation schedule lists no date for getShipments, getShipmentItems or getShipmentItemsByShipmentId (other v0
  operations were removed 21 Jan 2025).
- **Tests**: `cover.test.ts`, `dateRange.test.ts`, `myProducts.test.ts` (All products and the product page identical for
  three ranges), `stockForAsins.test.ts` (stockByAsin = stockForAsins), `reimb.test.ts` (v0 shortfall netted by FNSKU, the 429
  back-off, the idle catch-up), `client.test.ts` (v0 queries).

## FBA reimbursement finder and goal tweaks (31 Dec 2026)

Step 7.2. Migration 20261231000100.
- **Goal tweaks** (`lib/ads/goals.ts`): the **Profit** preset now has Harvest on (exact-match graduation of converting terms);
  N-gram winner and Placement stay off; Defend keeps its own rules (no harvest). The migration switches harvest on in a saved
  Profit preset too. **Defend is only for your own brand**: `ads_products.own_brand` (null = follow My brands, true/false set on
  the product's Overview → Goal); `ownBrandOf` compares the Listing guard brand with **Settings → Business → My brands**
  (`business_settings.myBrands`, one per line, accent- and case-insensitive). Not own brand: Defend is disabled in the goal picker
  ("own brand only", unless it's already the goal), `goalPreview`/`setProductGoal` refuse it with the reason, an undo back to
  Defend is blocked, and MCP `set_product_goal` returns the same error. `GET/PATCH /api/ads/products/[asin]/goal` reads and sets the flag.
- **Reimbursement finder** (read-only: WS never files a case). Tables `reimb_sync`, `reimb_reports` (the request queue),
  `reimb_ledger`, `reimb_reimbursements`, `reimb_returns`, `reimb_inbound`, `reimb_claims`, `reimb_settings`. `lib/server/reimb.ts`:
  `advanceReimbursements` (watchdog, every minute, leased): the first pass backfills 18 months (ledger in month windows,
  reimbursements and returns in quarters, newest first), then a daily pass from 05:45 UK (ledger 14 days, the others 60);
  three createReport calls a tick at most (the watchdog ticks every 5 minutes), a 429 from Amazon fails fast (no in-call retries) and backs off that report type 30 minutes (the others carry on) with Amazon's message in `last_error`, requested reports polled and stored (the checks run as soon as new rows are in, inbound read once a pass, so claims show while the oldest windows still wait), CANCELLED = no rows, given up after 3 hours; a 403 on a report or
  on Fulfillment Inbound v2024-03-20 is recorded in `reimb_sync.unavailable` and that source skipped. Raw rows are upserted on a
  key from Amazon's IDs (`lib/reimb/parse.ts`: reimbursement ID + SKU/order/reason; returns by license plate number; ledger rows by
  content with #n for identical ones), so a re-read never doubles them. The customer's comments are never read. Inbound plans
  (`SpApiClient.inboundPlans` …`inboundShipmentItems`) are read once per closed shipment.
- **Checks** (`lib/reimb/checks.ts`, pure): lost/damaged (ledger adjustment codes M/5 lost, E/6/7/Q damaged, F found; netted FIFO
  by later found units and warehouse reimbursements, reversals give units back); refunded not returned (Finances refunds on FBA
  SKUs, less returns from the returns report or the ledger and reimbursements on the order); returns marked damaged by the
  carrier or warehouse (review only); inbound shortfall (closed shipment, received from the ledger's Receipts with the
  shipment's FBA15 ID, less inbound reimbursements); FBA fee per unit rising between months by more than the setting (flag, no
  deadline, your size and weight from the product's Ads settings shown). Waiting periods and claim windows are **Settings →
  Amazon → Reimbursements** (defaults: lost/damaged 30/60 days, refund 45/105, damaged return 0/60, inbound 15/75 after the
  last receipt, fee 5% and 3 units a month; with the policy link and a note to check it). Value = units × average sale price
  (Finances principal ÷ units, SKU then ASIN); unit cost from Stock. Sorted by value, then deadline.
- **Statuses** (`reconcile`): new claims Open; settled by a reimbursement (or a Filed claim whose case ID appears in a
  reimbursement) → Reimbursed automatically; settled without one → an Open claim removed, a Filed one dismissed with the reason;
  Open past its deadline removed; Filed, Reimbursed and Dismissed kept. Dismiss needs a reason; Reopen.
- **UI**: Money → Profit → **Reimbursements** tab (`/ads/profit?tab=reimbursements`, `components/money/Reimbursements.tsx`):
  totals (open, £ estimated, deadlines in 7 days, reimbursed last 90 days), the table (type, ASIN/FNSKU/SKU, units, £ and unit
  cost, evidence with dates and IDs, deadline, status), Copy case text (`caseText`), Mark filed (case ID), Dismiss, Reopen, the
  pull's progress and what Amazon wouldn't give. API: `GET /api/reimbursements`, `POST /api/reimbursements/refresh`,
  `GET|POST /api/reimbursements/claims/[id]`, `GET|PUT /api/reimbursements/settings`.
- **Today**: one Money line when open claims are worth over £10 or a deadline is within 7 days. **Notifications**: kind
  "Reimbursements", a weekly summary on Monday from 08:00 UK, **off by default** (`DEFAULT_OFF` in `notify.ts`).
- **MCP**: `get_reimbursements` (read-only; Amazon's text under `detail` as untrusted_text; order IDs left out).
- **Tests**: `parse.test.ts` (dates, dedupe keys), `checks.test.ts` (each check, netting: found later, already reimbursed,
  partial, reversal; deadline maths; sorting; statuses), `reimb.test.ts` (the queue end to end against a fake SP-API, 403s,
  timeouts, auto-Reimbursed by case ID and by netting, dismiss, Today facts, the weekly email), goals/adsGoals/business/mcpTools.
- Help: `content/help/howto/reimbursements.md`.

## Navigation reorganised (31 Dec 2026)

Information architecture only; no feature changed. The sidebar (`src/lib/workspaces.ts` NAV, 15 links, no More toggles) is
Today; **My products**: All products; **Advertising**: Proposals (badge), Campaigns & launch, Keywords, Automation; **Money**:
Profit; **Stock**: Stock levels, Restock & purchases, Records; **Find products**: Wholesale, Private label, Suppliers; Settings
and Help at the bottom. A menu item with `tabs` is a family of pages that keep their URLs (Wholesale: Runs, New run, Sourced
products, Shortlist, Sellers, Brands, Order planner; Private label: Pipeline, Candidates, Niches; Suppliers: Suppliers, Find
suppliers; Restock & purchases: Reorder, Purchases; Records: Movements, Sales, Import): `PageHeader` shows them as link tabs
(`components/ui/link-tabs.tsx`) on each of those pages. Phones keep the drawer.

- **All products** (`/products`, `lib/server/myProducts.ts`, `GET /api/my-products`): my Amazon products (listings watched,
  ads, launch plans) in one table: stock and days of cover, Buy Box and offers, ACoS against target and break-even, profit over
  30 days (`lib/profit/byAsin.ts`, shared with MCP `get_profit`), goal, open alerts, Auto-apply; Needs attention; the
  unassigned and archived campaigns below. It replaces the Ads Dashboard picker and Ads → Listings.
- **Product page** (`/products/[asin]`, `components/products/ProductPage.tsx`; the per-product parts in `ProductAds.tsx`,
  moved from the old dashboard): Overview, Ads, Keywords, Listing & Buy Box, Reviews, Stock, Profit, History (the change log
  filtered by `?asin=`), with a product switcher. An ASIN that isn't mine (`isMyProduct`) redirects (307) to
  `/sourced-products/[asin]`, so the extension's Open in app and old links still land.
- **Sourced products**: the wholesale Products list and product analysis moved to `/sourced-products` (`/products?<filters>`
  and `/products/ASIN?record=1` redirect there).
- **Keywords** (`/ads/keywords`): Search terms, Keyword finder, N-grams, Negatives check. A product's keyword bank and listing
  keywords are on its page's Keywords tab.
- **Automation** (`/ads/automation`): Rules, Ad settings (kill switch, Auto-apply, limits, caps), Goals (each product's goal
  and the presets), Dayparting, Monthly AI review (under Automation: it judges the applied batches, maps its advice to rules
  and is scheduled in Ad settings). Settings → Amazon → Connections keeps the Ads API, SP-API (status shown), profile and pulls.
- **Campaigns & launch** (`/ads/launch`): Launch, Launches, SB / SD, Imports (Import sheet via `?import=1`).
- **Suppliers** (`/suppliers?type=wholesale|pl|quotes`): wholesale suppliers, private-label supplier leads (candidate filter)
  and quotes on one page; both data sources unchanged. "Sourcing" is now **Find suppliers**; "Plan" is the **Order planner**.
- **Settings**: four tabs (General, Sourcing, Amazon, Stock) over the same `?tab=<section>` addresses.
- **Redirects** (`lib/moved.ts`, 308 from the proxy before sign-in, query kept; tested case by case in `moved.test.ts`):
  /ads/dashboard (→ /products, `?asin=` → /products/ASIN, `?import`/`?tab=imports` → Campaigns & launch → Imports),
  /ads/imports, /ads/listings, /ads/rules (`?tab=settings` → Ad settings), /settings?tab=ads, /ads/dayparting, /ads/review,
  /ads/search-terms (`?asin=` → the product's Keywords tab, `?tab=ngrams`), /ads/ngrams, /pl/suppliers (`?tab=quotes`),
  /pl/quotes; `/ads` → /products. Emails, next steps, Ask Scout and the MCP tools link to the new addresses (alerts open the
  product's Listing & Buy Box or Reviews tab).
- ⌘K indexes every menu item, family tab and page tab (`PAGE_TABS`), with the old names as aliases ("dashboard", "rules",
  "sourcing", "plan"). The shell's counts add `/` = open listing alerts (Today's badge).
- e2e: `e2e/routes.ts` lists the new routes and each product-page tab; `E2E_ONLY=/products,/ads` limits a run to some paths.

## Ads goal modes (30 Dec 2026)

Step 7.1. One **Goal** per product (Launch, Grow, Profit, Defend, Clear stock, Custom) drives its target ACoS, the rules' bid
ceiling, which rules act and how, the Budget rule's direction and dayparting, all from the product's own break-even ACoS (BE).
Migration 20261230000100: `ads_products.goal` (default 'custom', checked), `goal_brand`, `goal_set_at`; `ads_goal_presets` (one row,
jsonb over the defaults); `ads_launch_plans.goal_phase` (existing plans set to 'baseline'); `ads_goal_suggestions`. **Every product is on
Custom**: with no goal set, the rules run through the very same `runRules` call as before.
- **Pure** (`src/lib/ads/goals.ts`): `DEFAULT_PRESETS` and `mergePresets`; `resolveGoal(goal, {breakEvenAcos, daysOfCover, fbaStock})`:
  Launch BE × 1.3 capped at 80%, ceiling × 1.25, Bid down only over target × 1.5, Pause and Placement off, budget raise-only, dayparting
  off; Grow BE × 1.0, Harvest/N-gram winner/Bid up/Placement on, Bid down over × 1.2; Profit BE × 0.65, Bid down/Negative/N-gram
  negative/Pause on, Harvest on (since 7.2), N-gram winner/Placement off, Bid up only under target × 0.6, budget cut-only, dayparting cuts only;
  Defend: Profit elsewhere, exact keywords containing the brand or in the top-10 converting search terms at BE × 1.1 (Bid up at the usual
  × 0.7 on them); Clear stock: BE × 1.5 while days of cover > 120 (editable), Profit at or under it (or unknown), pause-all at FBA 0.
  No BE: the goal's rules, the product's own target. `goalRulesConfig` (a rule the goal switches on that is off in Rules runs in
  Propose); `runGoalRules`: all Custom → `runRules` itself; otherwise one run with your config for Custom products and campaigns without
  a product, one per distinct goal config, each keeping its own products' proposals. `RuleProduct.goal` carries budget direction,
  ceiling multiple and Defend's brand/terms into Bid down, Bid up and Budget (`rules.ts`). Defend proposes a manual product-targeting
  campaign on your own ASINs (`create_campaign`, £5/day, group "Goal: Defend") when no live target in its campaigns points at one; Clear
  stock at FBA 0 proposes every live campaign paused (stock_guard key, group "Goal: Clear stock") and drops the campaign's other bid and
  budget proposals. **Auto never applies a proposal whose group starts "Goal:"** (`adsAuto.ts`); `create_campaign` can't go through the
  API anyway (bulk sheet only).
- **Safety limits still win**: goals only change what's proposed; `planApply` keeps the kill switch, absolute floor/ceiling, budget cap,
  largest move and the 7-day cool-off after them, unchanged.
- **Server** (`src/lib/server/adsGoals.ts`): presets, `productGoals`, `resolveGoals` (stock via `stockForAsins` only when a product is
  on Clear stock; no sales with stock = plenty of cover; Defend's brand = `goal_brand`, else the latest Listing guard brand),
  `setProductGoal` (WS only; `ads_change_log` row rule 'goal', entity_type 'product', field 'goal', source manual/mcp), `undoGoal`
  (through `undoChange`, works with the kill switch off), `daypartModes`/`daypartAllows` (applyHour skips, and the restore puts back,
  moves the goal doesn't allow), `advanceGoalPhases` (watchdog: weeks 1–7 → Launch, the plan's steady step (day 49 by default) → Grow;
  a new phase with the product on another goal makes one open suggestion per plan and phase, notify kind `ads_goals`, and a Today step;
  'baseline' plans record their phase silently, so the deploy sent nothing), `decideGoalSuggestion`. The dashboard's targetAcos is the
  goal's (`asinRows[].goal` with `ownTarget`); `rulesInput` hands the own target to the rules and the goals alongside.
- **Preview** (`goalPreview` in `adsRules.ts`, `POST /api/ads/products/[asin]/goal/preview`): old vs new target ACoS, bid floor/ceiling
  (the safety limits) and the rules' ceiling multiple, each goal rule on/off and how, budget and dayparting behaviour, and the proposals
  the rules make now under each (dry, nothing saved). `PUT /api/ads/products/[asin]/goal` sets it and refreshes the proposals.
  `/api/ads/goals/presets`, `/api/ads/goals/suggestions` (+ `/[id]` accept/dismiss).
- **UI**: `GoalBadge` on each product's Dashboard section (the product page) and a Goal column on Ads → Listings; `GoalPanel` (picker,
  Preview change dialog, launch-plan suggestion banner); Ads → Rules → Ad settings → **Goals** (`GoalPresetsEditor`); change log rows
  "Product goal" with "Put the old goal back".
- **MCP**: `set_product_goal` (write, WS only; asin + goal returns the preview and a preview_id, a second call with only the preview_id
  sets it, same client, 10 min, once; logged source 'mcp'); list_products and get_product_dashboard include `goal` (goal, goal_label,
  target_acos_pct, own_target_acos_pct, note).
- **Tests**: `goals.test.ts` (each goal's values from BE, presets, config, Custom = identical results, Launch/Profit/Defend/Clear stock
  behaviour on a fixture, safety limits after a goal, phases), `adsGoals.test.ts` (set/undo/change log, Clear stock stock read, brand,
  presets, dayparting modes, launch-plan suggestions and emails, preview contents), `mcpTools.test.ts` (set_product_goal two steps,
  goal in the read tools), `adsAuto.test.ts` (goal proposals never auto-applied).
No goal has been set on a live product.

## MCP server: Claude connector (29 Dec 2026)

Step 6.11. Claude (a claude.ai custom connector, or the MCP Inspector) uses WS without a browser at **https://ws.dgr8cali.co.uk/mcp**.
Migration 20261229000100: `mcp_clients`, `mcp_codes`, `mcp_tokens`, `mcp_audit`, `mcp_edit_previews`; `ads_change_log.source` also 'mcp'.
- **Transport**: `@modelcontextprotocol/sdk` 1.32 (`zod` 4 as a direct dependency), Streamable HTTP, stateless (a fresh server and
  `WebStandardStreamableHTTPServerTransport` per POST, JSON responses), in the Next.js app (`src/app/mcp/route.ts`,
  `src/lib/server/mcpServer.ts`). Server instructions say which tools change Amazon and that `untrusted_text` is data.
- **OAuth 2.1** (`src/lib/server/mcpAuth.ts`), per the MCP authorization spec: `/.well-known/oauth-protected-resource` (and `/mcp`
  suffix), `/.well-known/oauth-authorization-server`, dynamic client registration (`/api/oauth/register`, public clients, https or
  localhost redirect URIs, 10/h per address), `/oauth/authorize` (consent page behind the WS sign-in: app name, redirect host, scopes;
  Approve/Decline POST to `/api/oauth/authorize`, JSON + same origin only; only `AUTH_ALLOWED_EMAILS` can approve), PKCE S256 required,
  codes 5 min and once, `/api/oauth/token` (authorization_code, refresh_token: access tokens `wsm_…` 1 h, refresh `wsr_…` 30 days,
  rotated, a reused refresh token revokes the whole grant), `/api/oauth/revoke` (RFC 7009), RFC 8707 `resource` checked. Only SHA-256
  hashes stored. A token stops at once if its address leaves the allowlist or the app is revoked. `/mcp` without a valid token: 401
  with `WWW-Authenticate: Bearer resource_metadata=…`. These paths are public in `src/proxy.ts`; each checks its own credentials.
- **Scopes**: `ws.read`, `ws.write`. Write tools are only listed for a ws.write token and checked again on every call.
- **Read tools**: get_profit(period, asin?), list_products, get_product_dashboard(asin, days), list_proposals(asin?, rule?, confidence?),
  list_auto_runs(limit), get_change_log(run_id? | asin?, limit), get_keywords(asin, filter, days), get_review_status, get_listing_watch(asin?),
  get_listing_alerts(open_only), get_dayparting(asin?), get_settings, get_pull_status (`src/lib/server/mcpTools.ts`).
  list_products and get_product_dashboard also carry each product's **stock** (read-only, `stockForAsins` in `src/lib/server/stock.ts`):
  FBA sellable, reserved and inbound (amazon_inventory, summed over the ASIN's SKUs), home and TikTok FBT from Stock's ledger (archived
  items left out), the total, units a day (Amazon's orders over 30 days once, plus Stock's own sales), days of cover (total ÷ units a
  day; null with no sales, 0 with nothing) and FBA days of cover (sellable ÷ Amazon's units a day); null when nothing is known.
- **Write tools**, through the UI's functions (every limit, stale check, kill switch, cap, change log and Undo): apply_proposals
  (`applyProposals`, source 'mcp'), approve_proposals, dismiss_proposals, undo_change (`undoChange`, the undo row is 'mcp'), direct_edit
  (the 6.8 path: a call without preview_id previews and stores the exact edit for 10 min, with Amazon's value as `expected` when none is
  given; a second call with preview_id sends that, once, same client only), set_rule_mode, set_product_auto, set_auto_apply,
  set_apply_enabled, set_product_target (targets and budget cap), add_keyword_proposal (`queueExact` origin 'mcp': an **open** harvest
  proposal, kept by the rules' refresh), set_product_goal (step 7.1: preview, then set; WS only). No launch or archive tools. Descriptions of the three that change Amazon say "CHANGES AMAZON ADS".
  'mcp' edits count for the 7-day auto-apply cool-off, show in Recent edits and the change log ("via Claude"), and undo like manual ones.
- **Results**: compact (pages: limit, offset, next_offset), numbers rounded; keys that look secret or about a buyer (token, email,
  address, order id…) dropped, strings passed through `redact()`; Amazon/Keepa free text (titles, names, terms, keywords, reasons,
  seller names, API errors) wrapped as `{ "untrusted_text": … }`.
- **Limits and audit**: 60 requests/min per token (in memory, `overLimit`), 60/min per address without one; every tool call logged in
  `mcp_audit` (tool, time, client, ok/error, arguments minus secret-looking keys, ms).
- **Settings → Security → Connected apps**: approved apps, scopes, last used, calls in 30 days, Revoke (`/api/mcp/apps`).
- **fail2ban**: MCP and OAuth requests come in on `ws.dgr8cali.co.uk` (the only site that proxies to the app), and the installed
  filter ignores `"host":"(ws|db)\.dgr8cali\.co\.uk"`, so 401s and 429s from Claude can't ban anyone.
- **Tests**: `mcpAuth.test.ts` (register, authorize, PKCE, code reuse and expiry, refresh rotation and reuse, revoke, wrong account,
  allowlist removal, connected apps), `mcpTools.test.ts` (each tool on fixtures, scopes, shaping, audit, two-step direct_edit),
  `mcpRoute.test.ts` (the HTTP routes end to end through the SDK: discovery, 401, tools/list by scope, tools/call, rate limit,
  refresh/revoke), `adsEdit.test.ts` (an 'mcp' edit logged, cooling, undone), `keywordFinderActions.test.ts` (open proposal survives).
Not yet connected from claude.ai.

## Sponsored Brands and Sponsored Display (28 Dec 2026)

Step 6.10, same Ads connection (UK profile). Migration 20261228000100: `ads_campaigns.ad_type` (SP/SB/SD, backfilled from `type`),
`asins text[]` (the products an SB/SD campaign's ads show), `ad_format`, `cost_type`; seven new `ads_api_reports` kinds;
`ads_sb_purchased` (campaign, asin, window: orders, sales, units); `ads_launches.ad_type`, `moderation`, `moderation_checked_at`;
SB/SD `ads_launch_items` kinds; `ads_assets` (logo/video uploaded to Amazon's asset library); `ads_connection.structure_read_at` /
`structure_error`.
- **Data (read-only)**: the daily pull asks for sbCampaigns, sbSearchTerm, sbTargeting, sbPurchasedProduct, sdCampaigns,
  sdTargeting and sdAdvertisedProduct (`src/lib/adsapi/reports.ts`, same async/resumable flow) once the account has campaigns of that
  type (`activeKinds`). Stored with the campaign's ad type; SB purchased products summed per campaign and ASIN. The SB/SD structure
  (campaigns, ads with their ASINs, ad groups, keywords, negatives, targets; SD product ads) is read at most every 20 h before the daily
  pull and on Pull now (`src/lib/server/adsSbSd.ts`, `src/lib/adsapi/sbsd.ts`: SB v4, SB v3 keywords/targets, SD; all IDs kept exact:
  SB v3/SD and the reports give int64 IDs as JSON numbers, so 16+ digit integers are read as strings and sent back as bare numbers).
- **Spend per product**: a campaign mapped to one ASIN counts in full; an SB campaign showing several products is split by each one's
  share of its attributed sales (sbPurchasedProduct), or equally when they sold nothing (`campaignShares`, `spreadRows`; the page says
  which). Dashboard, Profit (incl. TACoS) and Keywords count SB/SD and have an ad-type filter; each product shows spend, sales and
  ACoS by SP/SB/SD (dashboard tile, Profit → Ad spend by type, last 30 days).
- **Rules**: Negative (SB ad-group keywords only), Bid down, Bid up, Pause and Budget propose on SB keywords/targets and SD targets,
  tagged with the ad type (`tagAdType`); other rules aren't raised for SB/SD. **Proposing only**: Apply now (same kill switch, limits,
  stale check, change log, undo); never Auto, never in a bulk sheet.
- **Direct edits**: bid, state, budget on SB/SD keywords, targets and campaigns; SB negative keywords (ad group, exact/phrase), SD
  negative targets (ASIN); same preview, stale check, floor/ceiling, cap and undo.
- **Creation** (Ads → Launch → Sponsored Brands and Sponsored Display; `src/lib/ads/sbsdLaunch.ts`, `src/lib/server/adsSbSdLaunch.ts`,
  `/api/ads/sbsd/launch[/id]`, `/api/ads/sbsd/assets`): SB product collection (brand from Brand Registry via /brands, logo, headline,
  3 ASINs, landing page product list or Store URL) or video (1 ASIN, video asset), keywords (suggested from the Keywords page:
  harvested winners, terms with orders, Amazon's picks) with match types and bids, negatives, budget. Headline and creative rules
  checked first (≤50 characters, no all caps, no repeated or excessive punctuation, no links; claims and offers warned; brand name ≤30;
  logo PNG/JPG ≥400×400 ≤1 MB; video MP4/MOV 16:9 1280×720/1920×1080/3840×2160, 6–45 s, ≤500 MB). SD: product targeting (competitor
  ASINs suggested from Top Search Terms, categories by ID) on T00020 and views remarketing (this/similar products, 7–90 days) on
  T00030, one campaign each, CPC only. Preview first; budget against the product's cap (every ad type counted) or the no-cap tick;
  bids against floor/ceiling; created paused by default (campaigns paused, children enabled); a step at a time with stop-on-failure,
  retry (creates are sent once, never retried on a 5xx: an unanswered one is looked up), Enable launch (the cap again; a rejected SB ad
  can't be enabled), archive with the tick; logged with source 'launch'; WS's tables follow with the ad type. SB moderation status read
  after creation and on Check moderation (ad creativeStatus + /moderation/results), shown with "up to 72 hours".
  Logo/video upload (`POST /api/ads/sbsd/assets/upload`, the file as the body): outside the proxy (which would buffer the body; the
  route checks the session itself), streamed to a temp file (cut off past 5 MB / 510 MB), checked, streamed on to Amazon
  (/assets/upload → PUT → /assets/register for the brand), the temp file deleted whatever happens; one upload at a time (429).
Not yet run against the live account: nothing created, no SB/SD report pulled (all 19 campaigns are SP today).

## Launch in Amazon (27 Dec 2026)

Step 6.9: Ads → Launch has **Launch in Amazon** next to Create launch sheet (kept as the fallback). Migration 20261227000100:
change-log source 'launch', `ads_launches` (asin, input, paused, status creating/failed/paused/enabled/archived, error,
enabled_at, archived_at), `ads_launch_items` (launch_id + key PK, kind campaign/adGroup/productAd/keyword/target/autoTarget/
negativeKeyword, parent key, seq, label, body, final_state, amazon_id, status pending/sending/unknown/created/error/archived, error),
`ads_launch_plans.launch_id`. `sp.ts` gains `productAds` (/sp/productAds, adId, adIdFilter) and `spQuery` (any list filter, every
page). `src/lib/ads/launchApi.ts` (pure): `launchItems(buildLaunch(input), paused)` turns the sheet's create_campaign changes into
items with stable keys (camp:Exact, ag:Exact, ad:Exact, kw:Exact:EXACT:<text>, pt:PT:<asin>, auto:Auto:loose-match,
neg:Broad:NEGATIVE_PHRASE:<text>) in dependency order (campaigns → ad groups → product ads → keywords/targets → negatives); bodies as
v3 takes them (targetingType AUTO/MANUAL, DAILY budget, dynamicBidding LEGACY_FOR_SALES + placementBidding, startDate; ASIN_SAME_AS
targets; the four auto groups QUERY_HIGH_REL_MATCHES / QUERY_BROAD_REL_MATCHES / ASIN_SUBSTITUTE_RELATED / ASIN_ACCESSORY_RELATED;
NEGATIVE_PHRASE ad-group negatives). Paused: everything PAUSED but negatives (they can't be paused). `checkLaunch`: every bid inside
the product's floor/ceiling (refused), the product's enabled budget now + the launch's total within its cap (refused) or the noCap
tick, start date not in the past, duplicates (enabled campaigns with the same names, at Amazon by nameFilter EXACT_MATCH and in WS's
records; the product's enabled keywords with the same text and match type) as warnings. `src/lib/server/adsLaunch.ts`:
`previewApiLaunch` (sends nothing), `launchInAmazon` (kill switch, checks again, one creating launch per ASIN at a time, then `run`),
`run` (a step at a time: parents' IDs filled in; an item 'sending'/'unknown' from a lost answer is looked up at Amazon first; the
auto groups Amazon makes with the ad group are found by listing the ad group's targets and PUT to their state and bid, POSTed only if
missing; a failure stops the launch after its step with 'failed' and what failed), `retryLaunch` (failed or stuck 10+ min; claims the
row; only what isn't created is sent: never a duplicate), `enableLaunch` (paused only; the cap again against Amazon; PUT ENABLED for
items whose final state is enabled, product ads → keywords → targets → ad groups → campaigns last, so nothing serves half-made;
loose-match and complements stay paused), `archiveLaunch` (archive tick; deletes (archives) the campaigns it created, items and WS's
rows marked archived, the launch's plan removed), `launches()`. Every item created, enabled or archived is logged in ads_change_log
(source 'launch', rule 'launch', run_id = the launch's ID); launch rows have no undo (`undoChange` refuses: archive the launch).
WS's own tables get the new Amazon IDs as each step lands (ads_campaigns with asin and asin_source product_ad, placements, ad groups,
product ads, keywords, product targets incl. the auto groups by name, negatives), so rules, proposals, dayparting and direct edits
see them at once. **The 60-day plan starts on enable**: `ads_launch_plans` (start_date = the enable day, the plan rebuilt from it,
launch_id) and the product's launch phase are written only when the launch goes live (at once if created enabled). Creates
are sent once (no retry on a 5xx or a timeout: the item goes 'unknown' and is looked up before a retry sends anything). Routes:
`GET/POST /api/ads/launch/amazon` (list; preview | launch {input, paused, noCap}), `GET/POST /api/ads/launch/amazon/[id]` (retry |
enable | archive). UI `src/components/ads/LaunchInAmazon.tsx`: the dialog (Create paused on by default, counts, budget against the cap,
floor/ceiling, problems, warnings, the tree with out-of-range bids marked, the no-cap tick), LaunchCard (status, items with their
outcome, Enable launch, Retry, Archive this launch / Archive everything created by this launch with the archive tick), Launches on
Ads → Launch. Change log shows "· launch" and the new entities. Also: Recent edits' Undo reloads the dashboard, so the keyword and
campaign tables show the undone value. Not yet run against the live account: no launch has been made.

## Direct edits (26 Dec 2026)

Step 6.8: one-off changes from WS (AdPilotPro-style), sent through the Ads API apply path. Migration 20261226000100: change-log
source 'manual' (and an index for Recent edits). `src/lib/adsapi/sp.ts` gains `adGroups` (/sp/adGroups, adGroupIdFilter).
`src/lib/ads/edit.ts` (pure): `EditInput` {entity keywords/targets/campaigns/adGroups/negativeKeywords/campaignNegativeKeywords/
negativeTargets/campaignNegativeTargets, id, field bid/state/budget/strategy/defaultBid/placement:…/create/archive, expected (the
value the form showed), value or pct}; `planEdits`: stale check against Amazon's live value (refused with Amazon's value), bids
inside the product's floor/ceiling (refused, never clamped), no 25% limit but over 50% needs `bigMove`, budgets within the product's
cap across its enabled campaigns (enabling a campaign counts its budget), no cap → `noCap` tick every time, archiving → `archive`
tick; an undo skips limits and ticks. `editItems`: one PUT per entity (fields merged; strategy and placements as dynamicBidding with
the rest kept), POST per new negative (keyword exact/phrase or ASIN_SAME_AS, ad-group or campaign level), delete per archived negative.
`src/lib/server/adsEdit.ts`: `previewEdits` / `applyEdits` (kill switch for sending; context from WS's own records for the product;
live read with spList incl. the product's campaigns for the cap; dayparting's temporary bid read as its base), logged as source and
rule 'manual' with an undo, WS's records followed (`followLocally` + ad groups, strategy, archived negatives). Dayparting: a moved
bid's edit becomes the new base in `ads_daypart_active`, Amazon gets `daypartBid(newBase)` (or the base and the row dropped when the
cut would go under the floor), under the dayparting lease (`holdDaypartLease`) so a restore can't run meanwhile. Cool-off: manual
rows count in `coolingSet` (7 days). Undo: `undoChange` routes manual non-create rows to `undoManual` (stale check only; archived
can't be undone; creates are deleted as before, logged as manual). Routes: `POST /api/ads/edit` {action preview|apply, edits,
confirm}, `GET /api/ads/edit?asin=` (Recent edits), `GET /api/ads/edit/campaign?id=` (detail), `GET /api/ads/edit/keywords?asin&text`.
UI `src/components/ads/DirectEdit.tsx`: EditDialog (form → preview old → new with statuses and ticks → Send), BidStateForm,
CampaignForm, NegativeForm, BulkBidBar (£ or ±%, pause, enable), CampaignDetail (campaign, ad groups, keywords/targets with ticks,
negatives), AddNegativeButton, KeywordTextEditButton, RecentEdits. On Ads → Dashboard (campaign pencil → detail; keyword pencil, ticks
and bulk bar; Recent edits per product), Search terms (Negative per term), Keywords (pencil on keywords you run). Help: "Ads: direct
edits". No live edit has been made.

## Dayparting engine (25 Dec 2026)

Part B of the dayparting step. WS's own job moves the bids (the watchdog, every minute); no Amazon schedule rules (they only raise
bids and take up to 24 hours). Everything starts off: Propose mode (`daypartApply` 0), and the per-product **Dayparting** switch
(`ads_products.daypart`, default false) is off for every product. Migration 20261225000100: `ads_products.daypart`; change-log source
'dayparting'; `ads_daypart_schedules` (per campaign: hours [{hour, pct, reason}], per-hour stats, data range, target ACoS, enough_data,
note, saving30 / extra_spend30 / sales_at_risk30), `ads_daypart_active` (each moved bid: base, applied, pct, window, restore attempts,
last error, alerted_at), `ads_daypart_watch` (last bid seen per entity), `ads_daypart_campaigns` (first watched, last change made
outside WS), `ads_daypart_state` (last apply hour, daily refresh/watch/summary, off reason, a 5-minute lease).
`src/lib/ads/daypart.ts` (pure): settings (cut 30%, max 50; raise 0, max 20; lookback 14/30/60; min clicks 10; ACoS factor 1.5;
max orders 1), `heatmap` (weekday × hour, spend/orders/ACoS/CVR, thin cells under 5 clicks, under-14-days warning),
`proposeSchedule` (under 14 days or 50 clicks: nothing; more than 16 poor hours: nothing), `windowsOf`/`windowAt`, `daypartBid`
(from the base, floor/ceiling), `restoreDecision` (Amazon still has dayparting's bid → put base back; another bid → keep it as the new
base; base already there; entity gone). `src/lib/server/daypart.ts`, `advanceDayparting` each minute: (1) **restore first**: every
moved bid whose window ended (also missed windows), or whose product switch / Apply mode / kill switch is off; a bid that can't be put
back stays in `ads_daypart_active`, is retried every minute and emailed at once as `system` with `urgent` (skips the digest), again
hourly; (2) the app's own bid copy is kept at the base (`keepLocalBase`); (3) daily: schedules refreshed (also after each hourly
import) and, from 06:00, a read-only bid read of every scheduled campaign: a change WS didn't make blocks the campaign for 7 days, new
campaigns are watched 7 days first; (4) once a UK hour, in Apply mode with the kill switch and the product switch on: the window's
enabled keyword/target bids are read, checked for outside changes, moved from the base (an entity already moved is skipped: never
compounds), the active rows written **before** the PUT, logged as rule `dayparting`; 3 API errors → Propose + System email; (5) 17:50
UK: one `dayparting` notification (the digest line) with cuts, raises, restores, kept hand changes and the estimated saving.
Elsewhere: `applyProposals` blocks a proposal on a moved bid and reads live bids through `baseBids` (the base, not the temporary
bid); `coolingSet` ignores source 'dayparting'; undo of a `dayparting_restore` row is refused. Routes `GET/POST /api/ads/dayparting`
(overview; settings, product switch, recompute, revert) and `GET /api/ads/dayparting/heatmap`. Page **Ads → Dayparting**: mode and
settings, **Revert all dayparting now** (puts everything back and sets Propose), product switches, schedules with status (Proposed /
Ready / Applying / watching / changed outside WS), heatmap, bids moved now, recent changes; hourly data below. Help: "Dayparting".
Notification kind "Dayparting". Not live: no product switch is on and the mode is Propose; the hourly report email isn't set up yet.

## Dayparting, data side (24 Dec 2026)

Hourly Sponsored Products data per campaign, the base for dayparting (the engine: see Dayparting engine).
Source chosen after comparing three (Part A of the dayparting step): Amazon's **scheduled hourly campaign report** from the Ads console (Campaign
template with Hour; Date, Hour, Campaign ID, Campaign name, Impressions, Clicks, Total cost, Purchases, Sales; Last 7 days; Daily),
emailed as a link to a CSV in Amazon's report bucket (signed, 48 hours). Not chosen: **Marketing Stream** (needs an AWS account,
SQS + SNS confirmation; v1 shuts off 30 Jun 2027, v2 needs S3 + SQS; no history; free apart from AWS) and Ads API v3 reports (no hours).
Migration 20261224000100: `ads_hourly` (campaign_id, date, hour 0–23 in the marketplace's time, UK = Europe/London; impressions,
clicks, cost, orders, sales; PK campaign/date/hour) and `ads_hourly_imports` (source email/upload, Resend `email_id` unique,
status imported/failed/skipped, rows, range, note). `src/lib/ads/hourly.ts` (pure): `parseHourlyReport` (columns by name, BOM and
="…" IDs, "Dec 09, 2026", hours "15"/"15:00"/"3 PM"; only Sponsored Products and GBP rows; repeats add up) and `reportLinkFromEmail`
(only https `decorated-reports-*.s3.*.amazonaws.com/…csv`). `src/lib/server/adsHourly.ts`: `storeHourly` upserts and removes hours
of the same campaigns and dates a newer report no longer has (the 7-day window restates late clicks/orders); `ingestReceivedEmail`
reads the email through Resend's API (`GET /emails/receiving/{id}`, RESEND_API_KEY), downloads the CSV (no redirects, 10 MB cap,
the link never logged), once per email; `hourlyStatus`. Routes: `POST /api/inbound/resend` (public in `proxy.ts`, Svix signature
against `RESEND_INBOUND_SECRET`, 5 minutes' tolerance, `src/lib/server/webhookSig.ts`; Resend's failure → 502 so it retries) and
`GET/POST /api/ads/hourly` (status; CSV upload). Page **Ads → Dayparting** (More): days, campaigns (linked to a product), gaps, report
email set up or not, latest imports, CSV upload. Help: "Dayparting: hourly data". Backfilled 4–10 Dec from the 11 Dec report (820 rows,
6 campaigns). Not live until Resend receiving + the webhook + `RESEND_INBOUND_SECRET` are set up and the Amazon schedule has the address.
Unverified: whether Amazon's email always carries the direct bucket link (the 11 Dec one did) rather than an attachment.

## Alert emails: one layout (23 Dec 2026)

Every alert email (Listing watch `alertEmail`, Listing guard `guardEmail`, Reviews `reviewEmail`, and future kinds through
`src/lib/alertEmail.ts` `buildAlertEmail`) has the subject `<alert>: <title cut to ~40 chars at a word> (<ASIN>)` (ASIN alone without
a title; "[WS]" added by the mailer), then the full title, ASIN, View on Amazon (`/dp/`) and See all offers (`/gp/offer-listing/`),
the alert, the seller's details wherever a seller is named (name, seller ID, storefront, FBA/FBM, price; "Seller name unknown" when
Keepa has none), any before/after or checklist, then the app link. The plain text carries the same. Review alerts are now one email per
product (were one per run). **Seller names** (`src/lib/server/sellerNames.ts`, table `seller_names`, migration
`20261223000100_seller_names.sql`): `sellerNames(ids)` reuses a name for 30 days, else one Keepa seller request for the rest (1 token
each, 100 a request), never asking about a seller more than once a day (also when Keepa has no name; an older name is kept); names in
`keepa_sellers` from sourcing count too. The hourly watch looks up every other seller in its batch in one request; pages and Today use
`cachedSellerNames` only (no Keepa). Names show in the Listing watch panel (offers, seller history, alerts), Ads → Listings (Buy Box
owner) and Today's listing alerts (`namedDetail`: "Seller Name (ID)"). Alert rules and thresholds unchanged.

## Listing guard and Ads → Listings (22 Dec 2026)

**Listing watch for wholesale** (shared listings): the 2-check Buy Box lost rule now applies to own brand only (an open wholesale one is
closed quietly). Wholesale instead gets **share_low** (24 h Buy Box share below `listing_watch_products.share_min_pct`, default 30; needs 6
checks with my offer) and **share_drop** (24 h share more than `share_drop_pts`, default 25, below the 7 days before it, now−8d to now−24h;
needs 24 checks), both closed quietly when they end; undercut and no Buy Box unchanged. Shares are checks with the Buy Box ÷ checks with
my offer (`sharesOf`). Active ASINs now also include any with a sale (`fin_order_lines` kind sale) in the last 30 days, SKU→ASIN via
`profit.skuAsins`, so a sold-out wholesale product stays watched. **Match price** (`matchEconomics`): the Buy Box landed price when someone
else holds it, else the lowest other offer; profit per unit there and at my price = `saleValue(P) − feeCost(referralRate·P + FBA + other)
− landed`, fees per unit from sales in the last 90 days, landed cost from `profit.landedCosts`. Shown under Listing watch, labelled not
repriced. **Ads → Listings** (`src/app/ads/listings`, `GET /api/listing-watch` without asin → `listingsOverview`): every watched ASIN
with type, my price, lowest, Buy Box owner, share 24 h / 7 d, offers, FBA stock, last check, open alerts; filter by type and Needs
attention; rows open `/ads/dashboard?asin=`.

**Listing guard** (`src/lib/listingWatch/guard.ts` pure: `parseGuard`, `suppressedOf`, `evaluateGuard`; `src/lib/server/listingGuard.ts`):
the watchdog's `advanceListingGuard` runs once a day from 07:30 UK over every ASIN with a SKU plus the active ones, 8 a tick, reading
`SpApiClient.listingsItem(sku)` (getListingsItem 2021-08-01: summaries, attributes, issues, offers) and `catalogItem(asin)` (2022-04-01:
summaries, attributes, images, classifications), both read-only. A snapshot per read in `listing_guard_snapshots` (kept 180 days; a
failed read stores `error`), state in `listing_guard_state`. Alerts (same `listing_alerts` table, new columns `before_value`,
`after_value`, `not_by_me`, `alert_key`): listing_issue (ERROR-severity issues, keyed by codes), listing_suppressed (enforcement
suppression or not BUYABLE), listing_price_missing: open while true; listing_status, listing_title / brand / image / bullets /
category: changes vs the previous read with before and after, open until dismissed. **"Changed, not by you"**: Amazon doesn't expose
who edited; a content change while my listing's `lastUpdatedDate` is unchanged is flagged `not_by_me` (own-brand emails lead with it).
Emails: `notify("listing")` (Listing alerts, now real, instant by default), dedupe `guard:<asin>:<kind>` 6 h. UI: `ListingGuardPanel`
on each product (image, title, bullets, issues, changes, Check now). `GET /api/listing-guard?asin=`, `POST {action:"check", asin}`.
Migration `20261222000100_listing_guard.sql`. Help: `listing-guard`, `listing-watch`. No listing editing and no repricing (backlog).

## Listing watch: hijacker and Buy Box alerts (21 Dec 2026)

`src/lib/listingWatch/watch.ts` (pure: `parseOffers`, `evaluate`, `buyBoxShare`) and `src/lib/server/listingWatch.ts`. The watchdog's
`advanceListingWatch` starts a run every 60 minutes over the **active** ASINs (`amazon_inventory` total/fulfillable/inbound > 0, or
`ads_campaign_daily` impressions or spend in the last 30 days, through `ads_campaigns.asin`) and checks one batch of 20 a tick with
`SpApiClient.itemOffersRaw` (getItemOffersBatch, New, read-only; whole-batch 429s retried with backoff by `request()`, still throttled:
the batch waits 3 min; entries throttled inside a batch go back on this run's queue a minute later, dropped after 55 min). Each check:
a row in `listing_offer_snapshots` (offers jsonb: seller, FBA, landed = price + shipping, Buy Box, me = `SPAPI_SELLER_ID` or MyOffer;
kept 90 days), `listing_sellers` (present / gone, first and last seen), and `listing_alerts`. Rules: **own brand**: every other seller
is a possible hijacker, once while present (unresolved alert per seller, dismissed included), "seller gone" follow-up after 2 checks in
a row without them; **any**: Buy Box lost when you have an offer and someone else had it 2 checks in a row, "back" follow-up;
**wholesale**: cheapest other more than X% below your price (`listing_watch_products.undercut_pct`, default 5), closed quietly when it
ends; **no Buy Box** (offers but no winner and no BuyBoxPrices), closed quietly. Product type: `listing_watch_products.product_type`,
else own brand with a launch plan or a DONE Brand Analytics SQP report with rows (Brand Registry), else wholesale; set in Price, costs and
target or under Listing watch. Emails: `notify("hijacker")`, dedupe key `listing:<asin>:<kind>` for 6 hours; the hijacker email has the
storefront link and the checklist (test-buy, Brand Registry Report a violation, keep evidence; sellers are never contacted). UI:
`ListingWatchPanel` on each Ads dashboard product (also for an ASIN without ads via `?asin=`), Check now (one read), alerts with dismiss;
Today's next steps carry each open alert (`ads:listing-alert:<id>`). `GET /api/listing-watch?asin=`, `POST {action:"save"|"dismiss"|"check"}`.
Migration `20261221000100_listing_watch.sql`. Help: `listing-watch`. Not yet seen against live offers at the time of writing.

## Sourcing (7 Nov 2026; called Find suppliers until 8 Nov)

Wholesale → **Sourcing** (`src/app/find-suppliers`, migration 20261107000100): type a product, choose Wholesalers or Manufacturers, and get suppliers with type, country, price and a link, each with the page's own words. Filters: type, country, has a price, hide retailers (on by default). `POST /api/supplier-searches` records the search and runs it in `after()`; the page polls `GET /api/supplier-searches/[id]`. A search still running after 10 minutes reads as failed. Results are JSON on `supplier_searches`.

Search uses Serper only (5 queries) and Sonnet 5.5, reading up to 15 pages, about $0.19. Limits: $0.50 and about 4 minutes a search, and $5 a day (a running search counts at its full $0.50; cost is written to the row as it's spent, so a restart can't lose it). Pages with over 50,000 tags are refused before parsing. Needs `SERPER_API_KEY` on the server. Code is in `src/lib/supplierSearch/` (`src/lib/server/supplierSearch.ts` for the database). Prices are labelled "Check on page": the spike measured 85–86% right against a 90% mark (`docs/supplier-search-spike-results.md`). Re-check on the spike's saved pages (7 Nov, $0.54): 14 of the 16 rejected prices now right, 1 better, 1 still wrong (a brand site's shop price); of 20 prices the spike got right, none became wrong, 2 changed to another real price on the page, 2 were left blank. Classified-ad sites (Gumtree, Kleinanzeigen…) are listed but not opened, and a price for another size of the product is cleared. Next (step 5): contact details, quote requests, Qogita offers, add to Suppliers, screening.

## Sign-in (28 Oct 2026)

The HTTP Basic `APP_PASSWORD` gate is gone. `src/proxy.ts` is the one gate on every page and API route (a test walks every `page.tsx` and `route.ts`): a page without a session redirects to `/login?next=…`, an API call answers 401 JSON (no `WWW-Authenticate`, so no browser password prompt and no Basic retries).

- **Who**: only `AUTH_ALLOWED_EMAILS` (server: `akin@dgr8cali.co.uk`); no sign-up. A session whose address leaves the list stops working.
- **Passkeys** (SimpleWebAuthn 14, `src/lib/server/passkeys.ts`): discoverable credentials (nothing typed), RP = `APP_URL`'s host (`ws.dgr8cali.co.uk`; localhost runs use their own origin). Challenges in `auth_challenges` (5 min, used once, id in an httpOnly cookie); keys in `auth_passkeys` (public key, counter, synced flag). Added in Settings → Security; the last one can't be removed. Supabase Auth's passkeys weren't used: a beta needing opt-in, unconfirmed in the self-hosted GoTrue (v2.197.0), and it has no per-device session list.
- **Email links** (backup): `auth_email_links` (SHA-256 of the token, 15 min, once), sent through the mailer (SMTP, else Resend); the link opens `/login?link=…` and a **Continue** button POSTs it (a mail scanner opening the link can't use it up). Same answer for any address, so the allowlist can't be probed. Needs the mailer (`SMTP_*` or `RESEND_API_KEY`).
- **Sessions**: `auth_sessions` (SHA-256 of the cookie token `ws_session`, httpOnly, SameSite=Lax, Secure), 90 days sliding (expiry and cookie move on at most hourly); read through a 60 s cache that signing out clears. Settings → Security lists them (browser, method, passkey, IP, last active) with Sign out per device and Sign out everywhere.
- **Extension tokens**: `api_tokens` (`wst_…`, SHA-256 stored, prefix shown, shown once, revocable), accepted only on the extension's endpoints (`isExtensionPath`: `/api/extension/*`, `/api/pl/poe*`, `/api/pl/reviews/capture`, `/api/pl/suppliers/capture`, `/api/ads/ranks`). Extension 0.9.0 sends it instead of the password (and deletes a saved password on Save).
- **Server secrets**: `CRON_SECRET` / `WATCHDOG_SECRET` on `/api/cron/*` as before; `CRON_SECRET` also carries the app's calls to itself (`kick.ts`, a run's next step) on `/api/*` except `/api/auth/*`.
- **APP_PASSWORD**: emergency fallback, off unless `AUTH_PASSWORD_FALLBACK=1` (then Bearer/Basic and the `/login` form). `/login` also offers it while no passkey exists (to add the first).
- **Rate limit**: sign-in attempts 10 / 10 min / IP (in memory; passkey verify, email link asked and used, password). The old `auth_failures` IP block is no longer used (table and function kept).
- **Who did it**: the proxy sets `x-ws-auth` (dropping any the client sent): "you (passkey)", "extension token \"…\"", "the app (background)"; the Ask Scout action log records it.
- **Tests**: `src/proxy.test.ts` (every route needs auth, token scope, cron, fallback, sliding, allowlist), `src/lib/server/auth.test.ts` (password bootstrap, rate limit, email links, passkey rules with the signature check stubbed, tokens shown once). `E2E_PASSKEY=1 npm run test:a11y` runs the whole flow in Chrome with a virtual authenticator against the build (writes to the database; removes its passkey, signs out only its own sessions). The a11y run starts its server with `AUTH_PASSWORD_FALLBACK=1` and sends the password.

## External dependencies

| Service | State |
|---|---|
| **Keepa** | Live. About 21 tokens a minute refill; spend is logged per feature (Home's Keepa tile). Token-conscious: estimate before spending, report what was spent. |
| **SP-API** | Live: orders report, Request a Review (Solicitations, getOrders, getOrderItems; Buyer Solicitation role), the hourly listing watch (getItemOffersBatch; needs `SPAPI_SELLER_ID`), FBA inventory (getInventorySummaries), catalog, fee estimates, listing restrictions, offers. Nightly sync plus on demand. The **Brand Analytics** and **Finance** roles are approved but the token still gets 403: no Buy Box %, no exact fees charged (the fee estimate stands in). Retry later. |
| **Amazon Ads API** | **Approved; connector built (24 Nov 2026), connecting is a manual step.** LWA app "Wholesale Scout Ads", scope `advertising::campaign_management`, Europe: consent `eu.account.amazon.com`, token `api.amazon.co.uk`, API `advertising-api-eu.amazon.com`. Env on the server: `ADS_CLIENT_ID`, `ADS_CLIENT_SECRET` (the older `ADS_LWA_*` names still work), `ADS_REDIRECT_URI=https://ws.dgr8cali.co.uk/api/ads/callback` (must be registered as an allowed return URL on the LWA security profile, exactly). The refresh token is stored AES-256-GCM encrypted in `ads_connection` (key derived from `ADS_TOKEN_KEY`, else `ADS_CLIENT_SECRET`; changing it means connecting again). Settings → Amazon Ads (`/settings?tab=amazon-ads`; `tab=ads` is the old Ads-settings redirect): Connect, choose the UK profile, Backfill 30 days, Pull last 7 days, status of the automatic pulls. **Automatic pulls (read only; no write endpoint is used):** `src/lib/server/adsApiPulls.ts` asks Reporting API v3 for four Sponsored Products reports, records each in `ads_api_reports` (pending/imported/failed, Amazon's report id, dates) and returns; the watchdog's one-minute tick (`/api/cron/watchdog`, pg_cron) calls `advanceAdsPulls`, which starts the daily pull from 06:30 UK time (trailing 7 days; targeting 30) and checks due pending reports with backoff 30 s→5 min (Retry-After respected) for up to 2 hours, then downloads and stores them through `adsApiStore.ts`. Reports: `spCampaigns` (DAILY, groupBy campaign), `spSearchTerm` (DAILY, searchTerm), `spTargeting` (SUMMARY, targeting), `spAdvertisedProduct` (SUMMARY, advertiser); columns in `src/lib/adsapi/reports.ts` (a 400 on a column name retries with the core set). Rows are marked `source='api'` and upserted (campaign/day, search term per day, keyword/target ids, ad ids), so re-pulls replace; imported rows are never touched, and where both cover a campaign-day the API's row counts (`preferApi`, shown in Settings). A rejected token sets `ads_connection.needs_reconnect` and stops the schedule. Redirects from `/api/ads/connect` and `/api/ads/callback` are built on the origin of `ADS_REDIRECT_URI`, never on the request URL (the container's route handlers see `http://0.0.0.0:3000`). The state is a `Lax` host-only cookie (`Path=/api/ads`, 10 minutes, cleared on every callback); a refused return says `state_cookie_missing` (no cookie arrived) or `state_mismatch` (a different one) and the server logs which cookie names came, never values. Bulk-sheet import is unchanged and stays the fallback. |
| **Anthropic API** | Live (`@anthropic-ai/sdk`): Ads Explain, Recommend targets and the monthly review, Private label's review summary and Listing Writer, only on a click or the monthly schedule (off by default). Model and prices in Settings → Ads (Sonnet 5.5 default); cost per call logged in `ads_ai_calls`. Claude 5-family models think by default, hidden but billed as output (`ads_ai_calls.thinking_tokens` logs it): the Listing Writer's calls are `lean` (Sonnet 5.5 `thinking: between_tools`; Sonnet 5, Haiku 5.5, Opus 5 `disabled`; Opus 5.5, Fable, Mythos effort `low`), and their answer format caps every field (title 200, bullet 250, description 1,000, differentiation 400 characters, backend a list of ≤ 40 single words joined and trimmed to 249 bytes in code; the caps go in the descriptions, since structured outputs can't enforce lengths, and normaliseDraft enforces them). An answer cut off at max_tokens is retried once at double the limit (cap 16,000), both attempts logged; still cut off, it says "The answer was cut off (too long)" and nothing is cached. Limits: listing 8,000 (repair and per-field 4,000), Explain and Recommend targets 6,000, monthly review 8,000, Gate 4 summary 4,000; the AI routes allow 300 s. |
| **Supabase** | Self-hosted on the server (https://db.dgr8cali.co.uk; backed up nightly to Cloudflare R2 with restic and to `~/backups` for 7 days, see `docs/RESTORE.md`). Postgres with RLS on every table; pg_cron + pg_net run the watchdog (restarts stalled runs and hunts). The old Supabase Cloud project is kept untouched as a rollback. |
| **Netcup server** | Hosting (Docker; `make deploy`, `make migrate`, `make logs`). Crons in its crontab: Qogita nightly 03:00, Watchlist Sunday 06:00, Ads review 1st of the month 06:00 (does nothing unless turned on), secret from `~/wholesale-scout/.cron.env`, output in `cron.log`. Env vars in `~/wholesale-scout/.env`. |
| **Cloudflare R2 (backups)** | Live from 15 Jan 2027: bucket `dgr8cali-backups` (EU), token `ws-backups` (Object Read & Write on that bucket only, IP-restricted to 89.58.38.2/32 and 2a03:4000:65:b22::/64: the server reaches R2 over IPv6), 7-day bucket lock on the restic data, keys and snapshots. Keys in `~/.config/ws-backup/env` on the server; restic password offline (docs/RESTORE.md). Pricing (developers.cloudflare.com/r2/pricing, 8 Dec 2026): $0.015/GB-month until 15 Mar 2027 then $0.0185, egress free; well under $0.05/month at today's size. |
| **Vercel** | Retired 17 Oct 2026. `wholesale-scout.vercel.app` only redirects (308, every path) to the server; no crons. |
| **Qogita** | Live: nightly catalogue and offer pull. |
| **Email (Resend)** | Active mailer since 21 Dec: `RESEND_API_KEY`, `ALERT_EMAIL_FROM=alerts@notify.dgr8cali.co.uk`, `ALERT_EMAIL_TO`; every notification and sign-in links. SMTP (the cPanel mailbox) is supported in code but not configured: Netcup blocks outbound mail ports (465/587 time out). Self-hosted Supabase's own `SMTP_*` are separate (docker placeholders); GoTrue doesn't send mail. |
| **fail2ban (server)** | `sshd` and KaliStudio's `caddy-kalistudio` / `-slow` jails read one Caddy log for every site. WS's 401s counted and banned the home IP (28 Oct, 01:30 GMT, slow jail: 40 in 6 h → 24 h). Fix: `infra/fail2ban/caddy-kalistudio.local` (ignore `ws.dgr8cali.co.uk` and `db.dgr8cali.co.uk`, so the MCP server's 401/429s can't ban either), installed with sudo (`sudo cp … /etc/fail2ban/filter.d/ && sudo fail2ban-client reload`). |

## Backlog (priority order)

0. **Amazon API migrations** (docs/AMAZON_MIGRATIONS.md): switch Review requests' Orders API to v2026-01-01 after a week side by side with no differences (v0 removed 27 Mar 2027); then Finances v0 `listFinancialEvents` → v2024-06-19 `listTransactions` the same way (removed 27 Aug 2027); then Ads reporting v3 → Ads API v1 (v3 stops 30 Jun 2027, confirmed on Amazon's Deprecations page; the impression share report already uses v1 (step 7.9); check attribution windows first).
1. **Ads: dayparting live** (the engine is built, all off): set up Resend receiving + the webhook + `RESEND_INBOUND_SECRET` and add the app's address to the Amazon hourly report; after 14+ days of data review the proposed schedules, then switch on one product and Apply.
2. **Ads: Phase 3, the Ads API connector**, continued (connection, profile choice and automatic read-only report pulls are built; see Settings → Amazon Ads): pull entities (campaign settings), hourly data for budget timing, keyword-level days (impression share is built: step 7.9).
3. **Ads: competitor research** (keyword research is built: Ads → Keywords; the competitor tracker is built: product page → Competitors; next: approve the suggested competitors, check the first runs' Keepa tokens and fallback use, and feed keyword finder opportunities to the launcher and the rules).
4. **Stock: TikTok/eBay sales recording in use** (record real sales so demand, cover and reorder points mean something; a faster entry path or imports from TikTok Shop/eBay order exports).
5. **General: move pg_net out of the public schema** (Supabase advisor: extension in public).
6. **General: more notification kinds**: listing alerts (title, images, category changes; placeholder now), stock low/out, reorder due, hunt finished.
7. **General: data backup workflow**: done in step 8.0 (nightly R2 + local copy, monthly restore test). Still open: `~/kalistudio-slots` and KaliStudio's own database are not backed up (revisit at KaliStudio launch); whether Netcup takes server snapshots is unknown.
8. **Sourcing, step 5:** contact details and quote requests (most factories publish no price), Qogita offers, add to Suppliers, screening. Re-measure prices on real searches. Delete the spike's Brave data under `docs/ui-audit/supplier-spike/`.

## Known rough edges

- **Ads account not shared (24 Dec 2026)**: market share weeks already stored aren't fetched again after switching to another profile, and a dayparting window that ends while the account isn't shared leaves its bid moved until the account is back (then it's put back).
- **Backups (15 Jan 2027)**: the R2 token is IP-restricted, so if the server's IPv6 /64 or IPv4 changes, backups fail with 403 until the token's allowlist is updated (the failure is emailed). First run 14 Dec 2026: backup 22 s (56 MiB in R2), restore test 39 s, 185/185 tables matching (docs/RESTORE.md). The vault holds no secrets yet, so the restore test's decrypt check is empty until one is added (the key's hash was checked against live by hand). A restic repository password lost means the offsite backups can't be read: keep the paper copy.
- **Market share (12 Jan 2027)**: written against the v1 docs and fake responses; no v1 report has been fetched live yet. Unverified until the first one: the GZIP_JSON row layout (the parser takes nested or dotted names, arrays or one object a line), whether the share comes as 0.25 or 25 (read from the file, saved per report as `scale`), whether `topOfSearchImpressionShare` is 0–1 or 0–100 (read from the values), and how fast Amazon builds a report. The 13-week backfill takes at least 13 reports, one at a time. Paid share is account-wide: two products on one term show the same figure. The 2-pack has no SQP rows, so it shows paid share only.
- **Search visibility (10 Jan 2027)**: the 2-pack (B0HM8FBX3T) and B0H9ZH3RV5 have had 0 SQP rows every stored week, so their Visibility is empty until Amazon reports them (brand registry or too few searches). Only 5 weeks were stored before the 13-week backfill. A FATAL batch fails all its ASINs for that week (retried after a day only for the latest week). A Top Search Terms read started before 05:00 runs past it. `cpu_ms` is whole-process CPU (other requests in that time count). The week of 6 Dec's Top Search Terms request went FATAL on Sunday 13 Dec under the old rule; it's asked again after 24 hours, in the night window (Tue 15 Dec 02:00). The visibility rules need 2 (ease off) or 3 (slipping) stored weeks; the 2-pack has none, so both rules skip it.
- **Reverse ASIN (9 Jan 2027)**: written against fake reports; the real files' size and rows kept show on the Reverse ASIN tab once the backfill runs (12 requests, one a tick, each file read in the background). Opportunities need approved competitors (none yet). A competitor approved later has rows only from weeks read after it was suggested or tracked. The defence check compares only the newest two weeks; the listing check needs every word of the term (stems, any order).
- **Competitor tracker (8 Jan 2027)**: written against fake SP-API and Keepa responses; the first live run (07:00 after you approve competitors) will show the real getCompetitiveSummary shape, how often the v0 fallback is needed and Keepa tokens a day (the run line on the tab). Featured offer is read as the one with the most glance-view weight when Amazon returns several. Keepa related products aren't used (only with the costly offers option). Suggestions come only from Brand Analytics clicked ASINs today: no product-targeting campaigns target ASINs yet.
- **Amazon compliance pass (7 Jan 2027)**: the 75-character title rule comes from a Seller Central notice (no public URL yet). Since step 7.5 the backend limit and the review window are confirmed; the reimbursement windows are partly confirmed (US announcement; UK page needs a login), and the 30 Jun 2027 Ads v3 end date is confirmed since step 7.9 (Amazon's Deprecations page; the release notes RSS had no entry). `reports.retention` was checked on 24 Dec 2026: 18 months is documented for the ledger; Amazon states no limit for reimbursements or returns. The Orders v2026 `getOrder` response wrapper (`{ order }` or bare) isn't verified against a live call; the side-by-side comparison will show it. The Amazon changes watch's PTD diff compares limits and required attributes only (not enums or descriptions); its first run stores a baseline. The Private-label writer's 75-character titles can't hold every use: the uses check is soft.
- **Listing optimiser not yet run against a real patch** (written 5 Jan 2027 against a fake SP-API; nothing was sent): unverified are the exact VALIDATION_PREVIEW response (read as status VALID/INVALID with issues), the attributes' language tag Amazon expects back (the one it returned is reused), whether a Product Type Definitions schema always carries the limits where they're read (a missing one shows as "not scored yet"), and the Sales and Traffic report's per-ASIN shape for a date range. The "benefit first" bullet check is a heuristic (a spec word, a number or the brand at the start fails it). A+ needs the A+ Content role; without it A+ shows "not known". On the first live read (5 Jan 2027) Product Type Definitions gave 200 title characters, 700 per bullet and 2000 for generic_keyword (PERSONAL_PILL_DISPENSER, ANIMAL_HARNESS); Since step 7.6 the 75-character title and 249-byte backend rules apply over the PTD figures (register rows `listing.title.max`, `listing.backend.max-bytes`). Fix first leaves out the images group's copy of an Amazon image issue.
- **FBA receipts are inbound only**: WS doesn't match a receipt into FBA to Amazon's shipment; it counts as on its way for the FBA transit + check-in days, less SP-API's inbound, then drops out whether or not Amazon has checked it in. The duplicate guard needs a supplier on both receipts (a manual receipt with none isn't compared).
- **Restock plan's sold-out days and storage are estimates**: no daily FBA history exists, so the sold-out days are rebuilt from the inventory ledger (to its last day, which lags a day or two; a day with FBA sales always counts as in stock; days before launch or outside the ledger reports read are not counted as sold out), and Amazon's storage fee comes as one sum for the account, shared per unit, not by volume. Several items on one ASIN: Amazon's stock and sales sit on the first. The older **Reorder** tab (30-day rate, reorder point) still runs alongside the plan.
- **No IDR portal API**: Amazon's verdict on a defect and its TRID are read by you in the portal, not by WS.
- **SB video uploads over 60 MB**: Caddy's `ws.dgr8cali.co.uk` block has `request_body max_size 60MB` (`/etc/caddy/Caddyfile`, not in the repo), so a video above 60 MB is refused with 413 before it reaches the app's streaming upload (cut-off 510 MB). Raise it for `/api/ads/sbsd/assets/upload` (sudo) before uploading a large video.
- **MCP rate limit is per process** (in memory, like the sign-in limit): a restart resets it. The audit table has no pruning yet.
- **Review tracker**: Amazon's star rating is its own weighted average, not a plain one, and Keepa gives no per-star counts, so a new 1- or 2-star rating is inferred from the rating and count and flagged only when certain from the rounded figures; one that barely moves the average goes unflagged. Keepa's ratings count can lag Amazon's by a day or so, and Keepa noted Amazon stopped showing a separate review count in April 2025 (the count tracked is the ratings count).
- **Review requests not yet run against Amazon** (written 13 Dec 2026 against mocked responses; the switch is off): unverified are the solicitation actions body (the action's name is read from `_links.actions[].name` or its href, and from `_embedded.actions`), whether the request answers 201 with an empty body, the wording Amazon uses when an order's request is no longer available (matched by /expired|no longer|not available|not eligible|outside/), whether getOrders returns `LatestDeliveryDate` for FBA orders, and whether getOrderItems is allowed without the PII role (it's best effort: ASIN stays empty if not).

- **Reimbursement finder not yet run against the live account** (written 31 Dec 2026 against a fake SP-API): unverified are the ledger report's exact column names and date format, its maximum window (a month is asked for), the adjustment reason codes in use for the UK (M/5 lost, E/6/7/Q damaged, F found), the reimbursement reason names matched (/lost|damaged.*warehouse/, /inbound/), whether Amazon's case ID in the reimbursements report matches the one shown in Case Log, and whether Fulfillment Inbound v2024-03-20 lists shipments made in the older workflow. Refunds go back only 180 days (Profit's Finances backfill), so the refunded-not-returned check can't see older refunds. The reimbursements report gives no shipment ID, so inbound reimbursements are matched by FNSKU only. WS keeps no history of your size and weight, so the fee check can't prove they didn't change.

- **Profit, checked against live data (Dec 2026)**: payouts match Amazon's emails; service fees (subscription, storage, inbound, disposal, coupon) and debt recoveries come undated in v0 and are dated to the day read, so one posted near a settlement's boundary can land in the neighbouring settlement (the settlements check would show a pair of equal and opposite differences). Still unverified are whether the fee amounts in the events include the VAT Amazon charges a non-registered seller (read as included; the setting flips it), the marketplace name multi-channel orders carry (anything not "Amazon.co.uk" is "other"), whether MCF fees come as shipment events or service fees, whether events Amazon defers (DD+7) appear only once released and under which posted date (the 14-day re-read may miss a late one), which adjustment types appear (classified by name), and that payouts reconcile with the proceeds. Returned units are assumed unsellable (no FBA returns report is read). Ad spend counts on the ship date's orders (posted date), not the purchase date. Amounts in another currency are added as if GBP (a notice says so).
- **Ads auto-apply not yet run for real** (written 14 Dec 2026 against mocked responses; every switch is off). "Changed elsewhere" compares Amazon with the app's own rows, which only the bulk import and WS's own applies update: a bid moved elsewhere and then imported again reads as WS's record, so it isn't flagged. The rules refresh only on days a product is due, and only while Auto-apply is on.
- **Sponsored Brands and Display not yet run against the live account** (written 28 Dec 2026 against a mocked Ads API): unverified are the SB v4 create body for productCollection/video ads (`brandLogoAssetID` casing, landingPage PRODUCT_LIST/STORE), the /moderation/results response media type and shape (`moderationResults[]`; the ad's own creativeStatus is the fallback), the asset upload flow's PUT headers, whether `brandEntityId` from /brands is what the SB campaign wants, SB v3 keyword list Accept header, the SD views audience expression, and whether the report column names WS asks for are all accepted (SB v3 reports are "preview" and legacy non-multi-ad-group SB campaigns return no data).
- **Launch in Amazon not yet run against the live account** (written 27 Dec 2026 against a mocked Ads API): unverified are that Amazon makes an auto campaign's four targeting groups with its ad group (assumed; the launcher lists them and sets their state and bid, and creates any that are missing), the productAds body for a seller (sku only), placementBidding with a 0% top-of-search adjustment, nameFilter EXACT_MATCH on campaigns/list, and campaigns/delete archiving a campaign with everything under it (WS marks the children archived itself).
- **Ads API apply not yet run against the live account** (written 12 Dec 2026 against mocked responses; the kill switch is off): unverified are the exact 207 body (`{<key>: {success:[{index, <id>}], error:[{index, errors}]}}`), the list filters and default state filter (an archived entity missing from a list reads as stale), `dynamicBidding` merge semantics on PUT, the negativeTargets expression casing, Retry-After as seconds, and whether PUT state works on an archived keyword. Created keywords and negatives are not inserted locally; the next bulk import brings them in.
- **Amazon Ads pulls not yet run against the live account** (written 24 Nov 2026 against mocked responses): the exact column names Amazon accepts per report, the shape of the 425 duplicate message (the report id is read from it), the search-term report's keyword fields, and whether the targeting report has product-target expressions in `targeting` are unverified. Search-term daily API rows replace overlapping older imported ranges whole in the dashboard's newest-range logic (known caveat). The advertised-products report has no ad id, so API product ads get a made-up `api:<adGroup>:<asin>:<sku>` id beside the bulk file's rows.
- **Amazon Ads `state_mismatch` on the first live connect (24 Nov 2026) is not root-caused**: in a local Chromium the cookie survives a cross-site return (302 and POST→302) and the compare is correct, so the live cause is outside the app code (reverse proxy, a second Connect in another tab, or the 10 minutes). The callback now reports `state_cookie_missing` vs `state_mismatch` to tell them apart.

- Next steps: Keepa's low-token step
  comes back each day it's still low (its condition has no change to wait for). Ad spend in the key numbers reads daily campaign
  rows only; with range reports alone it shows the date the data stops.
- Ask Scout's £ uses the AI price table's Sonnet 5.5 row ($3 / $15 per million tokens); Anthropic now lists Sonnet 5.5 at $2 / $10, so the
  costs shown are 1.5 times the real cost until the prices in Ads → Rules → Ad settings are updated. A lead's "contacted" status is the only
  sign of no reply: the app doesn't read messages.

- **Extension 0.5.6** fixes what it could put in chrome://extensions → Errors (an uncaught "Amazon took over 30 s to load" when a rank-check tab was closed, uncaught background errors, unchecked `lastError` in the popup, the reviews parser's warning on product pages, whose new `reviewTitle`/`reviewText` markup it couldn't read). Checked in a scratch Chromium with the shipped and fixed copies; old entries stay listed until **Clear all**.
- **Ads bulk sheets: the first launch upload accepted after two fixes**: the first real upload attempt (the B0HM8FBX3T launch sheet, 18 Oct 2026) was rejected as a whole because the file carried the export's "Sheet3" version sheet ("the first three column headers must be Product, Entity then Operation"); the other 50 rows were only "not processed" because of it. The second attempt was rejected for "campaign name has invalid characters": the names used an en dash ("B0HM8FBX3T Auto – 2026-10-19"), and the bidding strategy was the export's "Dynamic bids – down only". Both were fixed the same day: every upload (launch and proposals) is the "Sponsored Products Campaigns" sheet alone; launch names use a plain hyphen; strategies are written as the upload takes them ("Dynamic bids - down only", mapped from the export's en-dash spelling) and placements in the upload's casing ("Placement Top"); and a guard refuses to write a batch with any non-ASCII character in a name, temporary ID or fixed-value column (keyword text is exempt). Tests check each workbook's sheets, their first three headers, and the guard. **Accepted**: a copy of batch "2026-10-18 #1" with exactly those fixes, applied by hand, was uploaded on 18 Oct 2026 at 01:58: Success, 50/50 rows processed, 0 errors. The batch is marked uploaded. Its campaigns are B0HM8FBX3T Auto - 2026-10-19 (A00416231CTWH2NB1JO6R), Broad - 2026-10-19 (A004190334LW4B2GMPN3J) and Exact - 2026-10-19 (A00417791L0MY51SPNGKF); its launch batch and plan carry the same hyphenated names, so the next bulk export's import matches them. Confirmed accepted by Amazon: "Placement Top" and "Dynamic bids - down only". Not yet through an upload: "Placement Rest Of Search", "Product Page" and "Amazon Business" (Amazon's documented casing), "Dynamic bids - up and down", and Update rows (a proposals batch). Amazon's error report is kept in `docs/samples/ads/bulk-error-report.xlsx` (format in the `.md` beside it). Batch "2026-10-02 #1" (7 proposals) waits to be uploaded or discarded.
- **Daily Ads reports** are parsed against a sample in Amazon's format: the first real daily Campaign/Placement export confirms the column names.
- **Bid up, Budget, Revive** need the daily Campaign report imported; impression share, hourly budget timing and keyword-level days need the Ads API.
- **Keepa's salesRankDrops** undercounts fast sellers: Niche Hunt's direct mode filters on monthlySold instead, and the Niches incumbent check costs up to about 83 tokens a niche (a finder page per distinct search term, and the finder returns ASINs only, so 25 are detailed to read titles and sales).
- **Off-niche incumbents** use Keepa's category; a few borderline products (filed elsewhere but near the niche) are excluded.
- **Products** loads 50 a page from the server: a column sort orders only the loaded page.
- **Gate 7's stock line** from a quote is units × the rounded landed cost per unit (pennies off the quote's total).
- **Stock** demand for the pill box is thin: no Amazon orders after 13 Sept in the sync, 0 FBA units, and no TikTok/eBay sales recorded yet.
- **The StockPilot app** still runs against its own Supabase project; a Dyad chat log on disk (`~/dyad-apps/StockPilot/.dyad/chats/44/…`, gitignored) holds its old project's anon key in plain text.
- **AI prices are assumed defaults** ($3/$15 per M tokens for Sonnet 5.5, $1/$5 Haiku 4.5, $5/$25 Opus 5.5, £0.79 per $): check them against Anthropic's pricing and edit in Settings → Ads.
- **The monthly review** needs the daily Campaign report for per-month figures and batch before/after verdicts; with range data only it says so. No batch has been uploaded yet, so no verdict has been tested on real data.
- **The review miner** has no part-of-speech tagger: phrases are content-word pairs and triples after stop words, so a few odd ones ("too easily") show; Ignore hides them. Tested on a fixture of 40 fake reviews; the first real Amazon paste confirms the splitting.
- **Stock audit** records "you" as the actor: the app has one user behind the sign-in, so it doesn't tell people apart.
- **Order currency**: the landed cost per unit is kept in £; editing an order's price in another currency or its rate re-works the £ (and its receipt's unit cost).
- **Ordered stock shows as "out" on Levels** until it's received (e.g. the Biotene and Lifeproof items made from their product-page purchases).
- **Rule windows on range data**: search terms and keywords come in import ranges, not days, so a window shorter than an import counts that import in full (the rule says so). Exact windows need imports of about the window's length, or the Ads API.
- **The pill box's keyword bank is thin** (1 harvested term): it has no linked private-label candidate (no Opportunity Explorer terms) and no rank checks (removed in Step 7.8; see Visibility).
- **Ads bulk import** (fixed 28 Oct 2026): Amazon's export (written by Apache POI) began stating the campaigns sheet's range as `A1:BB1`, the header row only. SheetJS trusts a two-cell `<dimension>` (a one-cell `A1`, as in the 20 Oct export, is ignored), so every entity row was dropped and the search terms failed with "Campaign … has rows but no Campaign row in the file". `parseBulk` now reads with `nodim: true` (the range comes from the cells). A row whose campaign really has no Campaign row is skipped with a warning naming the campaign and what was skipped, shown in the import preview, instead of failing the file. Regression fixture: `docs/samples/ads/bulk-stale-dimension.xlsx` (the 28 Oct export trimmed to two campaigns, original XML). Still not read, as before: "Negative product targeting" rows (4 in that export).
- **Ads Dashboard periods** (fixed 28 Oct 2026): of a campaign's overlapping bulk/campaign-report ranges the widest won, so after 28 Oct's import (29 Sept – 28 Oct) the B0HM8FBX3T card kept 20 Oct's (20 Sept – 20 Oct, a day wider). The dashboard's figures and search terms now take the newest first (`newestRanges`: latest end date, then latest import, then widest; identical dates count once, keyword-named search-term rows first). An older range that overlaps a newer one is left out whole: a range's totals can't be split by day, so its days outside the newer range drop too (a disjoint older period still adds). Daily rows still win over ranges when a campaign has any (unchanged). The rules' keyword lifetime orders keep widest-first (`chooseRanges`). Test: `src/lib/server/adsDashboard.test.ts`.
- **Supplier Scout** reads Alibaba's markup as of Oct 2026 (`ALIBABA_SELECTORS` in `extension/alibaba-parse.js`): a markup change shows as unread cards in the panel and the console. Trade Assurance and Verified Pro aren't marked per card on that page (Trade Assurance comes from the page's filter); a price in another currency than the page's £ isn't converted (Unit unclear, half the price points); the price per our unit needs one count in the title when the units differ.
- **Niches' any-term match**: a broad one-word search term ("fishing") accepts any title with that word in the category, so off-niche words carry more weight for such niches.
- **Niches' off-niche filter** is word-based: a real product whose title happens to say "kids" or "replacement" is left out, and an off-niche one without those words (a dry bag titled "fishing bag") still counts. Excluded products are listed under the check with the reason.
- **Niche Import's word flags** are whole-word matches on fixed lists, so broad words can misfire ("unit" in "air con unit"). Brands match as whole phrases (the term is the brand, starts with it, or has a 5+ character brand after a space), so "key ring" isn't Ring but a short brand later in a term ("outdoor tapo") is missed. The brand list is editable.
- **Opportunity Explorer growth** can be huge for one-off events: eclipse glasses read +56,382% over 180 days (the file's 563.8175 is a fraction, like the rest of the column). Anything over +150% is a spike.
- **SP-API roles** (Brand Analytics, Finance): see above.

## Conventions for every session

- **Read this file first**, and `AGENTS.md`: this is Next.js 16 (read `node_modules/next/dist/docs/` before writing Next code; `proxy.ts` not middleware; route params are a Promise).
- **After every commit, `git push origin main`** and report the commit hash with "pushed". If the push is rejected: `git pull --rebase origin main`, re-run `npm test`, push again.
- **Never push with failing tests or a failing build** (`npm test`, `npm run lint`, `npm run build`, and after UI changes `npm run test:a11y` on the build).
- **Migrations**: a new file in `supabase/migrations/` (`YYYYMMDDhhmmss_name.sql`), run with `npm run migrate` (never ask the user to paste SQL), then `npm run schema:backup`, all before pushing.
- **RLS on every new table**, and `revoke all … from anon, authenticated` (the server uses the service role).
- **Never commit `.env.local`** or any secret; never print `DATABASE_URL`, tokens or keys (names only).
- **Report token costs**: estimate Keepa spend before a run and say what was spent after; don't spend tokens on checks the data already answers.
- **Update `docs/STATUS.md`** in every commit that changes features.
- **A select returns at most 1,000 rows** (Supabase's max-rows), whatever `.range()` or `.limit()` asks. Any query that could pass 1,000 rows reads through `selectAll(table, cols, order, where)` / `allRows()` (`src/lib/server/db.ts`: a page at a time, ordered by a unique key) or is paged for the user. The FakeDb applies the same cap (`maxRows`, 1,000; lower it in a test to prove paging).
- **Every top-level page has a Help article** (the coverage test enforces it); new data tables sort through `useSortable`/`SortTh` (`src/components/SortableTable.tsx`).
- **Don't touch `scripts/.b.mjs`** (the user's).
- **Disk**: `npm run clean` removes `.next`, `test-results` and `playwright-report`; `predev` clears `.next/dev` past 3 GB (Turbopack's dev cache has no limit). Screenshots in `docs/ui-audit/` stay local (gitignored).
