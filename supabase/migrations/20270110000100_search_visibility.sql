-- Step 7.8: search visibility (Brand Analytics Search Query Performance, 13 weeks, for your own-brand
-- ASINs, several a request), pinned terms, visibility alerts, and the night-time Search Terms read's
-- memory and CPU.

-- SQP reports now cover several ASINs: asin holds the asin option as sent (ASINs separated by spaces),
-- asins the list, asin_rows the rows read per ASIN.
alter table kw_reports add column if not exists asins text[];
alter table kw_reports add column if not exists asin_rows jsonb;
update kw_reports set asins = array[asin], asin_rows = jsonb_build_object(asin, coalesce(rows, 0))
  where kind = 'sqp' and asins is null and asin <> '';
create index if not exists kw_reports_asins on kw_reports using gin (asins);

-- Top Search Terms reads: peak memory (MB), CPU time, wall time and time spent paused (ms).
alter table kw_reports add column if not exists peak_rss_mb numeric;
alter table kw_reports add column if not exists cpu_ms integer;
alter table kw_reports add column if not exists wall_ms integer;
alter table kw_reports add column if not exists paused_ms integer;

-- Terms you pin on a product's Visibility section (tracked whatever their volume).
create table if not exists kw_visibility_pins (
  asin text not null,
  term text not null,
  created_at timestamptz not null default now(),
  primary key (asin, term)
);

-- A pinned term's impression share down 30% or more week on week, or a term with 1% purchase share or
-- more last week down to 0.
create table if not exists kw_visibility_alerts (
  id bigserial primary key,
  asin text not null,
  week_start date not null,
  term text not null,
  kind text not null check (kind in ('pinned_drop', 'purchases_lost')),
  before numeric,
  after numeric,
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  emailed_at timestamptz,
  unique (asin, week_start, term, kind)
);
create index if not exists kw_visibility_alerts_asin on kw_visibility_alerts (asin, week_start desc);

-- The week whose Visibility digest was last sent (or found switched off).
alter table kw_finder_state add column if not exists visibility_digest_week date;

alter table kw_visibility_pins enable row level security;
alter table kw_visibility_alerts enable row level security;
revoke all on kw_visibility_pins, kw_visibility_alerts from anon, authenticated;
