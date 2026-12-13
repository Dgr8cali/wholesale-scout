/**
 * Ads goal modes (step 7.1): one Goal per product that sets its target ACoS, the rules' bid limits,
 * which rules act and how, its budget behaviour and dayparting, all from the product's own break-even
 * ACoS ("BE"). Pure: the presets (editable in Advertising → Automation → Ad settings → Goals), the values a goal
 * works out to, the rules config a goal runs with, and the rules run per goal.
 *
 * Custom is today's per-product values, unchanged: a product on Custom runs exactly as before, and
 * when every product is on Custom the rules run exactly as before (the same single call).
 *
 * A goal never goes above the safety limits: the kill switch, the absolute bid floor and ceiling, the
 * budget cap, the largest move and the cool-off are applied after the rules, whatever the goal.
 */
import { runRules, type RuleConfig, type RuleId, type RulesConfig, type RulesInput, type RulesResult, type Proposal } from "./rules";

export const GOALS = ["custom", "launch", "grow", "profit", "defend", "clear_stock"] as const;
export type Goal = (typeof GOALS)[number];
export type PresetGoal = Exclude<Goal, "custom">;
export const PRESET_GOALS: PresetGoal[] = ["launch", "grow", "profit", "defend", "clear_stock"];
export const GOAL_LABEL: Record<Goal, string> = { custom: "Custom", launch: "Launch", grow: "Grow", profit: "Profit", defend: "Defend", clear_stock: "Clear stock" };
export const GOAL_ABOUT: Record<Goal, string> = {
  custom: "Today's per-product values: the target ACoS, rules and limits you set. Nothing changes.",
  launch: "Buy data and rank: a higher target, room to bid up, bids cut only when far over target, budgets may rise.",
  grow: "Scale at break-even: harvest winners, raise bids and placements that sell, cut what's over target.",
  profit: "Margin first: a target well under break-even, cuts, negatives and pauses; converting terms harvested into exact; bid up only on the cheapest sellers; budgets only cut.",
  defend: "Your own brand only. Hold your brand and best search terms at a higher target; profit-style everywhere else; a product-targeting campaign on your own ASINs proposed if there isn't one.",
  clear_stock: "Sell through overstock: a high target while days of cover are over the threshold, Profit below it, and every campaign proposed paused when FBA stock runs out.",
};
export const isGoal = (v: unknown): v is Goal => typeof v === "string" && (GOALS as readonly string[]).includes(v);

/** The rules a goal switches on or off. The rest (Revive, Stock guard and the two visibility rules) keep their own settings. */
export const GOAL_RULES = ["harvest", "ngram_winner", "bid_up", "bid_down", "placement", "negative", "ngram_negative", "pause", "budget"] as const satisfies readonly RuleId[];
export type GoalRule = (typeof GOAL_RULES)[number];

export type BudgetMode = "both" | "raise" | "cut";
/** off: no dayparting; cuts: cuts only (no boosts); switch: as the product's Dayparting switch says. Always under that switch. */
export type DaypartMode = "off" | "cuts" | "switch";

export interface GoalPreset {
  /** Target ACoS = BE × this. */
  targetMult: number;
  /** The target's cap, a fraction (Launch: 0.8); null for none. */
  targetCap: number | null;
  /** The rules' bid ceiling (Bid up's "the bid the target allows" and its largest bid) × this. */
  ceilingMult: number;
  rules: Record<GoalRule, boolean>;
  /** Bid down when ACoS is over target × this. */
  bidDownOver: number;
  /** Bid up only for keywords under target × this. */
  bidUpUnder: number;
  budget: BudgetMode;
  dayparting: DaypartMode;
}
export interface GoalPresets {
  launch: GoalPreset; grow: GoalPreset; profit: GoalPreset;
  /** Profit-style elsewhere; brand and top converting exact keywords at BE × defendMult, bid up allowed on them. */
  defend: GoalPreset & { defendMult: number; topTerms: number };
  /** BE × targetMult while days of cover are over coverDays; Profit below. */
  clear_stock: GoalPreset & { coverDays: number };
}

