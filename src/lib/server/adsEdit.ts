import "server-only";
/**
 * Direct edits from WS: one-off changes to keywords, targets, campaigns, ad groups and negatives, sent through the
 * same Ads API path as Apply now. Every rule is checked in src/lib/ads/edit.ts against Amazon's live values read
 * here; nothing goes while the kill switch is off. Each edit sent is logged in ads_change_log with source
 * 'manual' ('mcp' when Claude sent it through the MCP server) (so it has an undo, and the 7-day cool-off keeps auto-apply off that entity), and WS's own records follow.
 *
 * Dayparting: a bid dayparting has moved now is edited as its base. The new base goes into the moved row, and
 * Amazon gets the window's bid from it (or the new base itself when the window's cut would go below the floor,
 * which ends the window for that bid), so the restore puts back the new base, never the old one.
 */
import { daypartBid } from "../ads/daypart";
import {
  describeEdit, editItems, liveFieldsOf, liveKey, NEGATIVE_ENTITIES, planEdits, STRATEGIES,
  type Confirm, type EditContext, type EditEntity, type EditInput, type EditLimits, type LiveMap, type PlannedEdit, type Strategy,
} from "../ads/edit";
import type { ApiPlacement, FieldChange } from "../ads/apply";
import type { BulkChange } from "../ads/bulk";
import type { SpContext } from "../adsapi/sp";
import { baseEntity, entityFor } from "../ads/apply";
import { archiveEntities, listEntities, writeEntities } from "./adsEntities";
import { applySettings, followLocally, forgetLocally, movedByDayparting, type ApplySettings, type ChangeLogRow } from "./adsApply";
import { adsRefusal, adsSession, type Refusal } from "./adsConnection";
import { chunks, db, must } from "./db";
import { holdDaypartLease, releaseDaypartLease } from "./daypart";

export const MAX_EDITS = 200;

export interface EditResult extends PlannedEdit {
  what: string;
  /** What happened when sent. */
  sent: "applied" | "error" | null;
  error: string | null;
  /** A moved bid: the window's bid Amazon got from the new base, and when the window ends. */
  daypart: { sent: number; until: string } | null;
}
export interface EditRun { enabled: boolean; sent: boolean; runId: string | null; results: EditResult[]; message: string | null; tokenRejected?: boolean }
interface Opts {
  f?: typeof fetch; sleep?: (ms: number) => Promise<void>; undoOf?: ChangeLogRow;
  /** Who asked: "manual" (the UI, the default) or "mcp" (Claude through the MCP server). Logged as the source. */
  source?: "manual" | "mcp";
}

const OFF = "Applying is switched off (Rules → Ad settings → Apply): nothing was sent";

/** Checks the edits against Amazon now, without sending (the preview). */
export function previewEdits(inputs: EditInput[], confirm: Confirm = {}, opts: Opts = {}): Promise<EditRun> {
  return run(inputs, confirm, false, opts);
}
/** Checks and sends the edits that pass; the rest come back with why. */
export function applyEdits(inputs: EditInput[], confirm: Confirm = {}, opts: Opts = {}): Promise<EditRun> {
  return run(inputs, confirm, true, opts);
}

const asResult = (p: PlannedEdit): EditResult => ({ ...p, what: describeEdit(p), sent: null, error: null, daypart: null });

