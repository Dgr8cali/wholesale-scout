-- Hijacker and Buy Box alerts (Step 6.5): an hourly read of each active ASIN's offers (SP-API
-- getItemOffers, read-only), the sellers seen on each listing, and the alerts they raise.

-- Per product: own brand or wholesale (null = the default: own brand with a launch plan or Brand
-- Analytics data, else wholesale), and the wholesale undercut threshold (null = 5%).
create table if not exists listing_watch_products (
  asin text primary key,
  product_type text check (product_type in ('own_brand', 'wholesale')),
  undercut_pct numeric check (undercut_pct > 0 and undercut_pct < 100),
  updated_at timestamptz not null default now()
);

-- One row per ASIN per check. offers: [{ sellerId, fba, landed, buyBox, me }], New condition only.
create table if not exists listing_offer_snapshots (
  id uuid primary key default gen_random_uuid(),
  asin text not null,
  checked_at timestamptz not null default now(),
  offer_count integer not null default 0,
  offers jsonb not null default '[]'::jsonb,
  buy_box_seller_id text,
  buy_box_price numeric,
  -- Offers exist but no one has the Buy Box.
  no_buy_box boolean not null default false,
  my_price numeric,
  lowest_other_price numeric
);
create index if not exists listing_offer_snapshots_asin on listing_offer_snapshots (asin, checked_at desc);

-- Who's on each listing: present now, or gone (gone_at). The history list reads joins and leaves from here.
create table if not exists listing_sellers (
  asin text not null,
  seller_id text not null,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  present boolean not null default true,
  gone_at timestamptz,
  fba boolean,
  price numeric,
  primary key (asin, seller_id, first_seen)
);
create index if not exists listing_sellers_present on listing_sellers (asin) where present;

-- Alerts: hijacker / hijacker_gone, buybox_lost / buybox_regained, undercut, no_buy_box. An open
-- one has resolved_at null (follow-ups and closed ones are kept for the in-app list).
create table if not exists listing_alerts (
  id uuid primary key default gen_random_uuid(),
  asin text not null,
  kind text not null check (kind in ('hijacker', 'hijacker_gone', 'buybox_lost', 'buybox_regained', 'undercut', 'no_buy_box')),
  seller_id text,
  price numeric,
  fba boolean,
  detail text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  dismissed_at timestamptz,
  emailed boolean not null default false
);
create index if not exists listing_alerts_open on listing_alerts (asin, kind) where resolved_at is null;
create index if not exists listing_alerts_recent on listing_alerts (created_at desc);

-- The hourly run: the ASINs still to check this hour, a batch of 20 a minute.
create table if not exists listing_watch_state (
  id smallint primary key default 1 check (id = 1),
  run_started_at timestamptz,
  pending text[] not null default '{}',
  next_attempt_at timestamptz,
  last_finished_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

-- Notifications: kinds sent straight away even with the daily digest on (hijacker by default).
alter table notify_settings add column if not exists instant jsonb not null default '{}'::jsonb;

alter table listing_watch_products enable row level security;
alter table listing_offer_snapshots enable row level security;
alter table listing_sellers enable row level security;
alter table listing_alerts enable row level security;
alter table listing_watch_state enable row level security;
revoke all on table listing_watch_products, listing_offer_snapshots, listing_sellers, listing_alerts, listing_watch_state from anon, authenticated;
