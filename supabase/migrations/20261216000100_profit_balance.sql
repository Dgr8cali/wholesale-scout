-- Profit reconciliation: each settlement's beginning balance (a negative balance carried over, or 0),
-- so the page can check Amazon's total against the events in the settlement's period.
alter table fin_payouts add column if not exists beginning_balance numeric;