async function run(inputs: EditInput[], confirm: Confirm, send: boolean, opts: Opts): Promise<EditRun> {
  if (!Array.isArray(inputs) || !inputs.length) throw new Error("No edits");
  if (inputs.length > MAX_EDITS) throw new Error(`At most ${MAX_EDITS} edits at once`);
  const settings = await applySettings();
  const ctx = await contextOf(inputs);
  const blank = (status: PlannedEdit["status"], message: string): EditRun => ({
    enabled: settings.enabled, sent: false, runId: null, message,
    results: inputs.map((e, index) => asResult({ index, entity: e.entity, id: e.id, field: e.field, label: ctx[index]?.label ?? e.id ?? "new", asin: ctx[index]?.asin ?? null, campaignId: ctx[index]?.campaignId ?? null, adGroupId: ctx[index]?.adGroupId ?? null, status, message, needs: [], oldValue: null, newValue: null, live: null })),
  });
  if (send && !settings.enabled) return blank("blocked", OFF);

  let sp: SpContext;
  try {
    const s = await adsSession(opts.f);
    if (!s.profileId) return blank("blocked", "Choose the UK profile in Settings → Amazon Ads first");
    sp = { env: s.env, token: s.token, profileId: s.profileId, f: opts.f, sleep: opts.sleep };
  } catch (e) {
    const refusal = await adsRefusal(e, opts.f);
    return { ...blank("blocked", refusal.message), tokenRejected: refusal.kind === "login" };
  }

  // Amazon now: every entity edited, and the campaigns of products whose budget total may change (the cap).
  const moved = await movedByDayparting();
  let live: LiveMap, budgets: Map<string, number>, raw: Map<string, Map<string, Record<string, unknown>>>;
  try {
    ({ live, budgets, raw } = await readLive(sp, inputs, ctx, moved));
  } catch (e) {
    const refusal = await adsRefusal(e, opts.f);
    return { ...blank("blocked", refusal.kind ? refusal.message : `Couldn't read the live values from Amazon: ${refusal.message}`), tokenRejected: refusal.kind === "login" };
  }
  const limits = limitsFrom(settings);
  const plans = planEdits(inputs, ctx, live, limits, budgets, confirm, { undo: !!opts.undoOf });
  const results = plans.map(asResult);
  if (!send) return { enabled: settings.enabled, sent: false, runId: null, results, message: settings.enabled ? null : OFF };

  // Moved bids: the edit is the new base; Amazon gets the window's bid from it. The lease keeps a restore out meanwhile.
  const movedIdx = plans.filter((p) => p.status === "go" && p.field === "bid" && moved.has(liveKey(p.entity, p.id!)));
  let lease = false;
  if (movedIdx.length) {
    lease = await holdDaypartLease();
    if (!lease) for (const p of movedIdx) { p.status = "blocked"; p.message = "Dayparting is putting bids back right now: try again in a minute"; results[p.index] = asResult(p); }
  }
  try {
    const bids = new Map<number, number>();
    const rebase = new Map<number, { entity: string; id: string; base: number; applied: number | null; until: string }>();
    if (lease) {
      const rows = ((await db().from("ads_daypart_active").select("entity_type, entity_id, pct, window_end")).data ?? []) as { entity_type: string; entity_id: string; pct: number; window_end: string }[];
      for (const p of movedIdx) {
        const a = rows.find((r) => r.entity_type === p.entity && r.entity_id === p.id);
        if (!a) continue;
        const l = limits(p.asin);
        const base = Number(p.newValue);
        const b = daypartBid(base, Number(a.pct), l.floor, l.ceiling);
        const sendBid = "bid" in b ? b.bid : base;
        bids.set(p.index, sendBid);
        rebase.set(p.index, { entity: p.entity, id: p.id!, base, applied: "bid" in b ? b.bid : null, until: a.window_end });
      }
    }

    const go = plans.filter((p) => p.status === "go");
    if (!go.length) return { enabled: true, sent: false, runId: null, results, message: null };
    const runId = crypto.randomUUID();
    const outcome = new Map<number, { ok: boolean; id: string | null; error: string | null }>();
    /** Amazon refused the login, the account or the call as a whole: nothing more is sent. */
    let refused: Refusal | null = null;
    const items = editItems(go, live, bids);
    const groups = new Map<string, typeof items>();
    for (const it of items) groups.set(`${it.entity}|${it.method}`, [...(groups.get(`${it.entity}|${it.method}`) ?? []), it]);
    for (const [k, group] of groups) {
      const [entity, method] = k.split("|") as [EditEntity, "PUT" | "POST" | "DELETE"];
      if (refused) { for (const g of group) for (const ix of g.edits) outcome.set(ix, { ok: false, id: null, error: refused.message }); continue; }
      try {
        const res = method === "DELETE" ? await archiveEntities(sp, entity, group.map((g) => String(g.body.id))) : await writeEntities(sp, entity, method, group.map((g) => g.body), raw.get(entity));
        group.forEach((g, i) => { const r = res[i]; for (const ix of g.edits) outcome.set(ix, r.ok ? { ok: true, id: r.id, error: null } : { ok: false, id: null, error: r.error }); });
      } catch (e) {
        const r = await adsRefusal(e, opts.f);
        if (r.kind) refused = r;
        for (const g of group) for (const ix of g.edits) outcome.set(ix, { ok: false, id: null, error: r.message });
      }
    }

    // Dayparting's row follows the new base (or goes, when the window no longer moves it).
    for (const [ix, r] of rebase) {
      if (!outcome.get(ix)?.ok) continue;
      const q = db().from("ads_daypart_active");
      if (r.applied == null) must(await q.delete().eq("entity_type", r.entity).eq("entity_id", r.id), "dayparting row");
      else must(await q.update({ base_bid: r.base, applied_bid: r.applied }).eq("entity_type", r.entity).eq("entity_id", r.id), "dayparting row");
    }

    const now = new Date().toISOString();
    const logs = go.map((p) => {
      const o = outcome.get(p.index)!;
      const rb = rebase.get(p.index);
      return {
        applied_at: now, run_id: runId, proposal_id: null, product_asin: p.asin, rule: "manual", entity_type: p.entity,
        entity_id: p.field === "create" ? o.id : p.id, field: p.field === "archive" ? "state" : p.field,
        old_value: p.oldValue, new_value: p.newValue, api_status: o.ok ? "applied" : "error", api_error: o.error?.slice(0, 1000) ?? null,
        source: opts.source ?? "manual", undo_of: opts.undoOf?.id ?? null,
        change: { label: p.label, campaignId: p.campaignId, adGroupId: p.adGroupId, ...(rb ? { daypart: { base: rb.base, sent: bids.get(p.index), until: rb.until } } : {}) },
      };
    });
    const inserted: { id: string; entity_id: string | null }[] = [];
    for (const c of chunks(logs, 200)) if (c.length) inserted.push(...(must(await db().from("ads_change_log").insert(c).select("id, entity_id"), "change log") as { id: string; entity_id: string | null }[]));
    if (opts.undoOf && outcome.get(0)?.ok && inserted[0]) must(await db().from("ads_change_log").update({ undone_by: inserted[0].id }).eq("id", opts.undoOf.id), "mark undone");

    await followEdits(go.filter((p) => outcome.get(p.index)?.ok).map((p) => ({ p, id: outcome.get(p.index)!.id })));

    for (const p of go) {
      const o = outcome.get(p.index)!;
      const rb = rebase.get(p.index);
      results[p.index] = { ...asResult(p), sent: o.ok ? "applied" : "error", error: o.error, daypart: rb && rb.applied != null ? { sent: rb.applied, until: rb.until } : null };
    }
    return { enabled: true, sent: true, runId, results, message: null, tokenRejected: (refused as Refusal | null)?.kind === "login" };
  } finally {
    if (lease) await releaseDaypartLease();
  }
}

