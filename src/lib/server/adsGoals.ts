import "server-only";
/**
 * Ads goal modes (step 7.1), the server side: the presets, each product's goal, what it resolves to
 * (with Clear stock's days of cover from Stock), setting a goal (logged in the change log, WS only:
 * nothing is sent to Amazon), its undo, and the goal changes a launch plan proposes as it reaches a
 * new phase (never switched automatically; in-app and by email).
 */
import { CUSTOM, DEFAULT_PRESETS, defendBlocked, GOAL_LABEL, isGoal, ownBrandOf, type OwnBrand, mergePresets, PHASE_GOAL, planPhase, resolveGoal, type DaypartMode, type Goal, type GoalInput, type GoalPresets, type ResolvedGoal } from "../ads/goals";
import { businessSettings } from "./business";
import { db, must } from "./db";
import { appUrl, escapeHtml } from "./email";
import { notify } from "./notify";
import { stockForAsins } from "./stock";

export type GoalSource = "manual" | "mcp";
const isAsin = (s: unknown): s is string => typeof s === "string" && /^[A-Z0-9]{10}$/.test(s);

/* ===================== presets ===================== */

export async function goalPresets(): Promise<GoalPresets> {
  const r = await db().from("ads_goal_presets").select("presets").eq("id", 1).maybeSingle();
  if (r.error) return DEFAULT_PRESETS; // before the migration
  return mergePresets((r.data as { presets: unknown } | null)?.presets ?? {});
}

export async function saveGoalPresets(x: unknown): Promise<GoalPresets> {
  const cur = await goalPresets();
  const patch = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const merged = mergePresets(Object.fromEntries(Object.entries(cur).map(([k, v]) => [k, { ...v, ...(patch[k] && typeof patch[k] === "object" ? patch[k] as object : {}) }])));
  must(await db().from("ads_goal_presets").upsert({ id: 1, presets: merged, updated_at: new Date().toISOString() }, { onConflict: "id" }), "goal presets");
  return merged;
}

/* ===================== each product's goal ===================== */

export interface GoalRow { asin: string; goal: Goal; brand: string | null; setAt: string | null }

/** The goal of each product (Custom when none is set, or before the migration). */
export async function productGoals(asins?: string[]): Promise<Map<string, GoalRow>> {
  let q = db().from("ads_products").select("asin, goal, goal_brand, goal_set_at");
  if (asins) {
    if (!asins.length) return new Map();
    q = q.in("asin", asins);
  }
  const r = await q;
  if (r.error) return new Map();
  return new Map(((r.data ?? []) as { asin: string; goal?: string | null; goal_brand?: string | null; goal_set_at?: string | null }[])
    .map((x) => [x.asin, { asin: x.asin, goal: isGoal(x.goal) ? x.goal : "custom", brand: x.goal_brand ?? null, setAt: x.goal_set_at ?? null }]));
}

/** The brand an exact keyword is defended for: the one set on the goal, else the listing's (Listing guard). */
async function brands(asins: string[]): Promise<Map<string, string>> {
  if (!asins.length) return new Map();
  const r = await db().from("listing_guard_snapshots").select("asin, brand, checked_at").in("asin", asins).order("checked_at", { ascending: false });
  const out = new Map<string, string>();
  for (const x of (r.error ? [] : r.data ?? []) as { asin: string; brand: string | null }[]) if (x.brand && !out.has(x.asin)) out.set(x.asin, x.brand);
  return out;
}

/* ===================== own brand (Defend) ===================== */

export interface OwnBrandRow extends OwnBrand { asin: string; flag: boolean | null; listingBrand: string | null }

/** Whether each product is your own brand: its flag, else its listing's brand against My brands. */
export async function ownBrands(asins: string[]): Promise<Map<string, OwnBrandRow>> {
  if (!asins.length) return new Map();
  const [flags, listing, biz] = await Promise.all([
    db().from("ads_products").select("asin, own_brand").in("asin", asins).then((r) => (r.error ? [] : (r.data ?? []) as { asin: string; own_brand: boolean | null }[])),
    brands(asins).catch(() => new Map<string, string>()),
    businessSettings(),
  ]);
  const flag = new Map(flags.map((f) => [f.asin, f.own_brand ?? null]));
  return new Map(asins.map((asin) => {
    const f = flag.get(asin) ?? null, b = listing.get(asin) ?? null;
    return [asin, { asin, flag: f, listingBrand: b, ...ownBrandOf(f, b, biz.myBrands) }];
  }));
}

