import "server-only";
/**
 * Apply approved proposals through the Amazon Ads API (Sponsored Products v3), with every limit
 * checked here before anything is sent (src/lib/ads/apply.ts), every item sent logged in
 * ads_change_log, an undo per logged change, and an email after each run. Nothing runs by itself:
 * a run starts only from Apply in Proposals, and only while the kill switch is on.
 */
import { describeChange, type BulkChange } from "../ads/bulk";
import { restoresFor } from "../ads/snapshot";
import {
  apiPlacement, baseEntity, buildItems, canon, DEFAULT_LIMITS, entityAdType, entityFor, entityKeyOf, liveFromApi, liveValue, planApply, sameValue, undoPlan,
  type AdsEntity, type ApiItem, type ApplyLimits, type ApplyProposal, type FieldChange, type LiveState, type LogRow, type PlanGuards, type PlanStatus,
} from "../ads/apply";
import { changesAdType } from "../ads/adType";
import { isTokenRejected } from "../adsapi/client";
import type { SpContext } from "../adsapi/sp";
import { archiveEntities, listEntities, writeEntities } from "./adsEntities";
import { adsSession, markNeedsReconnect } from "./adsConnection";
import { entityState } from "./adsOps";
import { chunks, db, must } from "./db";
import { appUrl, emailConfigured, escapeHtml } from "./email";
import { notify } from "./notify";

const DAY = 86_400_000;
const num = (v: unknown) => (v == null || v === "" ? null : Number(v));

/* ===================== settings ===================== */

export interface ApplyProductSetting { asin: string; title: string | null; floor: number | null; ceiling: number | null; budgetCap: number | null; budgetNow: number }
export interface ApplySettings {
  /** The kill switch: nothing is sent to Amazon while it's off (the default). */
  enabled: boolean;
  floor: number; ceiling: number; maxMovePct: number; maxChanges: number;
  products: ApplyProductSetting[];
  /** The master Auto-apply switch: scheduled runs only (Apply now works without it). Off by default. */
  autoEnabled: boolean;
  /** Why auto-apply switched itself off (3+ API errors, a rejected token), if it did. */
  autoOffReason: string | null;
  autoOffAt: string | null;
  /** Whether run emails can go (a mailer, SMTP or Resend, and ALERT_EMAIL_TO set). */
  emailConfigured: boolean;
}

const KEYS = { autoEnabled: "autoApplyEnabled", enabled: "applyEnabled", floor: "applyBidFloor", ceiling: "applyBidCeiling", maxMovePct: "applyMaxMovePct", maxChanges: "applyMaxChanges" } as const;

export async function applySettings(): Promise<ApplySettings> {
  const d = db();
  const res = await d.from("ads_settings").select("key, value");
  const v = Object.fromEntries(((res.data ?? []) as { key: string; value: number }[]).map((r) => [r.key, Number(r.value)]));
  const prods = await d.from("ads_products").select("asin, title, apply_bid_floor, apply_bid_ceiling, apply_budget_cap");
  const camps = await d.from("ads_campaigns").select("asin, budget, state, archived");
  const auto = (await d.from("ads_auto_state").select("off_reason, off_at").eq("id", 1).maybeSingle()).data as { off_reason: string | null; off_at: string | null } | null;
  const budgets = new Map<string, number>();
  for (const c of ((camps.data ?? []) as { asin: string | null; budget: number | null; state: string | null; archived: boolean | null }[])) {
    if (c.asin && !c.archived && !/paused|archived/i.test(c.state ?? "")) budgets.set(c.asin, (budgets.get(c.asin) ?? 0) + Number(c.budget ?? 0));
  }
  return {
    enabled: (v[KEYS.enabled] ?? 0) >= 1,
    autoEnabled: (v[KEYS.autoEnabled] ?? 0) >= 1,
    autoOffReason: auto?.off_reason ?? null, autoOffAt: auto?.off_at ?? null,
    emailConfigured: emailConfigured(),
    floor: v[KEYS.floor] ?? DEFAULT_LIMITS.floor, ceiling: v[KEYS.ceiling] ?? DEFAULT_LIMITS.ceiling,
    maxMovePct: v[KEYS.maxMovePct] ?? DEFAULT_LIMITS.maxMovePct, maxChanges: v[KEYS.maxChanges] ?? DEFAULT_LIMITS.maxChanges,
    products: ((prods.data ?? []) as { asin: string; title: string | null; apply_bid_floor: number | null; apply_bid_ceiling: number | null; apply_budget_cap: number | null }[])
      .map((p) => ({ asin: p.asin, title: p.title, floor: num(p.apply_bid_floor), ceiling: num(p.apply_bid_ceiling), budgetCap: num(p.apply_budget_cap), budgetNow: Math.round((budgets.get(p.asin) ?? 0) * 100) / 100 }))
      .sort((a, b) => a.asin.localeCompare(b.asin)),
  };
}

const money = (v: unknown, what: string, max = 100) => {
  const n = Number(v);
  if (!(Number.isFinite(n) && n > 0 && n <= max)) throw new Error(`${what} must be between £0 and £${max}`);
  return Math.round(n * 100) / 100;
};
const blankOr = (v: unknown, f: (x: unknown) => number) => (v == null || v === "" ? null : f(v));

