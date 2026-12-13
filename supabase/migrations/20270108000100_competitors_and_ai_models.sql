-- Step 7.5: Competitor tracker, terms marked not relevant, AI model per job.

-- Competitors you track for each of your products (up to 10, enforced in WS).
create table if not exists competitor_tracked (
  asin text not null,
  competitor_asin text not null,
  -- How it was added: approved from a suggestion, or typed by you.
  source text not null default 'manual' check (source in ('manual', 'suggested')),
  added_at timestamptz not null default now(),
  primary key (asin, competitor_asin)
);
create index if not exists competitor_tracked_comp on competitor_tracked (competitor_asin);

-- Suggestions waiting for you to approve or turn down (nothing is tracked until you approve it).
create table if not exists competitor_candidates (
  asin text not null,
  competitor_asin text not null,
  sources text[] not null default '{}',
  evidence text[] not null default '{}',
  score numeric not null default 0,
  status text not null default 'suggested' check (status in ('suggested', 'approved', 'rejected')),
  suggested_at timestamptz not null default now(),
  decided_at timestamptz,
  primary key (asin, competitor_asin)
);

-- One snapshot per ASIN a day (a second run the same day replaces it): yours and your competitors'.
create table if not exists competitor_snapshots (
  asin text not null,
  day date not null,
  snap jsonb not null,
  captured_at timestamptz not null default now(),
  primary key (asin, day)
);

-- Keepa's price history for the sparklines (90 days, refreshed with each Keepa read).
create table if not exists competitor_keepa_history (
  asin text primary key,
  points jsonb not null default '[]',
  updated_at timestamptz not null default now()
);

-- Changes between snapshots, with before and after. One per ASIN, kind and day.
create table if not exists competitor_alerts (
  id bigserial primary key,
  competitor_asin text not null,
  day date not null,
  kind text not null,
  before text,
  after text,
  detail text,
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  unique (competitor_asin, kind, day)
);
create index if not exists competitor_alerts_day on competitor_alerts (day desc);

-- The daily run: what's left to read, back-off after a 429, the calls made and Keepa tokens used.
create table if not exists competitor_runs (
  day date primary key,
  pending text[] not null default '{}',
  done integer not null default 0,
  attempts integer not null default 0,
  backoff_until timestamptz,
  summary_calls integer not null default 0,
  fallback_calls integer not null default 0,
  fallback_asins text[] not null default '{}',
  catalog_calls integer not null default 0,
  keepa_tokens integer not null default 0,
  errors jsonb not null default '[]',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  emailed_at timestamptz
);

-- Alert thresholds (price change % and the rest), editable on the Competitors tab.
create table if not exists competitor_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- A converting search term marked "Not relevant to this product": out of coverage and Scout's drafts until restored.
create table if not exists listing_term_dismissals (
  asin text not null,
  term text not null,
  reason text not null,
  dismissed_at timestamptz not null default now(),
  primary key (asin, term)
);

-- AI model per job: listing copy (Draft with Scout, the Listing Writer) on its own model, Opus 5.5 by default.
insert into ads_ai_settings (key, value) values ('draftModel', 'claude-opus-5-5') on conflict (key) do nothing;
-- The main model went to Opus only so drafts would use it: back to Sonnet 5.5 for reviews, Explain, targets and Ask Scout.
update ads_ai_settings set value = 'claude-sonnet-5-5', updated_at = now() where key = 'model' and value = 'claude-opus-5-5';
-- Price overrides that were the old, wrong table defaults (Opus 5.5 $5/$25, Sonnet 5.5 $3/$15): dropped so the checked prices apply.
delete from ads_ai_settings where (key = 'priceIn:claude-opus-5-5' and value = '5') or (key = 'priceOut:claude-opus-5-5' and value = '25')
  or (key = 'priceIn:claude-sonnet-5-5' and value = '3') or (key = 'priceOut:claude-sonnet-5-5' and value = '15');
