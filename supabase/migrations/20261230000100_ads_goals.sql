-- Ads goal modes (step 7.1): one Goal per product (Launch, Grow, Profit, Defend, Clear stock or
-- Custom) driving its target ACoS, the rules' bid limits and behaviour, budgets and dayparting, from
-- its own break-even ACoS. Every product starts on Custom (today's values): nothing changes on deploy.

alter table ads_products add column if not exists goal text not null default 'custom';
alter table ads_products drop constraint if exists ads_products_goal_check;
alter table ads_products add constraint ads_products_goal_check
  check (goal in ('custom', 'launch', 'grow', 'profit', 'defend', 'clear_stock'));
-- Defend: the brand name(s) an exact keyword is defended for (comma-separated); blank uses the listing's brand.
alter table ads_products add column if not exists goal_brand text;
alter table ads_products add column if not exists goal_set_at timestamptz;

-- The presets (Ads → Rules → Ad settings → Goals), saved over the built-in defaults.
create table if not exists ads_goal_presets (
  id int primary key default 1 check (id = 1),
  presets jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table ads_goal_presets enable row level security;
revoke all on table ads_goal_presets from anon, authenticated;

-- The launch plan's phase last seen, so a new phase is proposed once. 'baseline': a plan from before
-- goals; its current phase is recorded on the first look without a proposal or email.
alter table ads_launch_plans add column if not exists goal_phase text;
update ads_launch_plans set goal_phase = 'baseline' where goal_phase is null;

-- Goal changes proposed when a launch plan reaches a new phase (never switched automatically).
create table if not exists ads_goal_suggestions (
  id uuid primary key default gen_random_uuid(),
  -- asin:plan start:phase, so each phase of each plan is proposed once.
  key text not null unique,
  asin text not null,
  phase text not null check (phase in ('launch', 'steady')),
  from_goal text not null,
  to_goal text not null check (to_goal in ('custom', 'launch', 'grow', 'profit', 'defend', 'clear_stock')),
  reason text not null,
  status text not null default 'open' check (status in ('open', 'accepted', 'dismissed')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists ads_goal_suggestions_open on ads_goal_suggestions (status, created_at desc);
alter table ads_goal_suggestions enable row level security;
revoke all on table ads_goal_suggestions from anon, authenticated;