export async function saveApplySettings(input: Partial<Pick<ApplySettings, "enabled" | "autoEnabled" | "floor" | "ceiling" | "maxMovePct" | "maxChanges">> & { products?: { asin: string; floor?: unknown; ceiling?: unknown; budgetCap?: unknown }[] }): Promise<ApplySettings> {
  const cur = await applySettings();
  const rows: { key: string; value: number }[] = [];
  if (input.enabled !== undefined) rows.push({ key: KEYS.enabled, value: input.enabled ? 1 : 0 });
  if (input.autoEnabled !== undefined) rows.push({ key: KEYS.autoEnabled, value: input.autoEnabled ? 1 : 0 });
  const floor = input.floor !== undefined ? money(input.floor, "The bid floor", 20) : cur.floor;
  const ceiling = input.ceiling !== undefined ? money(input.ceiling, "The bid ceiling", 20) : cur.ceiling;
  if (floor > ceiling) throw new Error("The bid floor can't be above the ceiling");
  if (input.floor !== undefined) rows.push({ key: KEYS.floor, value: floor });
  if (input.ceiling !== undefined) rows.push({ key: KEYS.ceiling, value: ceiling });
  if (input.maxMovePct !== undefined) {
    const n = Number(input.maxMovePct);
    if (!(Number.isFinite(n) && n > 0 && n <= 100)) throw new Error("The largest bid move must be between 0 and 100%");
    rows.push({ key: KEYS.maxMovePct, value: n });
  }
  if (input.maxChanges !== undefined) {
    const n = Number(input.maxChanges);
    if (!(Number.isInteger(n) && n >= 1 && n <= 500)) throw new Error("Changes per product per run must be a whole number, 1–500");
    rows.push({ key: KEYS.maxChanges, value: n });
  }
  const now = new Date().toISOString();
  if (rows.length) must(await db().from("ads_settings").upsert(rows.map((r) => ({ ...r, updated_at: now })), { onConflict: "key" }), "save apply settings");
  // Switching auto-apply on clears why it last switched itself off.
  if (input.autoEnabled === true) must(await db().from("ads_auto_state").upsert({ id: 1, off_reason: null, off_at: null, updated_at: now }, { onConflict: "id" }), "auto state");
  for (const p of input.products ?? []) {
    if (!cur.products.some((x) => x.asin === p.asin)) throw new Error(`${p.asin} isn't one of your ads products`);
    const patch: Record<string, unknown> = { updated_at: now };
    const base = cur.products.find((x) => x.asin === p.asin)!;
    if (p.floor !== undefined) patch.apply_bid_floor = blankOr(p.floor, (x) => money(x, `${p.asin}'s bid floor`, 20));
    if (p.ceiling !== undefined) patch.apply_bid_ceiling = blankOr(p.ceiling, (x) => money(x, `${p.asin}'s bid ceiling`, 20));
    if (p.budgetCap !== undefined) patch.apply_budget_cap = blankOr(p.budgetCap, (x) => money(x, `${p.asin}'s daily budget cap`, 10_000));
    const f = (patch.apply_bid_floor as number | null | undefined) === undefined ? base.floor ?? floor : (patch.apply_bid_floor as number | null) ?? floor;
    const c = (patch.apply_bid_ceiling as number | null | undefined) === undefined ? base.ceiling ?? ceiling : (patch.apply_bid_ceiling as number | null) ?? ceiling;
    if (f > c) throw new Error(`${p.asin}: the bid floor can't be above the ceiling`);
    must(await db().from("ads_products").update(patch).eq("asin", p.asin), "save product limits");
  }
  return applySettings();
}

export function limitsFrom(s: ApplySettings): (asin: string | null) => ApplyLimits {
  return (asin) => {
    const p = asin ? s.products.find((x) => x.asin === asin) : undefined;
    return { floor: p?.floor ?? s.floor, ceiling: p?.ceiling ?? s.ceiling, maxMovePct: s.maxMovePct, maxChanges: s.maxChanges, budgetCap: p?.budgetCap ?? null };
  };
}

/* ===================== a run ===================== */

export type ItemStatus = "applied" | "stale" | "changed_elsewhere" | "cooling" | "blocked" | "waiting" | "error" | "not sent";
export interface ProposalResult {
  proposalId: string; asin: string | null; rule: string;
  status: ItemStatus; message: string | null;
  items: { what: string; status: ItemStatus; error: string | null; note: string | null }[];
}
export interface ApplyRun { runId: string | null; enabled: boolean; results: ProposalResult[]; emailed: boolean }

export interface ApplyOpts {
  f?: typeof fetch; sleep?: (ms: number) => Promise<void>;
  /** "approved" (Apply now, the default), "auto" (a scheduled run) or "mcp" (Claude through the MCP server: Apply now's checks). */
  source?: "approved" | "auto" | "mcp";
  /** A run ID to log under (a scheduled run shares one across its products). */
  runId?: string;
  /** false: no email for this call (a scheduled run sends one summary). */
  email?: boolean;
  /** A scheduled run's extra guards: changed elsewhere, cool-off. */
  guards?: PlanGuards;
  /** Don't send phase 2 once phase 1 has had this many API errors. */
  stopAfterErrors?: number;
}
type Opts = ApplyOpts;