const on = (...ids: GoalRule[]) => Object.fromEntries(GOAL_RULES.map((r) => [r, ids.includes(r)])) as Record<GoalRule, boolean>;
// Profit harvests too (a converting term graduates to exact, where it's cheaper to run); N-gram winner and Placement stay off.
const PROFIT: GoalPreset = { targetMult: 0.65, targetCap: null, ceilingMult: 1, rules: on("harvest", "bid_down", "negative", "ngram_negative", "pause", "bid_up", "budget"), bidDownOver: 1.2, bidUpUnder: 0.6, budget: "cut", dayparting: "cuts" };

export const DEFAULT_PRESETS: GoalPresets = {
  launch: { targetMult: 1.3, targetCap: 0.8, ceilingMult: 1.25, rules: on("harvest", "ngram_winner", "bid_up", "bid_down", "negative", "ngram_negative", "budget"), bidDownOver: 1.5, bidUpUnder: 0.7, budget: "raise", dayparting: "off" },
  grow: { targetMult: 1.0, targetCap: null, ceilingMult: 1, rules: on("harvest", "ngram_winner", "bid_up", "placement", "bid_down", "negative", "ngram_negative", "pause", "budget"), bidDownOver: 1.2, bidUpUnder: 0.7, budget: "both", dayparting: "switch" },
  profit: PROFIT,
  // Defend keeps the Profit rules it had before Profit took on Harvest.
  defend: { ...PROFIT, rules: on("bid_down", "negative", "ngram_negative", "pause", "bid_up", "budget"), defendMult: 1.1, topTerms: 10 },
  clear_stock: { targetMult: 1.5, targetCap: null, ceilingMult: 1, rules: on("harvest", "ngram_winner", "bid_up", "placement", "bid_down", "negative", "ngram_negative", "pause", "budget"), bidDownOver: 1.2, bidUpUnder: 0.7, budget: "both", dayparting: "switch", coverDays: 120 },
};

/* ===================== presets: saved over the defaults ===================== */

const num = (v: unknown, d: number, min: number, max: number) => { const x = Number(v); return v != null && v !== "" && Number.isFinite(x) && x >= min && x <= max ? x : d; };
function mergePreset<T extends GoalPreset>(saved: unknown, d: T): T {
  const s = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
  const rules = (s.rules && typeof s.rules === "object" ? s.rules : {}) as Record<string, unknown>;
  const cap = s.targetCap === null ? null : num(s.targetCap, d.targetCap ?? NaN, 0.01, 2);
  const out: GoalPreset = {
    targetMult: num(s.targetMult, d.targetMult, 0.1, 5),
    targetCap: cap == null || Number.isNaN(cap) ? (s.targetCap === undefined ? d.targetCap : null) : cap,
    ceilingMult: num(s.ceilingMult, d.ceilingMult, 0.5, 3),
    rules: Object.fromEntries(GOAL_RULES.map((r) => [r, typeof rules[r] === "boolean" ? rules[r] as boolean : d.rules[r]])) as Record<GoalRule, boolean>,
    bidDownOver: num(s.bidDownOver, d.bidDownOver, 1, 5),
    bidUpUnder: num(s.bidUpUnder, d.bidUpUnder, 0.05, 1),
    budget: s.budget === "both" || s.budget === "raise" || s.budget === "cut" ? s.budget : d.budget,
    dayparting: s.dayparting === "off" || s.dayparting === "cuts" || s.dayparting === "switch" ? s.dayparting : d.dayparting,
  };
  const extra: Record<string, number> = {};
  if ("defendMult" in d) extra.defendMult = num(s.defendMult, (d as unknown as GoalPresets["defend"]).defendMult, 0.1, 5);
  if ("topTerms" in d) extra.topTerms = Math.round(num(s.topTerms, (d as unknown as GoalPresets["defend"]).topTerms, 0, 50));
  if ("coverDays" in d) extra.coverDays = Math.round(num(s.coverDays, (d as unknown as GoalPresets["clear_stock"]).coverDays, 1, 1000));
  return { ...out, ...extra } as T;
}

