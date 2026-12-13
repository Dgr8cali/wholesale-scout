-- Step 7.9a follow-up: the first v1 impression share week (29 Nov 2026) finished with 0 rows stored and no
-- record of whether Amazon's file was empty or unreadable. Ask for such weeks again; the pull now logs the
-- file's row count and field names, and fails a week whose rows it can't read instead of holding it as done.
delete from ads_share_reports where status = 'done' and coalesce(rows, 0) = 0 and coalesce(scale, 'unknown') = 'unknown';