const COLS = "id, rule, asin, status, changes";
type Row = { id: string; rule: string; asin: string | null; status: string; changes: BulkChange[] };

const describe = (f: FieldChange) => {
  const t = entityAdType(f.entity), pre = t === "SP" ? "" : `${t} `;
  if (f.field === "create") return pre + describeChange(f.change);
  const b = baseEntity(f.entity);
  const what = pre + (b === "keywords" ? `keyword ${f.entityId}` : b === "targets" ? `target ${f.entityId}` : `campaign ${f.entityId}`);
  const field = f.field.startsWith("placement:") ? `${f.field.slice(10).replace("PLACEMENT_", "").replace(/_/g, " ").toLowerCase()} placement` : f.field;
  const fmt = (v: string | null) => (v == null ? "none" : f.field === "bid" || f.field === "budget" ? `£${Number(v).toFixed(2)}` : f.field.startsWith("placement:") ? `+${v}%` : v);
  return `${what}: ${field} ${fmt(f.oldValue)} → ${fmt(f.newValue)}`;
};

/** Bids dayparting has moved now ("keywords:<id>"): their base, what it set, and when it goes back. */
export async function movedByDayparting(): Promise<Map<string, { base: number; applied: number; end: string }>> {
  const r = await db().from("ads_daypart_active").select("entity_type, entity_id, base_bid, applied_bid, window_end");
  if (r.error) return new Map(); // before the migration
  return new Map(((r.data ?? []) as { entity_type: string; entity_id: string; base_bid: number; applied_bid: number; window_end: string }[])
    .map((a) => [`${a.entity_type}:${a.entity_id}`, { base: Number(a.base_bid), applied: Number(a.applied_bid), end: a.window_end }]));
}

/**
 * Live bids as the base: where Amazon has dayparting's temporary bid, the stale and changed-elsewhere checks see the
 * base bid it will go back to, never the temporary one.
 */
export function baseBids(live: LiveState, moved: Map<string, { base: number; applied: number }>): LiveState {
  for (const kind of ["keywords", "targets"] as const) {
    for (const [id, v] of live[kind]) {
      const m = moved.get(`${kind}:${id}`);
      if (m && v.bid != null && Math.abs(v.bid - m.applied) < 0.005) live[kind].set(id, { ...v, bid: m.base });
    }
  }
  return live;
}

/** The entities as Amazon listed them, per entity: an SB keyword or target update takes its campaign and ad group from here. */
type Raw = Map<AdsEntity, Map<string, Record<string, unknown>>>;

/** Amazon campaign ID → its ad type (SP unless WS knows otherwise). */
export async function campaignTypes(ids: string[]): Promise<Map<string, "SP" | "SB" | "SD">> {
  const out = new Map<string, "SP" | "SB" | "SD">();
  for (const c of chunks([...new Set(ids)])) if (c.length) for (const r of must(await db().from("ads_campaigns").select("campaign_id, ad_type").in("campaign_id", c), "campaign types") as { campaign_id: string; ad_type: string | null }[]) out.set(r.campaign_id, (r.ad_type ?? "SP") as "SP" | "SB" | "SD");
  return out;
}

/**
 * Read what Amazon has now for every entity the proposals touch (and the products' campaigns, for their caps), each
 * through its ad type's API. SP, SB and SD IDs share the live maps: Amazon's IDs don't repeat across ad types.
 */
async function readLive(ctx: SpContext, changes: BulkChange[], extraCampaigns: string[]): Promise<{ live: LiveState; raw: Raw }> {
  const want = new Map<AdsEntity, Set<string>>(), sbTargetCampaigns = new Set<string>();
  const add = (e: AdsEntity | null, id: string) => { if (e) want.set(e, (want.get(e) ?? new Set()).add(id)); };
  const types = await campaignTypes(extraCampaigns);
  for (const id of extraCampaigns) { const t = types.get(id); add(entityFor("campaigns", t === "SP" ? undefined : t), id); }
  for (const c of changes) {
    const t = (c as { adType?: "SB" | "SD" }).adType;
    if (c.kind === "keyword_bid" || c.kind === "keyword_state") add(entityFor("keywords", t), c.keywordId);
    else if (c.kind === "target_bid" || c.kind === "target_state") { add(entityFor("targets", t), c.targetId); if (t === "SB") sbTargetCampaigns.add(c.campaignId); }
    else if (c.kind === "campaign_budget" || c.kind === "campaign_state" || c.kind === "placement") add(entityFor("campaigns", t), c.campaignId);
  }
  const raw: Raw = new Map();
  await Promise.all([...want].map(async ([e, ids]) => { raw.set(e, await listEntities(ctx, e, [...ids], e === "sbTargets" ? [...sbTargetCampaigns] : undefined)); }));
  const of = (b: string) => [...raw].filter(([e]) => baseEntity(e) === b).flatMap(([, m]) => [...m.values()]);
  return { live: liveFromApi(of("keywords"), of("targets"), of("campaigns")), raw };
}

