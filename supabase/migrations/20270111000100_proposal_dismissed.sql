-- Step 7.8b guard: a rule guard can dismiss an open proposal it would no longer raise, with the reason
-- (the Visibility rules' "noise – share under 1% (rule guard added)"). Kept for the history; not raised
-- again while the guard holds (the rule doesn't fire), and raised afresh if it passes later.
alter table ads_proposals drop constraint if exists ads_proposals_status_check;
alter table ads_proposals add constraint ads_proposals_status_check
  check (status in ('open', 'approved', 'skipped', 'snoozed', 'exported', 'uploaded', 'applied', 'dismissed'));
alter table ads_proposals add column if not exists dismiss_reason text;
