/**
 * Direct edits from WS (one-off changes, AdPilotPro-style): what each edit may change, checked here before
 * anything is sent. Pure: the server reads Amazon's live values, then sends what this plans.
 *
 * - Stale check: the value the form showed must still be Amazon's value, or the edit is refused with Amazon's value.
 * - Bids (keyword, target, ad group default) stay within the product's floor and ceiling (refused outside, never
 *   moved quietly). There's no 25% limit for a hand edit, but a move over 50% needs the "big move" tick.
 * - Budgets: within the product's daily budget cap across its enabled campaigns (enabling a campaign adds its
 *   budget); with no cap set, every budget change needs the "no cap" tick, each time.
 * - Archiving (a keyword, target, campaign, ad group or negative) needs the "archive" tick: Amazon can't undo it.
 * An undo puts back what was there: only the stale check applies.
 */
import { API_PLACEMENTS, baseEntity, isAsinText, sameValue, type ApiPlacement } from "./apply";
import type { SpEntity } from "../adsapi/sp";

/**
 * SP's entities, and Sponsored Brands' and Display's where the API takes a hand edit: SB keyword and target bids
 * and states, SD target bids and states, SB and SD campaign budgets and states, SB negative keywords (ad group)
 * and SD negative targets (ASIN).
 */
export type EditEntity = Extract<SpEntity, "keywords" | "targets" | "campaigns" | "adGroups" | "negativeKeywords" | "campaignNegativeKeywords" | "negativeTargets" | "campaignNegativeTargets">
  | "sbKeywords" | "sbTargets" | "sbCampaigns" | "sbNegativeKeywords" | "sdTargets" | "sdCampaigns" | "sdNegativeTargets";
export const NEGATIVE_ENTITIES: EditEntity[] = ["negativeKeywords", "campaignNegativeKeywords", "negativeTargets", "campaignNegativeTargets", "sbNegativeKeywords", "sdNegativeTargets"];
/** A negative that is an ASIN (a negative product target). */
const ASIN_NEGATIVE = (e: EditEntity) => e === "negativeTargets" || e === "campaignNegativeTargets" || e === "sdNegativeTargets";
export type EditField = "bid" | "state" | "budget" | "strategy" | "defaultBid" | `placement:${ApiPlacement}` | "create" | "archive";

/** Amazon's bidding strategies, as the console names them. */
export const STRATEGIES = { LEGACY_FOR_SALES: "Dynamic bids - down only", AUTO_FOR_SALES: "Dynamic bids - up and down", MANUAL: "Fixed bids" } as const;
export type Strategy = keyof typeof STRATEGIES;
export const PLACEMENT_LABEL: Record<ApiPlacement, string> = { PLACEMENT_TOP: "Top of search", PLACEMENT_PRODUCT_PAGE: "Product pages", PLACEMENT_REST_OF_SEARCH: "Rest of search" };

export interface EditInput {
  entity: EditEntity;
  /** Amazon's ID; null to create (a negative). */
  id: string | null;
  field: EditField;
  /** The value the form showed: Amazon must still have it. Null for a create. */
  expected: string | null;
  /** The new value: £ for a bid or budget, enabled/paused/archived, a strategy, a placement %. */
  value?: string | null;
  /** A bid moved by this % of the shown bid instead (bulk edits). */
  pct?: number | null;
  /** A new negative: where, and what (keyword text and NEGATIVE_EXACT / NEGATIVE_PHRASE, or an ASIN). */
  campaignId?: string | null;
  adGroupId?: string | null;
  text?: string | null;
  matchType?: "NEGATIVE_EXACT" | "NEGATIVE_PHRASE" | null;
}
export type Need = "archive" | "bigMove" | "noCap";
export interface Confirm { archive?: boolean; bigMove?: boolean; noCap?: boolean }

/** Where an entity sits, from WS's own records. */
export interface EditContext { asin: string | null; campaignId: string | null; adGroupId: string | null; label: string }
/** Amazon's values now, by "<entity>:<id>", as strings (bid, defaultBid, state, budget, strategy, placement:…). */
export type LiveFields = Record<string, string | null>;
export type LiveMap = Map<string, LiveFields>;
export interface EditLimits { floor: number; ceiling: number; budgetCap: number | null }