/** Send items, grouped per entity and method; each item's result, in order. */
async function send(ctx: SpContext, items: ApiItem[], raw: Raw = new Map()): Promise<Map<ApiItem, { ok: boolean; id: string | null; error: string | null }>> {
  const out = new Map<ApiItem, { ok: boolean; id: string | null; error: string | null }>();
  const groups = new Map<string, ApiItem[]>();
  for (const it of items) groups.set(`${it.entity}|${it.method}`, [...(groups.get(`${it.entity}|${it.method}`) ?? []), it]);
  for (const [k, group] of groups) {
    const [entity, method] = k.split("|") as [AdsEntity, "PUT" | "POST"];
    const res = await writeEntities(ctx, entity, method, group.map((g) => g.body), raw.get(entity));
    group.forEach((g, i) => { const r = res[i]; out.set(g, r.ok ? { ok: true, id: r.id, error: null } : { ok: false, id: null, error: r.error }); });
  }
  return out;
}

export const TOKEN_MSG = "Amazon rejected the token: reconnect Amazon Ads in Settings";

/**
 * Apply proposals (open or approved) now. Pressing Apply is the approval: the change log records
 * the source as "approved". Returns each proposal's result, item by item.
 */
export async function applyProposals(ids: string[], opts: Opts = {}): Promise<ApplyRun & { tokenRejected?: boolean }> {
  const settings = await applySettings();
  const d = db();
  const rows: Row[] = [];
  for (const c of chunks([...new Set(ids)])) if (c.length) rows.push(...(must(await d.from("ads_proposals").select(COLS).in("id", c), "proposals") as Row[]));
  const ordered = ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is Row => !!r);
  const all = (status: ItemStatus, message: string): ApplyRun => ({ runId: null, enabled: settings.enabled, emailed: false, results: ordered.map((p) => ({ proposalId: p.id, asin: p.asin, rule: p.rule, status, message, items: [] })) });
  if (!settings.enabled) return all("blocked", "Applying is switched off (Rules → Ad settings → Apply): nothing was sent");
  const results: ProposalResult[] = [];
  const usable = ordered.filter((p) => {
    if (p.status !== "open" && p.status !== "approved") {
      results.push({ proposalId: p.id, asin: p.asin, rule: p.rule, status: "blocked", message: `This proposal is ${p.status}, not open or approved`, items: [] });
      return false;
    }
    // Sponsored Brands and Display are proposals only in this build: Apply now sends them, a scheduled run never does.
    if (opts.source === "auto" && changesAdType(p.changes ?? []) !== "SP") {
      results.push({ proposalId: p.id, asin: p.asin, rule: p.rule, status: "blocked", message: `${changesAdType(p.changes)} changes are never auto-applied: use Apply now`, items: [] });
      return false;
    }
    return true;
  });
  // A bid dayparting has moved right now waits: its window's end puts the base back first (and a hand change is kept).
  const moved = await movedByDayparting();
  for (const p of [...usable]) {
    const hit = (p.changes ?? []).map((c) => entityKeyOf(c)).find((k) => k && moved.has(k));
    if (!hit) continue;
    const m = moved.get(hit)!;
    results.push({ proposalId: p.id, asin: p.asin, rule: p.rule, status: "blocked", message: `Dayparting has ${hit.replace(":", " ")} at £${m.applied.toFixed(2)} (base £${m.base.toFixed(2)}) until ${new Date(m.end).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" })}: apply after it's put back`, items: [] });
    usable.splice(usable.indexOf(p), 1);
  }
  if (!usable.length) return { runId: null, enabled: true, results, emailed: false };

  let ctx: SpContext;
  try {
    const s = await adsSession(opts.f);
    if (!s.profileId) return all("error", "Choose the UK profile in Settings → Amazon Ads first");
    ctx = { env: s.env, token: s.token, profileId: s.profileId, f: opts.f, sleep: opts.sleep };
  } catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    return { ...all("error", isTokenRejected(e) ? TOKEN_MSG : (e as Error).message), tokenRejected: isTokenRejected(e) };
  }

  // The products' campaigns (for the budget cap), and changes already applied in earlier runs.
  const asins = [...new Set(usable.map((p) => p.asin).filter((a): a is string => !!a))];
  const camps = asins.length ? must(await d.from("ads_campaigns").select("asin, campaign_id, archived").in("asin", asins), "campaigns") as { asin: string; campaign_id: string | null; archived: boolean | null }[] : [];
  const campaignsByAsin = new Map<string, string[]>();
  for (const c of camps) if (c.campaign_id && !c.archived) campaignsByAsin.set(c.asin, [...(campaignsByAsin.get(c.asin) ?? []), c.campaign_id]);
  const needCap = usable.filter((p) => p.changes.some((c) => c.kind === "campaign_budget" || c.kind === "campaign_state")).map((p) => p.asin).filter((a): a is string => !!a);
  const prior = must(await d.from("ads_change_log").select("proposal_id, run_id, change, api_status, undone_by").in("proposal_id", usable.map((p) => p.id)), "change log") as { proposal_id: string; run_id: string | null; change: BulkChange | null; api_status: string; undone_by: string | null }[];
  const done = alreadyApplied(prior);
  let live: LiveState, raw: Raw;
  const imported = await entityState();
  try {
    const r = await readLive(ctx, usable.flatMap((p) => p.changes), needCap.flatMap((a) => campaignsByAsin.get(a) ?? []));
    live = baseBids(r.live, moved); raw = r.raw;
  } catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    const msg = isTokenRejected(e) ? TOKEN_MSG : `Couldn't read the live values from Amazon: ${(e as Error).message}`;
    return { runId: null, enabled: true, emailed: false, tokenRejected: isTokenRejected(e), results: [...results, ...usable.map((p) => ({ proposalId: p.id, asin: p.asin, rule: p.rule, status: "error" as const, message: msg, items: [] }))] };
  }

  const plans = planApply(usable.map((p): ApplyProposal => ({ id: p.id, asin: p.asin, rule: p.rule, changes: p.changes ?? [] })), imported, live, limitsFrom(settings), campaignsByAsin, done, opts.guards);
  const go = plans.filter((p) => p.status === "go");
  const runId = opts.runId ?? crypto.randomUUID();
  const fieldResult = new Map<FieldChange, { status: ItemStatus; id: string | null; error: string | null }>();
  let tokenGone = false;

  const runPhase = async (phase: 1 | 2, fields: FieldChange[]) => {
    const items = buildItems(fields, live, phase);
    if (!items.length) return;
    if (tokenGone) { for (const it of items) for (const f of it.fields) fieldResult.set(f, { status: "error", id: null, error: TOKEN_MSG }); return; }
    try {
      const res = await send(ctx, items, raw);
      for (const it of items) {
        const r = res.get(it)!;
        for (const f of it.fields) fieldResult.set(f, r.ok ? { status: "applied", id: f.entityId ?? r.id, error: null } : { status: "error", id: f.entityId, error: r.error });
      }
    } catch (e) {
      tokenGone = isTokenRejected(e);
      if (tokenGone) await markNeedsReconnect((e as Error).message);
      for (const it of items) for (const f of it.fields) if (!fieldResult.has(f)) fieldResult.set(f, { status: "error", id: f.entityId, error: tokenGone ? TOKEN_MSG : (e as Error).message });
    }
  };
  await runPhase(1, go.flatMap((p) => p.fields));
  const failed = new Set(go.filter((p) => p.fields.some((f) => fieldResult.get(f)?.status === "error")).map((p) => p.proposalId));
  const negs = go.filter((p) => !failed.has(p.proposalId)).flatMap((p) => p.fields);
  for (const p of go.filter((x) => failed.has(x.proposalId))) for (const f of p.fields) if (!fieldResult.has(f)) fieldResult.set(f, { status: "not sent", id: null, error: "Not sent: a change before it in this proposal failed" });
  const phase1Errors = [...fieldResult.values()].filter((r) => r.status === "error").length;
  if (opts.stopAfterErrors != null && phase1Errors >= opts.stopAfterErrors) {
    for (const f of negs) if (!fieldResult.has(f)) fieldResult.set(f, { status: "not sent", id: null, error: `Not sent: the run stopped after ${phase1Errors} API errors` });
  } else await runPhase(2, negs);

  // The log: every item sent, applied or not.
  const now = new Date().toISOString();
  const logRows = go.flatMap((p) => p.fields).filter((f) => { const r = fieldResult.get(f); return r && r.status !== "not sent"; }).map((f) => {
    const r = fieldResult.get(f)!;
    return {
      applied_at: now, run_id: runId, proposal_id: f.proposalId, product_asin: f.asin, rule: f.rule, entity_type: f.entity, entity_id: r.id, field: f.field,
      old_value: f.oldValue, new_value: f.newValue, api_status: r.status === "applied" ? "applied" : "error", api_error: r.error?.slice(0, 1000) ?? null,
      source: opts.source ?? "approved", change: originOf(f, usable),
    };
  });
  for (const c of chunks(logRows, 200)) if (c.length) must(await d.from("ads_change_log").insert(c), "change log");

  // Proposals: applied when every change has gone through; the account here follows Amazon.
  for (const p of go) {
    const ok = p.fields.every((f) => fieldResult.get(f)?.status === "applied");
    const row = usable.find((x) => x.id === p.proposalId)!;
    if (ok) {
      must(await d.from("ads_proposals").update({ status: "applied", hold_until: new Date(Date.now() + 30 * DAY).toISOString(), before: restoresFor(row.changes, imported).restores, decided_at: now, updated_at: now }).eq("id", p.proposalId), "mark applied");
    } else if (row.status === "open" && opts.source !== "auto") {
      must(await d.from("ads_proposals").update({ status: "approved", decided_at: now, updated_at: now }).eq("id", p.proposalId), "mark approved");
    }
  }
  await followLocally(go.flatMap((p) => p.fields).filter((f) => fieldResult.get(f)?.status === "applied").map((f) => ({ f, id: fieldResult.get(f)!.id })));

  for (const p of plans) {
    if (p.status !== "go") { results.push({ proposalId: p.proposalId, asin: p.asin, rule: p.rule, status: p.status as PlanStatus as ItemStatus, message: p.message, items: [] }); continue; }
    const items = p.fields.map((f) => { const r = fieldResult.get(f)!; return { what: describe(f), status: r.status, error: r.error, note: f.note }; });
    const status: ItemStatus = items.every((i) => i.status === "applied") ? "applied" : "error";
    results.push({ proposalId: p.proposalId, asin: p.asin, rule: p.rule, status, message: status === "applied" ? null : items.find((i) => i.error)?.error ?? null, items });
  }
  const emailed = opts.email === false ? false : await emailRun(runId, results);
  return { runId, enabled: true, results, emailed, tokenRejected: tokenGone };
}