/** Saved presets over the defaults: unknown keys dropped, bad values defaulted. */
export function mergePresets(saved: unknown): GoalPresets {
  const s = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
  return {
    launch: mergePreset(s.launch, DEFAULT_PRESETS.launch),
    grow: mergePreset(s.grow, DEFAULT_PRESETS.grow),
    profit: mergePreset(s.profit, DEFAULT_PRESETS.profit),
    defend: mergePreset(s.defend, DEFAULT_PRESETS.defend),
    clear_stock: mergePreset(s.clear_stock, DEFAULT_PRESETS.clear_stock),
  };
}

/* ===================== a goal's values from BE ===================== */

export interface GoalContext {
  /** Break-even ACoS, a fraction; null when the price or fees aren't known. */
  breakEvenAcos: number | null;
  /** Days of cover (Clear stock); null when unknown. */
  daysOfCover?: number | null;
  /** FBA sellable units (Clear stock); null when unknown. */
  fbaStock?: number | null;
}

export interface ResolvedGoal {
  goal: Goal;
  /** The preset in force: Clear stock runs as Profit under its threshold. Custom: null. */
  preset: PresetGoal | null;
  /** Null: the product's own target (Custom, or no break-even yet). */
  targetAcos: number | null;
  ceilingMult: number;
  rules: Record<GoalRule, boolean> | null;
  bidDownOver: number | null;
  bidUpUnder: number | null;
  budget: BudgetMode;
  dayparting: DaypartMode;
  /** Defend: the target for brand and top converting exact keywords. */
  defend: { targetAcos: number; topTerms: number } | null;
  /** Clear stock: FBA stock is 0, so every campaign is proposed paused. */
  pauseAll: boolean;
  /** Why the goal works out as it does (no break-even, under the stock threshold…). */
  note: string | null;
}

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const pctTxt = (x: number) => `${Math.round(x * 1000) / 10}%`;

export const CUSTOM: ResolvedGoal = { goal: "custom", preset: null, targetAcos: null, ceilingMult: 1, rules: null, bidDownOver: null, bidUpUnder: null, budget: "both", dayparting: "switch", defend: null, pauseAll: false, note: null };

/** What a goal works out to for a product, from its break-even ACoS (and, for Clear stock, its stock). */
export function resolveGoal(goal: Goal, ctx: GoalContext, presets: GoalPresets = DEFAULT_PRESETS): ResolvedGoal {
  if (goal === "custom") return CUSTOM;
  const be = ctx.breakEvenAcos;
  let preset: PresetGoal = goal;
  let note: string | null = null;
  let pauseAll = false;
  if (goal === "clear_stock") {
    const x = presets.clear_stock.coverDays;
    const cover = ctx.daysOfCover;
    if (cover == null) { preset = "profit"; note = `Days of cover unknown: runs as Profit until stock is known (Clear stock's higher target needs more than ${x} days of cover)`; }
    else if (cover <= x) { preset = "profit"; note = `${Math.round(cover)} days of total cover, not over ${x}: back to Profit`; }
    else note = `${Number.isFinite(cover) ? Math.round(cover) : "∞"} days of total cover (every stock you hold), over ${x}: the higher target`;
    if (ctx.fbaStock != null && ctx.fbaStock <= 0) { pauseAll = true; note = "FBA stock is 0: every campaign is proposed paused"; }
  }
  const p: GoalPreset = presets[preset];
  const behaviour = { ceilingMult: p.ceilingMult, rules: { ...p.rules }, bidDownOver: p.bidDownOver, bidUpUnder: p.bidUpUnder, budget: p.budget, dayparting: goal === "clear_stock" ? presets.clear_stock.dayparting : p.dayparting };
  if (be == null || !(be > 0)) {
    // No break-even: the goal's rules and limits, the product's own target.
    return { goal, preset, targetAcos: null, ...behaviour, defend: null, pauseAll, note: "No break-even ACoS yet (price and fees): the product's own target stands until it's known" };
  }
  const raw = be * p.targetMult;
  const targetAcos = r4(p.targetCap != null ? Math.min(raw, p.targetCap) : raw);
  const defend = goal === "defend" ? { targetAcos: r4(be * presets.defend.defendMult), topTerms: presets.defend.topTerms } : null;
  return { goal, preset, targetAcos, ...behaviour, defend, pauseAll, note };
}

