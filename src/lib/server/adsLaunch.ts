import "server-only";
/**
 * Launch in Amazon: the launch sheet's structure created through the Sponsored Products v3 API instead of a bulk
 * upload. Preview first (nothing sent): every item, every bid against the product's floor and ceiling, the daily
 * budget total against its cap (or the no-cap tick), and duplicates already running. Then the items go in
 * dependency order (campaigns → ad groups → product ads → targeting → negatives), a step at a time; a failure stops
 * the launch after its step, with what was created and what failed, and the launch can be retried (an item with an
 * Amazon ID is never sent again; one sent without an answer is looked up first) or archived.
 *
 * Created paused (the default), "Enable launch" switches it on later, and the launch's 60-day plan starts then.
 * Every item created, enabled or archived is logged in ads_change_log with source 'launch' and the launch's ID as
 * run_id. WS's own campaign, ad group, keyword and target tables get the new Amazon IDs as each step lands, so rules,
 * proposals, dayparting and direct edits work on them straight away. Nothing goes while the kill switch is off.
 */
import { buildLaunch, type LaunchInput } from "../ads/launch";
import {
  AUTO_GROUP, bodyFor, checkLaunch, duplicateKeywords, KIND, launchItems, matchesItem, STEPS,
  type Duplicates, type LaunchCheck, type LaunchItem, type LaunchItemKind, type LaunchLimits,
} from "../ads/launchApi";
import { NEED_TEXT, STRATEGIES, type Strategy } from "../ads/edit";
import { isTokenRejected } from "../adsapi/client";
import { SP, spDelete, spList, spQuery, spWrite, type ItemResult, type SpContext, type SpEntity } from "../adsapi/sp";
import { saveAdsProduct } from "./ads";
import { applySettings, TOKEN_MSG, type ApplySettings } from "./adsApply";
import { adsSession, markNeedsReconnect } from "./adsConnection";
import { chunks, db, must } from "./db";

export interface LaunchOpts { f?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: Date }
export interface LaunchChoice { paused?: boolean; noCap?: boolean }

type ItemStatus = "pending" | "sending" | "unknown" | "created" | "error" | "archived";
export type LaunchStatus = "creating" | "failed" | "paused" | "enabled" | "archived";
interface ItemRow {
  launch_id: string; key: string; kind: LaunchItemKind; parent: string | null; seq: number; label: string;
  body: Record<string, unknown>; final_state: "enabled" | "paused"; amazon_id: string | null; status: ItemStatus; error: string | null;
}
interface LaunchRow { id: string; asin: string; input: LaunchInput; paused: boolean; status: LaunchStatus; error: string | null; created_at: string; updated_at: string; enabled_at: string | null; archived_at: string | null }
export interface LaunchView extends LaunchRow { items: ItemRow[]; created: number; failed: number; total: number; dailyBudget: number }

export interface LaunchResult { status: "blocked" | "created" | "failed" | "enabled" | "archived"; message: string | null; launch: LaunchView | null; tokenRejected?: boolean }

const OFF = "Applying is switched off (Rules → Ad settings → Apply): nothing was sent";
/** A launch stuck in 'creating' this long (a crash mid-run) can be retried. */
const STUCK_MS = 10 * 60_000;
const today = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const gbp = (n: number) => `£${n.toFixed(2)}`;
const lower = (s: unknown) => String(s ?? "").toLowerCase();

function limitsOf(s: ApplySettings, asin: string): LaunchLimits {
  const p = s.products.find((x) => x.asin === asin);
  return { floor: p?.floor ?? s.floor, ceiling: p?.ceiling ?? s.ceiling, budgetCap: p?.budgetCap ?? null };
}

function validate(input: LaunchInput) {
  if (!/^[A-Z0-9]{10}$/.test(input.asin)) throw new Error("An ASIN is 10 letters and digits");
  if (!input.sku?.trim()) throw new Error("The SKU is needed for the product ads");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate ?? "")) throw new Error("Give the start date");
}

async function session(opts: LaunchOpts): Promise<{ sp: SpContext } | { error: string; tokenRejected: boolean }> {
  try {
    const s = await adsSession(opts.f);
    if (!s.profileId) return { error: "Choose the UK profile in Settings → Amazon Ads first", tokenRejected: false };
    return { sp: { env: s.env, token: s.token, profileId: s.profileId, f: opts.f, sleep: opts.sleep } };
  } catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    return { error: isTokenRejected(e) ? TOKEN_MSG : (e as Error).message, tokenRejected: isTokenRejected(e) };
  }
}

/* ===================== preview ===================== */

