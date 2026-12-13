-- Step 7.4a: when an emailed report's signed link stops working (X-Amz-Date + X-Amz-Expires), shown next to
-- Reprocess in Dayparting → Latest imports.
alter table ads_hourly_imports add column if not exists link_expires_at timestamptz;
