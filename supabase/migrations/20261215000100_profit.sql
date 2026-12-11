-- Profit per order (Step 6.1): Amazon's financial events (SP-API Finances v0, read-only), stored per
-- order line and per account event, the settlements (payouts), the pull's progress, and the VAT setting.
-- No buyer names, emails or addresses: order IDs, SKUs, quantities and money only.

create table if not exists fin_order_lines (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('sale', 'refund')),
  order_id text not null,
  posted_at timestamptz not null,
  -- Amazon.co.uk, or another channel (e.g. Non-Amazon: multi-channel fulfilment).
  marketplace text,
  sku text,
  order_item_id text,
  quantity integer not null default 0,
  -- Amazon's signs: money in positive, money out negative.
  principal numeric not null default 0,
  shipping numeric not null default 0,
  giftwrap numeric not null default 0,
  tax numeric not null default 0,
  tax_withheld numeric not null default 0,
  promotions numeric not null default 0,
  referral numeric not null default 0,
  fba_fee numeric not null default 0,
  refund_admin numeric not null default 0,
  other_fees numeric not null default 0,
  fees jsonb not null default '{}',
  net numeric not null default 0,
  currency text,
  fetched_at timestamptz not null default now()
);
create index if not exists fin_order_lines_posted on fin_order_lines (posted_at);
create index if not exists fin_order_lines_order on fin_order_lines (order_id);
create index if not exists fin_order_lines_sku on fin_order_lines (sku);

create table if not exists fin_account_events (
  id uuid primary key default gen_random_uuid(),
  posted_at timestamptz not null,
  kind text not null,
  description text not null,
  amount numeric not null default 0,
  sku text,
  asin text,
  order_id text,
  quantity integer,
  currency text,
  fetched_at timestamptz not null default now()
);
create index if not exists fin_account_events_posted on fin_account_events (posted_at);

-- Settlements (financial event groups): the payout and its date. Bank account digits aren't kept.
create table if not exists fin_payouts (
  group_id text primary key,
  status text,
  transfer_status text,
  period_start timestamptz,
  period_end timestamptz,
  transfer_date timestamptz,
  amount numeric,
  currency text,
  updated_at timestamptz not null default now()
);

create table if not exists fin_sync (
  id integer primary key default 1 check (id = 1),
  -- A pass in progress (backfill, daily or manual): the next window starts here.
  cursor timestamptz,
  pass text,
  backfill_from timestamptz,
  backfilled_at timestamptz,
  last_daily_on date,
  last_pass_finished_at timestamptz,
  last_error text,
  needs_reconnect boolean not null default false,
  reconnect_reason text,
  lease_until timestamptz,
  updated_at timestamptz not null default now()
);
insert into fin_sync (id) values (1) on conflict (id) do nothing;

create table if not exists profit_settings (
  id integer primary key default 1 check (id = 1),
  -- Not VAT registered since 21 Oct 2026: before vat_from the opposite of vat_registered applies.
  vat_registered boolean not null default false,
  vat_from date not null default '2026-10-21',
  -- Whether the fee amounts in Amazon's events already include the VAT Amazon charges on them.
  fees_include_vat boolean not null default true,
  updated_at timestamptz not null default now()
);
insert into profit_settings (id) values (1) on conflict (id) do nothing;

alter table fin_order_lines enable row level security;
alter table fin_account_events enable row level security;
alter table fin_payouts enable row level security;
alter table fin_sync enable row level security;
alter table profit_settings enable row level security;
revoke all on table fin_order_lines, fin_account_events, fin_payouts, fin_sync, profit_settings from anon, authenticated;
