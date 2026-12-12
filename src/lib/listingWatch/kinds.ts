/** Every listing alert kind: the Listing watch's (offers, Buy Box) and the Listing guard's (the listing's content and health). */

export const WATCH_KINDS = ["hijacker", "hijacker_gone", "buybox_lost", "buybox_regained", "undercut", "no_buy_box", "share_low", "share_drop"] as const;
export const GUARD_KINDS = [
  "listing_issue", "listing_suppressed", "listing_status", "listing_title", "listing_brand", "listing_image", "listing_bullets", "listing_category", "listing_price_missing",
] as const;
export type WatchKind = (typeof WATCH_KINDS)[number];
export type GuardKind = (typeof GUARD_KINDS)[number];
export type AlertKind = WatchKind | GuardKind;

export const ALERT_TITLE: Record<AlertKind, string> = {
  hijacker: "Possible hijacker",
  hijacker_gone: "Seller gone",
  buybox_lost: "Buy Box lost",
  buybox_regained: "Buy Box back",
  undercut: "Undercut by a competitor",
  no_buy_box: "No Buy Box",
  share_low: "Low Buy Box share",
  share_drop: "Buy Box share dropped",
  listing_issue: "Listing error",
  listing_suppressed: "Listing suppressed or inactive",
  listing_status: "Listing status changed",
  listing_title: "Title changed",
  listing_brand: "Brand changed",
  listing_image: "Main image changed",
  listing_bullets: "Bullet points changed",
  listing_category: "Category changed",
  listing_price_missing: "Price missing",
};

/** Kinds that stay open until their condition ends; the rest are events (closed when raised, or open until dismissed: changes). */
export const CONDITION_KINDS: AlertKind[] = ["hijacker", "buybox_lost", "undercut", "no_buy_box", "share_low", "share_drop", "listing_issue", "listing_suppressed", "listing_price_missing"];
/** Changes: open (for Today) until dismissed. */
export const CHANGE_KINDS: AlertKind[] = ["listing_status", "listing_title", "listing_brand", "listing_image", "listing_bullets", "listing_category"];
/** Follow-ups: closed as they're raised. */
export const FOLLOW_UP_KINDS: AlertKind[] = ["hijacker_gone", "buybox_regained"];
