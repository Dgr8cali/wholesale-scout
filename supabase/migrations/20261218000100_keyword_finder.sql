-- Keyword finder (Step 6.3), read-only against Amazon.
-- Brand Analytics: Search Query Performance per own ASIN per week, and Top Search Terms (top-3 clicked
-- ASINs) for the queries that matter to your products. Amazon Ads: keyword recommendations per ASIN.

-- One row per ASIN, Brand Analytics week (Sunday start) and search query.
create table if not exists kw_sqp_weekly (
  asin text not null,
  week_start date not null,
  week_end date not null,
  query text not null,
  query_score integer,
  volume integer,
  impressions_total integer, impressions_asin integer, impressions_share numeric,
  clicks_total integer, clicks_asin integer, clicks_share numeric, click_rate numeric,
  cart_adds_total integer, cart_adds_asin integer, cart_adds_share numeric,
  purchases_total integer, purchases_asin integer, purchases_share numeric, purchase_rate numeric,
  median_price numeric, asin_median_price numeric,
  fetched_at timestamptz not null default now(),
  primary key (asin, week_start, query)
);
create index if not exists kw_sqp_weekly_week on kw_sqp_weekly (asin, week_start desc);

-- Top Search Terms: Amazon's top three clicked ASINs for a search term in a week (only the terms kept).
create table if not exists kw_top_terms (
  week_start date not null,
  search_term text not null,
  frequency_rank integer,
  click_rank smallint not null check (click_rank between 1 and 3),
  clicked_asin text not null,
  clicked_title text,
  click_share numeric,
  conversion_share numeric,
  primary key (week_start, search_term, click_rank)
);

-- Amazon Ads keyword recommendations for an ASIN (the latest answer; replaced on each refresh).
create table if not exists kw_recommendations (
  asin text not null,
  keyword text not null,
  match_type text not null default '',
  rank integer,
  bid numeric, bid_low numeric, bid_high numeric,
  impression_share numeric, impression_rank integer,
  fetched_at timestamptz not null default now(),
  primary key (asin, keyword, match_type)
);

-- Every Brand Analytics report asked for: one per kind, ASIN ('' for Top Search Terms) and week.
create table if not exists kw_reports (
  report_id text primary key,
  kind text not null check (kind in ('sqp', 'top_terms')),
  asin text not null default '',
  week_start date not null,
  status text not null default 'IN_QUEUE',
  requested_at timestamptz not null default now(),
  checked_at timestamptz,
  done_at timestamptz,
  rows integer,
  error text
);
create index if not exists kw_reports_open on kw_reports (status) where status in ('IN_QUEUE', 'IN_PROGRESS', 'PROCESSING');
create index if not exists kw_reports_key on kw_reports (kind, asin, week_start);

create table if not exists kw_finder_state (
  id smallint primary key default 1 check (id = 1),
  lease_until timestamptz,
  last_tick_at timestamptz,
  last_error text,
  ba_error text,
  recs_error text,
  -- When each ASIN's recommendations were last asked for: { "B0...": "2026-12-12T..." }.
  recs_fetched jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table kw_sqp_weekly enable row level security;
alter table kw_top_terms enable row level security;
alter table kw_recommendations enable row level security;
alter table kw_reports enable row level security;
alter table kw_finder_state enable row level security;
revoke all on kw_sqp_weekly, kw_top_terms, kw_recommendations, kw_reports, kw_finder_state from anon, authenticated;
