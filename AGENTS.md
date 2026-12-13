<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Amazon rules

Never use an Amazon limit, rule or API version from memory. Check Amazon's current docs, cite the URL and date, and add or update the row in docs/AMAZON_RULES.md.

The same row goes in `src/lib/amazonRules.ts`, and the code that uses it carries an `@amazon-rule <id>` tag (`src/lib/amazonRules.test.ts` checks both).

# No scraping

WS must never fetch amazon.co.uk search pages (or any Amazon search results page: `/s?k=…`, `/s/…`, `field-keywords`), from the app, a script or the browser extension. Search visibility comes from Brand Analytics (Search Query Performance), not from search pages. Register row `policy.no-search-pages`; `src/lib/noSearchPages.test.ts` scans the code and fails on a search-page URL.
