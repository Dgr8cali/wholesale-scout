-- Amazon compliance pass (Step 7.6): Item Highlights on listings and drafts, "Resolved – stale" listing issues,
-- the review window's opening date, the Orders API v2026-01-01 migration (side by side with v0), the Amazon
-- changes watch, and the UK customer-return reimbursement window (45 to 105 days, checked 13 Dec 2026).

-- Item Highlights (Product Type Definitions attribute title_differentiation, 125 characters).
alter table listing_content add column if not exists highlights text;
alter table listing_drafts add column if not exists highlights text;

-- A listing issue you marked "Resolved – stale": not counted while Amazon still reports it with an older date;
-- deleted (counted again) when Amazon re-raises it after the date you resolved it.
create table if not exists listing_issue_resolutions (
  asin text not null,
  code text not null,
  resolved_at timestamptz not null default now(),
  note text,
  primary key (asin, code)
);

-- Request a Review: the window opens 5 days after the earliest delivery date.
alter table review_requests add column if not exists earliest_delivery_date timestamptz;
-- Orders API: v0 (removed 27 Mar 2027), both side by side (v0 decides, v2026 compared), or v2026-01-01.
alter table review_request_state add column if not exists orders_api text not null default 'side_by_side';
alter table review_request_state drop constraint if exists review_request_state_orders_api_check;
alter table review_request_state add constraint review_request_state_orders_api_check check (orders_api in ('v0', 'side_by_side', 'v2026'));

create table if not exists orders_api_compare (
  id uuid primary key default gen_random_uuid(),
  run_at timestamptz not null default now(),
  v0 integer,
  v2026 integer,
  only_v0 text[] not null default '{}',
  only_v2026 text[] not null default '{}',
  -- [{ orderId, field, v0, v2026 }]
  mismatched jsonb not null default '[]',
  error text
);
create index if not exists orders_api_compare_run_at on orders_api_compare (run_at desc);

-- Amazon changes watch: one snapshot per source (public docs pages, the Ads API RSS, ptd:<PRODUCT_TYPE>),
-- the changes found, and the daily run's state.
create table if not exists amazon_watch_snapshots (
  source text primary key,
  lines jsonb not null default '[]',
  hash text not null,
  -- When the content last changed (or was first stored); checked_at is the last read.
  fetched_at timestamptz not null default now(),
  checked_at timestamptz not null default now()
);

create table if not exists amazon_watch_changes (
  id uuid primary key default gen_random_uuid(),
  source text not null,
  detected_at timestamptz not null default now(),
  -- { added: [], removed: [], more }
  diff jsonb not null,
  seen_at timestamptz
);
create index if not exists amazon_watch_changes_detected on amazon_watch_changes (detected_at desc);

create table if not exists amazon_watch_state (
  id int primary key default 1 check (id = 1),
  last_run_on date,
  last_finished_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
insert into amazon_watch_state (id) values (1) on conflict (id) do nothing;

alter table listing_issue_resolutions enable row level security;
alter table orders_api_compare enable row level security;
alter table amazon_watch_snapshots enable row level security;
alter table amazon_watch_changes enable row level security;
alter table amazon_watch_state enable row level security;
revoke all on table listing_issue_resolutions, orders_api_compare, amazon_watch_snapshots, amazon_watch_changes, amazon_watch_state from anon, authenticated;

-- Reimbursements: saved settings still on the old customer-return window (10 to 60 days) move to Amazon UK's
-- 45 to 105 days after the refund or replacement. Values you changed yourself are left alone.
update reimb_settings
set settings = settings || '{"returnWaitDays": 45, "returnWindowDays": 105}'::jsonb, updated_at = now()
where settings->>'returnWaitDays' = '10' and settings->>'returnWindowDays' = '60';
