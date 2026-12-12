import "server-only";
/**
 * Sponsored Brands and Sponsored Display created from WS, the same way as Launch in Amazon (adsLaunch.ts):
 * a preview first (the tree, the creative checked against Amazon's rules, every bid against the floor and
 * ceiling, the budget against the product's cap or the no-cap tick), then the items in dependency order
 * (campaigns → ad groups → ads → keywords/targets → negatives), a step at a time; a failure stops the launch
 * with what was made and what wasn't, and it can be retried (an item with an Amazon ID is never sent again;
 * one sent without an answer is looked up first) or archived (the campaigns, with a tick).
 *
 * Created paused by default: the campaigns paused, what's under them enabled; "Enable launch" switches the
 * campaigns on. SB ads go to Amazon's moderation: the status is read from the ad and from
 * /moderation/results. Logged with source 'launch'; WS's own tables get the new IDs and the ad type, so
 * rules (propose only), direct edits and the reports work on them straight away. Nothing goes while the
 * kill switch is off.
 */
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { NEED_TEXT } from "../ads/edit";
import {
  checkSbSd, readModeration, SBSD_KIND, SBSD_STEPS, sbsdBody, sbsdItems, sbsdMatches,
  assetProblems, LOGO_RULES, type Moderation, type SbSdCheck, type SbSdItem, type SbSdItemKind, type SbSdLaunchInput,
} from "../ads/sbsdLaunch";
import type { LaunchLimits } from "../ads/launchApi";
import { AdsApiError, isTokenRejected } from "../adsapi/client";
import { listBrands, sbsdArchive, sbsdList, sbsdWrite, sbsdWriteNative } from "../adsapi/sbsd";
import { call, spList, type ItemResult, type SpContext } from "../adsapi/sp";
import { expressionText } from "./adsSbSd";
import { applySettings, TOKEN_MSG, type ApplySettings } from "./adsApply";
import { adsSession, markNeedsReconnect } from "./adsConnection";
import { chunks, db, must } from "./db";

export interface SbSdOpts { f?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: Date }
export interface SbSdChoice { paused?: boolean; noCap?: boolean }

type ItemStatus = "pending" | "sending" | "unknown" | "created" | "error" | "archived";
type Status = "creating" | "failed" | "paused" | "enabled" | "archived";
interface ItemRow {
  launch_id: string; key: string; kind: SbSdItemKind; parent: string | null; seq: number; label: string;
  body: Record<string, unknown>; final_state: "enabled" | "paused"; amazon_id: string | null; status: ItemStatus; error: string | null;
}
interface Row {
  id: string; asin: string; ad_type: "SB" | "SD"; input: SbSdLaunchInput; paused: boolean; status: Status; error: string | null;
  created_at: string; updated_at: string; enabled_at: string | null; archived_at: string | null;
  moderation: Moderation | null; moderation_checked_at: string | null;
}
export interface SbSdLaunchView extends Row { items: ItemRow[]; created: number; failed: number; total: number; dailyBudget: number }
export interface SbSdResult { status: "blocked" | "created" | "failed" | "enabled" | "archived" | "checked"; message: string | null; launch: SbSdLaunchView | null; tokenRejected?: boolean }
export interface SbSdPreview {
  enabled: boolean; connected: boolean; paused: boolean; adType: "SB" | "SD";
  items: SbSdItem[]; check: SbSdCheck; limits: LaunchLimits; notes: string[];
}

const OFF = "Applying is switched off (Rules → Ad settings → Apply): nothing was sent";
const STUCK_MS = 10 * 60_000;
const today = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const lower = (s: unknown) => String(s ?? "").toLowerCase();
const TYPE_NAME = { SB: "Sponsored Brands", SD: "Sponsored Display" } as const;

function limitsOf(s: ApplySettings, asin: string): LaunchLimits {
  const p = s.products.find((x) => x.asin === asin);
  return { floor: p?.floor ?? s.floor, ceiling: p?.ceiling ?? s.ceiling, budgetCap: p?.budgetCap ?? null };
}

async function session(opts: SbSdOpts): Promise<{ sp: SpContext } | { error: string; tokenRejected: boolean }> {
  try {
    const s = await adsSession(opts.f);
    if (!s.profileId) return { error: "Choose the UK profile in Settings → Amazon Ads first", tokenRejected: false };
    return { sp: { env: s.env, token: s.token, profileId: s.profileId, f: opts.f, sleep: opts.sleep } };
  } catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    return { error: isTokenRejected(e) ? TOKEN_MSG : (e as Error).message, tokenRejected: isTokenRejected(e) };
  }
}