/**
 * The changes of each proposal an earlier run applied in full (every field of it went through in
 * that run and none was undone): not sent again when the rest of the proposal is retried.
 */
export function alreadyApplied(rows: { proposal_id: string; run_id: string | null; change: BulkChange | null; api_status: string; undone_by: string | null }[]): Map<string, Set<string>> {
  const runs = new Map<string, { ok: boolean }>();
  for (const r of rows) {
    if (!r.change || !r.run_id) continue;
    const k = `${r.proposal_id}\u0000${r.run_id}\u0000${canon(r.change)}`;
    const v = runs.get(k) ?? { ok: true };
    if (r.api_status !== "applied" || r.undone_by) v.ok = false;
    runs.set(k, v);
  }
  const out = new Map<string, Set<string>>();
  for (const [k, v] of runs) {
    if (!v.ok) continue;
    const [pid, , change] = k.split("\u0000");
    out.set(pid, (out.get(pid) ?? new Set()).add(change));
  }
  return out;
}
/** The proposal's own change a field came from (as proposed, before the limits), so a later run knows it's done. */
function originOf(f: FieldChange, rows: Row[]): BulkChange {
  const p = rows.find((r) => r.id === f.proposalId);
  const strip = (c: BulkChange) => { const { bid: _b, ...rest } = c as BulkChange & { bid?: number }; void _b; return JSON.stringify(rest); };
  return p?.changes.find((c) => c.kind === f.change.kind && strip(c) === strip(f.change)) ?? f.change;
}

