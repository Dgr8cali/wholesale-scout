import "server-only";
import { AdsApiError } from "../adsapi/client";
import { SpApiError } from "../spapi/client";
import type { JobName, JobOutcome, JobStatus } from "../jobStatus";
import { db, must } from "./db";
import { redact } from "./secrets";

/** Amazon's HTTP status, own code and message from an error (no token or secret in it). */
export function errorInfo(e: unknown): { httpStatus: number | null; amazonCode: string | null; message: string } {
  const message = redact(e instanceof Error ? e.message : String(e)).slice(0, 300);
  if (e instanceof AdsApiError) return { httpStatus: e.status, amazonCode: e.code ?? null, message };
  if (e instanceof SpApiError) {
    const b = e.body as { errors?: { code?: string }[] } | undefined;
    return { httpStatus: e.status, amazonCode: b?.errors?.[0]?.code ?? null, message };
  }
  return { httpStatus: null, amazonCode: null, message };
}

export interface Tick {
  outcome: JobOutcome; httpStatus?: number | null; amazonCode?: string | null; message?: string | null; detail?: string | null;
  /** Retries: the count so far and when the next is (a 429/5xx). Any other outcome resets the count. */
  retries?: number; nextRetryAt?: string | null;
}

/** Store a tick's outcome on the job's row. Never throws (a log write mustn't stop the job). */
export async function recordTick(job: JobName, t: Tick, now = new Date()): Promise<void> {
  const row = {
    job, last_tick_at: now.toISOString(), outcome: t.outcome, http_status: t.httpStatus ?? null, amazon_code: t.amazonCode ?? null,
    message: t.message ? redact(t.message).slice(0, 300) : null, detail: t.detail ?? null,
    retries: t.outcome === "retrying" ? t.retries ?? 1 : t.retries ?? 0, next_retry_at: t.nextRetryAt ?? null, // a retry, or the next daily try of a week Amazon hasn't published
    updated_at: now.toISOString(),
  };
  await db().from("amazon_job_status").upsert(row, { onConflict: "job" }).then(() => undefined, () => undefined);
}

/** Only the tick time (a tick that waits on a retry keeps the outcome, code and message it's waiting on). */
export async function touchTick(job: JobName, now = new Date()): Promise<void> {
  await db().from("amazon_job_status").update({ last_tick_at: now.toISOString(), updated_at: now.toISOString() }).eq("job", job).then(() => undefined, () => undefined);
}

interface Row { job: JobName; last_tick_at: string | null; outcome: JobStatus["outcome"]; http_status: number | null; amazon_code: string | null; message: string | null; retries: number | null; next_retry_at: string | null; detail: string | null }
const toStatus = (r: Row): JobStatus => ({ job: r.job, lastTickAt: r.last_tick_at, outcome: r.outcome, httpStatus: r.http_status, amazonCode: r.amazon_code, message: r.message, retries: r.retries ?? 0, nextRetryAt: r.next_retry_at, detail: r.detail });

export async function jobStatus(job: JobName): Promise<JobStatus | null> {
  const r = await db().from("amazon_job_status").select("*").eq("job", job).maybeSingle();
  return r.error || !r.data ? null : toStatus(r.data as Row);
}
export async function jobStatuses(): Promise<JobStatus[]> {
  const r = await db().from("amazon_job_status").select("*");
  return r.error ? [] : must(r, "job status").map((x: Row) => toStatus(x));
}
