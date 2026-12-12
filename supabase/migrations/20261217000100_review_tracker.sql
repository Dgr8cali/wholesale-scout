-- Review tracker (Step 6.2), read-only: each product's star rating and ratings count once a day from Keepa
-- (one batched call after the 10:00 review-request run), with Keepa's history backfilled from the same call;
-- the alerts (rating down 0.1 or more, a new 1- or 2-star rating); and the job's state.

create table if not exists product_reviews_daily (
  asin text not null,
  -- The UK calendar day.
  day date not null,
  -- Stars to one decimal, as Amazon shows them; the ratings count (Amazon's "global ratings").
  rating numeric(2, 1),
  ratings integer,
  -- keepa: today's figures; keepa_history: worked out from Keepa's history (the backfill).
  source text not null check (source in ('keepa', 'keepa_history')),
  fetched_at timestamptz not null default now(),
  primary key (asin, day)
);

create table if not exists review_alerts (
  id uuid primary key default gen_random_uuid(),
  asin text not null,
  kind text not null check (kind in ('rating_drop', 'low_rating')),
  detail text not null,
  day date not null,
  created_at timestamptz not null default now(),
  emailed_at timestamptz,
  dismissed_at timestamptz,
  unique (asin, kind, day)
);
create index if not exists review_alerts_open_idx on review_alerts (created_at desc) where dismissed_at is null;

create table if not exists review_tracker_state (
  id integer primary key default 1 check (id = 1),
  last_run_on date,
  last_run_at timestamptz,
  last_attempt_at timestamptz,
  products integer,
  tokens_used integer,
  last_error text,
  lease_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table product_reviews_daily enable row level security;
alter table review_alerts enable row level security;
alter table review_tracker_state enable row level security;
revoke all on table product_reviews_daily, review_alerts, review_tracker_state from anon, authenticated;