export interface LaunchPreview {
  enabled: boolean; connected: boolean; paused: boolean;
  items: LaunchItem[]; check: LaunchCheck;
  campaigns: ReturnType<typeof buildLaunch>["campaigns"]; plan: ReturnType<typeof buildLaunch>["plan"];
  warnings: string[]; notes: string[]; limits: LaunchLimits;
}

/** The launch as it would be sent, and its checks against Amazon now. Sends nothing. */
export async function previewApiLaunch(input: LaunchInput, choice: LaunchChoice = {}, opts: LaunchOpts = {}, own: Set<string> = new Set()): Promise<LaunchPreview> {
  validate(input);
  const paused = choice.paused !== false;
  const l = buildLaunch(input);
  const items = launchItems(l, paused);
  const settings = await applySettings();
  const limits = limitsOf(settings, input.asin);
  const s = await session(opts);
  const notes: string[] = [];
  if ("error" in s) notes.push(`Amazon not reached (${s.error}): the budget total and duplicate names are from WS's records`);
  const now = await amazonNow("sp" in s ? s.sp : null, input.asin, items, own, notes);
  const check = checkLaunch(items, limits, now.budgetNow, now.dup, { startDate: input.startDate, today: today(opts.now), noCap: choice.noCap });
  return { enabled: settings.enabled, connected: "sp" in s, paused, items, check, campaigns: l.campaigns, plan: l.plan, warnings: l.warnings, notes, limits };
}

/** The product's enabled daily budget total now (live where Amazon answers) and campaigns or keywords this launch would repeat. */
async function amazonNow(sp: SpContext | null, asin: string, items: LaunchItem[], own: Set<string>, notes: string[]): Promise<{ budgetNow: number; dup: Duplicates }> {
  const d = db();
  const camps = must(await d.from("ads_campaigns").select("id, campaign_id, name, state, budget, archived, asin"), "campaigns") as { id: string; campaign_id: string | null; name: string; state: string | null; budget: number | null; archived: boolean | null; asin: string | null }[];
  const mine = camps.filter((c) => c.asin === asin && !c.archived && !(c.campaign_id && own.has(c.campaign_id)));
  let budgetNow = mine.filter((c) => /enabled/i.test(c.state ?? "")).reduce((a, c) => a + Number(c.budget ?? 0), 0);
  const names = items.filter((i) => i.kind === "campaign").map((i) => String(i.body.name));
  const key = (s: string) => s.trim().toLowerCase();
  const dupCamps = new Map<string, { name: string; campaignId: string | null }>();
  for (const c of camps) if (!c.archived && /enabled/i.test(c.state ?? "") && names.some((n) => key(n) === key(c.name)) && !(c.campaign_id && own.has(c.campaign_id))) dupCamps.set(key(c.name), { name: c.name, campaignId: c.campaign_id });
  if (sp) {
    try {
      const ids = mine.map((c) => c.campaign_id).filter((x): x is string => !!x);
      if (ids.length) {
        const live = await spList(sp, "campaigns", ids);
        budgetNow = [...live.values()].filter((x) => lower(x.state) === "enabled").reduce((a, x) => a + Number((x.budget as { budget?: number } | undefined)?.budget ?? 0), 0);
      }
      const found = names.length ? await spQuery(sp, "campaigns", { nameFilter: { queryTermMatchType: "EXACT_MATCH", include: names } }) : [];
      for (const x of found) if (lower(x.state) === "enabled" && !own.has(String(x.campaignId))) dupCamps.set(key(String(x.name)), { name: String(x.name), campaignId: String(x.campaignId) });
    } catch (e) {
      if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
      notes.push(`Couldn't read Amazon's campaigns (${(e as Error).message}): the budget total and duplicate names are from WS's records`);
    }
  }
  const campIds = camps.filter((c) => c.asin === asin && !c.archived).map((c) => c.id);
  const kws: { keyword_text: string; match_type: string; state: string | null; campaign: string }[] = [];
  for (const c of chunks(campIds)) if (c.length) kws.push(...(must(await d.from("ads_keywords").select("keyword_id, keyword_text, match_type, state, campaign").in("campaign", c), "keywords") as { keyword_id: string; keyword_text: string; match_type: string; state: string | null; campaign: string }[]).filter((k) => !own.has(k.keyword_id)));
  const nameOf = new Map(camps.map((c) => [c.id, c.name]));
  const dupKw = duplicateKeywords(items, kws).map((k) => ({ ...k, campaign: nameOf.get(k.campaign) ?? k.campaign }));
  return { budgetNow: Math.round(budgetNow * 100) / 100, dup: { campaigns: [...dupCamps.values()], keywords: dupKw } };
}

/* ===================== launch, retry ===================== */

