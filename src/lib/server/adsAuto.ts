import "server-only";
/**
 * Automatic applying (scheduled runs). Everything is off by default, at three levels:
 * - the Apply kill switch (ads_settings.applyEnabled) blocks every send, manual or automatic;
 * - the master Auto-apply switch (ads_settings.autoApplyEnabled) allows scheduled runs at all;
 * - each product's own switch (ads_products.auto_apply) and its days (auto_apply_days, ISO weekdays).
 * Only proposals from rules set to Auto are applied; rules in Propose keep waiting for review.
 *
 * The watchdog calls advanceAutoApply every minute. On a day a product is due: from 06:45 UK
 * (once the daily Ads pull has finished, or 08:00 at the latest) the rules run again; from 07:00 the
 * run applies, product by product, through applyProposals (the same limits, change log, undo and
 * record refresh as Apply now), with two more guards: a live value that differs from WS's record is
 * skipped as "changed elsewhere", and anything WS changed in the last 7 days is left to cool off.
 * 3+ API errors or a rejected token stop the run and switch Auto-apply off, with the reason shown.
 */
import { changesAdType } from "../ads/adType";
import { ukDate, ukMinutes } from "../adsapi/reports";
import type { BulkChange } from "../ads/bulk";
import { connectionStatus, NOT_SHARED_MSG } from "./adsConnection";
import { applyProposals, applySettings, TOKEN_MSG, type ApplyOpts, type ItemStatus, type ProposalResult } from "./adsApply";
import { refreshProposals, rulesConfig } from "./adsRules";
import { chunks, db, must } from "./db";
import { appUrl, emailConfigured, escapeHtml } from "./email";

/** Proposal groups that are proposals only: Apply now, never Auto (Reverse ASIN, Step 7.7; Market share, Step 7.9). */
export const PROPOSE_ONLY_GROUPS = new Set(["Reverse ASIN", "Market share"]);
import { notify, notifySystem } from "./notify";

const DAY = 86_400_000;
const LEASE_MS = 10 * 60_000;
export const REFRESH_AT = 6 * 60 + 45;
export const RUN_AT = 7 * 60;
/** If the pull is still running at 08:00, the rules run on what's there. */
const PULL_WAIT_UNTIL = 8 * 60;
/** No run starts after noon (the server was down at 07:00): the next due day runs instead. */
const RUN_UNTIL = 12 * 60;
export const COOLING_DAYS = 7;
export const MAX_ERRORS = 3;
const iso = (d: Date) => d.toISOString();

/** ISO weekday (1 = Monday … 7 = Sunday) in the UK, whatever the server's zone or summer time. */
export function ukWeekday(now: Date = new Date()): number {
  const w = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short" }).format(now);
  return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(w) + 1;
}

export interface AutoCounts { applied: number; stale: number; changed_elsewhere: number; cooling: number; limit: number; cap: number; other: number; errors: number }
export interface AutoProduct extends AutoCounts {
  asin: string; title: string | null;
  /** Not run: the run stopped before this product. */
  notRun?: boolean;
  proposals: { proposalId: string; rule: string; label: string; status: ItemStatus | "not run"; message: string | null }[];
}
export interface AutoRun {
  id: string; run_at: string; finished_at: string | null;
  status: "done" | "stopped" | "skipped"; reason: string | null;
  change_run_id: string | null; products: AutoProduct[]; emailed: boolean;
}

interface State { rules_refreshed_on: string | null; last_run_on: string | null; off_reason: string | null; off_at: string | null; lease_until: string | null }

async function state(): Promise<State> {
  const r = must(await db().from("ads_auto_state").select("rules_refreshed_on, last_run_on, off_reason, off_at, lease_until").eq("id", 1).maybeSingle(), "auto state") as State | null;
  return r ?? { rules_refreshed_on: null, last_run_on: null, off_reason: null, off_at: null, lease_until: null };
}
async function patchState(p: Partial<State>) {
  must(await db().from("ads_auto_state").upsert({ id: 1, ...p, updated_at: iso(new Date()) }, { onConflict: "id" }), "auto state");
}
async function claim(now: Date): Promise<boolean> {
  const s = await state();
  if (s.lease_until && Date.parse(s.lease_until) > now.getTime()) return false;
  await patchState({ lease_until: iso(new Date(now.getTime() + LEASE_MS)) });
  return true;
}

/** Switch the master off by itself, with why (shown in Ad settings and Auto runs). */
async function switchOff(reason: string, now: Date) {
  must(await db().from("ads_settings").upsert({ key: "autoApplyEnabled", value: 0, updated_at: iso(now) }, { onConflict: "key" }), "auto off");
  await patchState({ off_reason: reason, off_at: iso(now) });
  await notifySystem("auto-off", "Ads auto-apply switched itself off", `Auto-apply switched itself off: ${reason}. Nothing more is applied on a schedule until you switch it on again.`, "/ads/automation?tab=settings");
}

