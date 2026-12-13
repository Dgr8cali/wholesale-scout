-- Step 7.3c: where a supplier's goods arrive, and the duplicate-receipt guard.

-- Where receipts from this supplier go by default: home (self-ship), fba (straight to Amazon or a prep centre:
-- recorded as FBA inbound, SP-API owns the FBA level) or tiktok_fbt. Null: wholesale suppliers fba, others home.
alter table suppliers add column if not exists receive_into text check (receive_into in ('home', 'fba', 'tiktok_fbt'));

-- An adjustment that removes a manual receipt duplicating a Tracker receipt points at it (deleting the
-- adjustment undoes it; the pair is no longer flagged while it stands).
alter table stock_movements add column if not exists cancels_id uuid references stock_movements(id) on delete set null;
create index if not exists stock_movements_cancels on stock_movements (cancels_id) where cancels_id is not null;