/** Checks the launch again and, when it passes, creates it at Amazon. */
export async function launchInAmazon(input: LaunchInput, choice: LaunchChoice = {}, opts: LaunchOpts = {}): Promise<LaunchResult & { preview?: LaunchPreview }> {
  const pv = await previewApiLaunch(input, choice, opts);
  if (!pv.enabled) return { status: "blocked", message: OFF, launch: null, preview: pv };
  if (!pv.connected) return { status: "blocked", message: pv.notes[0] ?? "Amazon Ads isn't connected", launch: null, preview: pv };
  if (pv.check.problems.length) return { status: "blocked", message: pv.check.problems.join(". "), launch: null, preview: pv };
  if (pv.check.needs.includes("noCap")) return { status: "blocked", message: NEED_TEXT.noCap, launch: null, preview: pv };
  const d = db();
  const busy = must(await d.from("ads_launches").select("id, updated_at").eq("asin", input.asin).eq("status", "creating"), "launches") as { id: string; updated_at: string }[];
  if (busy.some((b) => Date.now() - Date.parse(b.updated_at) < STUCK_MS)) return { status: "blocked", message: `A launch of ${input.asin} is being created right now`, launch: null, preview: pv };
  const row = must(await d.from("ads_launches").insert({ asin: input.asin, ad_type: "SP", input, paused: pv.paused, status: "creating", error: null, updated_at: new Date().toISOString(), enabled_at: null, archived_at: null }).select("*").single(), "launch") as LaunchRow;
  const rows = pv.items.map((it) => ({ launch_id: row.id, key: it.key, kind: it.kind, parent: it.parent, seq: it.seq, label: it.label, body: it.body, final_state: it.finalState, status: "pending", amazon_id: null, error: null }));
  for (const c of chunks(rows)) must(await d.from("ads_launch_items").insert(c), "launch items");
  return { ...(await run(row, opts)), preview: pv };
}

/** A failed (or stuck) launch again: what was created stays; the rest is looked up, then sent. Never a duplicate. */
export async function retryLaunch(id: string, choice: LaunchChoice = {}, opts: LaunchOpts = {}): Promise<LaunchResult> {
  const d = db();
  const row = await launchRow(id);
  const stuck = row.status === "creating" && Date.now() - Date.parse(row.updated_at) >= STUCK_MS;
  if (row.status !== "failed" && !stuck) return { status: "blocked", message: row.status === "creating" ? "This launch is being created right now" : `This launch is ${row.status}: nothing to retry`, launch: await launchView(id) };
  const items = await itemRows(id);
  const own = new Set(items.filter((i) => i.amazon_id).map((i) => i.amazon_id!));
  const pv = await previewApiLaunch(row.input, { paused: row.paused, noCap: choice.noCap }, opts, own);
  if (!pv.enabled) return { status: "blocked", message: OFF, launch: await launchView(id) };
  if (!pv.connected) return { status: "blocked", message: pv.notes[0] ?? "Amazon Ads isn't connected", launch: await launchView(id) };
  const problems = pv.check.problems.filter((p) => !/start date/.test(p) || !items.some((i) => i.kind === "campaign" && i.status === "created"));
  if (problems.length) return { status: "blocked", message: problems.join(". "), launch: await launchView(id) };
  if (pv.check.needs.includes("noCap")) return { status: "blocked", message: NEED_TEXT.noCap, launch: await launchView(id) };
  // Only one run at a time: the status moves to creating only from what it was.
  const claimed = must(await d.from("ads_launches").update({ status: "creating", error: null, updated_at: new Date().toISOString() }).eq("id", id).eq("status", row.status).eq("updated_at", row.updated_at).select("id"), "claim launch") as { id: string }[];
  if (!claimed.length) return { status: "blocked", message: "This launch changed meanwhile: look again", launch: await launchView(id) };
  return run({ ...row, status: "creating" }, opts);
}