/**
 * The app's own copy of the account follows what Amazon accepted, so the next proposals and stale
 * checks start from it: bids, states, budgets and placements updated; keywords, negatives and ASIN
 * negatives Amazon created inserted under the ID it returned (ASIN negatives sit with the negative
 * keywords, the ASIN as their text). Best effort: a failure here is logged, never undoes the apply.
 */
export async function followLocally(applied: { f: FieldChange; id: string | null }[]) {
  const d = db();
  const camps = new Map<string, string | null>();
  const campaignUuid = async (amazonId: string) => {
    if (!camps.has(amazonId)) camps.set(amazonId, ((await d.from("ads_campaigns").select("id").eq("campaign_id", amazonId)).data as { id: string }[] | null)?.[0]?.id ?? null);
    return camps.get(amazonId)!;
  };
  for (const { f, id } of applied) {
    try {
      if (f.field === "create") {
        const c = f.change;
        if (!id || (c.kind !== "create_keyword" && c.kind !== "create_negative")) continue;
        const campaign = await campaignUuid(c.campaignId);
        if (!campaign) continue;
        if (c.kind === "create_keyword") {
          must(await d.from("ads_keywords").upsert({ keyword_id: id, campaign, ad_group_id: c.adGroupId, keyword_text: c.text, match_type: c.matchType, bid: c.bid, state: "enabled", source: "api" }, { onConflict: "keyword_id" }), "add keyword");
        } else {
          const asin = baseEntity(f.entity) === "negativeTargets" || baseEntity(f.entity) === "campaignNegativeTargets";
          must(await d.from("ads_negative_keywords").upsert({ keyword_id: id, campaign, ad_group_id: c.adGroupId, keyword_text: asin ? c.text.trim().toUpperCase() : c.text, match_type: c.matchType, state: "enabled", level: c.adGroupId ? "ad group" : "campaign" }, { onConflict: "keyword_id" }), "add negative");
        }
        continue;
      }
      const eid = f.entityId ?? id;
      if (!eid) continue;
      const base = baseEntity(f.entity);
      if (base === "keywords" || base === "targets") {
        const table = base === "keywords" ? "ads_keywords" : "ads_product_targets", key = base === "keywords" ? "keyword_id" : "target_id";
        must(await d.from(table).update(f.field === "bid" ? { bid: Number(f.newValue) } : { state: f.newValue }).eq(key, eid), "update entity");
      } else if (base === "campaigns") {
        if (f.field === "budget") must(await d.from("ads_campaigns").update({ budget: Number(f.newValue) }).eq("campaign_id", eid), "update budget");
        else if (f.field === "state") must(await d.from("ads_campaigns").update({ state: f.newValue }).eq("campaign_id", eid), "update campaign state");
        else if (f.field.startsWith("placement:")) {
          const campaign = await campaignUuid(eid);
          if (!campaign) continue;
          const pls = ((await d.from("ads_placements").select("placement").eq("campaign", campaign)).data ?? []) as { placement: string }[];
          const row = pls.find((x) => apiPlacement(x.placement) === f.field.slice(10));
          if (row) must(await d.from("ads_placements").update({ percentage: Number(f.newValue) }).eq("campaign", campaign).eq("placement", row.placement), "update placement");
          else must(await d.from("ads_placements").insert({ campaign, placement: PLACEMENT_NAME[f.field.slice(10)] ?? f.field.slice(10), percentage: Number(f.newValue) }), "add placement");
        }
      }
    } catch (e) { console.error(`Updating the app's copy of the account after apply: ${(e as Error).message}`); }
  }
}

