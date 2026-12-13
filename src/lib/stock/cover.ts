/**
 * Days of cover, one definition for every page (All products, the product page, Stock, the Ads stock
 * guard and goals): the stock you hold anywhere ÷ units sold a day over the last 30 days.
 */
export const COVER_DAYS = 30;

/** What counts as stock for days of cover. */
export const COVER_STOCK = "FBA sellable + FBA reserved + FBA inbound + your own stock (self-ship and TikTok FBT, from Stock)";
/** What the rate is. */
export const COVER_RATE = `units a day over the last ${COVER_DAYS} days: Amazon's orders plus the sales recorded in Stock`;

export interface CoverParts { fbaSellable: number; fbaReserved: number; fbaInbound: number; home: number; tiktokFbt: number }

/** The units days of cover counts (negative own-stock balances count as none). */
export function coverStock(p: CoverParts): number {
  return p.fbaSellable + p.fbaReserved + p.fbaInbound + Math.max(0, p.home) + Math.max(0, p.tiktokFbt);
}

/** Days the stock lasts at this rate, to one decimal; null when nothing sells (no end in sight), 0 when there's none. */
export function coverDays(units: number, perDay: number): number | null {
  if (units <= 0) return 0;
  return perDay > 0 ? Math.round((units / perDay) * 10) / 10 : null;
}