async function run(launch: LaunchRow, opts: LaunchOpts): Promise<LaunchResult> {
  const s = await session(opts);
  if ("error" in s) {
    await setLaunch(launch.id, { status: "failed", error: s.error });
    return { status: "failed", message: s.error, launch: await launchView(launch.id), tokenRejected: s.tokenRejected };
  }
  const sp = s.sp;
  const items = await itemRows(launch.id);
  const byKey = new Map(items.map((i) => [i.key, i]));
  const campaignUuid = new Map<string, string>();
  let failure: string | null = null, tokenGone = false;

  // Amazon's lists, once per filter in a run (an ad group's keywords, a campaign's ad groups).
  const memo = new Map<string, Record<string, unknown>[]>();
  const listOf = async (entity: SpEntity, filter: Record<string, unknown>) => {
    const k = `${entity}|${JSON.stringify(filter)}`;
    if (!memo.has(k)) memo.set(k, await spQuery(sp, entity, filter));
    return memo.get(k)!;
  };
  const parentIds = (it: ItemRow) => {
    const ag = it.kind === "campaign" ? null : it.kind === "adGroup" ? null : byKey.get(it.parent ?? "") ?? null;
    const camp = it.kind === "campaign" ? null : it.kind === "adGroup" ? byKey.get(it.parent ?? "") ?? null : byKey.get(ag?.parent ?? "") ?? null;
    return { campaignId: camp?.amazon_id ?? null, adGroupId: ag?.amazon_id ?? null };
  };
  /** The entity Amazon has for this item already (made by an earlier run that got no answer, or by Amazon itself). */
  const findAtAmazon = async (it: ItemRow): Promise<Record<string, unknown> | null> => {
    const { campaignId, adGroupId } = parentIds(it);
    const entity = KIND[it.kind].entity;
    const list = it.kind === "campaign" ? await listOf(entity, { nameFilter: { queryTermMatchType: "EXACT_MATCH", include: [String(it.body.name)] } })
      : it.kind === "adGroup" ? (campaignId ? await listOf(entity, { campaignIdFilter: { include: [campaignId] } }) : [])
      : adGroupId ? await listOf(entity, { adGroupIdFilter: { include: [adGroupId] } }) : [];
    return list.find((x) => matchesItem(it, x)) ?? null;
  };

  for (let step = 0; step < STEPS.length && !failure; step++) {
    const todo = items.filter((i) => KIND[i.kind].step === step && i.status !== "created" && i.status !== "archived");
    if (!todo.length) continue;
    const done: ItemRow[] = [];
    try {
      // Parents first: an item whose parent wasn't created can't go.
      const orphans = new Set<string>();
      for (const it of todo) {
        const p = parentIds(it);
        if ((it.kind !== "campaign" && !p.campaignId) || (!["campaign", "adGroup"].includes(it.kind) && !p.adGroupId)) { orphans.add(it.key); await mark(it, { status: "error", error: "Its campaign or ad group wasn't created" }); }
      }
      // Sent before without an answer (or an auto group Amazon makes with the ad group): look it up first.
      for (const it of todo.filter((i) => !orphans.has(i.key) && (i.status === "sending" || i.status === "unknown" || i.kind === "autoTarget"))) {
        const x = await findAtAmazon(it);
        if (!x) continue;
        const id = String(x[SP[KIND[it.kind].entity].id]);
        if (it.kind === "autoTarget") {
          // Amazon made the group: its state and bid set as the launch has them.
          await mark(it, { status: "sending" });
          const [r] = await spWrite(sp, "targets", "PUT", [{ targetId: id, state: it.body.state, bid: it.body.bid }]);
          if (r.ok) { await mark(it, { status: "created", amazon_id: id, error: null }); done.push(it); }
          else { orphans.add(it.key); await mark(it, { status: unknownOr(r), error: r.error }); }
        } else { await mark(it, { status: "created", amazon_id: id, error: null }); done.push(it); }
      }
      // The rest: created now.
      const send = todo.filter((i) => i.status !== "created" && !orphans.has(i.key));
      const groups = new Map<SpEntity, ItemRow[]>();
      for (const it of send) groups.set(KIND[it.kind].entity, [...(groups.get(KIND[it.kind].entity) ?? []), it]);
      for (const [entity, group] of groups) {
        for (const it of group) await mark(it, { status: "sending", error: null });
        // One attempt: a create resent after a 5xx or a timeout could land twice. No answer → 'unknown', looked up on a retry.
        const res = await spWrite({ ...sp, attempts: 1 }, entity, "POST", group.map((it) => { const p = parentIds(it); return bodyFor(it, p.campaignId, p.adGroupId); }));
        for (let i = 0; i < group.length; i++) {
          const r = res[i], it = group[i];
          if (r.ok && r.id) { await mark(it, { status: "created", amazon_id: r.id, error: null }); done.push(it); }
          else if (r.ok) await mark(it, { status: "unknown", error: "Amazon didn't return an ID: it's looked up on a retry" });
          else await mark(it, { status: unknownOr(r), error: r.error });
        }
      }
    } catch (e) {
      if (isTokenRejected(e)) { tokenGone = true; await markNeedsReconnect((e as Error).message); }
      for (const it of todo) if (it.status === "pending" || it.status === "sending") await mark(it, { status: it.status === "sending" ? "unknown" : "error", error: tokenGone ? TOKEN_MSG : (e as Error).message });
    }
    await logCreated(launch, done);
    await followLocally(launch, done, byKey, campaignUuid);
    const bad = todo.filter((i) => i.status !== "created");
    if (bad.length) failure = `${STEPS[step]}: ${bad.length} of ${todo.length} not created (${bad[0].label}: ${bad[0].error ?? "no answer"})${tokenGone ? `. ${TOKEN_MSG}` : ""}`;
  }

  if (failure) {
    await setLaunch(launch.id, { status: "failed", error: failure });
    return { status: "failed", message: failure, launch: await launchView(launch.id), tokenRejected: tokenGone };
  }
  if (launch.paused) {
    await setLaunch(launch.id, { status: "paused", error: null });
  } else {
    const now = opts.now ?? new Date();
    await setLaunch(launch.id, { status: "enabled", error: null, enabled_at: now.toISOString() });
    await startPlan(launch, now);
  }
  return { status: "created", message: null, launch: await launchView(launch.id) };
}

