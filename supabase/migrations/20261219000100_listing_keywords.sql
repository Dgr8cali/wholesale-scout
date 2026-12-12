-- Listing keywords: per product, terms to work into the title, bullets and backend search terms.
-- Kept in the app only; nothing here edits the Amazon listing.
create table if not exists listing_keywords (
  asin text not null,
  keyword text not null,
  -- Lower case, punctuation out, single spaces: one row per term however it was typed.
  norm text not null,
  source text not null default 'keyword finder',
  added_at timestamptz not null default now(),
  primary key (asin, norm)
);
alter table listing_keywords enable row level security;
revoke all on listing_keywords from anon, authenticated;
