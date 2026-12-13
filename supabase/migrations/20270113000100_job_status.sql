-- Step 7.9a: every scheduled tick of a weekly Amazon job stores its outcome (no silent retries).

-- One row per job: the last tick's outcome, Amazon's HTTP status, code and message, and retries.
create table if not exists amazon_job_status (
  job text primary key,                 -- market_share, brand_analytics, keyword_recs
  last_tick_at timestamptz,
  outcome text,                         -- requested, waiting, done, failed, retrying, idle
  http_status integer,
  amazon_code text,
  message text,
  retries integer not null default 0,   -- consecutive 429/5xx retries
  next_retry_at timestamptz,
  detail text,                          -- what the tick worked on (a week, a report, an ASIN)
  updated_at timestamptz not null default now()
);
alter table amazon_job_status enable row level security;
revoke all on amazon_job_status from anon, authenticated;

-- The same on each report row.
alter table ads_share_reports add column if not exists http_status integer;
alter table ads_share_reports add column if not exists amazon_code text;
alter table ads_share_reports add column if not exists retries integer not null default 0;
alter table ads_share_reports add column if not exists last_outcome text;
alter table kw_reports add column if not exists http_status integer;
alter table kw_reports add column if not exists amazon_code text;

-- Weeks Amazon refused for want of a time dimension (400016, fixed in Step 7.9a) are asked for again at once
-- rather than after the day's wait.
delete from ads_share_reports where status = 'failed' and error ilike '%time-related dimension%';
