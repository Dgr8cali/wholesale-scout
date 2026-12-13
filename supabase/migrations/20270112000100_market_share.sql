-- Step 7.9: market share. The Sponsored Products search term impression share (Ads API v1 reporting:
-- the account's share and rank per search term, weekly), the campaigns' top-of-search impression share
-- from the daily campaign pull, and the v1 reports asked for. Read-only against Amazon.

-- The daily campaign pull's topOfSearchImpressionShare (Ads reporting v3 spCampaigns), as Amazon sent it.
alter table ads_campaign_daily add column if not exists top_of_search_share numeric;

-- The ads account (global, amzn1.ads-account.g…) that holds the UK profile: what v1 reports are asked for.
alter table ads_connection add column if not exists ads_account_id text;

-- One v1 impression share report a week (Sunday to Saturday, as Brand Analytics' weeks).
create table if not exists ads_share_reports (
  report_id text primary key,
  week_start date not null,
  week_end date not null,
  account_id text not null,
  status text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  amazon_status text,
  requested_at timestamptz not null default now(),
  checked_at timestamptz,
  next_check_at timestamptz not null default now(),
  attempts integer not null default 0,
  done_at timestamptz,
  rows integer,
  -- How the file gave the share: 'fraction' (0.25) or 'percent' (25); stored rows are always % (25 = 25%).
  scale text,
  error text
);
create index if not exists ads_share_reports_week on ads_share_reports (week_start desc);
create unique index if not exists ads_share_reports_one_pending on ads_share_reports ((true)) where status = 'pending';

-- The account's paid (Sponsored Products) impression share and rank per search term and week.
create table if not exists ads_search_term_share (
  week_start date not null,
  search_term text not null,
  impression_share numeric,
  impression_rank integer,
  raw_share numeric,
  report_id text,
  fetched_at timestamptz not null default now(),
  primary key (week_start, search_term)
);
create index if not exists ads_search_term_share_term on ads_search_term_share (search_term, week_start desc);

alter table ads_share_reports enable row level security;
alter table ads_search_term_share enable row level security;
revoke all on ads_share_reports, ads_search_term_share from anon, authenticated;

