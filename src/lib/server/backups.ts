import "server-only";
/**
 * Backups (Step 8.0), the server side: store each run the server's scripts report, give Today its lines and
 * email a problem (notify kind "backups": straight to ALERT_EMAIL_TO, once a day per problem until it's fixed).
 * The backups themselves run outside the app (infra/backup, user systemd timers); see docs/RESTORE.md.
 */
import { BACKUP_LABEL, backupProblems, parseBackupReport, type BackupProblem, type BackupRun } from "../backups";
import { db, must } from "./db";
import { notify } from "./notify";

interface Row { kind: BackupRun["kind"]; status: BackupRun["status"]; started_at: string; finished_at: string; message: string | null; snapshot: string | null; bytes_added: number | null; total_bytes: number | null; duration_s: number | null }
const toRun = (r: Row): BackupRun => ({ kind: r.kind, status: r.status, startedAt: r.started_at, finishedAt: r.finished_at, message: r.message, snapshot: r.snapshot, bytesAdded: r.bytes_added == null ? null : Number(r.bytes_added), totalBytes: r.total_bytes == null ? null : Number(r.total_bytes), durationS: r.duration_s });

export async function recordBackupRun(body: unknown): Promise<{ id: number }> {
  const r = parseBackupReport(body);
  const res = must(await db().from("backup_runs").insert({
    kind: r.kind, status: r.status, started_at: r.startedAt, finished_at: r.finishedAt, duration_s: r.durationS,
    message: r.message, snapshot: r.snapshot, bytes_added: r.bytesAdded, total_bytes: r.totalBytes, detail: r.detail,
  }).select("id").single(), "backup run") as { id: number };
  return { id: res.id };
}

/** The newest runs of each kind (enough to find the last good one). Null before the migration. */
export async function recentBackupRuns(): Promise<BackupRun[] | null> {
  const r = await db().from("backup_runs").select("kind, status, started_at, finished_at, message, snapshot, bytes_added, total_bytes, duration_s").order("finished_at", { ascending: false }).limit(200);
  if (r.error) return null;
  return (r.data as Row[]).map(toRun);
}

/** Today's backup lines: null before the migration (no line about a feature not set up). */
export async function backupFacts(now = new Date()): Promise<BackupProblem[] | null> {
  const runs = await recentBackupRuns();
  return runs == null ? null : backupProblems(runs, now);
}

/** The watchdog's tick: email each problem, once a day per problem while it lasts. */
export async function advanceBackups(opts: { now?: Date } = {}): Promise<{ problems: number; emailed: number } | { state: "not configured" }> {
  const now = opts.now ?? new Date();
  const problems = await backupFacts(now);
  if (problems == null) return { state: "not configured" };
  let emailed = 0;
  for (const p of problems) {
    // "None recorded yet" is the state between deploying this and the first run: Today shows it, no email.
    // Once a run exists, a failure or a missed night (36 h) is emailed.
    if (p.key.endsWith(":none")) continue;
    const r = await notify("backups", {
      subject: p.title,
      text: `${p.why}\n\nWhat to do: docs/RESTORE.md (Checking a backup). Logs on the server: journalctl --user -u ws-backup -u ws-restore-test --since -2d`,
      html: `<p>${esc(p.why)}</p><p>What to do: <code>docs/RESTORE.md</code> (Checking a backup). Logs on the server: <code>journalctl --user -u ws-backup -u ws-restore-test --since -2d</code></p>`,
    }, { dedupeKey: `backups:${p.key}`, dedupeHours: 24, now, urgent: true });
    if (r.state === "sent") emailed++;
  }
  return { problems: problems.length, emailed };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export { BACKUP_LABEL };
