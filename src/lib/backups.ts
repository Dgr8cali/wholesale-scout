/**
 * Backups (Step 8.0): the server's nightly runs report here (infra/backup/*.sh → /api/cron/backup-report).
 * Pure: which runs are a problem today. The watchdog emails them (notify kind "backups") and Today shows them.
 *
 * - r2: the nightly restic backup to Cloudflare R2 (encrypted, offsite).
 * - local: the same dump set kept on the server's own disk for 7 days (fast restores, not offsite).
 * - restore_test: the monthly restore of the newest R2 snapshot into a scratch Postgres container.
 */
export const BACKUP_KINDS = ["r2", "local", "restore_test"] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];
export type BackupStatus = "ok" | "warning" | "failed";
export const BACKUP_LABEL: Record<BackupKind, string> = { r2: "Offsite backup (R2)", local: "Local backup copy", restore_test: "Restore test" };

/** A backup older than this is a problem (a missed night plus slack). */
export const BACKUP_STALE_H = 36;
/** The monthly restore test is overdue after this many days. */
export const RESTORE_STALE_DAYS = 35;

export interface BackupRun {
  kind: BackupKind; status: BackupStatus; startedAt: string; finishedAt: string;
  message: string | null; snapshot: string | null; bytesAdded: number | null; totalBytes: number | null; durationS: number | null;
}
export interface BackupProblem { key: string; kind: BackupKind; title: string; why: string; since: string }

const hoursSince = (iso: string, now: Date) => (now.getTime() - Date.parse(iso)) / 3_600_000;
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

/**
 * The problems in the latest runs: a failed latest run, a newest good backup older than 36 hours (or none at all),
 * a failed or overdue restore test. `runs` may hold any runs; each kind's newest decides. Pure.
 */
export function backupProblems(runs: BackupRun[], now: Date): BackupProblem[] {
  const out: BackupProblem[] = [];
  for (const kind of BACKUP_KINDS) {
    const mine = runs.filter((r) => r.kind === kind).sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
    const latest = mine[0];
    const lastGood = mine.find((r) => r.status !== "failed");
    const label = BACKUP_LABEL[kind];
    if (latest?.status === "failed") {
      out.push({ key: `${kind}:failed:${latest.finishedAt}`, kind, since: latest.finishedAt, title: `${label} failed`,
        why: `${label} failed at ${when(latest.finishedAt)} UK: ${latest.message ?? "no message"}.${lastGood ? ` The last good one was ${when(lastGood.finishedAt)}.` : ""}` });
      continue;
    }
    const staleH = kind === "restore_test" ? RESTORE_STALE_DAYS * 24 : BACKUP_STALE_H;
    if (!lastGood) {
      out.push({ key: `${kind}:none`, kind, since: now.toISOString(), title: kind === "restore_test" ? "No restore test yet" : `No ${label.toLowerCase()} yet`,
        why: kind === "restore_test" ? "No backup has been restored and checked yet." : `No ${label.toLowerCase()} has been recorded.` });
    } else if (hoursSince(lastGood.finishedAt, now) > staleH) {
      out.push({ key: `${kind}:stale:${lastGood.finishedAt}`, kind, since: lastGood.finishedAt,
        title: kind === "restore_test" ? "The monthly restore test is overdue" : `${label} is out of date`,
        why: `The newest ${kind === "restore_test" ? "good restore test" : "good backup"} finished ${when(lastGood.finishedAt)} UK, more than ${kind === "restore_test" ? `${RESTORE_STALE_DAYS} days` : `${BACKUP_STALE_H} hours`} ago.` });
    }
  }
  return out;
}

/** The report body the server's scripts send; anything else is refused. Pure. */
export function parseBackupReport(b: unknown): Omit<BackupRun, "durationS"> & { durationS: number | null; detail: Record<string, unknown> | null } {
  const x = (b ?? {}) as Record<string, unknown>;
  const kind = String(x.kind ?? "") as BackupKind;
  if (!BACKUP_KINDS.includes(kind)) throw new Error(`kind must be one of ${BACKUP_KINDS.join(", ")}`);
  const status = String(x.status ?? "") as BackupStatus;
  if (!["ok", "warning", "failed"].includes(status)) throw new Error("status must be ok, warning or failed");
  const time = (v: unknown, what: string) => { const s = String(v ?? ""); if (!Number.isFinite(Date.parse(s))) throw new Error(`${what} must be a date`); return new Date(s).toISOString(); };
  const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const startedAt = time(x.startedAt, "startedAt"), finishedAt = time(x.finishedAt, "finishedAt");
  return {
    kind, status, startedAt, finishedAt,
    message: x.message == null ? null : String(x.message).slice(0, 500),
    snapshot: x.snapshot == null ? null : String(x.snapshot).slice(0, 80),
    bytesAdded: num(x.bytesAdded), totalBytes: num(x.totalBytes),
    durationS: num(x.durationS) ?? Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000),
    detail: x.detail && typeof x.detail === "object" ? (x.detail as Record<string, unknown>) : null,
  };
}
