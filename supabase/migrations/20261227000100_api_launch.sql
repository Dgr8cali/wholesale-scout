-- Launches through the Ads API (Ads → Launch → Launch in Amazon): the launch sheet's structure created item by
-- item with the Sponsored Products v3 API, in dependency order, each Amazon ID recorded so a retry never makes a
-- duplicate. Every item created, enabled or archived is logged in ads_change_log with source 'launch' and the
-- launch's ID as run_id.

alter table ads_change_log drop constraint if exists ads_change_log_source_check;
alter table ads_change_log add constraint ads_change_log_source_check check (source in ('approved', 'auto', 'dayparting', 'manual', 'launch'));

create table if not exists ads_launches (
  id uuid primary key default gen_random_uuid(),
  asin text not null,
  -- The launcher's input (LaunchInput) exactly as previewed.
  input jsonb not null,
  -- Created paused (enabled later with "Enable launch") or enabled.
  paused boolean not null default true,
  -- creating: items being sent; failed: stopped at a failure (retry or archive); paused: all created, paused;
  -- enabled: live; archived: archived at Amazon (permanent).
  status text not null default 'creating' check (status in ('creating', 'failed', 'paused', 'enabled', 'archived')),
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  enabled_at timestamptz,
  archived_at timestamptz
);
create index if not exists ads_launches_asin on ads_launches (asin, created_at desc);
alter table ads_launches enable row level security;
revoke all on table ads_launches from anon, authenticated;

-- One row per item of a launch: its stable key in the launch (camp:Exact, kw:Exact:bin bags:EXACT…), its parent's
-- key, what was sent, and Amazon's ID once created. 'sending' or 'unknown' (no answer) is looked up at Amazon on a
-- retry before anything is sent again.
create table if not exists ads_launch_items (
  launch_id uuid not null references ads_launches(id) on delete cascade,
  key text not null,
  kind text not null check (kind in ('campaign', 'adGroup', 'productAd', 'keyword', 'target', 'autoTarget', 'negativeKeyword')),
  parent text,
  seq integer not null,
  label text not null,
  body jsonb not null,
  -- The state it should have once the launch is enabled (the auto campaign's loose-match and complements stay paused).
  final_state text not null default 'enabled' check (final_state in ('enabled', 'paused')),
  amazon_id text,
  status text not null default 'pending' check (status in ('pending', 'sending', 'unknown', 'created', 'error', 'archived')),
  error text,
  updated_at timestamptz not null default now(),
  primary key (launch_id, key)
);
alter table ads_launch_items enable row level security;
revoke all on table ads_launch_items from anon, authenticated;

-- The 60-day plan of an API launch starts when the launch is enabled (start_date is that day), not when it's created paused.
alter table ads_launch_plans add column if not exists launch_id uuid references ads_launches(id) on delete set null;
