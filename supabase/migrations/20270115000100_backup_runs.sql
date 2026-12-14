-- Step 8.0: backups. Each run of the server's backup scripts (infra/backup) reports here: the nightly R2 backup,
-- the local copy and the monthly restore test. The watchdog emails a failed or stale one and Today shows it.
create table if not exists backup_runs (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('r2', 'local', 'restore_test')),
  status text not null check (status in ('ok', 'warning', 'failed')),
  started_at timestamptz not null,
  finished_at timestamptz not null,
  duration_s integer,
  message text,
  snapshot text,
  bytes_added bigint,
  total_bytes bigint,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index if not exists backup_runs_kind_finished on backup_runs (kind, finished_at desc);
alter table backup_runs enable row level security;
revoke all on backup_runs from anon, authenticated;