const PLACEMENT_NAME: Record<string, string> = { PLACEMENT_TOP: "Top", PLACEMENT_PRODUCT_PAGE: "Product Page", PLACEMENT_REST_OF_SEARCH: "Rest Of Search" };

/** An undo deleted something created: the keyword is archived here too; a negative is gone (rules don't read a negative's state). */
export async function forgetLocally(e: AdsEntity, id: string) {
  const d = db();
  const entity = baseEntity(e);
  try {
    if (entity === "keywords") must(await d.from("ads_keywords").update({ state: "archived" }).eq("keyword_id", id), "archive keyword");
    else if (entity === "targets") must(await d.from("ads_product_targets").update({ state: "archived" }).eq("target_id", id), "archive target");
    else if (entity !== "campaigns") must(await d.from("ads_negative_keywords").delete().eq("keyword_id", id), "remove negative");
  } catch (e) { console.error(`Updating the app's copy of the account after undo: ${(e as Error).message}`); }
}

async function emailRun(runId: string, results: ProposalResult[]): Promise<boolean> {
  const count = (s: ItemStatus) => results.filter((r) => r.status === s).length;
  const parts = (["applied", "stale", "changed_elsewhere", "cooling", "blocked", "waiting", "error"] as ItemStatus[]).filter((s) => count(s)).map((s) => `${count(s)} ${s}`);
  const lines = results.map((r) => `${r.asin ?? "—"} · ${r.rule.replace(/_/g, " ")}: ${r.status}${r.message ? ` (${r.message})` : ""}${r.items.length ? `\n${r.items.map((i) => `   - ${i.what}: ${i.status}${i.error ? ` (${i.error})` : ""}${i.note ? ` [${i.note}]` : ""}`).join("\n")}` : ""}`);
  const url = `${appUrl()}/ads/proposals?tab=log`;
  try {
    const r = await notify("apply_results", {
      subject: `Ads applied: ${parts.join(", ") || "nothing"}`,
      text: `Run ${runId}\n\n${lines.join("\n")}\n\nChange log (undo): ${url}`,
      html: `<p>Run ${escapeHtml(runId)}</p><ul>${results.map((r) => `<li><b>${escapeHtml(r.asin ?? "—")}</b> · ${escapeHtml(r.rule.replace(/_/g, " "))}: ${escapeHtml(r.status)}${r.message ? ` (${escapeHtml(r.message)})` : ""}${r.items.length ? `<ul>${r.items.map((i) => `<li>${escapeHtml(i.what)}: ${escapeHtml(i.status)}${i.error ? ` (${escapeHtml(i.error)})` : ""}${i.note ? ` [${escapeHtml(i.note)}]` : ""}</li>`).join("")}</ul>` : ""}</li>`).join("")}</ul><p><a href="${escapeHtml(url)}">Change log (undo)</a></p>`,
    });
    return r.state === "sent" || r.state === "queued";
  } catch { return false; }
}

/* ===================== the change log and undo ===================== */

export interface ChangeLogRow extends LogRow { applied_at: string; run_id: string | null; proposal_id: string | null; product_asin: string | null; rule: string; api_error: string | null; source: string }

/** The newest rows, or one run's (`runId`: an auto run's link). */
export async function changeLog(limit = 300, runId?: string, asin?: string): Promise<ChangeLogRow[]> {
  let q = db().from("ads_change_log").select("id, applied_at, run_id, proposal_id, product_asin, rule, entity_type, entity_id, field, old_value, new_value, api_status, api_error, source, undo_of, undone_by");
  if (runId) q = q.eq("run_id", runId);
  if (asin) q = q.eq("product_asin", asin);
  return must(await q.order("applied_at", { ascending: false }).limit(limit), "change log") as ChangeLogRow[];
}

/**
 * Undo one applied change: its old value back through the same call (or, for something created, a
 * delete), recorded as its own row. Only while the kill switch is on; the bid limits don't apply
 * (it puts back what was there). Refused as stale when Amazon's value is no longer the one applied.
 */
