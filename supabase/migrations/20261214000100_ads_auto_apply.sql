-- Automatic applying (Step 5): everything off by default. The master switch is
-- ads_settings.autoApplyEnabled (absent = off); the Apply kill switch still blocks everything.

alter table ads_products add column if not exists auto_apply boolean not null default false;
-- ISO weekdays (1 = Monday … 7 = Sunday) a scheduled run may touch the product: Saturday by default.
alter table ads_products add column if not exists auto_apply_days smallint[] not null default '{6}';

create table if not exists ads_auto_state (
  id integer primary key default 1 check (id = 1),
  -- UK dates: the day's rules refresh (about 06:45, after the daily pull) and auto run (07:00).
  rules_refreshed_on date,
  last_run_on date,
  -- Why auto-apply was switched off by itself (3+ API errors, a rejected token); cleared when switched on.
  off_reason text,
  off_at timestamptz,
  lease_until timestamptz,
  updated_at timestamptz not null default now()
);
insert into ads_auto_state (id) values (1) on conflict (id) do nothing;
alter table ads_auto_state enable row level security;
revoke all on table ads_auto_state from anon, authenticated;

create table if not exists ads_auto_runs (
  id uuid primary key default gen_random_uuid(),
  run_at timestamptz not null default now(),
  finished_at timestamptz,
  -- done, stopped (errors or token: auto-apply switched off) or skipped (nothing could run)
  status text not null check (status in ('done', 'stopped', 'skipped')),
  reason text,
  -- The change log's run_id for this run's rows.
  change_run_id uuid,
  -- Per product: applied and skipped counts, and each proposal's result.
  products jsonb not null default '[]',
  emailed boolean not null default false
);
create index if not exists ads_auto_runs_at on ads_auto_runs (run_at desc);
alter table ads_auto_runs enable row level security;
revoke all on table ads_auto_runs from anon, authenticated;
