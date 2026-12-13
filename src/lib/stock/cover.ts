/**
 * Days of cover, one function for every page, two figures:
 * - total cover: the stock you hold anywhere ÷ units sold a day over the last 30 days. All products, the
 *   product page, Stock, Restock and the Clear stock goal's "cover over 120 days" test.
 * - FBA cover: FBA sellable alone ÷ Amazon's FBA units a day, the faster of the last 14 and 30 days. The
 *   Ads stock guard: home stock can't be sold through an ad until it's sent in.
 */
export const COVER_DAYS = 30;
/** The recent window FBA cover also looks at (it takes the faster of the two rates). */
export const FBA_FAST_DAYS = 14;

/** What counts as stock for days of cover. */
export const COVER_STOCK = "FBA sellable + FBA reserved + FBA inbound + your own stock (self-ship and TikTok FBT, from Stock)";
/** What the rate is. */
export const COVER_RATE = `units a day over the last ${COVER_DAYS} days: Amazon's orders plus the sales recorded in Stock`;

/** What FBA cover counts. */
export const FBA_COVER_STOCK = "FBA sellable only (Amazon's fulfillable units: reserved ones, for customer orders, FC transfers and FC processing, are left out, as are inbound and your own stock)";
/** FBA cover's rate. */
export const FBA_COVER_RATE = `Amazon's FBA units a day, the faster of the last ${FBA_FAST_DAYS} and ${COVER_DAYS} days`;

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

export interface CoverRates {
  /** Every sale a day over COVER_DAYS: Amazon's orders plus Stock's own. */
  perDay: number;
  /** Amazon FBA units a day over FBA_FAST_DAYS and over COVER_DAYS. */
  fba14: number; fba30: number;
}
export interface Cover { totalCoverDays: number | null; fbaCoverDays: number | null; fbaPerDay: number }

/** Both figures: total cover (all stock, 30-day rate) and FBA cover (FBA sellable, the faster FBA rate). */
export function cover(p: CoverParts, r: CoverRates): Cover {
  const fbaPerDay = Math.max(r.fba14, r.fba30);
  return { totalCoverDays: coverDays(coverStock(p), r.perDay), fbaCoverDays: coverDays(p.fbaSellable, fbaPerDay), fbaPerDay: Math.round(fbaPerDay * 100) / 100 };
}

/** "721 d total · 47 d at FBA" (∞ when nothing sells). */
export function coverPair(total: number | null, fba: number | null): string {
  const d = (n: number | null) => (n == null ? "∞" : `${Math.round(n)} d`);
  return `${d(total)} total · ${d(fba)} at FBA`;
}

/** The stock guard's default thresholds: pause under 3 days of FBA cover, slow under 10. Automation → Rules → Stock guard changes them. */
export const GUARD_PAUSE_DAYS = 3;
export const GUARD_SLOW_DAYS = 10;
/** The guard's thresholds as saved (Automation → Rules → Stock guard), for the cover chips. */
export interface GuardThresholds { pauseDays: number; slowDays: number }
export const DEFAULT_GUARD: GuardThresholds = { pauseDays: GUARD_PAUSE_DAYS, slowDays: GUARD_SLOW_DAYS };

/** A chip's tone for FBA cover against the guard: red where it pauses, amber where it slows (no end, 9999+, is neither). */
export function fbaCoverTone(fba: number | null, guard: GuardThresholds = DEFAULT_GUARD): "bad" | "warn" | null {
  return fba == null || fba >= 9999 ? null : fba < guard.pauseDays ? "bad" : fba < guard.slowDays ? "warn" : null;
}

/** The cover chip's tone (All products, the product header): FBA cover's against the guard, else total cover's (red under 3, amber under 10, plain to 21, green above). */
export function coverChipTone(total: number | null, fba: number | null, guard: GuardThresholds = DEFAULT_GUARD): "bad" | "warn" | "neutral" | "good" {
  const t = total == null || total >= 9999 ? null : total;
  return fbaCoverTone(fba, guard) ?? (t == null ? "neutral" : t < 3 ? "bad" : t < 10 ? "warn" : t <= 21 ? "neutral" : "good");
}
