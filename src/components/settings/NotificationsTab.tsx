"use client";

import { MailIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState } from "@/components/States";
import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/ui/info-tip";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip, type Tone } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { api, when } from "@/lib/ui/client";
import type { NotifyOverview, OutboxRow } from "@/lib/server/notify";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  sent: { label: "Sent", tone: "good" },
  failed: { label: "Retrying", tone: "warn" },
  gave_up: { label: "Not sent", tone: "bad" },
  digest: { label: "In digest", tone: "info" },
};
const KIND: Record<string, string> = {
  auto_run: "Auto-run", apply_results: "Apply", review_alerts: "Reviews", system: "System", watchlist: "Watchlist",
  hijacker: "Hijacker", listing: "Listing", digest: "Digest", test: "Test",
};

function LogRow({ r }: { r: OutboxRow }) {
  const s = STATUS[r.status] ?? { label: r.status, tone: "neutral" as Tone };
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-border py-2 last:border-0">
      <StatusChip tone={s.tone}>{s.label}</StatusChip>
      <span className="text-xs text-muted-foreground">{KIND[r.kind] ?? r.kind}</span>
      <span className="min-w-0 flex-1 break-words">{r.subject}</span>
      <span className="text-xs text-muted-foreground">{when(r.sentAt ?? r.createdAt)}</span>
      {r.lastError && r.status !== "sent" && (
        <span className="basis-full text-xs text-danger">
          {r.lastError}{r.attempts > 0 ? ` (${r.attempts} attempt${r.attempts === 1 ? "" : "s"}` : ""}{r.status === "failed" && r.nextAttemptAt ? `, next ${when(r.nextAttemptAt)})` : r.attempts > 0 ? ")" : ""}
        </span>
      )}
    </li>
  );
}

/** Settings → Notifications: email per kind, the daily digest, Send test email, and the send log. */
export function NotificationsTab() {
  const [o, setO] = useState<NotifyOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => api<NotifyOverview>("/api/notifications").then(setO).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  if (error) return <ErrorState title="Couldn't load notifications" message={error} />;
  if (!o) return <Skeleton className="h-60 rounded-lg" />;

  const save = async (key: string, json: { enabled?: Record<string, boolean>; digest?: boolean; instant?: Record<string, boolean> }) => {
    setBusy(key);
    try { setO(await api<NotifyOverview>("/api/notifications", { method: "POST", json: { action: "save", ...json } })); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };
  const test = async () => {
    setBusy("test");
    try {
      const r = await api<{ test: { sent: boolean; reason?: string }; overview: NotifyOverview }>("/api/notifications", { method: "POST", json: { action: "test" } });
      setO(r.overview);
      if (r.test.sent) toast.success("Test email sent: check your inbox");
      else toast.error(`Test email not sent: ${r.test.reason ?? "unknown error"}`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  const mailer = o.mailer === "smtp" ? `SMTP (port ${o.port === 587 ? "587, STARTTLS" : `${o.port}, TLS`}${o.port === 465 ? "; 587 STARTTLS if 465 is blocked" : ""})` : o.mailer === "resend" ? "Resend" : "none";

  return (
    <div className="space-y-4">
      <section className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <SectionTitle title="Email notifications">
            <p>Sent through Resend (SMTP would be used instead if it were set up; Netcup blocks outgoing mail ports), with <b>[WS]</b> at the start of the subject and a link to the page it&apos;s about. Emails never carry tokens, keys or buyer details.</p>
            <p>A send that fails is tried again up to 3 times (after 10 minutes, 30 minutes and 2 hours), then listed below as Not sent.</p>
          </SectionTitle>
          <Button variant="secondary" onClick={test} loading={busy === "test"} disabled={!o.configured || !!busy}><MailIcon /> Send test email</Button>
        </div>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
          <div><dt className="text-muted-foreground">Mailer</dt><dd>{mailer}</dd></div>
          <div><dt className="text-muted-foreground">Recipients</dt><dd>{o.recipients ? `${o.recipients} address${o.recipients === 1 ? "" : "es"} (ALERT_EMAIL_TO)` : "none"}</dd></div>
          <div><dt className="text-muted-foreground">From</dt><dd>{o.fromSet ? "ALERT_EMAIL_FROM" : "the SMTP user"}</dd></div>
        </dl>
        {!o.configured && (
          <p className="text-sm text-warn-ink">Email isn&apos;t set up on the server: it needs RESEND_API_KEY and ALERT_EMAIL_TO (or SMTP_HOST, SMTP_USER and SMTP_PASS instead of Resend). Until then nothing is sent or logged.</p>
        )}
      </section>

      <section className="panel space-y-3 p-4 sm:p-5">
        <h2 className="section-label">What to email</h2>
        <ul className="space-y-3">
          {o.kinds.map((k) => (
            <li key={k.id}>
              <label className="flex flex-wrap items-center gap-2 text-sm">
                <Switch
                  checked={!k.planned && o.settings.enabled[k.id]}
                  disabled={k.planned || !!busy}
                  onCheckedChange={(on) => save(`kind:${k.id}`, { enabled: { [k.id]: on } })}
                />
                <span className="font-medium">{k.label}</span>
                {k.planned && <StatusChip tone="neutral" icon={false}>Coming later</StatusChip>}
              </label>
              <p className="ml-11 text-xs text-muted-foreground">{k.about}</p>
              {o.settings.digest && !k.planned && o.settings.enabled[k.id] && (
                <label className="ml-11 mt-1 flex flex-wrap items-center gap-2 text-xs">
                  <Switch checked={o.settings.instant[k.id]} disabled={!!busy} onCheckedChange={(on) => save(`instant:${k.id}`, { instant: { [k.id]: on } })} />
                  <span>Send straight away, not in the digest</span>
                </label>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="panel space-y-2 p-4 sm:p-5">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <Switch checked={o.settings.digest} disabled={!!busy} onCheckedChange={(on) => save("digest", { digest: on })} />
          <span className="font-medium">Daily digest</span>
          {o.settings.digest ? <StatusChip tone="good">On</StatusChip> : <StatusChip tone="neutral">Off</StatusChip>}
        </label>
        <p className="text-xs text-muted-foreground">One email at 18:00 UK time with the day&apos;s notifications, instead of one email each. A kind set to Send straight away (Hijacker / Buy Box is, until you change it) still goes at once. Switching it off sends anything waiting straight away.{o.waitingForDigest ? ` ${o.waitingForDigest} waiting for the next digest.` : ""}</p>
      </section>

      {o.problems.length > 0 && (
        <section className="panel space-y-2 p-4 text-sm sm:p-5">
          <h2 className="section-label">Failed sends</h2>
          <ul>{o.problems.map((r) => <LogRow key={r.id} r={r} />)}</ul>
        </section>
      )}

      <section className="panel space-y-2 p-4 text-sm sm:p-5">
        <h2 className="section-label">Recent</h2>
        {o.recent.length ? <ul>{o.recent.map((r) => <LogRow key={r.id} r={r} />)}</ul> : <p className="text-muted-foreground">Nothing sent yet.</p>}
      </section>
    </div>
  );
}