/** Marks a product as your own brand or not (null: follow My brands again). WS only. */
export async function setOwnBrand(asin: string, flag: boolean | null): Promise<OwnBrandRow> {
  if (!isAsin(asin)) throw new Error("An ASIN is 10 letters and digits");
  if (flag !== null && typeof flag !== "boolean") throw new Error("ownBrand: true, false or null");
  must(await db().from("ads_products").upsert({ asin, own_brand: flag, updated_at: new Date().toISOString() }, { onConflict: "asin" }), "own brand");
  return (await ownBrands([asin])).get(asin)!;
}

/** Throws when Defend isn't open to the product (not your own brand). */
export async function assertGoalAllowed(asin: string, goal: Goal) {
  if (goal !== "defend") return;
  const why = defendBlocked((await ownBrands([asin])).get(asin)!);
  if (why) throw new Error(why);
}

/**
 * What each product's goal resolves to from its break-even ACoS (fractions). Stock is read only when
 * a product is on Clear stock. `override` works out one product as if it had another goal (the preview).
 */
export async function resolveGoals(rows: { asin: string; breakEvenAcos: number | null }[], override?: { asin: string; goal: Goal }): Promise<Record<string, GoalInput & { goalRow: GoalRow }>> {
  const goals = await productGoals(rows.map((r) => r.asin));
  const goalOf = (asin: string): Goal => (override?.asin === asin ? override.goal : goals.get(asin)?.goal ?? "custom");
  const active = rows.filter((r) => goalOf(r.asin) !== "custom");
  if (!active.length) return Object.fromEntries(rows.map((r) => [r.asin, { resolved: CUSTOM, goalRow: goals.get(r.asin) ?? { asin: r.asin, goal: "custom" as Goal, brand: null, setAt: null } }]));
  const presets = await goalPresets();
  const clear = active.filter((r) => goalOf(r.asin) === "clear_stock").map((r) => r.asin);
  const stock: Awaited<ReturnType<typeof stockForAsins>> = clear.length ? await stockForAsins(clear).catch(() => new Map()) : new Map();
  const defend = active.filter((r) => goalOf(r.asin) === "defend" && !goals.get(r.asin)?.brand).map((r) => r.asin);
  const listingBrand = await brands(defend).catch(() => new Map<string, string>());
  const out: Record<string, GoalInput & { goalRow: GoalRow }> = {};
  for (const r of rows) {
    const g = goalOf(r.asin);
    const row = goals.get(r.asin) ?? { asin: r.asin, goal: "custom" as Goal, brand: null, setAt: null };
    const st = stock.get(r.asin);
    const cover = st ? (st.daysOfCover ?? (st.total > 0 ? Infinity : 0)) : null;
    out[r.asin] = {
      resolved: resolveGoal(g, { breakEvenAcos: r.breakEvenAcos, daysOfCover: cover, fbaStock: st ? st.fbaSellable : null }, presets),
      brand: row.brand ?? listingBrand.get(r.asin) ?? null,
      goalRow: row,
    };
  }
  return out;
}

/** Each product's dayparting under its goal (Custom: as its switch says). */
export async function daypartModes(asins: string[]): Promise<Map<string, DaypartMode>> {
  const goals = await productGoals(asins).catch(() => new Map<string, GoalRow>());
  if (![...goals.values()].some((g) => g.goal !== "custom")) return new Map();
  const presets = await goalPresets();
  const out = new Map<string, DaypartMode>();
  for (const g of goals.values()) if (g.goal !== "custom") out.set(g.asin, presets[g.goal].dayparting);
  return out;
}
/** May dayparting move a bid by pct (negative: a cut) for a product on this mode? */
export const daypartAllows = (mode: DaypartMode | undefined, pct: number) => !mode || mode === "switch" || (mode === "cuts" && pct < 0);

/* ===================== setting a goal ===================== */