function limitsFrom(s: ApplySettings): (asin: string | null) => EditLimits {
  return (asin) => {
    const p = asin ? s.products.find((x) => x.asin === asin) : undefined;
    return { floor: p?.floor ?? s.floor, ceiling: p?.ceiling ?? s.ceiling, budgetCap: p?.budgetCap ?? null };
  };
}

/* ===================== where each edit sits (WS's own records) ===================== */

type Camp = { id: string; campaign_id: string | null; asin: string | null; name: string };

async function contextOf(inputs: EditInput[]): Promise<(EditContext | null)[]> {
  const d = db();
  const ids = (entities: EditEntity[]) => [...new Set(inputs.filter((e) => entities.includes(e.entity) && e.id && e.field !== "create").map((e) => e.id!))];
  const sel = async <T,>(table: string, cols: string, key: string, list: string[]) => {
    const out: T[] = [];
    for (const c of chunks(list)) if (c.length) out.push(...(((await d.from(table).select(cols).in(key, c)).data ?? []) as T[]));
    return out;
  };
  const [kws, tgs, ags, negs] = await Promise.all([
    sel<{ keyword_id: string; campaign: string; ad_group_id: string | null; keyword_text: string; match_type: string }>("ads_keywords", "keyword_id, campaign, ad_group_id, keyword_text, match_type", "keyword_id", ids(["keywords", "sbKeywords"])),
    sel<{ target_id: string; campaign: string; ad_group_id: string | null; expression: string | null }>("ads_product_targets", "target_id, campaign, ad_group_id, expression", "target_id", ids(["targets", "sbTargets", "sdTargets"])),
    sel<{ ad_group_id: string; campaign: string; name: string | null }>("ads_ad_groups", "ad_group_id, campaign, name", "ad_group_id", ids(["adGroups"])),
    sel<{ keyword_id: string; campaign: string; ad_group_id: string | null; keyword_text: string; match_type: string }>("ads_negative_keywords", "keyword_id, campaign, ad_group_id, keyword_text, match_type", "keyword_id", ids(NEGATIVE_ENTITIES)),
  ]);
  const uuids = [...kws, ...tgs, ...ags, ...negs].map((x) => x.campaign);
  const amazonIds = [...ids(["campaigns", "sbCampaigns", "sdCampaigns"]), ...inputs.filter((e) => e.field === "create" && e.campaignId).map((e) => e.campaignId!)];
  const camps = [
    ...await sel<Camp>("ads_campaigns", "id, campaign_id, asin, name", "id", [...new Set([...uuids, ...amazonIds.filter((x) => /^[0-9a-f-]{36}$/i.test(x))])]),
    ...await sel<Camp>("ads_campaigns", "id, campaign_id, asin, name", "campaign_id", [...new Set(amazonIds)]),
  ];
  const byUuid = new Map(camps.map((c) => [c.id, c])), byAmazon = new Map(camps.filter((c) => c.campaign_id).map((c) => [c.campaign_id!, c]));
  const at = (uuid: string, adGroupId: string | null, label: string): EditContext => { const c = byUuid.get(uuid); return { asin: c?.asin ?? null, campaignId: c?.campaign_id ?? null, adGroupId, label }; };
  return inputs.map((e) => {
    if (e.field === "create") {
      const c = e.campaignId ? byAmazon.get(e.campaignId) ?? byUuid.get(e.campaignId) : undefined;
      return c ? { asin: c.asin, campaignId: c.campaign_id ?? e.campaignId!, adGroupId: e.adGroupId ?? null, label: c.name } : null;
    }
    switch (baseEntity(e.entity)) {
      case "keywords": { const k = kws.find((x) => x.keyword_id === e.id); return k ? at(k.campaign, k.ad_group_id, `${k.keyword_text} (${k.match_type.toLowerCase()})`) : null; }
      case "targets": { const t = tgs.find((x) => x.target_id === e.id); return t ? at(t.campaign, t.ad_group_id, t.expression || `target ${t.target_id}`) : null; }
      case "adGroups": { const g = ags.find((x) => x.ad_group_id === e.id); return g ? at(g.campaign, g.ad_group_id, g.name ?? `ad group ${g.ad_group_id}`) : null; }
      case "campaigns": { const c = byAmazon.get(e.id!); return c ? { asin: c.asin, campaignId: c.campaign_id, adGroupId: null, label: c.name } : null; }
      default: { const n = negs.find((x) => x.keyword_id === e.id); return n ? at(n.campaign, n.ad_group_id, `${n.keyword_text} (${n.match_type.toLowerCase()})`) : null; }
    }
  });
}