export type EditStatus = "go" | "stale" | "blocked" | "confirm";
export interface PlannedEdit {
  index: number; entity: EditEntity; id: string | null; field: EditField;
  label: string; asin: string | null; campaignId: string | null; adGroupId: string | null;
  status: EditStatus; message: string | null;
  needs: Need[];
  oldValue: string | null; newValue: string | null;
  /** Amazon's value now (what a stale refusal shows). */
  live: string | null;
  /** A create's body fields. */
  create?: { text: string; matchType: "NEGATIVE_EXACT" | "NEGATIVE_PHRASE" | null; asin: boolean };
}

export const BIG_MOVE = 0.5;
const r2 = (v: number) => Math.round((v + Number.EPSILON * Math.max(1, Math.abs(v))) * 100) / 100;
const gbp = (v: number) => `£${v.toFixed(2)}`;
export const liveKey = (entity: string, id: string) => `${entity}:${id}`;

/** Which fields an entity takes here. */
export function fieldsOf(entity: EditEntity): EditField[] {
  switch (entity) {
    case "keywords": case "targets": case "sbKeywords": case "sbTargets": case "sdTargets": return ["bid", "state"];
    case "campaigns": return ["budget", "state", "strategy", ...API_PLACEMENTS.map((p) => `placement:${p}` as const)];
    case "sbCampaigns": case "sdCampaigns": return ["budget", "state"];
    case "adGroups": return ["defaultBid", "state"];
    default: return ["create", "archive"];
  }
}

/** Amazon's v3 entity as plain strings. */
export function liveFieldsOf(entity: EditEntity, x: Record<string, unknown>): LiveFields {
  const num = (v: unknown) => (v == null || v === "" ? null : String(Number(v)));
  const state = x.state == null ? null : String(x.state).toLowerCase();
  const base = { state, campaignId: x.campaignId == null ? null : String(x.campaignId), adGroupId: x.adGroupId == null ? null : String(x.adGroupId) };
  const b = baseEntity(entity);
  if (b === "keywords" || b === "targets") return { ...base, bid: num(x.bid) };
  if (b === "adGroups") return { ...base, defaultBid: num(x.defaultBid) };
  if (b === "campaigns") {
    const d = (x.dynamicBidding ?? {}) as { strategy?: string; placementBidding?: { placement: string; percentage: number }[] };
    return {
      ...base, budget: num((x.budget as { budget?: number } | undefined)?.budget), strategy: d.strategy ?? null,
      ...Object.fromEntries(API_PLACEMENTS.map((p) => [`placement:${p}`, String(Math.round(Number(d.placementBidding?.find((b) => b.placement === p)?.percentage ?? 0)))])),
    };
  }
  return base;
}

/** The field's value in a live entity: a negative's "archive" reads its state. */
const liveOf = (f: LiveFields, field: EditField) => (field === "archive" ? f.state : f[field] ?? null);

/** Text of a value for the preview: "£0.45", "+20%", "Dynamic bids - down only". */
export function showValue(field: EditField, v: string | null): string {
  if (v == null) return "—";
  if (field === "bid" || field === "defaultBid" || field === "budget") return gbp(Number(v));
  if (field.startsWith("placement:")) return `+${v}%`;
  if (field === "strategy") return STRATEGIES[v as Strategy] ?? v;
  return v;
}

export function fieldLabel(field: EditField): string {
  if (field.startsWith("placement:")) return `${PLACEMENT_LABEL[field.slice(10) as ApiPlacement]} adjustment`;
  return { bid: "bid", state: "state", budget: "daily budget", strategy: "bidding strategy", defaultBid: "default bid", create: "add", archive: "archive" }[field as string] ?? field;
}

/**
 * Plan the edits. `budgets` holds each product's live total of enabled campaigns' daily budgets (for the cap);
 * `opts.undo` skips the limits and ticks (an undo puts back what was there).
 */
