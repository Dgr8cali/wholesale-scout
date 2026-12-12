-- Sponsored Brands (SB) and Sponsored Display (SD), step 6.10: the same tables as Sponsored Products, each campaign
-- marked with its ad type (everything under a campaign takes the campaign's), the SB and SD reports in the daily pull,
-- SB's purchased-product sales (to split a multi-product SB campaign's spend), SB and SD creation through the launch
-- tables, and the creative assets uploaded to Amazon's asset library.

alter table ads_campaigns add column if not exists ad_type text not null default 'SP' check (ad_type in ('SP', 'SB', 'SD'));
update ads_campaigns set ad_type = 'SB' where ad_type = 'SP' and type ilike '%brand%';
update ads_campaigns set ad_type = 'SD' where ad_type = 'SP' and type ilike '%display%';
-- The ASINs an SB campaign's ads show (or an SD campaign's product ads), from Amazon's entity lists.
alter table ads_campaigns add column if not exists asins text[];
-- SB: the ad format (productCollection, video…); SD: the tactic (T00020 contextual, T00030 audiences) and cost type.
alter table ads_campaigns add column if not exists ad_format text;
alter table ads_campaigns add column if not exists cost_type text;
create index if not exists ads_campaigns_ad_type on ads_campaigns (ad_type);

alter table ads_api_reports drop constraint if exists ads_api_reports_report_type_check;
alter table ads_api_reports add constraint ads_api_reports_report_type_check check (report_type in (
  'campaigns', 'search_terms', 'targeting', 'advertised_products',
  'sb_campaigns', 'sb_search_terms', 'sb_targeting', 'sb_purchased_products',
  'sd_campaigns', 'sd_targeting', 'sd_advertised_products'));

-- SB's attributed sales by purchased ASIN (Amazon's sbPurchasedProduct report): how a campaign advertising several
-- products has its spend split between them.
create table if not exists ads_sb_purchased (
  campaign uuid not null references ads_campaigns(id) on delete cascade,
  asin text not null,
  date_from date not null,
  date_to date not null,
  orders integer not null default 0,
  sales numeric not null default 0,
  units integer,
  import_id uuid references ads_imports(id) on delete cascade,
  primary key (campaign, asin, date_from, date_to)
);
alter table ads_sb_purchased enable row level security;
revoke all on table ads_sb_purchased from anon, authenticated;

-- SB and SD creation use the launch tables: the launch's ad type, its kind of item, and SB's moderation status.
alter table ads_launches add column if not exists ad_type text not null default 'SP' check (ad_type in ('SP', 'SB', 'SD'));
alter table ads_launches add column if not exists moderation jsonb;
alter table ads_launches add column if not exists moderation_checked_at timestamptz;
alter table ads_launch_items drop constraint if exists ads_launch_items_kind_check;
alter table ads_launch_items add constraint ads_launch_items_kind_check check (kind in (
  'campaign', 'adGroup', 'productAd', 'keyword', 'target', 'autoTarget', 'negativeKeyword',
  'sbCampaign', 'sbAdGroup', 'sbAd', 'sbKeyword', 'sbNegativeKeyword',
  'sdCampaign', 'sdAdGroup', 'sdProductAd', 'sdTarget'));

-- Creative assets (a brand logo, a video) uploaded to Amazon's asset library from WS.
create table if not exists ads_assets (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('logo', 'video', 'image')),
  name text not null,
  mime text not null,
  bytes integer not null,
  width integer,
  height integer,
  amazon_asset_id text,
  amazon_version text,
  status text not null default 'uploaded' check (status in ('uploaded', 'registered', 'failed')),
  error text,
  created_at timestamptz not null default now()
);
alter table ads_assets enable row level security;
revoke all on table ads_assets from anon, authenticated;

-- The daily read of the SB and SD structure (campaigns, ad groups, ads, keywords, targets): when it last ran and why it failed.
alter table ads_connection add column if not exists structure_read_at timestamptz;
alter table ads_connection add column if not exists structure_error text;
