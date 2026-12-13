-- Listing optimiser (Step 7.4): each listing's content as Amazon holds it (read daily with the listing
-- guard), Amazon's limits per product type (Product Type Definitions), drafts, and the changes sent to
-- Amazon (only on approval, VALIDATION_PREVIEW first; the previous values kept for Undo).

create table if not exists listing_content (
  asin text primary key,
  sku text,
  product_type text,
  title text,
  bullets jsonb not null default '[]',
  description text,
  backend text,
  brand text,
  images jsonb not null default '[]',
  main_image_px integer,
  aplus boolean,
  browse_node text,
  issues jsonb not null default '[]',
  language_tag text,
  fetched_at timestamptz not null default now(),
  score integer,
  audit jsonb,
  audited_at timestamptz
);

create table if not exists listing_ptd (
  product_type text primary key,
  limits jsonb not null,
  version text,
  fetched_at timestamptz not null default now()
);

create table if not exists listing_drafts (
  asin text primary key,
  title text not null,
  bullets jsonb not null default '[]',
  backend text not null default '',
  source text not null check (source in ('scout', 'edited')),
  model text,
  cost_gbp numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists listing_changes (
  id uuid primary key default gen_random_uuid(),
  asin text not null,
  sku text not null,
  product_type text not null,
  -- [{ field, label, old: [], new: [] }]
  changes jsonb not null,
  -- patchListingsItem's body
  patch jsonb not null,
  status text not null check (status in ('previewed', 'preview_invalid', 'submitted', 'accepted', 'invalid', 'live', 'error', 'cancelled')),
  preview jsonb,
  submission_id text,
  amazon_status text,
  amazon_issues jsonb,
  error text,
  source text not null default 'manual' check (source in ('manual', 'mcp')),
  undo_of uuid references listing_changes(id) on delete set null,
  undone_by uuid references listing_changes(id) on delete set null,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  checked_at timestamptz,
  live_at timestamptz,
  -- Sales and Traffic reports for the 14 days before and after: { before: { reportId, status, from, to, data }, after: … }
  results jsonb not null default '{}'
);
create index if not exists listing_changes_asin on listing_changes (asin, created_at desc);

alter table ads_ai_calls drop constraint if exists ads_ai_calls_feature_check;
alter table ads_ai_calls add constraint ads_ai_calls_feature_check check (feature in ('explain', 'review', 'targets', 'pl_reviews', 'pl_listing', 'ask_scout', 'listing_draft'));