/* ===================== Amazon now ===================== */

async function readLive(sp: SpContext, inputs: EditInput[], ctx: (EditContext | null)[], moved: Map<string, { base: number; applied: number }>): Promise<{ live: LiveMap; budgets: Map<string, number>; raw: Map<string, Map<string, Record<string, unknown>>> }> {
  const want = new Map<EditEntity, Set<string>>();
  const add = (e: EditEntity, id: string) => want.set(e, (want.get(e) ?? new Set()).add(id));
  for (const e of inputs) if (e.id && e.field !== "create") add(e.entity, e.id);
  // SB targets are listed by campaign.
  const sbTargetCampaigns = [...new Set(inputs.flatMap((e, i) => (e.entity === "sbTargets" && ctx[i]?.campaignId ? [ctx[i]!.campaignId!] : [])))];
  // The cap: every campaign (of every ad type) of each product whose budget total may move.
  const capAsins = [...new Set(inputs.flatMap((e, i) => (baseEntity(e.entity) === "campaigns" && (e.field === "budget" || e.field === "state") && ctx[i]?.asin ? [ctx[i]!.asin!] : [])))];
  const campaignsOf = new Map<string, string[]>();
  if (capAsins.length) {
    const rows = must(await db().from("ads_campaigns").select("asin, campaign_id, archived, ad_type").in("asin", capAsins), "campaigns") as { asin: string; campaign_id: string | null; archived: boolean | null; ad_type: string | null }[];
    for (const r of rows) {
      if (!r.campaign_id || r.archived) continue;
      const e = entityFor("campaigns", r.ad_type === "SB" || r.ad_type === "SD" ? r.ad_type : undefined) as EditEntity;
      campaignsOf.set(r.asin, [...(campaignsOf.get(r.asin) ?? []), liveKey(e, r.campaign_id)]);
      add(e, r.campaign_id);
    }
  }
  const live: LiveMap = new Map();
  const raw = new Map<string, Map<string, Record<string, unknown>>>();
  for (const [entity, set] of want) {
    const m = await listEntities(sp, entity, [...set], entity === "sbTargets" ? sbTargetCampaigns : undefined);
    raw.set(entity, m);
    for (const [id, x] of m) live.set(liveKey(entity, id), liveFieldsOf(entity, x));
  }
  // Dayparting's temporary bid reads as its base: the form shows the base, and the edit sets a new one.
  for (const [k, m] of moved) {
    const f = live.get(k);
    if (f?.bid != null && Math.abs(Number(f.bid) - m.applied) < 0.005) live.set(k, { ...f, bid: String(m.base) });
  }
  const budgets = new Map<string, number>();
  for (const [asin, keys] of campaignsOf) budgets.set(asin, Math.round(keys.reduce((a, k) => { const f = live.get(k); return a + (f?.state === "enabled" ? Number(f.budget ?? 0) : 0); }, 0) * 100) / 100);
  return { live, budgets, raw };
}