/** The input as the routes take it: trimmed, upper-cased ASINs, numbers as numbers. Throws on a shape it can't use. */
export function cleanInput(raw: unknown): SbSdLaunchInput {
  const b = (raw ?? {}) as Record<string, unknown>;
  const up = (v: unknown) => String(v ?? "").trim().toUpperCase();
  const n = (v: unknown) => Number(v);
  const startDate = String(b.startDate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new Error("Give the start date");
  if (b.adType === "SB") {
    const asins = ((b.asins ?? []) as unknown[]).map(up).filter(Boolean);
    const lp = (b.landingPage ?? {}) as Record<string, unknown>;
    return {
      adType: "SB", format: b.format === "video" ? "video" : "productCollection", asin: asins[0] ?? up(b.asin), name: String(b.name ?? "").trim(),
      brandEntityId: String(b.brandEntityId ?? ""), brandName: String(b.brandName ?? "").trim(), asins,
      headline: b.headline == null ? undefined : String(b.headline), logoAssetId: b.logoAssetId ? String(b.logoAssetId) : undefined, videoAssetId: b.videoAssetId ? String(b.videoAssetId) : undefined,
      landingPage: lp.type === "STORE" ? { type: "STORE", url: String(lp.url ?? "") } : { type: "PRODUCT_LIST", asins: ((lp.asins ?? asins) as unknown[]).map(up).filter(Boolean) },
      keywords: ((b.keywords ?? []) as Record<string, unknown>[]).map((k) => ({ text: String(k.text ?? ""), matchType: (["broad", "phrase", "exact"].includes(String(k.matchType)) ? k.matchType : "exact") as "broad" | "phrase" | "exact", bid: n(k.bid) })),
      negatives: ((b.negatives ?? []) as Record<string, unknown>[]).map((k) => ({ text: String(k.text ?? ""), matchType: k.matchType === "negativePhrase" ? "negativePhrase" : "negativeExact" })),
      budget: n(b.budget), startDate,
    };
  }
  if (b.adType === "SD") {
    return {
      adType: "SD", asin: up(b.asin), sku: String(b.sku ?? "").trim(), name: String(b.name ?? "").trim(), budget: n(b.budget), defaultBid: n(b.defaultBid), startDate,
      targets: ((b.targets ?? []) as Record<string, unknown>[]).map((t) => (t.type === "category" ? { type: "category" as const, categoryId: String(t.categoryId ?? "").trim(), label: t.label ? String(t.label) : undefined, bid: n(t.bid) } : { type: "asin" as const, asin: up(t.asin), bid: n(t.bid) })),
      audiences: ((b.audiences ?? []) as Record<string, unknown>[]).map((a) => ({ type: "views" as const, product: a.product === "similarProduct" ? "similarProduct" as const : "exactProduct" as const, lookback: n(a.lookback ?? 30) as 7 | 14 | 30 | 60 | 90, bid: n(a.bid) })),
    };
  }
  throw new Error("Choose Sponsored Brands or Sponsored Display");
}

/* ===================== preview ===================== */

/** The launch as it would be sent and its checks. Sends nothing. `own`: Amazon IDs this launch made (a retry). */
export async function previewSbSd(input: SbSdLaunchInput, choice: SbSdChoice = {}, opts: SbSdOpts = {}, own: Set<string> = new Set()): Promise<SbSdPreview> {
  const paused = choice.paused !== false;
  const items = sbsdItems(input, paused);
  const settings = await applySettings();
  const limits = limitsOf(settings, input.asin);
  const s = await session(opts);
  const notes: string[] = [];
  if ("error" in s) notes.push(`Amazon not reached (${s.error}): the budget total and duplicate names are from WS's records`);
  const { budgetNow, duplicates } = await budgetAndNames("sp" in s ? s.sp : null, input, items, own, notes);
  const check = checkSbSd(input, items, limits, budgetNow, { today: today(opts.now), noCap: choice.noCap, duplicates });
  return { enabled: settings.enabled, connected: "sp" in s, paused, adType: input.adType, items, check, limits, notes };
}

/**
 * The product's enabled daily budget now, every ad type counted (an SB campaign showing it counts in full: the
 * cap is about what could be spent), live where Amazon answers; and campaign names this launch would repeat.
 */
async function budgetAndNames(sp: SpContext | null, input: SbSdLaunchInput, items: SbSdItem[], own: Set<string>, notes: string[]): Promise<{ budgetNow: number; duplicates: string[] }> {
  const camps = must(await db().from("ads_campaigns").select("campaign_id, name, state, budget, archived, asin, asins, ad_type"), "campaigns") as { campaign_id: string | null; name: string; state: string | null; budget: number | null; archived: boolean | null; asin: string | null; asins: string[] | null; ad_type: string | null }[];
  const mine = camps.filter((c) => !c.archived && (c.asin === input.asin || (c.asins ?? []).includes(input.asin)) && !(c.campaign_id && own.has(c.campaign_id)));
  let budgetNow = mine.filter((c) => /enabled/i.test(c.state ?? "")).reduce((a, c) => a + Number(c.budget ?? 0), 0);
  const names = items.filter((i) => SBSD_KIND[i.kind].step === 0).map((i) => String(i.body.name).trim().toLowerCase());
  const dup = new Set(camps.filter((c) => !c.archived && /enabled|paused/i.test(c.state ?? "") && names.includes(c.name.trim().toLowerCase()) && !(c.campaign_id && own.has(c.campaign_id))).map((c) => c.name));
  if (sp) {
    try {
      let live = 0;
      for (const t of ["SP", "SB", "SD"] as const) {
        const ids = mine.filter((c) => (c.ad_type ?? "SP") === t && c.campaign_id).map((c) => c.campaign_id!);
        if (!ids.length) continue;
        if (t === "SP") {
          live += [...(await spList(sp, "campaigns", ids)).values()].filter((x) => lower(x.state) === "enabled").reduce((a, x) => a + Number((x.budget as { budget?: number } | undefined)?.budget ?? 0), 0);
        } else {
          live += [...(await sbsdList(sp, t === "SB" ? "sbCampaigns" : "sdCampaigns", { ids })).values()].filter((x) => lower(x.state) === "enabled").reduce((a, x) => a + Number((x.budget as { budget?: number } | undefined)?.budget ?? 0), 0);
        }
      }
      budgetNow = live;
    } catch (e) {
      if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
      notes.push(`Couldn't read Amazon's campaigns (${(e as Error).message}): the budget total is from WS's records`);
    }
  }
  return { budgetNow: Math.round(budgetNow * 100) / 100, duplicates: [...dup] };
}

/* ===================== create, retry ===================== */

export async function createSbSd(input: SbSdLaunchInput, choice: SbSdChoice = {}, opts: SbSdOpts = {}): Promise<SbSdResult & { preview?: SbSdPreview }> {
  const pv = await previewSbSd(input, choice, opts);
  if (!pv.enabled) return { status: "blocked", message: OFF, launch: null, preview: pv };
  if (!pv.connected) return { status: "blocked", message: pv.notes[0] ?? "Amazon Ads isn't connected", launch: null, preview: pv };
  if (pv.check.problems.length) return { status: "blocked", message: pv.check.problems.join(". "), launch: null, preview: pv };
  if (pv.check.needs.includes("noCap")) return { status: "blocked", message: NEED_TEXT.noCap, launch: null, preview: pv };
  const d = db();
  const busy = must(await d.from("ads_launches").select("id, updated_at").eq("asin", input.asin).eq("status", "creating"), "launches") as { id: string; updated_at: string }[];
  if (busy.some((b) => Date.now() - Date.parse(b.updated_at) < STUCK_MS)) return { status: "blocked", message: `A launch of ${input.asin} is being created right now`, launch: null, preview: pv };
  const row = must(await d.from("ads_launches").insert({ asin: input.asin, ad_type: input.adType, input, paused: pv.paused, status: "creating", error: null, updated_at: new Date().toISOString(), enabled_at: null, archived_at: null }).select("*").single(), "launch") as Row;
  const rows = pv.items.map((it) => ({ launch_id: row.id, key: it.key, kind: it.kind, parent: it.parent, seq: it.seq, label: it.label, body: it.body, final_state: it.finalState, status: "pending", amazon_id: null, error: null }));
  for (const c of chunks(rows)) must(await d.from("ads_launch_items").insert(c), "launch items");
  return { ...(await run(row, opts)), preview: pv };
}

export async function retrySbSd(id: string, choice: SbSdChoice = {}, opts: SbSdOpts = {}): Promise<SbSdResult> {
  const d = db();
  const row = await launchRow(id);
  const stuck = row.status === "creating" && Date.now() - Date.parse(row.updated_at) >= STUCK_MS;
  if (row.status !== "failed" && !stuck) return { status: "blocked", message: row.status === "creating" ? "This launch is being created right now" : `This launch is ${row.status}: nothing to retry`, launch: await sbsdLaunchView(id) };
  const items = await itemRows(id);
  const own = new Set(items.filter((i) => i.amazon_id).map((i) => i.amazon_id!));
  const pv = await previewSbSd(row.input, { paused: row.paused, noCap: choice.noCap }, opts, own);
  if (!pv.enabled) return { status: "blocked", message: OFF, launch: await sbsdLaunchView(id) };
  if (!pv.connected) return { status: "blocked", message: pv.notes[0] ?? "Amazon Ads isn't connected", launch: await sbsdLaunchView(id) };
  const started = items.some((i) => SBSD_KIND[i.kind].step === 0 && i.status === "created");
  const problems = pv.check.problems.filter((p) => !started || !/start date/.test(p));
  if (problems.length) return { status: "blocked", message: problems.join(". "), launch: await sbsdLaunchView(id) };
  if (pv.check.needs.includes("noCap")) return { status: "blocked", message: NEED_TEXT.noCap, launch: await sbsdLaunchView(id) };
  const claimed = must(await d.from("ads_launches").update({ status: "creating", error: null, updated_at: new Date().toISOString() }).eq("id", id).eq("status", row.status).eq("updated_at", row.updated_at).select("id"), "claim launch") as { id: string }[];
  if (!claimed.length) return { status: "blocked", message: "This launch changed meanwhile: look again", launch: await sbsdLaunchView(id) };
  return run({ ...row, status: "creating" }, opts);
}

const unknownOr = (r: ItemResult): ItemStatus => (!r.ok && (r.status === 0 || r.status === 408 || r.status >= 500) ? "unknown" : "error");

async function run(launch: Row, opts: SbSdOpts): Promise<SbSdResult> {
  const s = await session(opts);
  if ("error" in s) {
    await setLaunch(launch.id, { status: "failed", error: s.error });
    return { status: "failed", message: s.error, launch: await sbsdLaunchView(launch.id), tokenRejected: s.tokenRejected };
  }
  const sp = s.sp;
  const items = await itemRows(launch.id);
  const byKey = new Map(items.map((i) => [i.key, i]));
  let failure: string | null = null, tokenGone = false;

  const parentIds = (it: ItemRow) => {
    const p = byKey.get(it.parent ?? "");
    const ag = SBSD_KIND[it.kind].parent === "adGroup" ? p ?? null : null;
    const camp = SBSD_KIND[it.kind].parent === "campaign" ? p ?? null : ag ? byKey.get(ag.parent ?? "") ?? null : null;
    return { campaignId: camp?.amazon_id ?? null, adGroupId: ag?.amazon_id ?? null };
  };
  /** The entity Amazon has for this item already (an earlier send that got no answer). */
  const findAtAmazon = async (it: ItemRow): Promise<string | null> => {
    const { campaignId, adGroupId } = parentIds(it);
    const entity = SBSD_KIND[it.kind].entity;
    const where = SBSD_KIND[it.kind].parent;
    const list = where == null ? await sbsdList(sp, entity, { states: ["enabled", "paused"] })
      : where === "campaign" ? (campaignId ? await sbsdList(sp, entity, { campaignIds: [campaignId] }) : new Map())
      : adGroupId ? await sbsdList(sp, entity, { adGroupIds: [adGroupId] }) : new Map();
    for (const [id, x] of list) if (sbsdMatches(it, x)) return id;
    return null;
  };

  for (let step = 0; step < SBSD_STEPS.length && !failure; step++) {
    const todo = items.filter((i) => SBSD_KIND[i.kind].step === step && i.status !== "created" && i.status !== "archived");
    if (!todo.length) continue;
    const done: ItemRow[] = [];
    try {
      const orphans = new Set<string>();
      for (const it of todo) {
        const p = parentIds(it), need = SBSD_KIND[it.kind].parent;
        if ((need === "campaign" && !p.campaignId) || (need === "adGroup" && !p.adGroupId)) { orphans.add(it.key); await mark(it, { status: "error", error: "Its campaign or ad group wasn't created" }); }
      }
      for (const it of todo.filter((i) => !orphans.has(i.key) && (i.status === "sending" || i.status === "unknown"))) {
        const id = await findAtAmazon(it);
        if (id) { await mark(it, { status: "created", amazon_id: id, error: null }); done.push(it); }
      }
      const send = todo.filter((i) => i.status !== "created" && !orphans.has(i.key));
      // One call per entity (and per SB ad format: each has its own path).
      const groups = new Map<string, ItemRow[]>();
      for (const it of send) { const g = `${it.kind}|${it.body.format ?? ""}`; groups.set(g, [...(groups.get(g) ?? []), it]); }
      for (const [g, group] of groups) {
        const kind = g.split("|")[0] as SbSdItemKind, format = g.split("|")[1];
        for (const it of group) await mark(it, { status: "sending", error: null });
        const bodies = group.map((it) => { const p = parentIds(it); return sbsdBody(it, p.campaignId, p.adGroupId); });
        // One attempt: a create retried after a 5xx could land twice. No answer → looked up on a retry.
        const res = await sbsdWriteNative({ ...sp, attempts: 1 }, SBSD_KIND[kind].entity, "POST", bodies, kind === "sbAd" ? `/sb/v4/ads/${format === "video" ? "video" : "productCollection"}` : undefined);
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
    await logRows(done.map((it) => logRow(launch, it, "create", null, JSON.stringify({ text: `${it.label} (${lower(it.body.state ?? "enabled")})`, ...(typeof it.body.bid === "number" ? { bid: it.body.bid } : {}) }))));
    await followLocally(launch, done, byKey);
    const bad = todo.filter((i) => i.status !== "created");
    if (bad.length) failure = `${SBSD_STEPS[step]}: ${bad.length} of ${todo.length} not created (${bad[0].label}: ${bad[0].error ?? "no answer"})${tokenGone ? `. ${TOKEN_MSG}` : ""}`;
  }

  if (failure) {
    await setLaunch(launch.id, { status: "failed", error: failure });
    return { status: "failed", message: failure, launch: await sbsdLaunchView(launch.id), tokenRejected: tokenGone };
  }
  await setLaunch(launch.id, launch.paused ? { status: "paused", error: null } : { status: "enabled", error: null, enabled_at: (opts.now ?? new Date()).toISOString() });
  if (launch.ad_type === "SB") await checkModeration(launch.id, opts).catch(() => null);
  return { status: "created", message: null, launch: await sbsdLaunchView(launch.id) };
}

async function mark(it: ItemRow, patch: Partial<Pick<ItemRow, "status" | "amazon_id" | "error">>) {
  Object.assign(it, patch);
  must(await db().from("ads_launch_items").update({ ...patch, error: patch.error === undefined ? it.error : patch.error?.slice(0, 1000) ?? null, updated_at: new Date().toISOString() }).eq("launch_id", it.launch_id).eq("key", it.key), "launch item");
}
async function setLaunch(id: string, patch: Partial<Row>) {
  must(await db().from("ads_launches").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id), "launch");
}
async function logRows(rows: Record<string, unknown>[]) {
  for (const c of chunks(rows)) if (c.length) must(await db().from("ads_change_log").insert(c), "change log");
}
function logRow(launch: Row, it: ItemRow, field: string, oldValue: string | null, newValue: string | null, ok = true, error: string | null = null) {
  return {
    applied_at: new Date().toISOString(), run_id: launch.id, proposal_id: null, product_asin: launch.asin, rule: "launch",
    entity_type: SBSD_KIND[it.kind].entity, entity_id: it.amazon_id, field, old_value: oldValue, new_value: newValue,
    api_status: ok ? "applied" : "error", api_error: error?.slice(0, 1000) ?? null, source: "launch",
    change: { launchId: launch.id, key: it.key, kind: it.kind, label: it.label, adType: launch.ad_type },
  };
}

/* ===================== WS's own records ===================== */

const MATCH: Record<string, string> = { broad: "Broad", phrase: "Phrase", exact: "Exact", negativeExact: "Negative exact", negativePhrase: "Negative phrase" };

async function followLocally(launch: Row, done: ItemRow[], byKey: Map<string, ItemRow>) {
  const d = db();
  const campOf = (it: ItemRow): ItemRow | null => { let x: ItemRow | undefined = it; while (x && SBSD_KIND[x.kind].step !== 0) x = byKey.get(x.parent ?? ""); return x ?? null; };
  const uuids = new Map<string, string>();
  const uuidOf = async (camp: ItemRow | null) => {
    if (!camp?.amazon_id) return null;
    if (!uuids.has(camp.key)) {
      const r = (await d.from("ads_campaigns").select("id").eq("campaign_id", camp.amazon_id).maybeSingle()).data as { id: string } | null;
      if (r) uuids.set(camp.key, r.id);
    }
    return uuids.get(camp.key) ?? null;
  };
  const input = launch.input;
  for (const it of done) {
    try {
      const b = it.body, id = it.amazon_id!, state = lower(b.state ?? "enabled");
      if (it.kind === "sbCampaign" || it.kind === "sdCampaign") {
        const asins = input.adType === "SB" ? input.asins : [input.asin];
        const row = must(await d.from("ads_campaigns").upsert({
          campaign_id: id, name: b.name, type: TYPE_NAME[launch.ad_type], ad_type: launch.ad_type, targeting: "Manual", state,
          budget: Number(b.budget), start_date: input.startDate, asin: input.asin, asins, asin_source: "product_ad", archived: false,
          ad_format: input.adType === "SB" ? input.format : null, cost_type: "CPC",
        }, { onConflict: "campaign_id" }).select("id").single(), "add campaign") as { id: string };
        uuids.set(it.key, row.id);
        continue;
      }
      const campaign = await uuidOf(campOf(it));
      if (!campaign) continue;
      const ag = SBSD_KIND[it.kind].parent === "adGroup" ? byKey.get(it.parent ?? "") : null;
      const adGroupId = ag?.amazon_id ?? null;
      switch (it.kind) {
        case "sbAdGroup": case "sdAdGroup":
          must(await d.from("ads_ad_groups").upsert({ ad_group_id: id, campaign, name: b.name, default_bid: b.defaultBid ?? null, state }, { onConflict: "ad_group_id" }), "add ad group"); break;
        case "sdProductAd":
          must(await d.from("ads_product_ads").upsert({ ad_id: id, campaign, ad_group_id: adGroupId, sku: b.sku, asin: input.asin, state, source: "api" }, { onConflict: "ad_id" }), "add product ad"); break;
        case "sbKeyword":
          must(await d.from("ads_keywords").upsert({ keyword_id: id, campaign, ad_group_id: adGroupId, keyword_text: b.keywordText, match_type: MATCH[String(b.matchType)] ?? b.matchType, bid: b.bid, state: "enabled", source: "api" }, { onConflict: "keyword_id" }), "add keyword"); break;
        case "sbNegativeKeyword":
          must(await d.from("ads_negative_keywords").upsert({ keyword_id: id, campaign, ad_group_id: adGroupId, keyword_text: b.keywordText, match_type: MATCH[String(b.matchType)] ?? b.matchType, state: "enabled", level: "ad group" }, { onConflict: "keyword_id" }), "add negative"); break;
        case "sdTarget": {
          must(await d.from("ads_product_targets").upsert({ target_id: id, campaign, ad_group_id: adGroupId, expression: expressionText(b.expression), bid: b.bid, state, source: "api" }, { onConflict: "target_id" }), "add target");
          break;
        }
      }
    } catch (e) { console.error(`Updating the app's copy of the account after an SB/SD launch: ${(e as Error).message}`); }
  }
}

async function setCampaignsLocal(items: ItemRow[], state: string) {
  const ids = items.filter((i) => SBSD_KIND[i.kind].step === 0 && i.amazon_id).map((i) => i.amazon_id!);
  if (!ids.length) return;
  try { must(await db().from("ads_campaigns").update(state === "archived" ? { state, archived: true } : { state }).in("campaign_id", ids), "local state"); }
  catch (e) { console.error(`Updating the app's copy of the account after an SB/SD launch: ${(e as Error).message}`); }
}

/* ===================== enable, archive ===================== */

/** A paused launch switched on: its campaigns enabled (what's under them already is). */
export async function enableSbSd(id: string, choice: SbSdChoice = {}, opts: SbSdOpts = {}): Promise<SbSdResult> {
  const launch = await launchRow(id);
  if (launch.status !== "paused") return { status: "blocked", message: `This launch is ${launch.status}: only a paused launch can be enabled`, launch: await sbsdLaunchView(id) };
  const settings = await applySettings();
  if (!settings.enabled) return { status: "blocked", message: OFF, launch: await sbsdLaunchView(id) };
  const items = await itemRows(id);
  const camps = items.filter((i) => SBSD_KIND[i.kind].step === 0 && i.amazon_id);
  // The cap again: other campaigns may have been switched on since.
  const pv = await previewSbSd(launch.input, { paused: false, noCap: choice.noCap }, opts, new Set(items.filter((i) => i.amazon_id).map((i) => i.amazon_id!)));
  const cap = pv.check.problems.filter((p) => /Budget cap|floor and ceiling/.test(p));
  if (cap.length) return { status: "blocked", message: cap.join(". "), launch: await sbsdLaunchView(id) };
  if (pv.check.needs.includes("noCap")) return { status: "blocked", message: NEED_TEXT.noCap, launch: await sbsdLaunchView(id) };
  if (launch.ad_type === "SB" && launch.moderation?.state === "rejected") return { status: "blocked", message: "Amazon's moderation rejected this ad: fix the creative and launch it again (archive this one)", launch: await sbsdLaunchView(id) };
  const s = await session(opts);
  if ("error" in s) return { status: "blocked", message: s.error, launch: await sbsdLaunchView(id), tokenRejected: s.tokenRejected };
  const entity = launch.ad_type === "SB" ? "sbCampaigns" : "sdCampaigns";
  let res: ItemResult[];
  try {
    res = await sbsdWrite(s.sp, entity, "PUT", camps.map((c) => ({ campaignId: c.amazon_id, state: "enabled" })));
  } catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    return { status: "failed", message: isTokenRejected(e) ? TOKEN_MSG : (e as Error).message, launch: await sbsdLaunchView(id), tokenRejected: isTokenRejected(e) };
  }
  await logRows(camps.map((c, i) => logRow(launch, c, "state", "paused", "enabled", res[i].ok, res[i].ok ? null : (res[i] as { error: string }).error)));
  const okCamps = camps.filter((_, i) => res[i].ok);
  await setCampaignsLocal(okCamps, "enabled");
  const bad = res.filter((r) => !r.ok);
  if (bad.length) {
    const msg = `${bad.length} of ${camps.length} campaigns not enabled: ${(bad[0] as { error: string }).error}`;
    await setLaunch(id, { error: msg });
    return { status: "failed", message: msg, launch: await sbsdLaunchView(id) };
  }
  await setLaunch(id, { status: "enabled", error: null, enabled_at: (opts.now ?? new Date()).toISOString() });
  return { status: "enabled", message: null, launch: await sbsdLaunchView(id) };
}

/** Archive the campaigns this launch created (permanent at Amazon: the tick confirms); what's under them goes with them. */
export async function archiveSbSd(id: string, confirm: { archive?: boolean } = {}, opts: SbSdOpts = {}): Promise<SbSdResult> {
  if (!confirm.archive) return { status: "blocked", message: NEED_TEXT.archive, launch: await sbsdLaunchView(id) };
  const launch = await launchRow(id);
  if (launch.status === "archived") return { status: "blocked", message: "Already archived", launch: await sbsdLaunchView(id) };
  if (launch.status === "creating" && Date.now() - Date.parse(launch.updated_at) < STUCK_MS) return { status: "blocked", message: "This launch is being created right now: archive it when it stops", launch: await sbsdLaunchView(id) };
  if (!(await applySettings()).enabled) return { status: "blocked", message: OFF, launch: await sbsdLaunchView(id) };
  const items = await itemRows(id);
  const byKey = new Map(items.map((i) => [i.key, i]));
  const s = await session(opts);
  if ("error" in s) return { status: "blocked", message: s.error, launch: await sbsdLaunchView(id), tokenRejected: s.tokenRejected };
  const entity = launch.ad_type === "SB" ? "sbCampaigns" : "sdCampaigns";
  // A campaign sent without an answer may exist: look it up so it's archived too.
  for (const it of items.filter((i) => SBSD_KIND[i.kind].step === 0 && (i.status === "sending" || i.status === "unknown"))) {
    try {
      const all = await sbsdList(s.sp, entity, { states: ["enabled", "paused"] });
      for (const [aid, x] of all) if (sbsdMatches(it, x)) { await mark(it, { status: "created", amazon_id: aid }); break; }
    } catch { /* reported below if still unknown */ }
  }
  const camps = items.filter((i) => SBSD_KIND[i.kind].step === 0 && i.amazon_id && i.status !== "archived");
  let res: ItemResult[] = [], tokenGone = false;
  if (camps.length) {
    try { res = await sbsdArchive(s.sp, entity, camps.map((c) => c.amazon_id!)); }
    catch (e) {
      if (isTokenRejected(e)) { tokenGone = true; await markNeedsReconnect((e as Error).message); }
      res = camps.map(() => ({ ok: false as const, error: tokenGone ? TOKEN_MSG : (e as Error).message, status: 0 }));
    }
  }
  const campOf = (it: ItemRow): ItemRow | null => { let x: ItemRow | undefined = it; while (x && SBSD_KIND[x.kind].step !== 0) x = byKey.get(x.parent ?? ""); return x ?? null; };
  await logRows(camps.map((c, i) => logRow(launch, c, "state", lower(c.body.state), "archived", res[i].ok, res[i].ok ? null : (res[i] as { error: string }).error)));
  for (let i = 0; i < camps.length; i++) {
    if (!res[i].ok) continue;
    for (const it of items.filter((x) => x.amazon_id && campOf(x)?.key === camps[i].key)) await mark(it, { status: "archived" });
  }
  await setCampaignsLocal(camps.filter((_, i) => res[i].ok), "archived");
  const bad = res.filter((r) => !r.ok);
  if (bad.length) {
    const msg = `${bad.length} of ${camps.length} campaigns not archived: ${(bad[0] as { error: string }).error}`;
    await setLaunch(id, { error: msg });
    return { status: "failed", message: msg, launch: await sbsdLaunchView(id), tokenRejected: tokenGone };
  }
  await setLaunch(id, { status: "archived", error: null, archived_at: new Date().toISOString() });
  return { status: "archived", message: null, launch: await sbsdLaunchView(id) };
}

/* ===================== moderation ===================== */

/**
 * The SB ad's moderation as Amazon has it now: the ad's creativeStatus, and /moderation/results for the
 * estimate and any policy it broke. Stored on the launch. Read-only at Amazon.
 */
export async function checkModeration(id: string, opts: SbSdOpts = {}): Promise<SbSdResult> {
  const launch = await launchRow(id);
  if (launch.ad_type !== "SB") return { status: "blocked", message: "Only Sponsored Brands ads are moderated", launch: await sbsdLaunchView(id) };
  const ad = (await itemRows(id)).find((i) => i.kind === "sbAd" && i.amazon_id);
  if (!ad) return { status: "blocked", message: "The ad wasn't created", launch: await sbsdLaunchView(id) };
  const s = await session(opts);
  if ("error" in s) return { status: "blocked", message: s.error, launch: await sbsdLaunchView(id), tokenRejected: s.tokenRejected };
  const live = (await sbsdList(s.sp, "sbAds", { ids: [ad.amazon_id!] })).get(ad.amazon_id!);
  const creativeStatus = (live?.creative as { creativeStatus?: string } | undefined)?.creativeStatus ?? (live?.servingStatus as string | undefined) ?? null;
  let result: Record<string, unknown> | null = null;
  try {
    const r = await call(s.sp, "POST", "/moderation/results", "application/vnd.moderationresultsrequest.v4.1+json", {
      adProgramType: launch.input.adType === "SB" && launch.input.format === "video" ? "SB_VIDEO" : "SB_PRODUCT_COLLECTION", id: ad.amazon_id, idType: "AD_ID", maxResults: 10,
    }, "application/vnd.moderationresultsresponse.v4.1+json");
    const list = ((r.json as { moderationResults?: Record<string, unknown>[] } | null)?.moderationResults ?? []);
    result = list[0] ?? null;
  } catch (e) {
    if (e instanceof AdsApiError && e.status === 401) throw e;
    // The ad's own status still says where it is.
  }
  const moderation = readModeration(creativeStatus, result);
  await setLaunch(id, { moderation, moderation_checked_at: new Date().toISOString() });
  return { status: "checked", message: null, launch: await sbsdLaunchView(id) };
}

/* ===================== brands, assets ===================== */

export async function brands(opts: SbSdOpts = {}): Promise<{ brands: { brandId: string; brandEntityId: string; name: string }[]; error: string | null }> {
  const s = await session(opts);
  if ("error" in s) return { brands: [], error: s.error };
  try { return { brands: await listBrands(s.sp), error: null }; }
  catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    return { brands: [], error: (e as Error).message };
  }
}

