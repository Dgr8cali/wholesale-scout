-- Automatic Request a Review (SP-API Solicitations): one row per shipped order, and the job's
-- switch and last run. No buyer data is stored: the order ID, its ASIN and dates only.

create table if not exists review_requests (
  order_id text primary key,
  asin text,
  purchase_date timestamptz,
  -- Amazon's latest delivery date: the 30-day window after delivery is counted from it.
  latest_delivery_date timestamptz,
  first_checked_at timestamptz,
  last_checked_at timestamptz,
  sent_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'sent', 'not_eligible', 'expired', 'error')),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists review_requests_status on review_requests (status);
alter table review_requests enable row level security;
revoke all on table review_requests from anon, authenticated;

create table if not exists review_request_state (
  id integer primary key default 1 check (id = 1),
  -- "Send review requests automatically": off until switched on.
  enabled boolean not null default false,
  run_started_at timestamptz,
  run_finished_at timestamptz,
  run_trigger text,
  last_result jsonb,
  last_error text,
  needs_reconnect boolean not null default false,
  reconnect_reason text,
  lease_until timestamptz,
  updated_at timestamptz not null default now()
);
insert into review_request_state (id) values (1) on conflict (id) do nothing;
alter table review_request_state enable row level security;
revoke all on table review_request_state from anon, authenticated;
