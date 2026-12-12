-- Seller names for alerts (Listing watch emails and panels), from Keepa's seller lookup.
-- A name is reused for 30 days; a seller is looked up at most once a day (checked_at), also when Keepa has no name.
create table if not exists seller_names (
  seller_id  text primary key,
  name       text,
  checked_at timestamptz not null default now(),
  named_at   timestamptz
);

alter table seller_names enable row level security;
revoke all on table seller_names from anon, authenticated;