/** A send with no answer (timeout, 5xx, no connection) may have landed: it's looked up before it's sent again. */
const unknownOr = (r: ItemResult): ItemStatus => (!r.ok && (r.status === 0 || r.status === 408 || r.status >= 500) ? "unknown" : "error");

async function mark(it: ItemRow, patch: Partial<Pick<ItemRow, "status" | "amazon_id" | "error">>) {
  Object.assign(it, patch);
  must(await db().from("ads_launch_items").update({ ...patch, error: patch.error === undefined ? it.error : patch.error?.slice(0, 1000) ?? null, updated_at: new Date().toISOString() }).eq("launch_id", it.launch_id).eq("key", it.key), "launch item");
}

async function setLaunch(id: string, patch: Partial<LaunchRow>) {
  must(await db().from("ads_launches").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id), "launch");
}

async function logRows(rows: Record<string, unknown>[]) {
  for (const c of chunks(rows)) if (c.length) must(await db().from("ads_change_log").insert(c), "change log");
}

function logRow(launch: LaunchRow, it: ItemRow, field: string, oldValue: string | null, newValue: string | null, ok = true, error: string | null = null) {
  return {
    applied_at: new Date().toISOString(), run_id: launch.id, proposal_id: null, product_asin: launch.asin, rule: "launch",
    entity_type: KIND[it.kind].entity, entity_id: it.amazon_id, field, old_value: oldValue, new_value: newValue,
    api_status: ok ? "applied" : "error", api_error: error?.slice(0, 1000) ?? null, source: "launch",
    change: { launchId: launch.id, key: it.key, kind: it.kind, label: it.label },
  };
}

async function logCreated(launch: LaunchRow, done: ItemRow[]) {
  await logRows(done.map((it) => logRow(launch, it, "create", null, JSON.stringify({ text: `${it.label} (${lower(it.body.state)})`, ...(typeof it.body.bid === "number" ? { bid: it.body.bid } : {}) }))));
}

/** The plan's 60 days from the day the launch goes live, and the product in its launch phase. */
async function startPlan(launch: LaunchRow, now: Date) {
  const start = today(now);
  const original = buildLaunch(launch.input);
  const fromEnable = buildLaunch({ ...launch.input, startDate: start });
  must(await db().from("ads_launch_plans").upsert({ asin: launch.asin, start_date: start, input: launch.input, campaigns: original.campaigns, plan: fromEnable.plan, batch_id: null, launch_id: launch.id }, { onConflict: "asin" }), "launch plan");
  await saveAdsProduct(launch.asin, { phase: "launch" });
}

/* ===================== WS's own records ===================== */

const MATCH: Record<string, string> = { BROAD: "Broad", EXACT: "Exact", PHRASE: "Phrase", NEGATIVE_PHRASE: "Negative phrase", NEGATIVE_EXACT: "Negative exact" };
const PLACEMENT_NAME: Record<string, string> = { PLACEMENT_TOP: "Top", PLACEMENT_PRODUCT_PAGE: "Product Page", PLACEMENT_REST_OF_SEARCH: "Rest Of Search" };
const autoName = Object.fromEntries(Object.entries(AUTO_GROUP).map(([k, v]) => [v, k]));