/** One line per thing the goal sets, for the preview and the help. */
export function describeGoal(g: ResolvedGoal, be: number | null): string[] {
  if (g.goal === "custom") return ["Today's per-product target, rules and limits: unchanged"];
  const out: string[] = [];
  if (g.targetAcos != null && be != null) out.push(`Target ACoS ${pctTxt(g.targetAcos)} (break-even ${pctTxt(be)})`);
  if (g.defend) out.push(`Brand and top-${g.defend.topTerms} converting exact keywords: target ${pctTxt(g.defend.targetAcos)}, bid up allowed`);
  if (g.ceilingMult !== 1) out.push(`Bid ceiling × ${g.ceilingMult}`);
  if (g.bidDownOver != null && g.rules?.bid_down) out.push(`Bid down when ACoS is over target × ${g.bidDownOver}`);
  if (g.bidUpUnder != null && g.rules?.bid_up) out.push(`Bid up only under target × ${g.bidUpUnder}`);
  out.push(g.budget === "raise" ? "Budget rule may only raise (within the cap)" : g.budget === "cut" ? "Budget rule may only cut" : "Budget rule may raise or cut");
  out.push(g.dayparting === "off" ? "Dayparting off" : g.dayparting === "cuts" ? "Dayparting cuts only (under the product's Dayparting switch)" : "Dayparting as the product's switch says");
  if (g.pauseAll) out.push("Every campaign proposed paused (FBA stock is 0)");
  if (g.note) out.push(g.note);
  return out;
}

/* ===================== the rules a goal runs with ===================== */

/**
 * The rules config for a goal: its rules on or off, its Bid down and Bid up multiples, the ceiling.
 * A rule a goal switches on that you switched off runs in Propose: a goal never makes Auto apply
 * something you turned off. Custom: the config as it is.
 */
export function goalRulesConfig(base: RulesConfig, g: ResolvedGoal): RulesConfig {
  if (g.goal === "custom" || !g.rules) return base;
  const out = { ...base } as RulesConfig;
  for (const r of GOAL_RULES) {
    const cur = base[r];
    const want = g.rules[r];
    out[r] = { ...cur, enabled: want, mode: want && !cur.enabled ? "propose" : cur.mode, thresholds: { ...cur.thresholds } } as RuleConfig;
  }
  if (g.bidDownOver != null) out.bid_down.thresholds.overTarget = g.bidDownOver;
  if (g.bidUpUnder != null) out.bid_up.thresholds.underTarget = g.bidUpUnder;
  if (g.ceilingMult !== 1) out.bid_up.thresholds.cap = Math.round(out.bid_up.thresholds.cap * g.ceilingMult * 100) / 100;
  return out;
}

/** Which rules act for a goal, and how: for the preview. */
export function ruleActions(config: RulesConfig, g: ResolvedGoal): { rule: RuleId; on: boolean; how: string }[] {
  const cfg = goalRulesConfig(config, g);
  return GOAL_RULES.map((r) => {
    const c = cfg[r];
    let how = c.enabled ? (c.mode === "auto" ? "on, Auto" : "on, Propose") : "off";
    if (c.enabled && r === "bid_down") how += `: ACoS over target × ${c.thresholds.overTarget}`;
    if (c.enabled && r === "bid_up") how += `: under target × ${c.thresholds.underTarget}${g.ceilingMult !== 1 ? `, ceiling × ${g.ceilingMult}` : ""}${g.defend ? "; brand and top terms at the defend target" : ""}`;
    if (c.enabled && r === "budget") how += g.budget === "raise" ? ": raise only" : g.budget === "cut" ? ": cut only" : ": raise or cut";
    return { rule: r, on: c.enabled, how };
  });
}

