-- The ad account in use isn't shared with WS (Amazon's "Only selected accounts"): the login still works, so this is
-- kept apart from needs_reconnect. Set when GET /v2/profiles no longer lists the profile; cleared when it's back.
alter table ads_connection add column if not exists not_shared_at timestamptz;
-- When Amazon was last asked whether it's back (at most every 15 minutes).
alter table ads_connection add column if not exists not_shared_checked_at timestamptz;
