/**
 * Weekly Amazon jobs' tick outcomes (Step 7.9a): every scheduled tick stores what happened, with Amazon's
 * HTTP status, code and message, and any 429/5xx retry with its count and the next retry time. Pure: the
 * UI and the server both use it.
 */
export type JobName = "market_share" | "brand_analytics" | "keyword_recs";
export type JobOutcome = "requested" | "waiting" | "done" | "failed" | "retrying" | "idle";
export const JOB_LABEL: Record<JobName, string> = { market_share: "Impression share (Ads API v1)", brand_analytics: "Brand Analytics", keyword_recs: "Keyword recommendations" };

export interface JobStatus {
  job: JobName; lastTickAt: string | null; outcome: JobOutcome | null;
  httpStatus: number | null; amazonCode: string | null; message: string | null;
  retries: number; nextRetryAt: string | null; detail: string | null;
}

/** Retry delay after a 429/5xx: Amazon's Retry-After when given, else 1, 2, 4 … minutes, capped at an hour. */
export const retryDelayS = (retries: number, retryAfterS?: number | null) => Math.min(3600, Math.max(retryAfterS ?? 0, 60 * 2 ** Math.max(0, retries - 1)));

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });
const when = (iso: string, now: Date) => (day(iso) === day(now.toISOString()) ? time(iso) : `${day(iso)} ${time(iso)}`);

/** One line for a status line: "Last check 23:41: failed (400 / 400016): fields must … · week of 6 Dec". */
export function jobLine(s: JobStatus | null, now = new Date()): string {
  if (!s || !s.lastTickAt || !s.outcome) return "Not run yet.";
  const amazon = s.httpStatus ? ` (${s.httpStatus}${s.amazonCode ? ` / ${s.amazonCode}` : ""})` : "";
  const msg = s.message ? `: ${s.message}` : "";
  const retry = s.outcome === "retrying" ? ` Retry ${s.retries}${s.nextRetryAt ? `, next at ${when(s.nextRetryAt, now)}` : ""}.`
    : s.nextRetryAt ? ` Next try ${when(s.nextRetryAt, now)}.` : "";
  return `Last check ${when(s.lastTickAt, now)}: ${s.outcome}${amazon}${msg}${s.detail ? ` · ${s.detail}` : ""}.${retry}`.replace(/\.\./g, ".");
}
