/**
 * Applying approved proposals through the Amazon Ads API, the safe part: which changes may go,
 * at what value, and as which API items. Pure (the server reads the live values and sends).
 *
 * Every limit is enforced here, before anything is sent:
 * - a live value that differs from the value the proposal was built on (the import) marks the
 *   change "stale" and nothing of that proposal is sent;
 * - a bid moves at most maxMovePct of the live bid, then stays between the product's floor and
 *   ceiling (a bid the limits would move the other way, or not at all, is blocked);
 * - at most maxChanges changes per product per run (the rest wait for the next run);
 * - a daily budget rise is blocked when the product has no cap, or when its enabled campaigns'
 *   live budgets would then total more than the cap (cuts always go).
 * A proposal goes whole or not at all: one stale, blocked or unsupported change holds all of it.
 */
import type { BulkChange } from "./bulk";
import type { EntityState } from "./snapshot";
import type { SpEntity } from "../adsapi/sp";
import type { SbSdEntity } from "../adsapi/sbsd";

/** Any entity a change can go to: Sponsored Products v3, or Sponsored Brands and Display. */
export type AdsEntity = SpEntity | SbSdEntity;
type Base = "keywords" | "targets" | "campaigns" | "negativeKeywords" | "campaignNegativeKeywords" | "negativeTargets";
const SB_OF: Partial<Record<Base, SbSdEntity>> = { keywords: "sbKeywords", targets: "sbTargets", campaigns: "sbCampaigns", negativeKeywords: "sbNegativeKeywords" };
const SD_OF: Partial<Record<Base, SbSdEntity>> = { targets: "sdTargets", campaigns: "sdCampaigns", negativeTargets: "sdNegativeTargets" };
/** The entity a change goes to for its campaign's ad type (null: that ad type has no such entity). */
export function entityFor(base: Base, adType?: "SB" | "SD"): AdsEntity | null {
  return !adType ? base : (adType === "SB" ? SB_OF : SD_OF)[base] ?? null;
}
/** The SP entity an SB or SD one behaves as (keywords, targets, campaigns, negatives): for the log, the live maps and the local tables. */
export function baseEntity(e: AdsEntity): SpEntity {
  const m: Record<SbSdEntity, SpEntity> = {
    sbKeywords: "keywords", sbTargets: "targets", sdTargets: "targets", sbCampaigns: "campaigns", sdCampaigns: "campaigns",
    sbNegativeKeywords: "negativeKeywords", sdNegativeTargets: "negativeTargets", sbAdGroups: "adGroups", sdAdGroups: "adGroups", sbAds: "productAds", sdProductAds: "productAds",
  };
  return (m as Record<string, SpEntity>)[e] ?? (e as SpEntity);
}
/** The ad type an entity belongs to. */
export const entityAdType = (e: AdsEntity): "SP" | "SB" | "SD" => (e.startsWith("sb") ? "SB" : e.startsWith("sd") ? "SD" : "SP");

export interface ApplyLimits {
  floor: number; ceiling: number;
  /** Largest bid move, % of the live bid. */
  maxMovePct: number;
  /** Changes per product per run. */
  maxChanges: number;
  /** The product's cap on its enabled campaigns' total daily budget; null blocks budget changes. */
  budgetCap: number | null;
}
export const DEFAULT_LIMITS = { floor: 0.2, ceiling: 0.8, maxMovePct: 25, maxChanges: 25 } as const;

/** Amazon's values now, by Amazon's IDs (states lower-case). */
export interface LiveState {
  keywords: Map<string, { bid: number | null; state: string }>;
  targets: Map<string, { bid: number | null; state: string }>;
  campaigns: Map<string, { budget: number | null; state: string; strategy: string | null; placements: Record<ApiPlacement, number> }>;
}