export function planEdits(
  inputs: EditInput[], ctx: (EditContext | null)[], live: LiveMap, limitsFor: (asin: string | null) => EditLimits,
  budgets: Map<string, number>, confirm: Confirm = {}, opts: { undo?: boolean } = {},
): PlannedEdit[] {
  const total = new Map(budgets);
  const seen = new Set<string>();
  return inputs.map((e, index) => {
    const c = ctx[index];
    const out: PlannedEdit = {
      index, entity: e.entity, id: e.id, field: e.field, label: c?.label ?? e.id ?? "new", asin: c?.asin ?? null,
      campaignId: c?.campaignId ?? e.campaignId ?? null, adGroupId: c?.adGroupId ?? e.adGroupId ?? null,
      status: "go", message: null, needs: [], oldValue: null, newValue: null, live: null,
    };
    const stop = (status: EditStatus, message: string) => { out.status = status; out.message = message; return out; };
    if (!fieldsOf(e.entity).includes(e.field)) return stop("blocked", `A ${e.entity} edit can't change its ${e.field}`);

    if (e.field === "create") {
      if (!out.campaignId) return stop("blocked", "Choose the campaign");
      const campaignLevel = e.entity === "campaignNegativeKeywords" || e.entity === "campaignNegativeTargets";
      if (!campaignLevel && !out.adGroupId) return stop("blocked", "Choose the ad group");
      const text = (e.text ?? "").trim().replace(/\s+/g, " ");
      const asin = ASIN_NEGATIVE(e.entity);
      if (asin) {
        if (!isAsinText(text)) return stop("blocked", `"${text}" isn't an ASIN (B0 and 8 more letters or digits)`);
        out.create = { text: text.toUpperCase(), matchType: null, asin: true };
      } else {
        if (!text || text.length > 80) return stop("blocked", "A negative keyword needs 1–80 characters");
        if (isAsinText(text)) return stop("blocked", `${text} is an ASIN: add it as a negative ASIN`);
        if (e.matchType !== "NEGATIVE_EXACT" && e.matchType !== "NEGATIVE_PHRASE") return stop("blocked", "Choose negative exact or negative phrase");
        out.create = { text, matchType: e.matchType, asin: false };
      }
      const k = `${e.entity}|${out.campaignId}|${out.adGroupId}|${out.create.text.toLowerCase()}|${out.create.matchType}`;
      if (seen.has(k)) return stop("blocked", "The same negative is in this batch twice");
      seen.add(k);
      out.label = `${out.create.asin ? "ASIN " : ""}${out.create.text}${out.create.matchType ? ` (${out.create.matchType === "NEGATIVE_EXACT" ? "negative exact" : "negative phrase"})` : ""}`;
      out.newValue = JSON.stringify({ text: out.create.text, matchType: out.create.matchType, campaignId: out.campaignId, adGroupId: campaignLevel ? null : out.adGroupId });
      return out;
    }

    if (!e.id) return stop("blocked", "No Amazon ID: import the account again first");
    const k = `${e.entity}:${e.id}:${e.field}`;
    if (seen.has(k)) return stop("blocked", "The same field is in this batch twice");
    seen.add(k);
    const lf = live.get(liveKey(e.entity, e.id));
    if (!lf) return stop("stale", `Not found at Amazon now (deleted, or not in this profile): refresh`);
    const now = liveOf(lf, e.field);
    out.live = now;
    if (lf.state === "archived" && e.field !== "state") return stop("blocked", "Archived at Amazon: it can't be changed");
    if (!sameValue(now, e.expected)) return stop("stale", `Stale: Amazon has ${showValue(e.field, now)} now, not the ${showValue(e.field, e.expected)} shown. Nothing was sent: check the new value and edit again`);
    out.oldValue = now;

    // The new value.
    let v: string;
    if (e.field === "archive") v = "archived";
    else if (e.pct != null && (e.field === "bid" || e.field === "defaultBid")) {
      if (!Number.isFinite(e.pct) || e.pct <= -100 || e.pct > 1000) return stop("blocked", "The % change must be above −100%");
      if (now == null) return stop("blocked", "No bid of its own to move by a %: set a £ bid");
      v = String(r2(Number(now) * (1 + e.pct / 100)));
    } else if (e.value == null || e.value === "") return stop("blocked", "Enter the new value");
    else v = String(e.value).trim();

    switch (e.field) {
      case "bid": case "defaultBid": {
        const n = Number(v);
        if (!(Number.isFinite(n) && n >= 0.02 && n <= 100)) return stop("blocked", "A bid must be between £0.02 and £100");
        v = String(r2(n));
        const l = limitsFor(out.asin);
        if (!opts.undo && (n < l.floor - 1e-9 || n > l.ceiling + 1e-9)) return stop("blocked", `${gbp(n)} is outside ${out.asin ?? "this product"}'s bid limits ${gbp(l.floor)}–${gbp(l.ceiling)} (Rules → Ad settings → Apply)`);
        const old = now == null ? null : Number(now);
        if (!opts.undo && old && Math.abs(n - old) / old > BIG_MOVE + 1e-9) out.needs.push("bigMove");
        break;
      }
      case "budget": {
        const n = Number(v);
        if (!(Number.isFinite(n) && n >= 1 && n <= 100_000)) return stop("blocked", "A daily budget must be between £1 and £100,000");
        v = String(r2(n));
        if (!opts.undo) {
          const delta = lf.state === "enabled" ? n - Number(now ?? 0) : 0;
          const cap = capCheck(out.asin, delta, limitsFor, total);
          if (cap) return stop("blocked", cap);
          if (limitsFor(out.asin).budgetCap == null) out.needs.push("noCap");
        }
        break;
      }
      case "state": case "archive": {
        v = v.toLowerCase();
        if (!["enabled", "paused", "archived"].includes(v)) return stop("blocked", "The state must be enabled, paused or archived");
        if (now === "archived") return stop("blocked", "Archived at Amazon: it can't be enabled or paused again");
        if (v === "archived") out.needs.push("archive");
        if (baseEntity(e.entity) === "campaigns" && !opts.undo) {
          const budget = Number(lf.budget ?? 0);
          const delta = v === "enabled" && now !== "enabled" ? budget : v !== "enabled" && now === "enabled" ? -budget : 0;
          if (delta > 0) {
            const cap = capCheck(out.asin, delta, limitsFor, total);
            if (cap) return stop("blocked", cap);
            if (limitsFor(out.asin).budgetCap == null) out.needs.push("noCap");
          } else if (delta < 0 && out.asin) total.set(out.asin, (total.get(out.asin) ?? 0) + delta);
        }
        break;
      }
      case "strategy":
        if (!(v in STRATEGIES)) return stop("blocked", "Choose a bidding strategy");
        break;
      default: { // placement
        const n = Number(v);
        if (!(Number.isInteger(n) && n >= 0 && n <= 900)) return stop("blocked", "A placement adjustment is a whole % from 0 to 900");
        v = String(n);
      }
    }
    if (sameValue(now, v)) return stop("blocked", `No change: it's already ${showValue(e.field, v)}`);
    out.newValue = v;
    const missing = out.needs.filter((n) => !confirm[n]);
    if (missing.length) return stop("confirm", missing.map((n) => NEED_TEXT[n]).join(" "));
    return out;
  });
}