/** Width and height of a PNG or JPEG from its bytes (null when it isn't one). */
export function imageSize(buf: Uint8Array): { width: number; height: number } | null {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    return { width: v.getUint32(16), height: v.getUint32(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      const len = (buf[i + 2] << 8) | buf[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: (buf[i + 5] << 8) | buf[i + 6], width: (buf[i + 7] << 8) | buf[i + 8] };
      i += 2 + len;
    }
  }
  return null;
}

/** An MP4/MOV's frame size (the video track's tkhd) and length (mvhd), when its header is near the start. */
export function videoInfo(buf: Uint8Array): { width: number | null; height: number | null; seconds: number | null } {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const find = (tag: string, from = 0) => { for (let i = from; i + 8 < buf.length; i++) if (buf[i] === tag.charCodeAt(0) && buf[i + 1] === tag.charCodeAt(1) && buf[i + 2] === tag.charCodeAt(2) && buf[i + 3] === tag.charCodeAt(3)) return i; return -1; };
  let seconds: number | null = null, width: number | null = null, height: number | null = null;
  const mv = find("mvhd");
  if (mv >= 0 && mv + 32 < buf.length) {
    const ver = buf[mv + 4];
    const scale = ver === 1 ? v.getUint32(mv + 24) : v.getUint32(mv + 16);
    const dur = ver === 1 ? Number(v.getBigUint64(mv + 28)) : v.getUint32(mv + 20);
    if (scale > 0) seconds = dur / scale;
  }
  for (let at = find("tkhd"); at >= 0; at = find("tkhd", at + 4)) {
    const ver = buf[at + 4];
    const off = at + 4 + (ver === 1 ? 88 : 76);
    if (off + 8 > buf.length) break;
    const w = v.getUint32(off) / 65536, h = v.getUint32(off + 4) / 65536;
    if (w > 0 && h > 0) { width = Math.round(w); height = Math.round(h); break; }
  }
  return { width, height, seconds };
}

