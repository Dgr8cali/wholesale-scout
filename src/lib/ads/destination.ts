/**
 * Where a product's harvested terms go: the campaign picked on its "Price, costs and target" panel,
 * else its newest enabled Exact campaign. Never a paused or archived one: with nowhere to go the
 * answer says why, and the proposal is flagged "no destination". Shared by the rules and the keyword bank.
 */
export interface DestCampaign {
  id: string; campaignId: string | null; name: string; asin: string | null; targeting: string | null; state: string | null;
  /** When it started (the exports give no creation date), then when the app first saw it. */
  startDate?: string | null; firstSeen?: string | null;
}
export interface DestKeyword { campaign: string; adGroupId: string; matchType: string; state: string | null }
export interface DestAdGroup { adGroupId: string; campaign: string; state: string | null }

/** As stored on a proposal's entity; null when there's nowhere to send the term. */
export interface HarvestDestination { campaignId: string; name: string; by: "you" | "automatic" }

const live = (state: string | null | undefined) => !/archived|paused/i.test(state ?? "");

/** An enabled manual campaign that targets keywords (an auto or product-targeting one can't hold them). */
export const canTakeKeywords = (c: { campaignId: string | null; targeting: string | null; state: string | null }, keywords: number) =>
  !!c.campaignId && live(c.state) && !/auto/i.test(c.targeting ?? "") && keywords > 0;

export type Destination<C> = { campaign: C; adGroupId: string; to: HarvestDestination } | { campaign: null; why: string };

export function harvestDestination<C extends DestCampaign>(
  asin: string, data: { campaigns: C[]; keywords: DestKeyword[]; adGroups: DestAdGroup[] }, override?: string | null,
): Destination<C> {
  const kwIn = (id: string) => data.keywords.filter((k) => k.campaign === id && !/archived/i.test(k.state ?? ""));
  /** The running ad group its keywords are in, else any running one. */
  const groupOf = (id: string) => {
    const groups = data.adGroups.filter((g) => g.campaign === id && live(g.state));
    return (groups.find((g) => kwIn(id).some((k) => k.adGroupId === g.adGroupId)) ?? groups[0])?.adGroupId ?? null;
  };
  const usable = (c: C) => canTakeKeywords(c, kwIn(c.id).length) && groupOf(c.id) != null;
  const found = (c: C, by: HarvestDestination["by"]): Destination<C> => ({ campaign: c, adGroupId: groupOf(c.id)!, to: { campaignId: c.campaignId!, name: c.name, by } });
  const mine = data.campaigns.filter((c) => c.asin === asin);

  if (override) {
    const c = mine.find((x) => x.campaignId === override);
    if (c && usable(c)) return found(c, "you");
    const what = !c ? `campaign ${override}, isn't one of ${asin}'s campaigns any more`
      : !live(c.state) ? `"${c.name}", is ${(c.state ?? "").toLowerCase()}` : `"${c.name}", has no running ad group of keywords`;
    return { campaign: null, why: `The campaign set in "Harvest into campaign", ${what}` };
  }
  const newest = mine
    .filter((c) => usable(c) && kwIn(c.id).every((k) => /^exact$/i.test(k.matchType)))
    .sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? "") || (b.firstSeen ?? "").localeCompare(a.firstSeen ?? ""))[0];
  return newest ? found(newest, "automatic") : { campaign: null, why: `${asin} has no enabled Exact campaign` };
}