/* ===================== WS's own records ===================== */

async function followEdits(done: { p: PlannedEdit; id: string | null }[]) {
  const d = db();
  const fc = (p: PlannedEdit, change: BulkChange): FieldChange => ({ proposalId: "", asin: p.asin, rule: "manual", entity: p.entity, entityId: p.id, field: p.field, oldValue: p.oldValue, newValue: p.newValue!, change, note: null });
  const generic: { f: FieldChange; id: string | null }[] = [];
  for (const { p, id } of done) {
    try {
      if (p.field === "create") {
        generic.push({ f: fc(p, { kind: "create_negative", campaignId: p.campaignId!, adGroupId: p.entity === "negativeKeywords" || p.entity === "negativeTargets" || p.entity === "sbNegativeKeywords" || p.entity === "sdNegativeTargets" ? p.adGroupId : null, text: p.create!.text, matchType: p.create!.matchType === "NEGATIVE_PHRASE" ? "Negative phrase" : "Negative exact" }), id });
      } else if (p.field === "archive") await forgetLocally(p.entity, p.id!);
      else if (p.entity === "adGroups") must(await d.from("ads_ad_groups").update(p.field === "defaultBid" ? { default_bid: Number(p.newValue) } : { state: p.newValue }).eq("ad_group_id", p.id!), "ad group");
      else if (p.field === "strategy") must(await d.from("ads_campaigns").update({ bidding_strategy: STRATEGIES[p.newValue as Strategy] ?? p.newValue }).eq("campaign_id", p.id!), "strategy");
      else generic.push({ f: fc(p, { kind: "campaign_state", campaignId: p.campaignId ?? "", state: "enabled" }), id: p.id });
    } catch (e) { console.error(`Updating the app's copy of the account after an edit: ${(e as Error).message}`); }
  }
  if (generic.length) await followLocally(generic);
}