export interface AssetRow { id: string; kind: "logo" | "video" | "image"; name: string; mime: string; bytes: number; width: number | null; height: number | null; amazon_asset_id: string | null; amazon_version: string | null; status: string; error: string | null; created_at: string }

/**
 * A logo or video checked against Amazon's rules, then put in the advertiser's asset library: an upload URL,
 * the bytes to it, then registered for the brand. Stored in ads_assets with Amazon's "assetId:version".
 */
export async function uploadAsset(file: { name: string; mime: string; path: string; size: number }, kind: "logo" | "video", brandEntityId: string, opts: SbSdOpts = {}): Promise<{ asset: AssetRow | null; problems: string[] }> {
  const dims = kind === "logo" ? imageSize(await readSlice(file.path, 0, Math.min(file.size, LOGO_RULES.maxBytes + 1))) : await videoInfoOf(file.path, file.size);
  const seconds = kind === "video" ? (dims as { seconds: number | null }).seconds : null;
  const problems = assetProblems(kind, { mime: file.mime, bytes: file.size, width: dims?.width ?? null, height: dims?.height ?? null, seconds });
  if (!brandEntityId) problems.push("Choose your brand first: the asset is registered for it");
  if (problems.length) return { asset: null, problems };
  const s = await session(opts);
  if ("error" in s) return { asset: null, problems: [s.error] };
  const d = db();
  const row = must(await d.from("ads_assets").insert({ kind, name: file.name.slice(0, 200), mime: file.mime, bytes: file.size, width: dims?.width ?? null, height: dims?.height ?? null, status: "uploaded" }).select("*").single(), "asset") as AssetRow;
  try {
    const up = await call(s.sp, "POST", "/assets/upload", "application/json", { fileName: file.name }, "application/json");
    const url = (up.json as { url?: string } | null)?.url;
    if (!url) throw new Error("Amazon gave no upload address");
    // Streamed from the temp file: never the whole video in memory.
    const body = Readable.toWeb(createReadStream(file.path)) as unknown as BodyInit;
    const put = await (opts.f ?? fetch)(url, { method: "PUT", body, headers: { "Content-Type": file.mime, "Content-Length": String(file.size) }, duplex: "half" } as RequestInit);
    if (!put.ok) throw new Error(`The upload was refused (${put.status})`);
    const reg = await call(s.sp, "POST", "/assets/register", "application/json", {
      url, name: file.name, assetType: kind === "logo" ? "IMAGE" : "VIDEO", assetSubTypeList: [kind === "logo" ? "LOGO" : "BACKGROUND_VIDEO"],
      associatedSubEntityList: [{ brandEntityId }],
    }, "application/json");
    const j = (reg.json ?? {}) as { assetId?: string; versionId?: string };
    if (!j.assetId) throw new Error("Amazon didn't register the asset");
    const done = must(await d.from("ads_assets").update({ amazon_asset_id: j.assetId, amazon_version: j.versionId ?? null, status: "registered", error: null }).eq("id", row.id).select("*").single(), "asset") as AssetRow;
    return { asset: done, problems: [] };
  } catch (e) {
    if (isTokenRejected(e)) await markNeedsReconnect((e as Error).message);
    must(await d.from("ads_assets").update({ status: "failed", error: (e as Error).message.slice(0, 1000) }).eq("id", row.id), "asset");
    return { asset: null, problems: [isTokenRejected(e) ? TOKEN_MSG : (e as Error).message] };
  }
}

