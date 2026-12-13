/**
 * Amazon's listing limits that WS applies whatever Product Type Definitions says (Step 7.6). A leaf module: the listing
 * optimiser and the Private-label Listing Writer both import it. Each names its row in the register (amazonRules.ts,
 * docs/AMAZON_RULES.md); never change one from memory.
 */

/**
 * Amazon's title rule (all categories except Media, from 27 Jul 2026): item name at most 75 characters including spaces;
 * over it Amazon may replace the title with its own or suppress the listing. Product Type Definitions still says 200,
 * so this applies whatever the schema says.
 * @amazon-rule listing.title.max
 */
export const TITLE_MAX_CHARS = 75;
/** Item Highlights at most 125 characters, shown only when the title is 75 or fewer. @amazon-rule listing.highlights.max */
export const HIGHLIGHTS_MAX_CHARS = 125;
/** @amazon-rule listing.image.min-px */
export const MAIN_IMAGE_PX = 1000;
/**
 * Backend search terms (generic_keyword): 249 bytes is Amazon's hard limit; over it the whole field can be ignored.
 * Product Type Definitions says 2000 bytes, so the smaller of the two applies.
 * @amazon-rule listing.backend.max-bytes
 */
export const BACKEND_MAX_BYTES = 249;