/* ===================== undo and recent edits ===================== */

/** Undo a manual edit (not a create: that's the usual delete): the old value back, with only the stale check. */
export async function undoManual(row: ChangeLogRow, opts: Opts = {}): Promise<{ status: "applied" | "stale" | "error" | "blocked"; message: string | null; row: ChangeLogRow | null }> {
  if (row.api_status !== "applied") return { status: "blocked", message: "Only an applied change can be undone", row: null };
  if (row.undone_by) return { status: "blocked", message: "Already undone", row: null };
  if (row.undo_of) return { status: "blocked", message: "This row is an undo: undo the original change again instead", row: null };
  if (row.field === "state" && row.new_value === "archived") return { status: "blocked", message: "Archived at Amazon: it can't be brought back", row: null };
  if (!row.entity_id || row.old_value == null) return { status: "blocked", message: "No old value was recorded", row: null };
  const r = await applyEdits([{ entity: row.entity_type as EditEntity, id: row.entity_id, field: row.field as EditInput["field"], expected: row.new_value, value: row.old_value }], {}, { ...opts, undoOf: row });
  const x = r.results[0];
  if (x.sent === "applied") {
    const ins = (await db().from("ads_change_log").select("*").eq("undo_of", row.id).eq("api_status", "applied").maybeSingle()).data as ChangeLogRow | null;
    return { status: "applied", message: null, row: ins };
  }
  if (x.sent === "error") return { status: "error", message: x.error, row: null };
  return { status: x.status === "stale" ? "stale" : "blocked", message: x.message ?? r.message, row: null };
}

export interface RecentEdit { id: string; applied_at: string; entity_type: string; entity_id: string | null; field: string; old_value: string | null; new_value: string | null; api_status: string; api_error: string | null; undo_of: string | null; undone_by: string | null; change: Record<string, unknown> | null; what: string }

/** A product's latest direct edits (the product page's Recent edits). */
export async function recentEdits(asin: string, limit = 30): Promise<RecentEdit[]> {
  const rows = must(await db().from("ads_change_log").select("id, applied_at, entity_type, entity_id, field, old_value, new_value, api_status, api_error, undo_of, undone_by, change").in("source", ["manual", "mcp"]).eq("rule", "manual").eq("product_asin", asin).order("applied_at", { ascending: false }).limit(limit), "recent edits") as Omit<RecentEdit, "what">[];
  return rows.map((r) => {
    const label = String((r.change as { label?: string } | null)?.label ?? r.entity_id ?? "");
    const field = (r.field === "state" && r.new_value === "archived" && NEGATIVE_ENTITIES.includes(r.entity_type as EditEntity) ? "archive" : r.field) as EditInput["field"];
    return { ...r, what: `${r.undo_of ? "undo: " : ""}${describeEdit({ entity: r.entity_type as EditEntity, label, field, oldValue: r.old_value, newValue: field === "create" ? null : r.new_value })}` };
  });
}