export const NEED_TEXT: Record<Need, string> = {
  archive: "Archiving can't be undone at Amazon: tick to confirm.",
  bigMove: "A move of more than 50%: tick to confirm.",
  noCap: "This product has no daily budget cap: tick \"I understand there's no cap\" to send it.",
};

/** A budget rise past the product's cap (and the running total updated when it goes). */
function capCheck(asin: string | null, delta: number, limitsFor: (asin: string | null) => EditLimits, total: Map<string, number>): string | null {
  const cap = limitsFor(asin).budgetCap;
  const key = asin ?? "";
  const now = total.get(key) ?? 0;
  if (cap != null && delta > 0 && now + delta > cap + 1e-9) return `Budget cap: ${asin ?? "this product"}'s enabled campaigns would total ${gbp(now + delta)} a day, over its ${gbp(cap)} cap`;
  total.set(key, now + delta);
  return null;
}

/* ===================== API items ===================== */

export interface EditItem { entity: EditEntity; method: "PUT" | "POST" | "DELETE"; body: Record<string, unknown>; edits: number[] }

/**
 * The edits that go, as API items: one PUT per entity (its fields merged), one POST per new negative, one delete
 * per archived negative. `bids` overrides the bid sent (dayparting's window bid from a new base).
 */
export function editItems(plans: PlannedEdit[], live: LiveMap, bids: Map<number, number> = new Map()): EditItem[] {
  const items: EditItem[] = [];
  const puts = new Map<string, EditItem>();
  const UP = (s: string) => s.toUpperCase();
  for (const p of plans.filter((x) => x.status === "go")) {
    if (p.field === "create") {
      const level = p.entity === "campaignNegativeKeywords" || p.entity === "campaignNegativeTargets";
      const body: Record<string, unknown> = p.create!.asin
        ? { campaignId: p.campaignId, ...(level ? {} : { adGroupId: p.adGroupId }), expression: [{ type: "ASIN_SAME_AS", value: p.create!.text }], state: "ENABLED" }
        : { campaignId: p.campaignId, ...(level ? {} : { adGroupId: p.adGroupId }), keywordText: p.create!.text, matchType: p.create!.matchType, state: "ENABLED" };
      items.push({ entity: p.entity, method: "POST", body, edits: [p.index] });
      continue;
    }
    if (p.field === "archive") { items.push({ entity: p.entity, method: "DELETE", body: { id: p.id }, edits: [p.index] }); continue; }
    const k = liveKey(p.entity, p.id!);
    let it = puts.get(k);
    if (!it) {
      const b = baseEntity(p.entity);
      const idKey = b === "keywords" ? "keywordId" : b === "targets" ? "targetId" : b === "adGroups" ? "adGroupId" : "campaignId";
      it = { entity: p.entity, method: "PUT", body: { [idKey]: p.id }, edits: [] };
      puts.set(k, it);
      items.push(it);
    }
    it.edits.push(p.index);
    const v = p.newValue!;
    if (p.field === "bid") it.body.bid = bids.get(p.index) ?? Number(v);
    else if (p.field === "defaultBid") it.body.defaultBid = Number(v);
    else if (p.field === "state") it.body.state = UP(v);
    else if (p.field === "budget") it.body.budget = { budget: Number(v), budgetType: "DAILY" };
    else {
      // Strategy and placements go together as dynamicBidding: the rest kept as Amazon has them.
      const lf = live.get(k) ?? {};
      const cur = (it.body.dynamicBidding as { strategy?: string; placementBidding: { placement: string; percentage: number }[] } | undefined)
        ?? { ...(lf.strategy ? { strategy: lf.strategy } : {}), placementBidding: API_PLACEMENTS.filter((x) => Number(lf[`placement:${x}`] ?? 0) > 0).map((x) => ({ placement: x, percentage: Number(lf[`placement:${x}`]) })) };
      if (p.field === "strategy") cur.strategy = v;
      else {
        const pl = p.field.slice(10);
        cur.placementBidding = [...cur.placementBidding.filter((x) => x.placement !== pl), { placement: pl, percentage: Number(v) }];
      }
      it.body.dynamicBidding = cur;
    }
  }
  return items;
}

/** For the preview and the log: "keyword pill box (exact): bid £0.40 → £0.55". */
export function describeEdit(p: Pick<PlannedEdit, "entity" | "label" | "field" | "oldValue" | "newValue">): string {
  const what = {
    keywords: "keyword", targets: "target", campaigns: "campaign", adGroups: "ad group", negativeKeywords: "negative", campaignNegativeKeywords: "campaign negative", negativeTargets: "negative ASIN", campaignNegativeTargets: "campaign negative ASIN",
    sbKeywords: "SB keyword", sbTargets: "SB target", sbCampaigns: "SB campaign", sbNegativeKeywords: "SB negative", sdTargets: "SD target", sdCampaigns: "SD campaign", sdNegativeTargets: "SD negative ASIN",
  }[p.entity];
  if (p.field === "create") return `add ${what} ${p.label}`;
  if (p.field === "archive") return `archive ${what} ${p.label}`;
  return `${what} ${p.label}: ${fieldLabel(p.field)} ${showValue(p.field, p.oldValue)} → ${showValue(p.field, p.newValue)}`;
}
