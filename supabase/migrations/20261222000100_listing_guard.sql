-- Step 6.6: Listing watch for wholesale (Buy Box share rules) and the Listing guard (the listing's
-- content and health from SP-API Listings Items and Catalog Items, read-only).

-- Wholesale: alert when the 24 h Buy Box share is below share_min_pct (null = 30), or down more than
-- share_drop_pts points on the 7 days before (null = 25).
alter table listing_watch_products add column if not exists share_min_pct numeric check (share_min_pct >= 0 and share_min_pct <= 100);
alter table listing_watch_products add column if not exists share_drop_pts numeric check (share_drop_pts > 0 and share_drop_pts <= 100);

-- Alerts: the share kinds and the guard's; a change keeps its before and after.
alter table listing_alerts drop constraint if exists listing_alerts_kind_check;
alter table listing_alerts add constraint listing_alerts_kind_check check (kind in (
  'hijacker', 'hijacker_gone', 'buybox_lost', 'buybox_regained', 'undercut', 'no_buy_box', 'share_low', 'share_drop',
  'listing_issue', 'listing_suppressed', 'listing_status', 'listing_title', 'listing_brand', 'listing_image', 'listing_bullets',
  'listing_category', 'listing_price_missing'
));
alter table listing_alerts add column if not exists before_value text;
alter table listing_alerts add column if not exists after_value text;
-- A content change while your own listing wasn't updated (null: not known).
alter table listing_alerts add column if not exists not_by_me boolean;
-- listing_issue: the error codes it was raised for.
alter table listing_alerts add column if not exists alert_key text;

-- One row per ASIN per guard check.
create table if not exists listing_guard_snapshots (
  id uuid primary key default gen_random_uuid(),
  asin text not null,
  sku text,
  checked_at timestamptz not null default now(),
  status text[],
  issues jsonb not null default '[]'::jsonb,
  price numeric,
  listing_updated_at text,
  title text,
  brand text,
  main_image text,
  bullets jsonb not null default '[]'::jsonb,
  category text,
  error text
);
create index if not exists listing_guard_snapshots_asin on listing_guard_snapshots (asin, checked_at desc);

-- The daily run (from 07:30 UK): the ASINs still to read today.
create table if not exists listing_guard_state (
  id smallint primary key default 1 check (id = 1),
  last_run_on date,
  run_started_at timestamptz,
  pending text[] not null default '{}',
  next_attempt_at timestamptz,
  last_finished_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

alter table listing_guard_snapshots enable row level security;
alter table listing_guard_state enable row level security;
revoke all on table listing_guard_snapshots, listing_guard_state from anon, authenticated;
