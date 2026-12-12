-- Dayparting, the engine: per-campaign schedules (proposed from ads_hourly), WS's own hourly job that cuts (or raises)
-- keyword/target bids for a window and puts the base bid back at its end. Everything off: the per-product switch
-- defaults to false and the mode (ads_settings.daypartApply) is absent = Propose.

alter table ads_products add column if not exists daypart boolean not null default false;

-- Dayparting's own rows in the change log (cuts, raises and restores).
alter table ads_change_log drop constraint if exists ads_change_log_source_check;
alter table ads_change_log add constraint ads_change_log_source_check check (source in ('approved', 'auto', 'dayparting'));

-- The proposed schedule per campaign (refreshed daily and after each hourly import).
create table if not exists ads_daypart_schedules (
  campaign_id     text primary key,
  asin            text,
  campaign_name   text,
  -- [{ hour, pct, reason }]: pct < 0 a cut, > 0 a raise; hours (0–23, UK) not listed are left alone.
  hours           jsonb not null default '[]',
  -- Per hour over the lookback: [{ hour, clicks, cost, orders, sales, impressions }].
  stats           jsonb not null default '[]',
  lookback_days   integer not null,
  data_from       date,
  data_to         date,
  target_acos     numeric,
  enough_data     boolean not null default false,
  note            text,
  saving30        numeric not null default 0,
  extra_spend30   numeric not null default 0,
  sales_at_risk30 numeric not null default 0,
  computed_at     timestamptz not null default now()
);

-- A bid dayparting has moved and not yet put back. One row per keyword/target: a second cut is never stacked on one.
create table if not exists ads_daypart_active (
  entity_type      text not null check (entity_type in ('keywords', 'targets')),
  entity_id        text not null,
  campaign_id      text not null,
  asin             text,
  -- The bid before the window (what is put back), and what dayparting set.
  base_bid         numeric not null,
  applied_bid      numeric not null,
  pct              numeric not null,
  window_start     timestamptz not null,
  window_end       timestamptz not null,
  applied_at       timestamptz not null default now(),
  restore_attempts integer not null default 0,
  last_error       text,
  alerted_at       timestamptz,
  primary key (entity_type, entity_id)
);
create index if not exists ads_daypart_active_end on ads_daypart_active (window_end);

-- The last bid seen per keyword/target of a watched campaign: a change WS didn't make is another tool's (or a hand edit).
create table if not exists ads_daypart_watch (
  entity_type text not null,
  entity_id   text not null,
  campaign_id text not null,
  bid         numeric,
  seen_at     timestamptz not null default now(),
  primary key (entity_type, entity_id)
);

-- Per campaign: watched since, and the last bid change made outside WS (blocks dayparting for 7 days).
create table if not exists ads_daypart_campaigns (
  campaign_id       text primary key,
  first_seen_at     timestamptz not null default now(),
  foreign_change_at timestamptz,
  foreign_note      text
);

create table if not exists ads_daypart_state (
  id              integer primary key default 1 check (id = 1),
  -- The UK hour ("2026-12-24T15") new windows were last started in.
  last_apply_hour text,
  last_observe_on date,
  last_refresh_on date,
  last_summary_on date,
  off_reason      text,
  off_at          timestamptz,
  lease_until     timestamptz,
  updated_at      timestamptz not null default now()
);
insert into ads_daypart_state (id) values (1) on conflict (id) do nothing;

alter table ads_daypart_schedules enable row level security;
alter table ads_daypart_active enable row level security;
alter table ads_daypart_watch enable row level security;
alter table ads_daypart_campaigns enable row level security;
alter table ads_daypart_state enable row level security;
revoke all on table ads_daypart_schedules, ads_daypart_active, ads_daypart_watch, ads_daypart_campaigns, ads_daypart_state from anon, authenticated;
