/**
 * The one Claude price table every AI feature costs its calls with (Ad settings → AI, Draft with Scout, the
 * Listing Writer, reviews, Ask Scout, supplier search). $ per million tokens.
 * @amazon-rule ai.anthropic-prices (checked against Anthropic's pricing page; re-check it there, never from memory)
 *
 * cacheReadUsd is what a cache hit costs (5% of input on Opus 5.5 and Sonnet 5.5, 10% on Haiku);
 * cacheWriteUsd is the 5-minute cache write (125% of input). Haiku 5.5 is priced for prompts up to 100k
 * tokens: WS's contexts are capped at about 20k.
 */
export interface ModelPrice { id: string; label: string; inUsd: number; outUsd: number; cacheReadUsd: number; cacheWriteUsd: number }

export const MODEL_PRICES: ModelPrice[] = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (balanced)", inUsd: 2, outUsd: 10, cacheReadUsd: 0.1, cacheWriteUsd: 2.5 },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (most capable)", inUsd: 4, outUsd: 20, cacheReadUsd: 0.2, cacheWriteUsd: 5 },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fastest, cheapest)", inUsd: 0.1, outUsd: 0.5, cacheReadUsd: 0.01, cacheWriteUsd: 0.125 },
  { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5 (older)", inUsd: 1, outUsd: 5, cacheReadUsd: 0.1, cacheWriteUsd: 1.25 },
];

/** The model for reviews, Explain, targets, Ask Scout and supplier search. */
export const DEFAULT_AI_MODEL = "claude-sonnet-5-5";
/** The model for listing copy: Draft with Scout and the Listing Writer. */
export const DEFAULT_DRAFT_MODEL = "claude-opus-5-5";

/** The table's price for a model id ("claude-haiku-4-5" and its dated id are the same model); null when unknown. */
export function priceOf(model: string): ModelPrice | null {
  const bare = (id: string) => id.replace(/-\d{8}$/, "");
  return MODEL_PRICES.find((m) => m.id === model) ?? MODEL_PRICES.find((m) => bare(m.id) === bare(model)) ?? null;
}

/**
 * A price with the cache rates kept in proportion when only input and output were edited in settings
 * (an override of $3 in on a model whose cache read is 5% of input reads at $0.15).
 */
export function withCacheRates(model: string, inUsd: number, outUsd: number): ModelPrice {
  const base = priceOf(model);
  const readShare = base ? base.cacheReadUsd / base.inUsd : 0.1;
  const writeShare = base ? base.cacheWriteUsd / base.inUsd : 1.25;
  return { id: model, label: base?.label ?? model, inUsd, outUsd, cacheReadUsd: inUsd * readShare, cacheWriteUsd: inUsd * writeShare };
}