export async function undoChange(id: string, opts: Opts = {}): Promise<{ status: "applied" | "stale" | "error" | "blocked"; message: string | null; row: ChangeLogRow | null }> {
  const d = db();
  const row = must(await d.from("ads_change_log").select("*").eq("id", id).maybeSingle(), "change") as ChangeLogRow | null;
  if (!row) throw new Error("No such change");
  if (row.rule === "dayparting_restore") return { status: "blocked", message: "A dayparting restore puts the base bid back and can't be undone: change the bid in Amazon Ads, or let dayparting's next window run", row: null };
  if (row.source === "launch") return { status: "blocked", message: "Part of a launch: archive the launch from Ads → Launch → Launches instead", row: null };
  if ((row.entity_type as string) === "listing") return { status: "blocked", message: "A listing change: undo it on the product's Listing & Buy Box tab (it's checked with Amazon before it's sent)", row: null };
  // A goal change is WS only: the old goal back, nothing sent to Amazon (so the kill switch doesn't apply).
  if (row.rule === "goal") {
    const r = await (await import("./adsGoals")).undoGoal(row, { source: opts.source === "mcp" ? "mcp" : "manual" });
    return { status: r.status, message: r.message, row: r.row as ChangeLogRow | null };
  }
  if (!(await applySettings()).enabled) return { status: "blocked", message: "Applying is switched off (Rules → Ad settings → Apply): turn it on to undo", row: null };
  // A direct edit is undone through the edit path (ad groups, strategies, dayparting's base); a negative it added is deleted as usual.
  if ((row.source === "manual" || row.source === "mcp") && row.rule === "manual" && row.field !== "create") return (await import("./adsEdit")).undoManual(row, { ...opts, source: opts.source === "mcp" ? "mcp" : "manual" });
  let ctx: SpContext;
  try {
    const s = await adsSession(opts.f);
    if (!s.profileId) return { status: "error", message: "Choose the UK profile in Settings → Amazon Ads first", row: null };
    ctx = { env: s.env, token: s.token, profileId: s.profileId, f: opts.f, sleep: opts.sleep };
  } catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    return { status: "error", message: isTokenRejected(e) ? TOKEN_MSG : (e as Error).message, row: null };
  }
  const empty: LiveState = { keywords: new Map(), targets: new Map(), campaigns: new Map() };
  const first = undoPlan(row, empty);
  if ("error" in first) return { status: "blocked", message: first.error, row: null };

  const log = async (status: "applied" | "error", error: string | null, newId: string | null) => {
    const ins = must(await d.from("ads_change_log").insert({
      applied_at: new Date().toISOString(), run_id: null, proposal_id: row.proposal_id, product_asin: row.product_asin, rule: row.rule,
      entity_type: row.entity_type, entity_id: newId ?? row.entity_id, field: row.field,
      old_value: row.new_value, new_value: row.field === "create" ? "deleted" : row.old_value,
      api_status: status, api_error: error?.slice(0, 1000) ?? null, source: opts.source === "mcp" ? "mcp" : row.source === "manual" ? "manual" : "approved", change: null, undo_of: row.id,
    }).select("*").single(), "log undo") as ChangeLogRow;
    if (status === "applied") must(await d.from("ads_change_log").update({ undone_by: ins.id }).eq("id", row.id), "mark undone");
    return ins;
  };

  try {
    if (first.kind === "delete") {
      const [r] = await archiveEntities(ctx, first.entity, [first.id]);
      const ins = await log(r.ok ? "applied" : "error", r.ok ? null : r.error, null);
      if (r.ok) await forgetLocally(first.entity, first.id);
      return { status: r.ok ? "applied" : "error", message: r.ok ? null : r.error, row: ins };
    }
    const entity = row.entity_type, base = baseEntity(entity);
    const listed = await listEntities(ctx, entity, [row.entity_id!], entity === "sbTargets" ? await targetCampaigns([row.entity_id!]) : undefined);
    const live = liveFromApi(base === "keywords" ? listed.values() : [], base === "targets" ? listed.values() : [], base === "campaigns" ? listed.values() : []);
    const now = liveValue(entity, row.entity_id!, row.field, live);
    if (!sameValue(now, row.new_value)) return { status: "stale", message: `Stale: Amazon has ${now ?? "nothing"} now, not the ${row.new_value} applied, so it wasn't changed`, row: null };
    const plan = undoPlan(row, live);
    if ("error" in plan || plan.kind !== "put") return { status: "blocked", message: "error" in plan ? plan.error : "Can't undo", row: null };
    const [r] = await writeEntities(ctx, plan.item.entity, "PUT", [plan.item.body], listed);
    const ins = await log(r.ok ? "applied" : "error", r.ok ? null : r.error, null);
    if (r.ok) await followLocally([{ f: { ...plan.item.fields[0], entityId: row.entity_id }, id: row.entity_id }]);
    return { status: r.ok ? "applied" : "error", message: r.ok ? null : r.error, row: ins };
  } catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    const msg = isTokenRejected(e) ? TOKEN_MSG : (e as Error).message;
    await log("error", msg, null).catch(() => null);
    return { status: "error", message: msg, row: null };
  }
}

/** The Amazon campaign IDs of these (SB) targets, as WS has them: SB targets can only be listed by campaign. */
export async function targetCampaigns(targetIds: string[]): Promise<string[]> {
  const rows = must(await db().from("ads_product_targets").select("campaign").in("target_id", targetIds), "targets") as { campaign: string }[];
  if (!rows.length) return [];
  const camps = must(await db().from("ads_campaigns").select("campaign_id").in("id", [...new Set(rows.map((r) => r.campaign))]), "campaigns") as { campaign_id: string | null }[];
  return camps.map((c) => c.campaign_id).filter((x): x is string => !!x);
}

/** For the Proposals page: whether Apply can run, without reading Amazon. */
export async function applyReady(): Promise<{ enabled: boolean }> {
  return { enabled: (await applySettings()).enabled };
}

