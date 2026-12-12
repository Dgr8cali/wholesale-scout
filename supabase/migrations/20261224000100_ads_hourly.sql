-- Dayparting, data side: hourly Sponsored Products metrics per campaign, from the Amazon Ads console's scheduled
-- hourly campaign report (emailed to WS's Resend inbound address, or uploaded as a CSV). Date and hour are the
-- marketplace's own time as the report gives them (UK: Europe/London, so BST in summer).

create table if not exists ads_hourly_imports (
  id          uuid primary key default gen_random_uuid(),
  source      text not null check (source in ('email', 'upload')),
  -- Resend's received email id: the same email is never imported twice.
  email_id    text unique,
  file_name   text,
  status      text not null check (status in ('imported', 'failed', 'skipped')),
  rows        integer not null default 0,
  campaigns   integer not null default 0,
  date_from   date,
  date_to     date,
  error       text,
  received_at timestamptz not null default now()
);
create index if not exists ads_hourly_imports_received on ads_hourly_imports (received_at desc);

create table if not exists ads_hourly (
  campaign_id   text not null,
  date          date not null,
  hour          smallint not null check (hour between 0 and 23),
  campaign_name text,
  impressions   integer not null default 0,
  clicks        integer not null default 0,
  cost          numeric not null default 0,
  orders        integer not null default 0,
  sales         numeric not null default 0,
  import_id     uuid references ads_hourly_imports(id) on delete set null,
  updated_at    timestamptz not null default now(),
  primary key (campaign_id, date, hour)
);
create index if not exists ads_hourly_date on ads_hourly (date);

alter table ads_hourly_imports enable row level security;
alter table ads_hourly enable row level security;
revoke all on table ads_hourly_imports from anon, authenticated;
revoke all on table ads_hourly from anon, authenticated;
