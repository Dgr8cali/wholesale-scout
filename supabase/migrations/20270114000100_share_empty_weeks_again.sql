-- Step 7.9a: the week of 6 Dec 2026 came back with 59 rows that WS dropped as "another ad product" (Amazon's
-- adProduct label wasn't SP/SPONSORED_PRODUCTS). The filter now drops only Brands/Display rows; ask again.
delete from ads_share_reports where status = 'done' and coalesce(rows, 0) = 0 and coalesce(scale, 'unknown') = 'unknown';