/** Products due today: their own switch on and today (UK) one of their days. */
async function dueProducts(now: Date): Promise<{ asin: string; title: string | null }[]> {
  const res = await db().from("ads_products").select("asin, title, auto_apply, auto_apply_days").eq("auto_apply", true);
  if (res.error) return []; // before the migration
  const day = ukWeekday(now);
  return ((res.data ?? []) as { asin: string; title: string | null; auto_apply: boolean; auto_apply_days: number[] | null }[])
    .filter((p) => p.auto_apply && (p.auto_apply_days ?? [6]).map(Number).includes(day))
    .map((p) => ({ asin: p.asin, title: p.title }))
    .sort((a, b) => a.asin.localeCompare(b.asin));
}

/** Everything WS changed at Amazon in the last N days (applies and undos; not dayparting's temporary moves, which go back to the base): "keywords:<id>", … */
export async function coolingSet(now: Date, days = COOLING_DAYS): Promise<Set<string>> {
  const rows = must(await db().from("ads_change_log").select("entity_type, entity_id").eq("api_status", "applied").neq("source", "dayparting").gte("applied_at", iso(new Date(now.getTime() - days * DAY))).in("entity_type", ["keywords", "targets", "campaigns"]), "recent changes") as { entity_type: string; entity_id: string | null }[];
  return new Set(rows.filter((r) => r.entity_id).map((r) => `${r.entity_type}:${r.entity_id}`));
}

const blank = (): AutoCounts => ({ applied: 0, stale: 0, changed_elsewhere: 0, cooling: 0, limit: 0, cap: 0, other: 0, errors: 0 });

/** A proposal's result, in the run summary's buckets. */
function bucket(r: ProposalResult): keyof AutoCounts {
  switch (r.status) {
    case "applied": return "applied";
    case "stale": return "stale";
    case "changed_elsewhere": return "changed_elsewhere";
    case "cooling": return "cooling";
    case "waiting": return "limit";
    case "blocked": return /budget|cap\b/i.test(r.message ?? "") ? "cap" : /limit|changes is more than/i.test(r.message ?? "") ? "limit" : "other";
    default: return "errors";
  }
}

/** API errors in a product's results: each failed item, and each distinct failure before anything was sent. */
function apiErrors(results: ProposalResult[]): number {
  const items = results.reduce((a, r) => a + r.items.filter((i) => i.status === "error").length, 0);
  const before = new Set(results.filter((r) => r.status === "error" && !r.items.length).map((r) => r.message ?? ""));
  return items + before.size;
}

const describeLabel = (changes: BulkChange[] | null, rule: string) => {
  const c = changes?.[0];
  if (!c) return rule.replace(/_/g, " ");
  const t = (c as { text?: string }).text;
  return t ? `${rule.replace(/_/g, " ")}: ${t}` : rule.replace(/_/g, " ");
};

interface Deps { f?: typeof fetch; sleep?: (ms: number) => Promise<void>; refresh?: () => Promise<unknown> }

/**
 * One scheduled run now (the schedule decides when): every due product's Auto-rule proposals,
 * through applyProposals with the clash guards. Records an ads_auto_runs row and emails it.
 */