async function followLocally(launch: LaunchRow, done: ItemRow[], byKey: Map<string, ItemRow>, uuids: Map<string, string>) {
  const d = db();
  const campOf = (it: ItemRow): ItemRow | null => { let x: ItemRow | undefined = it; while (x && x.kind !== "campaign") x = byKey.get(x.parent ?? ""); return x ?? null; };
  const uuidOf = async (camp: ItemRow | null) => {
    if (!camp?.amazon_id) return null;
    if (!uuids.has(camp.key)) {
      const r = (await d.from("ads_campaigns").select("id").eq("campaign_id", camp.amazon_id).maybeSingle()).data as { id: string } | null;
      if (r) uuids.set(camp.key, r.id);
    }
    return uuids.get(camp.key) ?? null;
  };
  for (const it of done) {
    try {
      const b = it.body, state = lower(b.state), id = it.amazon_id!;
      const ag = it.kind === "adGroup" ? it : byKey.get(it.parent ?? "");
      if (it.kind === "campaign") {
        const strategy = String((b.dynamicBidding as { strategy?: string } | undefined)?.strategy ?? "LEGACY_FOR_SALES");
        const row = must(await d.from("ads_campaigns").upsert({
          campaign_id: id, name: b.name, type: "Sponsored Products", targeting: b.targetingType === "AUTO" ? "Auto" : "Manual", state,
          budget: (b.budget as { budget: number }).budget, bidding_strategy: STRATEGIES[strategy as Strategy] ?? strategy, start_date: b.startDate,
          asin: launch.asin, asin_source: "product_ad", archived: false,
        }, { onConflict: "campaign_id" }).select("id").single(), "add campaign") as { id: string };
        uuids.set(it.key, row.id);
        const pls = ((b.dynamicBidding as { placementBidding?: { placement: string; percentage: number }[] } | undefined)?.placementBidding ?? []);
        if (pls.length) must(await d.from("ads_placements").upsert(pls.map((p) => ({ campaign: row.id, placement: PLACEMENT_NAME[p.placement] ?? p.placement, percentage: p.percentage, bidding_strategy: STRATEGIES[strategy as Strategy] ?? strategy })), { onConflict: "campaign,placement" }), "add placements");
        continue;
      }
      const campaign = await uuidOf(campOf(it));
      if (!campaign) continue;
      const adGroupId = ag?.amazon_id ?? null;
      switch (it.kind) {
        case "adGroup": must(await d.from("ads_ad_groups").upsert({ ad_group_id: id, campaign, name: b.name, default_bid: b.defaultBid, state }, { onConflict: "ad_group_id" }), "add ad group"); break;
        case "productAd": must(await d.from("ads_product_ads").upsert({ ad_id: id, campaign, ad_group_id: adGroupId, sku: b.sku, asin: launch.asin, state, source: "api" }, { onConflict: "ad_id" }), "add product ad"); break;
        case "keyword": must(await d.from("ads_keywords").upsert({ keyword_id: id, campaign, ad_group_id: adGroupId, keyword_text: b.keywordText, match_type: MATCH[String(b.matchType)] ?? b.matchType, bid: b.bid, state, source: "api" }, { onConflict: "keyword_id" }), "add keyword"); break;
        case "target": case "autoTarget": {
          const e = (b.expression as { type: string; value?: string }[])[0];
          const expression = it.kind === "autoTarget" ? autoName[e.type] ?? e.type : `asin="${e.value}"`;
          must(await d.from("ads_product_targets").upsert({ target_id: id, campaign, ad_group_id: adGroupId, expression, bid: b.bid, state, source: "api" }, { onConflict: "target_id" }), "add target");
          break;
        }
        case "negativeKeyword": must(await d.from("ads_negative_keywords").upsert({ keyword_id: id, campaign, ad_group_id: adGroupId, keyword_text: b.keywordText, match_type: MATCH[String(b.matchType)] ?? b.matchType, state: "enabled", level: "ad group" }, { onConflict: "keyword_id" }), "add negative"); break;
      }
    } catch (e) { console.error(`Updating the app's copy of the account after a launch: ${(e as Error).message}`); }
  }
}

const LOCAL: Partial<Record<LaunchItemKind, { table: string; key: string }>> = {
  campaign: { table: "ads_campaigns", key: "campaign_id" }, adGroup: { table: "ads_ad_groups", key: "ad_group_id" },
  productAd: { table: "ads_product_ads", key: "ad_id" }, keyword: { table: "ads_keywords", key: "keyword_id" },
  target: { table: "ads_product_targets", key: "target_id" }, autoTarget: { table: "ads_product_targets", key: "target_id" },
};

async function setLocalState(it: ItemRow, state: string) {
  const t = LOCAL[it.kind];
  if (!t || !it.amazon_id) return;
  try {
    must(await db().from(t.table).update(it.kind === "campaign" && state === "archived" ? { state, archived: true } : { state }).eq(t.key, it.amazon_id), "local state");
  } catch (e) { console.error(`Updating the app's copy of the account after a launch: ${(e as Error).message}`); }
}

/* ===================== enable, archive ===================== */

/** Order of enabling: everything under the campaigns first, the campaigns last, so nothing serves half-made. */
const ENABLE_ORDER: LaunchItemKind[] = ["productAd", "keyword", "target", "autoTarget", "adGroup", "campaign"];