export type ApiPlacement = "PLACEMENT_TOP" | "PLACEMENT_PRODUCT_PAGE" | "PLACEMENT_REST_OF_SEARCH";
export const API_PLACEMENTS: ApiPlacement[] = ["PLACEMENT_TOP", "PLACEMENT_PRODUCT_PAGE", "PLACEMENT_REST_OF_SEARCH"];
/** "Placement Top", "top", "Product page", "Rest of search" → Amazon's placement; null for others (Amazon Business). */
export function apiPlacement(p: string): ApiPlacement | null {
  const k = p.replace(/^placement\s+/i, "").trim().toLowerCase();
  if (k.startsWith("top")) return "PLACEMENT_TOP";
  if (k.startsWith("product")) return "PLACEMENT_PRODUCT_PAGE";
  if (k.startsWith("rest")) return "PLACEMENT_REST_OF_SEARCH";
  return null;
}

export interface ApplyProposal { id: string; asin: string | null; rule: string; changes: BulkChange[] }

/** One field of one entity, as it goes to Amazon and into the change log. */
export interface FieldChange {
  proposalId: string; asin: string | null; rule: string;
  entity: AdsEntity; entityId: string | null;
  /** bid, state, budget, placement:PLACEMENT_TOP…, or create. */
  field: string;
  oldValue: string | null; newValue: string;
  /** The change it came from (the bid as limited). */
  change: BulkChange;
  /** A limit changed the value: "£0.80 ceiling instead of £0.95". */
  note: string | null;
}

export type PlanStatus = "go" | "stale" | "changed_elsewhere" | "cooling" | "blocked" | "waiting";

/**
 * A scheduled (automatic) run's extra guards: a live value that differs from WS's record is
 * "changed elsewhere" (another tool or a hand edit: never overwritten), and an entity WS itself
 * changed recently is left to cool off ("keywords:<id>", "targets:<id>", "campaigns:<id>").
 */
export interface PlanGuards { changedElsewhere?: boolean; cooling?: Set<string>; coolingDays?: number }

/** The existing entity a change moves, as the cool-off set keys it (null for something new). */
export function entityKeyOf(c: BulkChange): string | null {
  switch (c.kind) {
    case "keyword_bid": case "keyword_state": return `keywords:${c.keywordId}`;
    case "target_bid": case "target_state": return `targets:${c.targetId}`;
    case "campaign_budget": case "campaign_state": case "placement": return `campaigns:${c.campaignId}`;
    default: return null;
  }
}
export interface ProposalPlan { proposalId: string; asin: string | null; rule: string; status: PlanStatus; message: string | null; fields: FieldChange[] }

const r2 = (v: number) => Math.round(v * 100) / 100;
const gbp = (v: number) => `£${v.toFixed(2)}`;
const lc = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const st = (s: string | null | undefined) => (/paused/i.test(s ?? "") ? "paused" : /archived/i.test(s ?? "") ? "archived" : "enabled");
/** An ASIN typed as a negative keyword goes to Amazon as a negative product target. */
export const isAsinText = (t: string) => /^b0[a-z0-9]{8}$/i.test(t.trim());

/** A bid after the limits, or why it can't move. */
export function limitBid(live: number | null, proposed: number, l: Pick<ApplyLimits, "floor" | "ceiling" | "maxMovePct">): { bid: number; note: string | null } | { blocked: string } {
  let bid = proposed;
  const notes: string[] = [];
  if (live != null && live > 0) {
    // Rounded towards the live bid, so the move never exceeds the limit.
    const max = Math.floor(live * (1 + l.maxMovePct / 100) * 100 + 1e-6) / 100, min = Math.ceil(live * (1 - l.maxMovePct / 100) * 100 - 1e-6) / 100;
    if (bid > max) { bid = max; notes.push(`${l.maxMovePct}% move limit`); }
    if (bid < min) { bid = min; notes.push(`${l.maxMovePct}% move limit`); }
  }
  if (bid > l.ceiling) { bid = l.ceiling; notes.push(`${gbp(l.ceiling)} ceiling`); }
  if (bid < l.floor) { bid = l.floor; notes.push(`${gbp(l.floor)} floor`); }
  bid = r2(bid);
  if (live != null) {
    const want = Math.sign(r2(proposed) - r2(live)), got = Math.sign(bid - r2(live));
    if (got === 0 && want !== 0) return { blocked: `Bid limit: ${gbp(live)} can't move towards ${gbp(proposed)} (${notes.join(", ") || "limits"})` };
    if (want !== 0 && got !== want) return { blocked: `Bid limit: ${gbp(proposed)} is outside ${gbp(l.floor)}–${gbp(l.ceiling)} and ${gbp(live)} is already outside it the other way` };
  }
  return { bid, note: bid !== r2(proposed) ? `${gbp(bid)} (${notes.join(", ")}) instead of ${gbp(proposed)}` : null };
}