/* ===================== running the rules per goal ===================== */

export interface GoalInput {
  resolved: ResolvedGoal;
  /** Defend: brand words (exact keywords containing one are defended). */
  brand?: string | null;
}

/** Words of the brand name(s): "Acme, Acme Home" → ["acme", "acme home"]. */
const brandWords = (b: string | null | undefined) => (b ?? "").split(/[,;\n]/).map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 2);
/** ASINs a product-targeting expression points at. */
const asinsIn = (expr: string) => [...expr.matchAll(/asin\s*[=-]\s*"?([A-Z0-9]{10})"?/gi)].map((m) => m[1].toUpperCase());

/**
 * The rules with each product's goal. When no product has a goal (all Custom) this is runRules
 * itself. Otherwise the rules run once with your settings for the Custom products (and campaigns no
 * product owns), and once per goal with that goal's settings for its products; each run keeps only
 * its own products' proposals.
 */
export function runGoalRules(input: RulesInput, config: RulesConfig, goals: Record<string, GoalInput> | null | undefined, today = input.today): RulesResult {
  const withGoal = Object.entries(goals ?? {}).filter(([asin, g]) => g.resolved.goal !== "custom" && input.products[asin]);
  if (!withGoal.length) return runRules(input, config);

  // The products as the goals set them.
  const products = { ...input.products };
  const extra: Proposal[] = [];
  const noteLines: string[] = [];
  for (const [asin, g] of withGoal) {
    const r = g.resolved;
    const p = products[asin];
    const camps = input.campaigns.filter((c) => c.asin === asin);
    const campIds = new Set(camps.map((c) => c.id));
    let defend: NonNullable<NonNullable<RulesInput["products"][string]["goal"]>["defend"]> | null = null;
    if (r.defend) {
      // Top converting search terms for the product, by orders.
      const byTerm = new Map<string, number>();
      for (const t of input.terms) if (campIds.has(t.campaign) && t.orders > 0) byTerm.set(t.term.trim().toLowerCase(), (byTerm.get(t.term.trim().toLowerCase()) ?? 0) + t.orders);
      const top = [...byTerm.entries()].sort((a, b) => b[1] - a[1]).slice(0, r.defend.topTerms).map(([t]) => t);
      defend = { targetAcos: r.defend.targetAcos, underTarget: config.bid_up.thresholds.underTarget, brand: brandWords(g.brand), terms: top };
    }
    products[asin] = {
      ...p, targetAcos: r.targetAcos ?? p.targetAcos,
      // The goal's target is the target: TACoS mode's own doesn't apply.
      tacos: r.targetAcos != null ? null : p.tacos,
      goal: { name: r.goal, budget: r.budget, ceilingMult: r.ceilingMult, defend },
    };

    // Defend: a product-targeting campaign on your own ASINs, when none exists (a proposal; created only through the bulk sheet or Launch).
    if (r.goal === "defend") {
      const own = Object.keys(input.products).sort((a, b) => (a === asin ? -1 : b === asin ? 1 : a.localeCompare(b))).slice(0, 20);
      const live = (s: string | null) => !/paused|archived/i.test(s ?? "");
      const has = input.targets.some((t) => campIds.has(t.campaign) && live(t.state) && asinsIn(t.expression).some((a) => own.includes(a)));
      const anyCamp = camps.find((c) => c.campaignId) ?? camps[0];
      if (!has && anyCamp) {
        if (!p.sku) noteLines.push(`${asin} (Defend): no SKU yet, so a product-targeting campaign on your own ASINs can't be proposed`);
        else {
          const price = p.price ?? 0;
          const clicks = camps.reduce((a, c) => a + c.clicks, 0), orders = camps.reduce((a, c) => a + c.orders, 0);
          const conv = clicks >= 20 ? orders / clicks : 0.1;
          const bid = Math.max(0.2, Math.min(2, Math.round((r.defend?.targetAcos ?? products[asin].targetAcos) * price * conv * 100) / 100));
          const name = `${asin} – Defend – own ASINs`;
          extra.push({
            rule: "harvest", asin, campaign: anyCamp.id, campaignName: name, campaignState: null, group: "Goal: Defend", key: `defend:${asin}`,
            entity: { type: "campaign", label: name, campaignId: null, adGroupId: null, keywordId: null, targetId: null },
            current: "no product-targeting campaign on your own ASINs", proposed: `new campaign targeting ${own.length} own ASIN${own.length === 1 ? "" : "s"}, paused budget £5/day`,
            reason: `Goal Defend: none of ${asin}'s live campaigns targets your own product pages, so a competitor can take them. A manual product-targeting campaign on ${own.join(", ")} at ${new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(bid)} a click. Proposal only: it's created through the bulk sheet (or Launch), never automatically.`,
            confidence: "medium", effect: "Your own listings' ad slots held by your own products",
            changes: [{
              kind: "create_campaign", name, dailyBudget: 5, biddingStrategy: "Dynamic bids - down only", startDate: today, adGroupName: `${asin} own ASINs`, defaultBid: bid, sku: p.sku,
              keywords: [], targetingType: "Manual", targets: own.map((a) => ({ expression: `asin="${a}"`, bid, state: "enabled" as const })),
            }],
            clicks: 0, orders: 0,
          });
        }
      }
    }

    // Clear stock with no FBA stock: every live campaign proposed paused (as the stock guard would).
    if (r.pauseAll) {
      for (const c of camps.filter((x) => x.campaignId && !/paused|archived/i.test(x.state ?? ""))) extra.push({
        rule: "stock_guard", asin, campaign: c.id, campaignName: c.name, campaignState: c.state, group: "Goal: Clear stock", key: `stock:${c.id}`,
        entity: { type: "campaign", label: c.name, campaignId: c.campaignId, adGroupId: null, keywordId: null, targetId: null },
        current: c.state ?? "enabled", proposed: "paused",
        reason: `Goal Clear stock: ${asin} has no FBA stock left, so its ads can't sell anything. Pause every campaign until stock is back.`,
        confidence: "high", effect: "No ad spend while there's nothing to sell",
        changes: [{ kind: "campaign_state", campaignId: c.campaignId!, state: "paused" }], clicks: c.clicks, orders: c.orders,
      });
    }
  }
  const next: RulesInput = { ...input, products };

  // Group the products by the config they run with.
  const groups = new Map<string, { config: RulesConfig; asins: Set<string> }>();
  for (const [asin, g] of withGoal) {
    const cfg = goalRulesConfig(config, g.resolved);
    const k = JSON.stringify(cfg);
    const cur = groups.get(k) ?? { config: cfg, asins: new Set<string>() };
    cur.asins.add(asin);
    groups.set(k, cur);
  }
  const goalAsins = new Set(withGoal.map(([a]) => a));
  const base = runRules(next, config);
  const proposals = base.proposals.filter((p) => !p.asin || !goalAsins.has(p.asin));
  const guarded = (base.guarded ?? []).filter((g) => !goalAsins.has(g.asin));
  const notes: Partial<Record<RuleId, string[]>> = {};
  const addNotes = (n: Partial<Record<RuleId, string[]>>) => { for (const [r, list] of Object.entries(n)) { const cur = (notes[r as RuleId] ??= []); for (const s of list ?? []) if (!cur.includes(s)) cur.push(s); } };
  addNotes(base.notes);
  if (noteLines.length) addNotes({ harvest: noteLines });
  for (const g of groups.values()) {
    const r = runRules(next, g.config);
    proposals.push(...r.proposals.filter((p) => p.asin && g.asins.has(p.asin)));
    guarded.push(...(r.guarded ?? []).filter((x) => g.asins.has(x.asin)));
    addNotes(r.notes);
  }
  // A goal's own proposals; a pause-all replaces the campaign's other changes (as the stock guard does).
  for (const x of extra) {
    const i = proposals.findIndex((p) => p.key === x.key && p.rule === x.rule);
    if (i >= 0) proposals.splice(i, 1);
    if (x.rule === "stock_guard") for (let j = proposals.length - 1; j >= 0; j--) if (proposals[j].campaign === x.campaign && proposals[j].rule !== "stock_guard" && !["negative", "ngram_negative", "harvest", "ngram_winner"].includes(proposals[j].rule)) proposals.splice(j, 1);
    proposals.push(x);
  }
  const order = Object.fromEntries(GOAL_ORDER.map((r, i) => [r, i]));
  const conf = { high: 0, medium: 1, low: 2 } as const;
  proposals.sort((a, b) => (a.asin ?? "~").localeCompare(b.asin ?? "~") || (order[a.rule] ?? 99) - (order[b.rule] ?? 99) || conf[a.confidence] - conf[b.confidence] || b.clicks - a.clicks);
  return { proposals, notes, guarded };
}