export async function runAuto(now: Date = new Date(), deps: Deps = {}): Promise<AutoRun | null> {
  const settings = await applySettings();
  if (!settings.autoEnabled) return null; // master off: no scheduled run at all
  const due = await dueProducts(now);
  if (!due.length) return null;
  const record = async (status: AutoRun["status"], reason: string | null, products: AutoProduct[], changeRunId: string | null) => {
    const row = { run_at: iso(now), finished_at: iso(new Date()), status, reason, change_run_id: changeRunId, products, emailed: false };
    const ins = must(await db().from("ads_auto_runs").insert(row).select("id").single(), "auto run") as { id: string };
    const run: AutoRun = { id: ins.id, ...row };
    run.emailed = await emailSummary(run);
    if (run.emailed) must(await db().from("ads_auto_runs").update({ emailed: true }).eq("id", run.id), "auto run emailed");
    return run;
  };
  const empty = (p: { asin: string; title: string | null }): AutoProduct => ({ ...p, ...blank(), proposals: [] });
  if (!settings.enabled) return record("skipped", "The Apply kill switch is off (Rules → Ad settings → Apply): nothing was sent", due.map(empty), null);

  const rules = await rulesConfig();
  const auto = Object.entries(rules).filter(([, r]) => r.enabled && r.mode === "auto").map(([id]) => id);
  if (!auto.length) return record("skipped", "No rule is set to Auto (Rules): proposals from rules in Propose wait for review", due.map(empty), null);

  const rows: { id: string; rule: string; asin: string | null; status: string; changes: BulkChange[] | null; grp?: string | null }[] = [];
  for (const c of chunks(due.map((p) => p.asin))) if (c.length) rows.push(...(must(await db().from("ads_proposals").select("id, rule, asin, status, changes, grp").in("asin", c).in("status", ["open", "approved"]).in("rule", auto).order("created_at"), "auto proposals") as typeof rows));

  const cooling = await coolingSet(now);
  const changeRunId = crypto.randomUUID();
  const products: AutoProduct[] = [];
  let errors = 0, stopReason: string | null = null, stayOn = false;
  for (const p of due) {
    // Sponsored Brands and Display proposals are never applied automatically: Apply now only.
    // A goal's own proposals (Defend's campaign, Clear stock's pause-all) are proposals only: never applied automatically.
    // Reverse ASIN's keyword proposals (Step 7.7) and Market share's (Step 7.9) are proposals only too: Apply now, never Auto.
    const mine = rows.filter((r) => r.asin === p.asin && (r.changes?.length ?? 0) > 0 && changesAdType(r.changes ?? []) === "SP" && !(r.grp ?? "").startsWith("Goal:") && !PROPOSE_ONLY_GROUPS.has(r.grp ?? ""));
    const prod = empty(p);
    products.push(prod);
    const label = new Map(mine.map((r) => [r.id, describeLabel(r.changes, r.rule)]));
    if (stopReason) {
      prod.notRun = true;
      prod.proposals = mine.map((r) => ({ proposalId: r.id, rule: r.rule, label: label.get(r.id)!, status: "not run", message: "Not run: the run stopped before this product" }));
      continue;
    }
    if (!mine.length) continue;
    const opts: ApplyOpts = { f: deps.f, sleep: deps.sleep, source: "auto", runId: changeRunId, email: false, guards: { changedElsewhere: true, cooling, coolingDays: COOLING_DAYS }, stopAfterErrors: Math.max(1, MAX_ERRORS - errors) };
    const run = await applyProposals(mine.map((r) => r.id), opts);
    for (const r of run.results) {
      prod[bucket(r)]++;
      prod.proposals.push({ proposalId: r.proposalId, rule: r.rule, label: label.get(r.proposalId) ?? r.rule, status: r.status, message: r.message ?? r.items.find((i) => i.error)?.error ?? null });
    }
    errors += apiErrors(run.results);
    // Not shared, or not known: the run stops, but Auto-apply stays on and the next scheduled run tries again.
    if (run.refusal === "not_shared" || run.refusal === "unknown") { stopReason = run.results.find((r) => r.status === "error")?.message ?? run.results.flatMap((r) => r.items).find((i) => i.error)?.error ?? NOT_SHARED_MSG; stayOn = true; }
    else if (run.tokenRejected || run.results.some((r) => r.message === TOKEN_MSG)) stopReason = `${TOKEN_MSG}. Auto-apply was switched off.`;
    else if (errors >= MAX_ERRORS) stopReason = `${errors} API errors in this run, so it stopped and Auto-apply was switched off. Check the change log, then switch it on again.`;
  }
  if (stopReason) {
    if (!stayOn) await switchOff(stopReason, now);
    return record("stopped", stopReason, products, changeRunId);
  }
  return record("done", null, products, changeRunId);
}

/**
 * The watchdog's tick: refresh the rules after the daily pull (from 06:45), then run (from 07:00),
 * once a UK day, only while the master switch is on and a product is due today.
 */