/** A change as text with its keys sorted: the same change compares equal however jsonb ordered it. */
export const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));

const same = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && r2(a) === r2(b);

/**
 * Plan a run. `imported` is the account the proposals were built on; `live` is Amazon now;
 * `campaignsByAsin` lists each product's campaigns (Amazon IDs) for its budget cap; `done` holds the
 * changes of a proposal already applied in an earlier run (JSON), which aren't sent again.
 */
export function planApply(
  proposals: ApplyProposal[], imported: EntityState, live: LiveState,
  limitsFor: (asin: string | null) => ApplyLimits,
  campaignsByAsin: Map<string, string[]>,
  done: Map<string, Set<string>> = new Map(),
  guards: PlanGuards = {},
): ProposalPlan[] {
  const used = new Map<string, number>();
  const budgetNow = new Map<string, number>(); // running live total per product
  const totalFor = (asin: string) => {
    if (!budgetNow.has(asin)) budgetNow.set(asin, (campaignsByAsin.get(asin) ?? []).reduce((a, id) => { const c = live.campaigns.get(id); return a + (c && c.state === "enabled" ? c.budget ?? 0 : 0); }, 0));
    return budgetNow.get(asin)!;
  };
  const out: ProposalPlan[] = [];
  for (const p of proposals) {
    const l = limitsFor(p.asin);
    const fields: FieldChange[] = [];
    let problem: { status: PlanStatus; message: string } | null = null;
    const budgetMoves: { delta: number }[] = [];
    const skip = done.get(p.id) ?? new Set<string>();
    const todo = p.changes.filter((c) => !skip.has(canon(c)));
    // An SB or SD change goes to that ad type's entity; the checks are the same.
    const f = (c: BulkChange, base: Base, entityId: string | null, field: string, oldValue: string | null, newValue: string, note: string | null = null) => {
      const t = (c as { adType?: "SB" | "SD" }).adType, entity = entityFor(base, t);
      if (!entity) { block(`${t} has no ${base.replace(/([A-Z])/g, " $1").toLowerCase()} to change`); return; }
      fields.push({ proposalId: p.id, asin: p.asin, rule: p.rule, entity, entityId, field, oldValue, newValue, change: c, note });
    };
    const stale = (what: string, base: string | null, now: string | null) => {
      problem ??= guards.changedElsewhere
        ? { status: "changed_elsewhere", message: `Changed elsewhere: ${what} is ${now ?? "missing"} at Amazon, ${base ?? "not recorded"} as WS last recorded it, so it was left alone` }
        : { status: "stale", message: `Stale: ${what} is ${now ?? "missing"} at Amazon, ${base ?? "not imported"} when proposed` };
    };
    const block = (msg: string) => { problem ??= { status: "blocked", message: msg }; };

    if (!todo.length) { out.push({ proposalId: p.id, asin: p.asin, rule: p.rule, status: "blocked", message: p.changes.length ? "Already applied" : "Nothing to apply (no destination)", fields: [] }); continue; }

    for (const c of todo) {
      const ek = entityKeyOf(c);
      if (ek && guards.cooling?.has(ek)) { problem ??= { status: "cooling", message: `Cooling off: WS changed ${ek.replace(":", " ").replace(/s /, " ")} in the last ${guards.coolingDays ?? 7} days` }; continue; }
      switch (c.kind) {
        case "keyword_bid": case "keyword_state": {
          const base = imported.keywords.find((k) => k.keywordId === c.keywordId), now = live.keywords.get(c.keywordId);
          if (!now) { stale(`keyword ${c.keywordId}`, base ? "there" : null, null); break; }
          if (!base) { stale(`keyword ${c.keywordId}`, null, "there"); break; }
          if (!same(base.bid, now.bid) && !(base.bid == null && now.bid == null)) stale(`the bid of "${base.text}"`, base.bid == null ? null : gbp(base.bid), now.bid == null ? null : gbp(now.bid));
          if (st(base.state) !== now.state) stale(`"${base.text}"`, st(base.state), now.state);
          if (c.bid != null) {
            const lb = limitBid(now.bid, c.bid, l);
            if ("blocked" in lb) { block(lb.blocked); break; }
            const limited: BulkChange = { ...c, bid: lb.bid };
            if (c.kind === "keyword_state") f(limited, "keywords", c.keywordId, "state", now.state, c.state);
            if (!same(now.bid, lb.bid)) f(limited, "keywords", c.keywordId, "bid", now.bid == null ? null : String(now.bid), String(lb.bid), lb.note);
          } else if (c.kind === "keyword_state") f(c, "keywords", c.keywordId, "state", now.state, c.state);
          break;
        }
        case "target_bid": case "target_state": {
          const base = imported.targets.find((k) => k.targetId === c.targetId), now = live.targets.get(c.targetId);
          if (!now) { stale(`target ${c.targetId}`, base ? "there" : null, null); break; }
          if (!base) { stale(`target ${c.targetId}`, null, "there"); break; }
          if (!same(base.bid, now.bid) && !(base.bid == null && now.bid == null)) stale(`the bid of target ${base.expression || c.targetId}`, base.bid == null ? null : gbp(base.bid), now.bid == null ? null : gbp(now.bid));
          if (st(base.state) !== now.state) stale(`target ${base.expression || c.targetId}`, st(base.state), now.state);
          if (c.kind === "target_bid") {
            const lb = limitBid(now.bid, c.bid, l);
            if ("blocked" in lb) { block(lb.blocked); break; }
            f({ ...c, bid: lb.bid }, "targets", c.targetId, "bid", now.bid == null ? null : String(now.bid), String(lb.bid), lb.note);
          } else f(c, "targets", c.targetId, "state", now.state, c.state);
          break;
        }
        case "campaign_budget": case "campaign_state": {
          const base = imported.campaigns.find((k) => k.campaignId === c.campaignId), now = live.campaigns.get(c.campaignId);
          if (!now) { stale(`campaign ${c.campaignId}`, base ? "there" : null, null); break; }
          if (!base) { stale(`campaign ${c.campaignId}`, null, "there"); break; }
          if (!same(base.budget, now.budget) && !(base.budget == null && now.budget == null)) stale(`the budget of ${base.name}`, base.budget == null ? null : gbp(base.budget), now.budget == null ? null : gbp(now.budget));
          if (st(base.state) !== now.state) stale(base.name, st(base.state), now.state);
          if (c.kind === "campaign_budget") {
            if (l.budgetCap == null) { block(`Budget changes are off for ${p.asin ?? "this product"} until you set its daily budget cap (Rules → Ad settings → Apply)`); break; }
            if (now.state === "enabled") budgetMoves.push({ delta: c.dailyBudget - (now.budget ?? 0) });
            f(c, "campaigns", c.campaignId, "budget", now.budget == null ? null : String(now.budget), String(r2(c.dailyBudget)));
          } else {
            if (c.state === "enabled" && now.state !== "enabled" && l.budgetCap != null) budgetMoves.push({ delta: now.budget ?? 0 });
            if (c.state !== "enabled" && now.state === "enabled") budgetMoves.push({ delta: -(now.budget ?? 0) });
            f(c, "campaigns", c.campaignId, "state", now.state, c.state);
          }
          break;
        }
        case "placement": {
          if ((c as { adType?: string }).adType) { block(`Placement adjustments aren't sent for ${(c as { adType?: string }).adType} campaigns`); break; }
          const pl = apiPlacement(c.placement);
          if (!pl) { block(`${c.placement} can't be set through the API here: use the bulk sheet`); break; }
          const base = imported.placements.find((x) => x.campaignId === c.campaignId && apiPlacement(x.placement) === pl), now = live.campaigns.get(c.campaignId);
          if (!now) { stale(`campaign ${c.campaignId}`, "there", null); break; }
          const was = base?.percentage ?? 0, is = now.placements[pl] ?? 0;
          if (Math.round(was) !== Math.round(is)) stale(`${c.placement.replace(/^Placement\s+/i, "")} in campaign ${c.campaignId}`, `+${Math.round(was)}%`, `+${Math.round(is)}%`);
          f(c, "campaigns", c.campaignId, `placement:${pl}`, String(Math.round(is)), String(Math.round(c.percentage)));
          break;
        }
        case "create_keyword": {
          if ((c as { adType?: string }).adType) { block(`New keywords for ${(c as { adType?: string }).adType} campaigns are added from the campaign, not by a rule`); break; }
          const lb = limitBid(null, c.bid, l);
          if ("blocked" in lb) { block(lb.blocked); break; }
          f({ ...c, bid: lb.bid }, "keywords", null, "create", null, JSON.stringify({ text: c.text, matchType: c.matchType, bid: lb.bid, adGroupId: c.adGroupId }), lb.note);
          break;
        }
        case "create_negative": {
          if (c.adType && (c.adType === "SD" || !c.adGroupId || isAsinText(c.text))) { block(`This negative can't be sent for ${c.adType}: Sponsored Brands takes ad-group negative keywords only`); break; }
          if (isAsinText(c.text)) {
            if (!c.adGroupId) { block(`A campaign-level ASIN negative (${c.text}) can't be added through the API here: use the bulk sheet`); break; }
            f(c, "negativeTargets", null, "create", null, JSON.stringify({ asin: c.text.trim().toUpperCase(), adGroupId: c.adGroupId }));
          } else f(c, c.adGroupId ? "negativeKeywords" : "campaignNegativeKeywords", null, "create", null, JSON.stringify({ text: c.text, matchType: c.matchType, adGroupId: c.adGroupId }));
          break;
        }
        default:
          block(`${c.kind.replace(/_/g, " ")} can't be applied through the API yet: use the bulk sheet`);
      }
    }

    // The budget cap, across the product's enabled campaigns.
    if (!problem && budgetMoves.length && p.asin) {
      const delta = budgetMoves.reduce((a, m) => a + m.delta, 0);
      const cap = l.budgetCap;
      if (delta > 0 && cap == null) problem = { status: "blocked", message: `Enabling a campaign adds budget: set ${p.asin}'s daily budget cap first` };
      else if (delta > 0 && cap != null && totalFor(p.asin) + delta > cap + 1e-9) problem = { status: "blocked", message: `Budget cap: ${p.asin}'s enabled campaigns would total ${gbp(totalFor(p.asin) + delta)} a day, over its ${gbp(cap)} cap` };
    }
    // Changes per product per run.
    if (!problem) {
      const key = p.asin ?? "";
      const n = used.get(key) ?? 0;
      if (todo.length > l.maxChanges) problem = { status: "blocked", message: `${todo.length} changes is more than the ${l.maxChanges} a product may have in one run` };
      else if (n + todo.length > l.maxChanges) problem = { status: "waiting", message: `Waiting: ${p.asin ?? "this product"} has had ${n} of its ${l.maxChanges} changes this run` };
      else used.set(key, n + todo.length);
    }
    if (!problem && p.asin && budgetMoves.length) budgetNow.set(p.asin, totalFor(p.asin) + budgetMoves.reduce((a, m) => a + m.delta, 0));
    const pr = problem as { status: PlanStatus; message: string } | null;
    out.push({ proposalId: p.id, asin: p.asin, rule: p.rule, status: pr?.status ?? "go", message: pr?.message ?? null, fields: pr ? [] : fields });
  }
  return out;
}

