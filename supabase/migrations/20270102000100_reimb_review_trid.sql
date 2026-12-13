-- Reimbursements respect Amazon's verdict: "For review" claims (customer-damaged returns, not counted as owed)
-- and the portal's transaction item ID (TRID), entered by you, for the case text.
alter table reimb_claims drop constraint if exists reimb_claims_status_check;
alter table reimb_claims add constraint reimb_claims_status_check check (status in ('open', 'review', 'filed', 'reimbursed', 'dismissed'));
alter table reimb_claims add column if not exists trid text;