export async function advanceAutoApply(now: Date = new Date(), deps: Deps = {}): Promise<{ step: string } | null> {
  const s0 = await state().catch(() => null);
  if (!s0) return null; // before the migration
  const today = ukDate(now), mins = ukMinutes(now);
  if (mins < REFRESH_AT || s0.last_run_on === today) return null;
  const settings = await applySettings();
  if (!settings.autoEnabled) return null;
  // The ad account isn't shared with WS: wait without using up today's run (the pulls' tick notices when it's back).
  if ((await connectionStatus()).notShared) return null;
  if (!(await dueProducts(now)).length) return null;
  if (!(await claim(now))) return { step: "busy" };
  try {
    const s = await state();
    if (s.rules_refreshed_on !== today) {
      if (mins < PULL_WAIT_UNTIL && await pullRunning(now)) return { step: "waiting for the daily pull" };
      try {
        await (deps.refresh ?? refreshProposals)();
      } catch (e) {
        await patchState({ rules_refreshed_on: today, last_run_on: today });
        await db().from("ads_auto_runs").insert({ run_at: iso(now), finished_at: iso(new Date()), status: "skipped", reason: `The rules couldn't run: ${(e as Error).message.slice(0, 300)}`, products: [] });
        return { step: "refresh failed" };
      }
      await patchState({ rules_refreshed_on: today });
      if (mins < RUN_AT) return { step: "rules refreshed" };
    }
    if (mins < RUN_AT) return null;
    await patchState({ last_run_on: today }); // once a day, even if the run throws
    if (mins >= RUN_UNTIL) {
      must(await db().from("ads_auto_runs").insert({ run_at: iso(now), finished_at: iso(new Date()), status: "skipped", reason: "Too late in the day to start (the 07:00 run didn't happen): the next due day runs", products: [] }), "auto run");
      return { step: "too late" };
    }
    const run = await runAuto(now, deps);
    return { step: run ? run.status : "nothing due" };
  } finally {
    await patchState({ lease_until: null });
  }
}

/** Whether today's daily Ads pull still has reports pending. */
async function pullRunning(now: Date): Promise<boolean> {
  const res = await db().from("ads_api_reports").select("id").eq("trigger", "daily").eq("status", "pending").gte("requested_at", iso(new Date(now.getTime() - 12 * 3600_000))).limit(1);
  return !res.error && (res.data ?? []).length > 0;
}

/* ===================== the list and the email ===================== */

export async function autoRuns(limit = 60): Promise<{ runs: AutoRun[]; autoEnabled: boolean; killSwitch: boolean; offReason: string | null; offAt: string | null; emailConfigured: boolean }> {
  const s = await applySettings();
  const res = await db().from("ads_auto_runs").select("*").order("run_at", { ascending: false }).limit(limit);
  return { runs: (res.error ? [] : res.data ?? []) as AutoRun[], autoEnabled: s.autoEnabled, killSwitch: s.enabled, offReason: s.autoOffReason, offAt: s.autoOffAt, emailConfigured: emailConfigured() };
}

const COUNT_LABEL: [keyof AutoCounts, string][] = [["applied", "applied"], ["stale", "stale"], ["changed_elsewhere", "changed elsewhere"], ["cooling", "cooling off"], ["limit", "limit"], ["cap", "budget cap"], ["other", "other"], ["errors", "errors"]];

/** "3 applied, 1 changed elsewhere" (zeros left out). */
export function countsText(c: AutoCounts): string {
  return COUNT_LABEL.filter(([k]) => c[k]).map(([k, l]) => `${c[k]} ${l}`).join(", ") || "nothing to apply";
}

export function summaryText(run: Pick<AutoRun, "status" | "reason" | "products" | "change_run_id">): { subject: string; text: string; html: string } {
  const total = blank();
  for (const p of run.products) for (const [k] of COUNT_LABEL) total[k] += p[k];
  const log = `${appUrl()}/ads/proposals?tab=log${run.change_run_id ? `&run=${run.change_run_id}` : ""}`;
  const head = run.status === "stopped" ? `Stopped: ${run.reason}` : run.status === "skipped" ? `Skipped: ${run.reason}` : countsText(total);
  const lines = run.products.map((p) => `${p.asin}${p.title ? ` (${p.title})` : ""}: ${p.notRun ? "not run" : countsText(p)}${p.proposals.filter((x) => x.status !== "applied").map((x) => `\n   - ${x.label}: ${x.message ?? x.status}`).join("")}`);
  return {
    subject: `Ads auto-apply: ${run.status === "done" ? countsText(total) : run.status}`,
    text: `${head}\n\n${lines.join("\n")}\n\nChange log (undo): ${log}`,
    html: `<p>${escapeHtml(head)}</p><ul>${run.products.map((p) => `<li><b>${escapeHtml(p.asin)}</b>${p.title ? ` ${escapeHtml(p.title)}` : ""}: ${escapeHtml(p.notRun ? "not run" : countsText(p))}${p.proposals.some((x) => x.status !== "applied") ? `<ul>${p.proposals.filter((x) => x.status !== "applied").map((x) => `<li>${escapeHtml(x.label)}: ${escapeHtml(x.message ?? x.status)}</li>`).join("")}</ul>` : ""}</li>`).join("")}</ul><p><a href="${escapeHtml(log)}">Change log (undo)</a></p>`,
  };
}

async function emailSummary(run: AutoRun): Promise<boolean> {
  const r = await notify("auto_run", summaryText(run));
  return r.state === "sent" || r.state === "queued";
}
