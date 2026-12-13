-- Step 7.3: the restock planner (Stock → Restock and purchases → Plan). Read-only towards Amazon.

-- Lead times, case pack and MOQ per item; null falls back to the supplier's, then Settings → Stock.
-- lead_time_days (the supplier's lead time for this item) is already there.
alter table stock_items add column if not exists transit_days int check (transit_days between 0 and 365);
alter table stock_items add column if not exists fba_transit_days int check (fba_transit_days between 0 and 365);
alter table stock_items add column if not exists fba_checkin_days int check (fba_checkin_days between 0 and 365);
alter table stock_items add column if not exists case_pack int check (case_pack between 1 and 100000);
alter table stock_items add column if not exists moq int check (moq between 1 and 1000000);

-- The supplier's defaults (delivery_days is its lead time).
alter table suppliers add column if not exists transit_days int check (transit_days between 0 and 365);
alter table suppliers add column if not exists fba_transit_days int check (fba_transit_days between 0 and 365);
alter table suppliers add column if not exists fba_checkin_days int check (fba_checkin_days between 0 and 365);
alter table suppliers add column if not exists case_pack int check (case_pack between 1 and 100000);
alter table suppliers add column if not exists moq int check (moq between 1 and 1000000);

-- Each SKU's last status, so the daily email only says what turned "now"; the row keyed '_run' holds the last run's date.
create table if not exists restock_state (
  key text primary key,
  status text not null,
  since date not null,
  updated_at timestamptz not null default now()
);
alter table restock_state enable row level security;
