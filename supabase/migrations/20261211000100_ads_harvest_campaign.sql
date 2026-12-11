-- "Harvest into campaign" (Ads → Dashboard → Price, costs and target): Amazon's campaign ID that a
-- product's harvested keywords go to. Null: its newest enabled Exact campaign.
alter table ads_products add column if not exists harvest_campaign_id text;