async function readSlice(path: string, start: number, length: number): Promise<Uint8Array> {
  const fh = await open(path, "r");
  try {
    const buf = new Uint8Array(Math.max(0, length));
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

/** A video's size and length from its header: the moov box is at the start (fast start) or at the end of the file. */
async function videoInfoOf(path: string, size: number) {
  const SLICE = 4 * 1024 * 1024;
  const head = videoInfo(await readSlice(path, 0, Math.min(size, SLICE)));
  if (head.width != null && head.seconds != null) return head;
  const tail = videoInfo(await readSlice(path, Math.max(0, size - SLICE), Math.min(size, SLICE)));
  return { width: head.width ?? tail.width, height: head.height ?? tail.height, seconds: head.seconds ?? tail.seconds };
}

/** Largest upload taken, by kind: a little over Amazon's limit, so the rule check (not a cut-off stream) says what's wrong. */
export const UPLOAD_MAX = { logo: 5 * 1024 * 1024, video: 510 * 1024 * 1024 } as const;
let uploading = false;

/**
 * One upload at a time: the request body streamed to a temp file (refused past `max` bytes), checked, streamed on to
 * Amazon, and the file deleted whatever happens. Another upload while one runs is refused ("busy").
 */
export async function uploadAssetStream(stream: ReadableStream<Uint8Array> | null, meta: { name: string; mime: string; kind: "logo" | "video"; brandEntityId: string }, opts: SbSdOpts = {}): Promise<{ asset: AssetRow | null; problems: string[]; busy?: boolean }> {
  if (uploading) return { asset: null, problems: ["Another upload is running: try again when it's finished"], busy: true };
  if (!stream) return { asset: null, problems: ["Choose a file"] };
  uploading = true;
  const path = join(tmpdir(), `ws-asset-${randomUUID()}`);
  try {
    const size = await streamToFile(stream, path, UPLOAD_MAX[meta.kind]);
    if (size == null) return { asset: null, problems: [meta.kind === "logo" ? "The logo is over 1 MB" : "The video is over 500 MB"] };
    return await uploadAsset({ name: meta.name, mime: meta.mime, path, size }, meta.kind, meta.brandEntityId, opts);
  } finally {
    uploading = false;
    await rm(path, { force: true });
  }
}

/** Writes the stream to `path`; null (and stops reading) once it passes `max` bytes. */
export async function streamToFile(stream: ReadableStream<Uint8Array>, path: string, max: number): Promise<number | null> {
  let size = 0;
  const out = createWriteStream(path);
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel().catch(() => {}); return null; }
      if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    return size;
  } finally {
    await new Promise<void>((r) => out.end(() => r()));
  }
}