/* ===================== API items ===================== */

/** One item of one call: the fields it carries (their log rows share its result). */
export interface ApiItem { entity: AdsEntity; method: "PUT" | "POST"; body: Record<string, unknown>; fields: FieldChange[] }

const UP = (s: string) => s.toUpperCase();
const NEGATIVE = (m: string) => (/phrase/i.test(m) ? "NEGATIVE_PHRASE" : "NEGATIVE_EXACT");
const MATCH = (m: string) => UP(m);

/**
 * The fields of plans that go, as API items: updates to one entity merged into one item; creates one
 * item each. `phase` 1 is everything but negatives; 2 is the negatives (sent only for proposals whose
 * phase 1 went through, so a harvest's negative never goes without its keyword).
 */
export function buildItems(fields: FieldChange[], live: LiveState, phase: 1 | 2): ApiItem[] {
  const neg = (f: FieldChange) => ["negativeKeywords", "campaignNegativeKeywords", "negativeTargets"].includes(baseEntity(f.entity));
  const items: ApiItem[] = [];
  const byEntity = new Map<string, ApiItem>();
  for (const f of fields.filter((x) => (phase === 2) === neg(x))) {
    const c = f.change;
    if (f.field === "create") {
      let body: Record<string, unknown>;
      if (c.kind === "create_keyword") body = { campaignId: c.campaignId, adGroupId: c.adGroupId, keywordText: c.text, matchType: MATCH(c.matchType), bid: (c as { bid: number }).bid, state: "ENABLED" };
      else if (c.kind === "create_negative" && baseEntity(f.entity) === "negativeTargets") body = { campaignId: c.campaignId, adGroupId: c.adGroupId, expression: [{ type: "ASIN_SAME_AS", value: c.text.trim().toUpperCase() }], state: "ENABLED" };
      else if (c.kind === "create_negative" && c.adGroupId) body = { campaignId: c.campaignId, adGroupId: c.adGroupId, keywordText: c.text, matchType: NEGATIVE(c.matchType), state: "ENABLED" };
      else if (c.kind === "create_negative") body = { campaignId: c.campaignId, keywordText: c.text, matchType: NEGATIVE(c.matchType), state: "ENABLED" };
      else continue;
      items.push({ entity: f.entity, method: "POST", body, fields: [f] });
      continue;
    }
    const k = `${f.entity}:${f.entityId}`;
    let it = byEntity.get(k);
    if (!it) {
      const b = baseEntity(f.entity), idKey = b === "keywords" ? "keywordId" : b === "targets" ? "targetId" : "campaignId";
      it = { entity: f.entity, method: "PUT", body: { [idKey]: f.entityId }, fields: [] };
      byEntity.set(k, it);
      items.push(it);
    }
    it.fields.push(f);
    if (f.field === "bid") it.body.bid = Number(f.newValue);
    else if (f.field === "state") it.body.state = UP(f.newValue);
    else if (f.field === "budget") it.body.budget = { budget: Number(f.newValue), budgetType: "DAILY" };
    else if (f.field.startsWith("placement:")) {
      const pl = f.field.slice(10) as ApiPlacement;
      const lv = live.campaigns.get(f.entityId!);
      const cur = (it.body.dynamicBidding as { placementBidding: { placement: string; percentage: number }[] } | undefined)?.placementBidding
        ?? API_PLACEMENTS.filter((x) => (lv?.placements[x] ?? 0) > 0).map((x) => ({ placement: x, percentage: lv!.placements[x] }));
      const next = [...cur.filter((x) => x.placement !== pl), { placement: pl, percentage: Number(f.newValue) }].filter((x) => x.percentage > 0 || x.placement === pl);
      it.body.dynamicBidding = { ...(lv?.strategy ? { strategy: lv.strategy } : {}), placementBidding: next };
    }
  }
  return items;
}