/** A paused launch switched on: each item to its launch state (the auto campaign's loose-match and complements stay paused); the plan starts today. */
export async function enableLaunch(id: string, choice: LaunchChoice = {}, opts: LaunchOpts = {}): Promise<LaunchResult> {
  const launch = await launchRow(id);
  if (launch.status !== "paused") return { status: "blocked", message: launch.status === "enabled" ? "Already enabled" : `This launch is ${launch.status}: only a paused launch can be enabled`, launch: await launchView(id) };
  const settings = await applySettings();
  if (!settings.enabled) return { status: "blocked", message: OFF, launch: await launchView(id) };
  const s = await session(opts);
  if ("error" in s) return { status: "blocked", message: s.error, launch: await launchView(id), tokenRejected: s.tokenRejected };
  const items = await itemRows(id);
  const own = new Set(items.filter((i) => i.amazon_id).map((i) => i.amazon_id!));
  // The cap, against Amazon now: the product's other enabled campaigns plus this launch's.
  const limits = limitsOf(settings, launch.asin);
  const notes: string[] = [];
  const { budgetNow } = await amazonNow(s.sp, launch.asin, [], own, notes);
  const total = Math.round(items.filter((i) => i.kind === "campaign" && i.status === "created").reduce((a, i) => a + Number((i.body.budget as { budget: number }).budget), 0) * 100) / 100;
  if (limits.budgetCap != null && budgetNow + total > limits.budgetCap + 1e-9) return { status: "blocked", message: `Budget cap: enabled, the product's campaigns would total ${gbp(budgetNow + total)} a day (${gbp(budgetNow)} now + ${gbp(total)}), over its ${gbp(limits.budgetCap)} cap`, launch: await launchView(id) };
  if (limits.budgetCap == null && !choice.noCap) return { status: "blocked", message: NEED_TEXT.noCap, launch: await launchView(id) };

  const logs: Record<string, unknown>[] = [];
  let failure: string | null = null, tokenGone = false;
  for (const kind of ENABLE_ORDER) {
    const group = items.filter((i) => i.kind === kind && i.status === "created" && i.final_state === "enabled");
    if (!group.length) continue;
    const entity = KIND[kind].entity, idField = SP[entity].id;
    let res: ItemResult[];
    try {
      res = await spWrite(s.sp, entity, "PUT", group.map((i) => ({ [idField]: i.amazon_id, state: "ENABLED" })));
    } catch (e) {
      if (isTokenRejected(e)) { tokenGone = true; await markNeedsReconnect((e as Error).message); }
      res = group.map(() => ({ ok: false as const, error: tokenGone ? TOKEN_MSG : (e as Error).message, status: 0 }));
    }
    for (let i = 0; i < group.length; i++) {
      const r = res[i];
      logs.push(logRow(launch, group[i], "state", "paused", "enabled", r.ok, r.ok ? null : r.error));
      if (r.ok) await setLocalState(group[i], "enabled");
    }
    const bad = res.map((r, i) => ({ r, it: group[i] })).filter((x) => !x.r.ok);
    if (bad.length) {
      const first = bad[0].r as { error: string };
      failure = `${KIND[kind].noun}s: ${bad.length} of ${group.length} not enabled (${bad[0].it.label}: ${first.error})${kind !== "campaign" ? ". The campaigns stay paused: enable again to retry" : ""}`;
      break;
    }
  }
  await logRows(logs);
  if (failure) {
    await setLaunch(id, { error: failure });
    return { status: "failed", message: failure, launch: await launchView(id), tokenRejected: tokenGone };
  }
  const now = opts.now ?? new Date();
  await setLaunch(id, { status: "enabled", error: null, enabled_at: now.toISOString() });
  await startPlan(launch, now);
  return { status: "enabled", message: null, launch: await launchView(id) };
}

