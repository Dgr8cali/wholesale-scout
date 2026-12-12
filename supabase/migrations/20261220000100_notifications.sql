-- Email notifications (Step 6.4): which kinds go out, the daily digest, and every send (the log and the retry queue).

create table if not exists notify_settings (
  id smallint primary key default 1 check (id = 1),
  -- { "auto_run": true, "review_alerts": true, ... }: a kind missing is on.
  enabled jsonb not null default '{}'::jsonb,
  -- One email at 18:00 UK with everything since the last, instead of one per event.
  digest boolean not null default false,
  last_digest_on date,
  updated_at timestamptz not null default now()
);

create table if not exists notify_outbox (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  subject text not null,
  text_body text not null,
  html_body text not null,
  -- sent; failed (to retry); gave_up (3 retries failed); digest (waiting for 18:00); digested (went in a digest); test
  status text not null check (status in ('sent', 'failed', 'gave_up', 'digest', 'digested')),
  attempts integer not null default 0,
  last_error text,
  next_attempt_at timestamptz,
  dedupe_key text,
  digest_id uuid,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists notify_outbox_retry on notify_outbox (next_attempt_at) where status = 'failed';
create index if not exists notify_outbox_digest on notify_outbox (created_at) where status = 'digest';
create index if not exists notify_outbox_dedupe on notify_outbox (dedupe_key, created_at desc) where dedupe_key is not null;
create index if not exists notify_outbox_recent on notify_outbox (created_at desc);

alter table notify_settings enable row level security;
alter table notify_outbox enable row level security;
revoke all on notify_settings, notify_outbox from anon, authenticated;
