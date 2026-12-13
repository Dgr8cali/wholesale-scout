/**
 * No scraping (Step 7.8): WS never fetches an Amazon search results page, from the app, a script or
 * the browser extension. Search visibility comes from Brand Analytics (Search Query Performance).
 * noSearchPages.test.ts scans the code with these patterns; isSearchPage guards any URL WS builds.
 */

// @amazon-rule policy.no-search-pages
export const SEARCH_PAGE_PATTERNS: RegExp[] = [
  // amazon.co.uk/s?k=…, amazon.co.uk/s/ref=…, amazon.com/s?… (any Amazon storefront domain)
  /amazon\.(?:co\.uk|com|de|fr|it|es|nl|se|pl|com\.be|ie|ca|com\.mx|com\.au|co\.jp|in|ae|sa|com\.tr|sg|com\.br)\/s(?:[?/#]|$)/i,
  // a search path written on its own: "/s?k=" or "/s?field-keywords="
  /["'`]\/s\?(?:k|field-keywords|rh|i)=/i,
  // the old search form's parameter
  /field-keywords=/i,
];

/** Whether a URL is an Amazon search results page (never to be fetched). */
export function isSearchPage(url: string): boolean {
  return SEARCH_PAGE_PATTERNS.some((re) => re.test(url));
}