/**
 * Sets a product's goal (WS only: nothing is sent to Amazon; it changes what the rules propose and
 * what Auto applies from the next refresh). Logged in the change log as source manual or mcp.
 */
export async function setProductGoal(asin: string, goal: Goal, opts: { source?: GoalSource; brand?: string | null; now?: Date } = {}): Promise<{ asin: string; from: Goal; to: Goal; changed: boolean }> {
  if (!isAsin(asin)) throw new Error("An ASIN is 10 letters and digits");
  if (!isGoal(goal)) throw new Error(`Goal: one of ${Object.keys(GOAL_LABEL).join(", ")}`);
  const d = db();
  const now = (opts.now ?? new Date()).toISOString();
  const cur = (await productGoals([asin])).get(asin);
  const from = cur?.goal ?? "custom";
  if (goal !== from) await assertGoalAllowed(asin, goal);
  const brand = opts.brand === undefined ? undefined : (opts.brand ?? "").trim().slice(0, 200) || null;
  if (from === goal && (brand === undefined || brand === (cur?.brand ?? null))) return { asin, from, to: goal, changed: false };
  const row: Record<string, unknown> = { asin, goal, goal_set_at: now, updated_at: now };
  if (brand !== undefined) row.goal_brand = brand;
  must(await d.from("ads_products").upsert(row, { onConflict: "asin" }), "set goal");
  if (from !== goal) {
    must(await d.from("ads_change_log").insert({
      applied_at: now, run_id: null, proposal_id: null, product_asin: asin, rule: "goal", entity_type: "product", entity_id: asin,
      field: "goal", old_value: from, new_value: goal, api_status: "applied", api_error: null, source: opts.source ?? "manual", change: null,
    }), "log goal");
  }
  return { asin, from, to: goal, changed: true };
}

/** Undo of a goal change: the old goal back (WS only), logged as its own row. */
export async function undoGoal(row: { id: string; product_asin: string | null; old_value: string | null; new_value: string | null; undone_by: string | null }, opts: { source?: GoalSource } = {}) {
  if (row.undone_by) return { status: "blocked" as const, message: "Already undone", row: null };
  const asin = row.product_asin;
  const old = row.old_value;
  if (!asin || !isGoal(old)) return { status: "blocked" as const, message: "Not a goal change", row: null };
  try { await assertGoalAllowed(asin, old); } catch (e) { return { status: "blocked" as const, message: (e as Error).message, row: null }; }
  const now = new Date().toISOString();
  const d = db();
  must(await d.from("ads_products").upsert({ asin, goal: old, goal_set_at: now, updated_at: now }, { onConflict: "asin" }), "undo goal");
  const ins = must(await d.from("ads_change_log").insert({
    applied_at: now, run_id: null, proposal_id: null, product_asin: asin, rule: "goal", entity_type: "product", entity_id: asin, field: "goal",
    old_value: row.new_value, new_value: old, api_status: "applied", api_error: null, source: opts.source ?? "manual", change: null, undo_of: row.id,
  }).select("*").single(), "log goal undo") as { id: string };
  must(await d.from("ads_change_log").update({ undone_by: ins.id }).eq("id", row.id), "mark undone");
  return { status: "applied" as const, message: null, row: ins };
}

/** Goal changes, newest first (the change log has them too). */
export async function goalHistory(asin: string, limit = 20) {
  const r = await db().from("ads_change_log").select("id, applied_at, old_value, new_value, source, undo_of, undone_by").eq("rule", "goal").eq("product_asin", asin).order("applied_at", { ascending: false }).limit(limit);
  return (r.error ? [] : r.data ?? []) as { id: string; applied_at: string; old_value: string | null; new_value: string | null; source: string; undo_of: string | null; undone_by: string | null }[];
}

/* ===================== launch plan → goal suggestions ===================== */

export interface GoalSuggestion { id: string; key: string; asin: string; phase: "launch" | "steady"; from_goal: Goal; to_goal: Goal; reason: string; status: "open" | "accepted" | "dismissed"; created_at: string; decided_at: string | null }

/**
 * Each launch plan's phase: weeks 1–7 map to Launch, steady state to Grow. When a plan reaches a new
 * phase and the product isn't on that goal yet, the change is proposed (in-app, and by email) once.
 * Nothing is switched. A plan from before goals records its phase on the first look, silently.
 */