const GOAL_ORDER: RuleId[] = ["harvest", "negative", "bid_down", "bid_up", "pause", "placement", "budget", "revive", "ngram_negative", "ngram_winner", "stock_guard", "vis_strong", "vis_slipping"];

/** The goal a launch plan's phase maps to: weeks 1–7 Launch, steady state Grow. */
export const PHASE_GOAL: Record<"launch" | "steady", Goal> = { launch: "launch", steady: "grow" };

/** A launch plan's phase on a day: before it starts null; from its steady step (day 49 by default) steady. */
export function planPhase(start: string, plan: { from?: string | null }[] | null | undefined, today: string): "launch" | "steady" | null {
  if (today < start) return null;
  const steady = plan?.[3]?.from ?? new Date(Date.parse(`${start}T00:00:00Z`) + 49 * 86_400_000).toISOString().slice(0, 10);
  return today >= steady ? "steady" : "launch";
}

/* ===================== own brand (Defend) ===================== */

/** A brand name for comparing: accents, case, punctuation and spacing don't matter ("L'Oréal" and "l oreal" match). */
export const brandKey = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export interface OwnBrand {
  own: boolean;
  /** True when it follows the brand lists (no flag set on the product). */
  auto: boolean;
  /** One line on why. */
  why: string;
}

