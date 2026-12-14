import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const notified = vi.hoisted(() => ({ calls: [] as { kind: string; subject: string; dedupeKey?: string; urgent?: boolean }[] }));
vi.mock("./notify", () => ({
  notify: vi.fn(async (kind: string, m: { subject: string }, o: { dedupeKey?: string; urgent?: boolean } = {}) => {
    notified.calls.push({ kind, subject: m.subject, dedupeKey: o.dedupeKey, urgent: o.urgent });
    return { state: "sent" };
  }),
}));
import { advanceBackups, backupFacts, recordBackupRun } from "./backups";
import { __setDbForTests } from "./db";
import { FakeDb } from "./fakeDb";

const NOW = new Date("2026-12-16T09:00:00Z");
const report = (over: Record<string, unknown>) => ({ kind: "r2", status: "ok", startedAt: "2026-12-16T03:15:00Z", finishedAt: "2026-12-16T03:20:00Z", ...over });

beforeEach(() => { notified.calls = []; __setDbForTests(new FakeDb() as never); });
afterEach(() => __setDbForTests(null));

describe("backups (server)", () => {
  it("records a report and reads it back", async () => {
    await recordBackupRun(report({ snapshot: "abcd1234", totalBytes: 123 }));
    await recordBackupRun(report({ kind: "local" }));
    await recordBackupRun(report({ kind: "restore_test" }));
    expect(await backupFacts(NOW)).toEqual([]);
  });
  it("refuses a bad report", async () => {
    await expect(recordBackupRun({ kind: "nope" })).rejects.toThrow(/kind/);
  });
  it("emails a failure (urgent, deduped per problem) but not 'none recorded yet'", async () => {
    await recordBackupRun(report({ status: "failed", message: "restic exited 1" }));
    const r = await advanceBackups({ now: NOW });
    expect(r).toEqual({ problems: 3, emailed: 1 });
    expect(notified.calls).toEqual([{ kind: "backups", subject: "Offsite backup (R2) failed", dedupeKey: "backups:r2:failed:2026-12-16T03:20:00.000Z", urgent: true }]);
  });
});