/** Archive every campaign this launch created (permanent at Amazon: the tick confirms); what's under them goes with them. */
export async function archiveLaunch(id: string, confirm: { archive?: boolean } = {}, opts: LaunchOpts = {}): Promise<LaunchResult> {
  if (!confirm.archive) return { status: "blocked", message: NEED_TEXT.archive, launch: await launchView(id) };
  const launch = await launchRow(id);
  if (launch.status === "archived") return { status: "blocked", message: "Already archived", launch: await launchView(id) };
  if (launch.status === "creating" && Date.now() - Date.parse(launch.updated_at) < STUCK_MS) return { status: "blocked", message: "This launch is being created right now: archive it when it stops", launch: await launchView(id) };
  if (!(await applySettings()).enabled) return { status: "blocked", message: OFF, launch: await launchView(id) };
  const items = await itemRows(id);
  const byKey = new Map(items.map((i) => [i.key, i]));
  const camps = items.filter((i) => i.kind === "campaign" && i.amazon_id && i.status !== "archived");
  const unknown = items.filter((i) => i.kind === "campaign" && (i.status === "sending" || i.status === "unknown"));
  const campOf = (it: ItemRow): ItemRow | null => { let x: ItemRow | undefined = it; while (x && x.kind !== "campaign") x = byKey.get(x.parent ?? ""); return x ?? null; };
  let failure: string | null = null, tokenGone = false;
  if (camps.length || unknown.length) {
    const s = await session(opts);
    if ("error" in s) return { status: "blocked", message: s.error, launch: await launchView(id), tokenRejected: s.tokenRejected };
    // A campaign sent without an answer may exist: look it up so it's archived too.
    for (const it of unknown) {
      try {
        const found = (await spQuery(s.sp, "campaigns", { nameFilter: { queryTermMatchType: "EXACT_MATCH", include: [String(it.body.name)] } })).find((x) => matchesItem(it, x));
        if (found) { await mark(it, { status: "created", amazon_id: String(found.campaignId) }); camps.push(it); }
      } catch { /* archived below if found; otherwise reported */ }
    }
    let res: ItemResult[] = [];
    if (camps.length) {
      try {
        res = await spDelete(s.sp, "campaigns", camps.map((c) => c.amazon_id!));
      } catch (e) {
        if (isTokenRejected(e)) { tokenGone = true; await markNeedsReconnect((e as Error).message); }
        res = camps.map(() => ({ ok: false as const, error: tokenGone ? TOKEN_MSG : (e as Error).message, status: 0 }));
      }
    }
    const logs: Record<string, unknown>[] = [];
    for (let i = 0; i < camps.length; i++) {
      const r = res[i], c = camps[i];
      logs.push(logRow(launch, c, "state", lower(c.body.state), "archived", r.ok, r.ok ? null : r.error));
      if (!r.ok) continue;
      for (const it of items.filter((x) => x.amazon_id && campOf(x)?.key === c.key)) {
        await mark(it, { status: "archived" });
        await setLocalState(it, "archived");
      }
    }
    await logRows(logs);
    const bad = res.filter((r) => !r.ok);
    if (bad.length) failure = `${bad.length} of ${camps.length} campaigns not archived: ${(bad[0] as { error: string }).error}`;
  }
  if (failure) {
    await setLaunch(id, { error: failure });
    return { status: "failed", message: failure, launch: await launchView(id), tokenRejected: tokenGone };
  }
  await setLaunch(id, { status: "archived", error: null, archived_at: new Date().toISOString() });
  must(await db().from("ads_launch_plans").delete().eq("launch_id", id), "launch plan");
  return { status: "archived", message: null, launch: await launchView(id) };
}

/* ===================== reading ===================== */

async function launchRow(id: string): Promise<LaunchRow> {
  const r = must(await db().from("ads_launches").select("*").eq("id", id).maybeSingle(), "launch") as LaunchRow | null;
  if (!r || ((r as { ad_type?: string }).ad_type ?? "SP") !== "SP") throw new Error("No such launch");
  return r;
}
async function itemRows(id: string): Promise<ItemRow[]> {
  return (must(await db().from("ads_launch_items").select("*").eq("launch_id", id), "launch items") as ItemRow[]).sort((a, b) => a.seq - b.seq);
}
function view(l: LaunchRow, items: ItemRow[]): LaunchView {
  return {
    ...l, items, total: items.length,
    created: items.filter((i) => i.status === "created" || i.status === "archived").length,
    failed: items.filter((i) => i.status === "error" || i.status === "unknown").length,
    dailyBudget: Math.round(items.filter((i) => i.kind === "campaign").reduce((a, i) => a + Number((i.body.budget as { budget: number }).budget), 0) * 100) / 100,
  };
}
export async function launchView(id: string): Promise<LaunchView> {
  return view(await launchRow(id), await itemRows(id));
}

/** The Launches list: newest first, each with its items. */
export async function launches(asin?: string | null, limit = 30): Promise<LaunchView[]> {
  let q = db().from("ads_launches").select("*").eq("ad_type", "SP");
  if (asin) q = q.eq("asin", asin);
  const rows = must(await q.order("created_at", { ascending: false }).limit(limit), "launches") as LaunchRow[];
  if (!rows.length) return [];
  const items = must(await db().from("ads_launch_items").select("*").in("launch_id", rows.map((r) => r.id)), "launch items") as ItemRow[];
  return rows.map((r) => view(r, items.filter((i) => i.launch_id === r.id).sort((a, b) => a.seq - b.seq)));
}