/**
 * Whether a product is your own brand, so Defend is open to it: the product's own flag when set,
 * else whether its listing's brand (Listing guard) is on Settings → Business → My brands.
 */
export function ownBrandOf(flag: boolean | null | undefined, listingBrand: string | null | undefined, myBrands: string[]): OwnBrand {
  if (flag === true) return { own: true, auto: false, why: "Marked as your own brand on the product" };
  if (flag === false) return { own: false, auto: false, why: "Marked as not your own brand on the product" };
  const b = (listingBrand ?? "").trim();
  if (!b) return { own: false, auto: true, why: "The listing's brand isn't known yet (Listing guard), and the product isn't marked as your own brand" };
  const mine = myBrands.map(brandKey).filter(Boolean);
  return mine.includes(brandKey(b))
    ? { own: true, auto: true, why: `The listing's brand "${b}" is on My brands` }
    : { own: false, auto: true, why: mine.length ? `The listing's brand "${b}" isn't on My brands` : `My brands (Settings → Business) is empty; the listing's brand is "${b}"` };
}

/** Why Defend can't be set, or null when it can. */
export const defendBlocked = (o: OwnBrand) => (o.own ? null : `Defend is only for your own brand. ${o.why}: mark the product as your own brand (its page, Overview → Goal) or add the brand to Settings → Business → My brands.`);
