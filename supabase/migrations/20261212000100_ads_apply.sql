-- Applying approved proposals through the Amazon Ads API (Step 3): the change log, per-product
-- limits, and an "applied" status for proposals. The kill switch and default limits live in
-- ads_settings (applyEnabled defaults to off: absent means off).

create table if not exists ads_change_log (
  id uuid primary key default gen_random_uuid(),
  applied_at timestamptz not null default now(),
  -- One apply run (null for an undo).
  run_id uuid,
  proposal_id uuid references ads_proposals(id) on delete set null,
  product_asin text,
  rule text not null,
  -- keywords, targets, campaigns, negativeKeywords, campaignNegativeKeywords, negativeTargets
  entity_type text not null,
  -- Amazon's ID (for something created: the ID Amazon returned).
  entity_id text,
  -- bid, state, budget, placement:PLACEMENT_TOP…, create
  field text not null,
  old_value text,
  new_value text,
  api_status text not null check (api_status in ('applied', 'error')),
  api_error text,
  source text not null default 'approved' check (source in ('approved', 'auto')),
  -- The proposal's change this row came from (so a retry doesn't send it twice).
  change jsonb,
  undo_of uuid references ads_change_log(id) on delete set null,
  undone_by uuid references ads_change_log(id) on delete set null
);
create index if not exists ads_change_log_applied on ads_change_log (applied_at desc);
create index if not exists ads_change_log_proposal on ads_change_log (proposal_id);
alter table ads_change_log enable row level security;
revoke all on table ads_change_log from anon, authenticated;

alter table ads_products add column if not exists apply_bid_floor numeric;
alter table ads_products add column if not exists apply_bid_ceiling numeric;
-- Blank: budget changes are blocked for the product until a cap is set.
alter table ads_products add column if not exists apply_budget_cap numeric;

alter table ads_proposals drop constraint if exists ads_proposals_status_check;
alter table ads_proposals add constraint ads_proposals_status_check
  check (status in ('open', 'approved', 'skipped', 'snoozed', 'exported', 'uploaded', 'applied'));