/* ===================== undo ===================== */

export interface LogRow { id: string; entity_type: AdsEntity; entity_id: string | null; field: string; old_value: string | null; new_value: string | null; api_status: string; undone_by: string | null; undo_of: string | null }

/** What undoing a logged change sends: the old value back, or a delete for something created. */
export function undoPlan(row: LogRow, live: LiveState): { kind: "put"; item: ApiItem; expect: string | null } | { kind: "delete"; entity: AdsEntity; id: string } | { error: string } {
  if (row.api_status !== "applied") return { error: "Only an applied change can be undone" };
  if (row.undone_by) return { error: "Already undone" };
  if (row.undo_of) return { error: "This row is an undo: undo the original change again instead" };
  if (!row.entity_id) return { error: "Amazon didn't return an ID for it, so it can't be undone here" };
  if (row.field === "create") return { kind: "delete", entity: row.entity_type, id: row.entity_id };
  if (row.old_value == null) return { error: "No old value was recorded" };
  const f: FieldChange = { proposalId: "", asin: null, rule: "undo", entity: row.entity_type, entityId: row.entity_id, field: row.field, oldValue: row.new_value, newValue: row.old_value, change: { kind: "campaign_state", campaignId: row.entity_id, state: "enabled" }, note: null };
  const items = buildItems([f], live, 1);
  return { kind: "put", item: items[0], expect: row.new_value };
}