/** The asset as an SB ad wants it: "assetId:version". */
export const assetRef = (a: Pick<AssetRow, "amazon_asset_id" | "amazon_version">) => (a.amazon_version ? `${a.amazon_asset_id}:${a.amazon_version}` : String(a.amazon_asset_id));

export async function assets(): Promise<AssetRow[]> {
  return must(await db().from("ads_assets").select("*").order("created_at", { ascending: false }).limit(50), "assets") as AssetRow[];
}

/* ===================== reading ===================== */

async function launchRow(id: string): Promise<Row> {
  const r = must(await db().from("ads_launches").select("*").eq("id", id).maybeSingle(), "launch") as Row | null;
  if (!r || (r.ad_type !== "SB" && r.ad_type !== "SD")) throw new Error("No such Sponsored Brands or Display launch");
  return r;
}
async function itemRows(id: string): Promise<ItemRow[]> {
  return (must(await db().from("ads_launch_items").select("*").eq("launch_id", id), "launch items") as ItemRow[]).sort((a, b) => a.seq - b.seq);
}
function view(l: Row, items: ItemRow[]): SbSdLaunchView {
  return {
    ...l, items, total: items.length,
    created: items.filter((i) => i.status === "created" || i.status === "archived").length,
    failed: items.filter((i) => i.status === "error" || i.status === "unknown").length,
    dailyBudget: Math.round(items.filter((i) => SBSD_KIND[i.kind].step === 0).reduce((a, i) => a + Number(i.body.budget ?? 0), 0) * 100) / 100,
  };
}
export async function sbsdLaunchView(id: string): Promise<SbSdLaunchView> {
  return view(await launchRow(id), await itemRows(id));
}
export async function sbsdLaunches(limit = 30): Promise<SbSdLaunchView[]> {
  const rows = must(await db().from("ads_launches").select("*").in("ad_type", ["SB", "SD"]).order("created_at", { ascending: false }).limit(limit), "launches") as Row[];
  if (!rows.length) return [];
  const items = must(await db().from("ads_launch_items").select("*").in("launch_id", rows.map((r) => r.id)), "launch items") as ItemRow[];
  return rows.map((r) => view(r, items.filter((i) => i.launch_id === r.id).sort((a, b) => a.seq - b.seq)));
}
