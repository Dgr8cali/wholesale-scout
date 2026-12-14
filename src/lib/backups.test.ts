import { describe, expect, it } from "vitest";
import { backupProblems, parseBackupReport, type BackupRun } from "./backups";

const NOW = new Date("2026-12-15T09:00:00Z");
const run = (over: Partial<BackupRun>): BackupRun => ({
  kind: "r2", status: "ok", startedAt: "2026-12-15T03:15:00Z", finishedAt: "2026-12-15T03:20:00Z",
  message: null, snapshot: "abcd1234", bytesAdded: 10, totalBytes: 100, durationS: 300, ...over,
});
const good = [run({}), run({ kind: "local" }), run({ kind: "restore_test", finishedAt: "2026-12-07T04:40:00Z" })];

describe("backupProblems", () => {
  it("recent good runs of each kind: no problem", () => {
    expect(backupProblems(good, NOW)).toEqual([]);
  });
  it("nothing recorded: one 'none' problem per kind", () => {
    expect(backupProblems([], NOW).map((p) => p.key)).toEqual(["r2:none", "local:none", "restore_test:none"]);
  });
  it("a failed latest run is a problem, naming the last good one", () => {
    const runs = [...good, run({ status: "failed", finishedAt: "2026-12-16T03:20:00Z", message: "restic: connection refused" })];
    const p = backupProblems(runs, new Date("2026-12-16T09:00:00Z"));
    expect(p).toHaveLength(1);
    expect(p[0].key).toBe("r2:failed:2026-12-16T03:20:00Z");
    expect(p[0].why).toContain("restic: connection refused");
    expect(p[0].why).toContain("The last good one was 15 Dec");
  });
  it("a warning counts as a good run", () => {
    expect(backupProblems([run({ status: "warning" }), ...good.slice(1)], NOW)).toEqual([]);
  });
  it("a backup older than 36 hours is stale; 35 hours isn't", () => {
    expect(backupProblems(good, new Date("2026-12-16T15:00:00Z"))).toEqual([]);
    const p = backupProblems(good, new Date("2026-12-16T16:00:00Z"));
    expect(p.map((x) => x.key)).toEqual(["r2:stale:2026-12-15T03:20:00Z", "local:stale:2026-12-15T03:20:00Z"]);
  });
  it("the restore test is overdue after 35 days", () => {
    expect(backupProblems([run({}), run({ kind: "local" }), run({ kind: "restore_test", finishedAt: "2026-11-09T04:40:00Z" })], NOW).map((p) => p.kind)).toEqual(["restore_test"]);
  });
  it("a failure after the restore test's success is reported", () => {
    const p = backupProblems([...good, run({ kind: "restore_test", status: "failed", finishedAt: "2026-12-14T04:40:00Z", message: "3 of 90 tables don't match" })], NOW);
    expect(p.map((x) => x.title)).toEqual(["Restore test failed"]);
  });
});

describe("parseBackupReport", () => {
  const body = { kind: "r2", status: "ok", startedAt: "2026-12-15T03:15:00+01:00", finishedAt: "2026-12-15T03:20:00+01:00", snapshot: "abcd1234", bytesAdded: 5, totalBytes: "100" };
  it("normalises dates to UTC and fills the duration", () => {
    const r = parseBackupReport(body);
    expect(r.startedAt).toBe("2026-12-15T02:15:00.000Z");
    expect(r.durationS).toBe(300);
    expect(r.totalBytes).toBe(100);
    expect(r.message).toBeNull();
    expect(r.detail).toBeNull();
  });
  it("refuses an unknown kind or status, or a bad date", () => {
    expect(() => parseBackupReport({ ...body, kind: "s3" })).toThrow(/kind/);
    expect(() => parseBackupReport({ ...body, status: "done" })).toThrow(/status/);
    expect(() => parseBackupReport({ ...body, finishedAt: "yesterday" })).toThrow(/finishedAt/);
    expect(() => parseBackupReport(null)).toThrow(/kind/);
  });
  it("caps the message at 500 characters and keeps the detail object", () => {
    const r = parseBackupReport({ ...body, message: "x".repeat(900), detail: { tables: 90 }, durationS: 42 });
    expect(r.message).toHaveLength(500);
    expect(r.detail).toEqual({ tables: 90 });
    expect(r.durationS).toBe(42);
  });
});
