-- Step 7.2. A: goal tweaks. B: the FBA reimbursement finder (read-only: WS never files a case).

-- A1. The Profit preset harvests (exact-match graduation): a saved Profit preset gets it switched on too.
update ads_goal_presets
   set presets = jsonb_set(presets, '{profit,rules,harvest}', 'true'::jsonb, true), updated_at = now()
 where id = 1 and presets ? 'profit' and jsonb_typeof(presets->'profit'->'rules') = 'object';

-- A2. Defend is only for your own brand. Null: follow Settings → Business → My brands (business_settings key
-- 'myBrands') against the listing's brand from Listing guard; true/false: set on the product.
alter table ads_products add column if not exists own_brand boolean;

-- B. Amazon's raw rows, stored as read and deduplicated on Amazon's own IDs (row_key).

-- The pull: a queue of report requests (one createReport a minute), the backfill and the daily pass from 05:45 UK.
create table if not exists reimb_sync (
  id int primary key default 1 check (id = 1),
  backfilled_at timestamptz,
  last_daily_on date,
  pass text,
  pass_started_at timestamptz,
  last_pass_finished_at timestamptz,
  last_error text,
  -- What Amazon wouldn't give (a report type or API this app isn't allowed), by source.
  unavailable jsonb not null default '{}'::jsonb,
  -- Rows read per report kind on the last pass and in all, and the claims found.
  stats jsonb not null default '{}'::jsonb,
  last_weekly_on date,
  lease_until timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists reimb_reports (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('ledger', 'reimbursements', 'returns')),
  pass text not null,
  window_start timestamptz not null,
  window_end timestamptz not null,
  status text not null default 'queued' check (status in ('queued', 'requested', 'done', 'failed')),
  report_id text,
  requested_at timestamptz,
  done_at timestamptz,
  rows int,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists reimb_reports_status on reimb_reports (status, created_at);

-- GET_LEDGER_DETAIL_VIEW_DATA: adjustments (lost, damaged, found), receipts, customer returns, shipments.
create table if not exists reimb_ledger (
  row_key text primary key,
  date date not null,
  at timestamptz,
  fnsku text not null,
  asin text,
  msku text,
  event_type text not null,
  reference_id text,
  quantity int not null,
  fc text,
  disposition text,
  reason text,
  reconciled int,
  unreconciled int,
  country text,
  pulled_at timestamptz not null default now()
);
create index if not exists reimb_ledger_fnsku on reimb_ledger (fnsku, date);
create index if not exists reimb_ledger_ref on reimb_ledger (reference_id);

-- GET_FBA_REIMBURSEMENTS_DATA.
create table if not exists reimb_reimbursements (
  row_key text primary key,
  approval_date timestamptz not null,
  reimbursement_id text not null,
  case_id text,
  order_id text,
  reason text,
  sku text,
  fnsku text,
  asin text,
  condition text,
  currency text,
  amount_per_unit numeric,
  amount_total numeric,
  qty_cash int,
  qty_inventory int,
  qty_total int,
  original_reimbursement_id text,
  original_reimbursement_type text,
  pulled_at timestamptz not null default now()
);
create index if not exists reimb_reimbursements_fnsku on reimb_reimbursements (fnsku);
create index if not exists reimb_reimbursements_order on reimb_reimbursements (order_id);

-- GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA (the customer's comments are never stored).
create table if not exists reimb_returns (
  row_key text primary key,
  return_date timestamptz not null,
  order_id text,
  sku text,
  asin text,
  fnsku text,
  quantity int not null,
  fc text,
  disposition text,
  reason text,
  status text,
  lpn text,
  pulled_at timestamptz not null default now()
);
create index if not exists reimb_returns_order on reimb_returns (order_id);

-- Fulfillment Inbound v2024-03-20: each shipment and its items (units shipped); received comes from the ledger's Receipts.
create table if not exists reimb_inbound (
  shipment_id text primary key,
  confirmation_id text,
  plan_id text not null,
  name text,
  status text,
  plan_created_at timestamptz,
  plan_updated_at timestamptz,
  items jsonb not null default '[]'::jsonb,
  pulled_at timestamptz not null default now()
);
create index if not exists reimb_inbound_confirmation on reimb_inbound (confirmation_id);

-- The possible claims, recomputed after each pass; their status is yours (Open, Filed, Reimbursed, Dismissed).
create table if not exists reimb_claims (
  id uuid primary key default gen_random_uuid(),
  claim_key text not null unique,
  type text not null check (type in ('lost_damaged', 'refund_not_returned', 'return_damage', 'inbound_shortfall', 'fee_change')),
  asin text,
  fnsku text,
  sku text,
  units int not null,
  value numeric not null,
  unit_price numeric,
  unit_cost numeric,
  event_date date not null,
  claim_from date,
  deadline date,
  evidence jsonb not null default '{}'::jsonb,
  status text not null default 'open' check (status in ('open', 'filed', 'reimbursed', 'dismissed')),
  status_reason text,
  case_id text,
  filed_at timestamptz,
  reimbursed_at timestamptz,
  reimbursement_id text,
  dismissed_at timestamptz,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists reimb_claims_status on reimb_claims (status, deadline);

-- Settings → Amazon → Reimbursements: Amazon's waiting periods and claim windows, editable (never hardcoded).
create table if not exists reimb_settings (
  id int primary key default 1 check (id = 1),
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table reimb_sync enable row level security;
alter table reimb_reports enable row level security;
alter table reimb_ledger enable row level security;
alter table reimb_reimbursements enable row level security;
alter table reimb_returns enable row level security;
alter table reimb_inbound enable row level security;
alter table reimb_claims enable row level security;
alter table reimb_settings enable row level security;
revoke all on table reimb_sync, reimb_reports, reimb_ledger, reimb_reimbursements, reimb_returns, reimb_inbound, reimb_claims, reimb_settings from anon, authenticated;