/** The live value of a logged field, as the log writes it. */
export function liveValue(e: AdsEntity, id: string, field: string, live: LiveState): string | null {
  const entity = baseEntity(e);
  if (entity === "keywords" || entity === "targets") {
    const x = (entity === "keywords" ? live.keywords : live.targets).get(id);
    if (!x) return null;
    return field === "bid" ? (x.bid == null ? null : String(x.bid)) : field === "state" ? x.state : null;
  }
  if (entity === "campaigns") {
    const x = live.campaigns.get(id);
    if (!x) return null;
    if (field === "budget") return x.budget == null ? null : String(x.budget);
    if (field === "state") return x.state;
    if (field.startsWith("placement:")) return String(Math.round(x.placements[field.slice(10) as ApiPlacement] ?? 0));
  }
  return null;
}

/** Equal as the log compares values: numbers to the penny, states case-blind. */
export const sameValue = (a: string | null, b: string | null) => {
  if (a == null || b == null) return a === b;
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) ? r2(x) === r2(y) : lc(a) === lc(b);
};

/** Amazon's v3 entity as the plan reads it. */
export function liveFromApi(kws: Iterable<Record<string, unknown>>, tgs: Iterable<Record<string, unknown>>, camps: Iterable<Record<string, unknown>>): LiveState {
  const live: LiveState = { keywords: new Map(), targets: new Map(), campaigns: new Map() };
  const num = (v: unknown) => (v == null || v === "" ? null : Number(v));
  for (const k of kws) live.keywords.set(String(k.keywordId), { bid: num(k.bid), state: lc(String(k.state ?? "")) });
  for (const t of tgs) live.targets.set(String(t.targetId), { bid: num(t.bid), state: lc(String(t.state ?? "")) });
  for (const c of camps) {
    const db = (c.dynamicBidding ?? {}) as { strategy?: string; placementBidding?: { placement: string; percentage: number }[] };
    const placements = Object.fromEntries(API_PLACEMENTS.map((p) => [p, Number(db.placementBidding?.find((x) => x.placement === p)?.percentage ?? 0)])) as Record<ApiPlacement, number>;
    live.campaigns.set(String(c.campaignId), { budget: num((c.budget as { budget?: number } | undefined)?.budget), state: lc(String(c.state ?? "")), strategy: db.strategy ?? null, placements });
  }
  return live;
}
