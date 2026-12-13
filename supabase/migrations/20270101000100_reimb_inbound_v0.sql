-- Inbound shortfall from Fulfillment Inbound v0 (getShipments + getShipmentItemsByShipmentId) for the
-- shipments v2024-03-20 doesn't return: no inbound plan, and items carry v0's QuantityReceived.
alter table reimb_inbound alter column plan_id drop not null;
alter table reimb_inbound add column if not exists source text not null default 'v2024' check (source in ('v2024', 'v0'));