/** For the campaign detail view: a campaign's ad groups, keywords, targets, negatives and placements, from WS's records. */
export async function campaignDetail(idOrUuid: string) {
  const d = db();
  const uuid = /^[0-9a-f-]{36}$/i.test(idOrUuid);
  const c = (await d.from("ads_campaigns").select("id, campaign_id, name, asin, state, budget, bidding_strategy, targeting, ad_type").eq(uuid ? "id" : "campaign_id", idOrUuid).maybeSingle()).data as { id: string; campaign_id: string | null; name: string; asin: string | null; state: string | null; budget: number | null; bidding_strategy: string | null; targeting: string | null; ad_type: string | null } | null;
  if (!c) throw new Error("No such campaign");
  const [ags, kws, tgs, negs, pls] = await Promise.all([
    d.from("ads_ad_groups").select("ad_group_id, name, default_bid, state").eq("campaign", c.id),
    d.from("ads_keywords").select("keyword_id, ad_group_id, keyword_text, match_type, bid, state").eq("campaign", c.id),
    d.from("ads_product_targets").select("target_id, ad_group_id, expression, bid, state").eq("campaign", c.id),
    d.from("ads_negative_keywords").select("keyword_id, ad_group_id, keyword_text, match_type, state, level").eq("campaign", c.id),
    d.from("ads_placements").select("placement, percentage").eq("campaign", c.id),
  ]);
  const strategy = (Object.keys(STRATEGIES) as Strategy[]).find((k) => STRATEGIES[k].toLowerCase().replace(/s$/, "") === (c.bidding_strategy ?? "").replace(/[‐-―]/g, "-").toLowerCase().replace(/s$/, "")) ?? null;
  const placement = (name: ApiPlacement) => {
    const p = ((pls.data ?? []) as { placement: string; percentage: number | null }[]).find((x) => x.placement.toLowerCase().replace(/^placement\s+/, "").startsWith(name === "PLACEMENT_TOP" ? "top" : name === "PLACEMENT_PRODUCT_PAGE" ? "product" : "rest"));
    return p?.percentage ?? 0;
  };
  return {
    campaign: { ...c, strategy, placements: { PLACEMENT_TOP: placement("PLACEMENT_TOP"), PLACEMENT_PRODUCT_PAGE: placement("PLACEMENT_PRODUCT_PAGE"), PLACEMENT_REST_OF_SEARCH: placement("PLACEMENT_REST_OF_SEARCH") } },
    adGroups: (ags.data ?? []) as { ad_group_id: string; name: string | null; default_bid: number | null; state: string | null }[],
    keywords: (kws.data ?? []) as { keyword_id: string; ad_group_id: string | null; keyword_text: string; match_type: string; bid: number | null; state: string | null }[],
    targets: (tgs.data ?? []) as { target_id: string; ad_group_id: string | null; expression: string | null; bid: number | null; state: string | null }[],
    negatives: ((negs.data ?? []) as { keyword_id: string; ad_group_id: string | null; keyword_text: string; match_type: string; state: string | null; level: string }[]).filter((n) => !/archived/i.test(n.state ?? "")),
  };
}

/** Keywords of a product with this text (the Keywords page's edit). */
export async function keywordsByText(asin: string, text: string) {
  const d = db();
  const camps = ((await d.from("ads_campaigns").select("id, name, campaign_id").eq("asin", asin)).data ?? []) as { id: string; name: string; campaign_id: string | null }[];
  if (!camps.length) return [];
  const rows = ((await d.from("ads_keywords").select("keyword_id, campaign, ad_group_id, keyword_text, match_type, bid, state").in("campaign", camps.map((c) => c.id))).data ?? []) as { keyword_id: string; campaign: string; ad_group_id: string | null; keyword_text: string; match_type: string; bid: number | null; state: string | null }[];
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  return rows.filter((r) => norm(r.keyword_text) === norm(text) && !/archived/i.test(r.state ?? "")).map((r) => ({ ...r, campaignName: camps.find((c) => c.id === r.campaign)?.name ?? "", campaignId: camps.find((c) => c.id === r.campaign)?.campaign_id ?? null }));
}
