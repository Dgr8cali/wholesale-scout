-- Direct edits from WS (Ads → Dashboard, Search terms, Keywords, campaign detail): logged with source 'manual',
-- undoable, and counted by the 7-day cool-off like any change WS sends.
alter table ads_change_log drop constraint if exists ads_change_log_source_check;
alter table ads_change_log add constraint ads_change_log_source_check check (source in ('approved', 'auto', 'dayparting', 'manual'));
-- The product page's Recent edits.
create index if not exists ads_change_log_source_asin on ads_change_log (source, product_asin, applied_at desc);
