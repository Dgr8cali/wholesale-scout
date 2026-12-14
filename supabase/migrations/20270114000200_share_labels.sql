-- Step 7.9a: keep the adProduct labels and the row count of each impression share file, so the exact label
-- Amazon uses for Sponsored Products can be recorded in the rules register. The newest week is asked for once more.
alter table ads_share_reports add column if not exists ad_products text[];
alter table ads_share_reports add column if not exists file_rows integer;
delete from ads_share_reports where week_start = '2026-12-06' and status = 'done';