export async function advanceGoalPhases(now: Date = new Date()): Promise<{ proposed: number; recorded: number } | null> {
  const d = db();
  const r = await d.from("ads_launch_plans").select("asin, start_date, plan, goal_phase");
  if (r.error) return null; // before the migration
  const today = now.toISOString().slice(0, 10);
  const plans = (r.data ?? []) as { asin: string; start_date: string; plan: { from?: string | null }[] | null; goal_phase: string | null }[];
  let proposed = 0, recorded = 0;
  const changed = plans.map((p) => ({ p, phase: planPhase(p.start_date, p.plan, today) })).filter((x) => x.phase && x.phase !== x.p.goal_phase);
  if (!changed.length) return { proposed, recorded };
  const goals = await productGoals(changed.map((x) => x.p.asin));
  for (const { p, phase } of changed) {
    const baseline = p.goal_phase === "baseline";
    must(await d.from("ads_launch_plans").update({ goal_phase: phase }).eq("asin", p.asin), "plan phase");
    recorded++;
    if (baseline) continue;
    const from = goals.get(p.asin)?.goal ?? "custom";
    const to = PHASE_GOAL[phase!];
    if (from === to) continue;
    const reason = phase === "launch"
      ? `The launch plan started on ${p.start_date}: weeks 1–7 are the Launch goal (a higher target from break-even, room to bid up, bids cut only far over target).`
      : `The launch plan reached its steady state: from here the Grow goal (target at break-even, harvest and scale what sells).`;
    const key = `${p.asin}:${p.start_date}:${phase}`;
    const seen = await d.from("ads_goal_suggestions").select("id").eq("key", key).limit(1);
    if (seen.error || (seen.data ?? []).length) continue;
    const ins = await d.from("ads_goal_suggestions").insert({ key, asin: p.asin, phase, from_goal: from, to_goal: to, reason, status: "open", created_at: now.toISOString() });
    if (ins.error) continue;
    proposed++;
    const url = `${appUrl()}/products/${p.asin}`;
    const text = `${p.asin}: ${reason} Suggested goal: ${GOAL_LABEL[from]} → ${GOAL_LABEL[to]}. Nothing has changed: open the product to see the preview and set it.`;
    await notify("ads_goals", {
      subject: `Goal suggestion for ${p.asin}: ${GOAL_LABEL[to]}`,
      text: `${text}\n\n${url}`,
      html: `<p>${escapeHtml(text)}</p><p><a href="${escapeHtml(url)}">Open in Wholesale Scout</a></p>`,
    }, { dedupeKey: `goal:${key}`, dedupeHours: 24 * 30, now });
  }
  return { proposed, recorded };
}

export async function goalSuggestions(opts: { asin?: string; status?: "open" | "all" } = {}): Promise<GoalSuggestion[]> {
  let q = db().from("ads_goal_suggestions").select("*").order("created_at", { ascending: false }).limit(50);
  if (opts.asin) q = q.eq("asin", opts.asin);
  if ((opts.status ?? "open") === "open") q = q.eq("status", "open");
  const r = await q;
  return (r.error ? [] : r.data ?? []) as GoalSuggestion[];
}

/** Accept (sets the goal, logged as manual) or dismiss a suggestion. */
export async function decideGoalSuggestion(id: string, action: "accept" | "dismiss", opts: { source?: GoalSource } = {}) {
  const d = db();
  const s = must(await d.from("ads_goal_suggestions").select("*").eq("id", id).maybeSingle(), "goal suggestion") as GoalSuggestion | null;
  if (!s) throw new Error("No such suggestion");
  if (s.status !== "open") throw new Error(`Already ${s.status}`);
  if (action === "accept") await setProductGoal(s.asin, s.to_goal, { source: opts.source ?? "manual" });
  must(await d.from("ads_goal_suggestions").update({ status: action === "accept" ? "accepted" : "dismissed", decided_at: new Date().toISOString() }).eq("id", id), "decide suggestion");
  return { ...s, status: action === "accept" ? "accepted" as const : "dismissed" as const };
}

export type { ResolvedGoal };
