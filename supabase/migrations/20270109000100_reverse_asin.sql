-- Step 7.7: Reverse ASIN keywords. Top Search Terms is kept for 12 weeks (rows for your terms, your
-- ASINs and tracked competitors); each report's file size and rows read; defence alerts; Amazon Ads
-- keyword suggestions for a competitor (only if Amazon accepts a competitor's ASIN: see the probe).

alter table kw_reports add column if not exists bytes bigint;
alter table kw_reports add column if not exists scanned integer;

-- Reverse ASIN looks rows up by clicked ASIN.
create index if not exists kw_top_terms_asin on kw_top_terms (clicked_asin, week_start desc);

-- A competitor newly in the top 3 on one of your top converting terms, or your product dropping out of it.
create table if not exists kw_defence_alerts (
  id bigserial primary key,
  asin text not null,
  week_start date not null,
  term text not null,
  kind text not null check (kind in ('entered', 'dropped')),
  competitor_asin text not null default '',
  before text,
  after text,
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  emailed_at timestamptz,
  unique (asin, week_start, term, kind, competitor_asin)
);
create index if not exists kw_defence_alerts_asin on kw_defence_alerts (asin, week_start desc);

-- Amazon Ads keyword suggestions for a competitor's ASIN (KEYWORDS_FOR_ASINS), the latest answer.
create table if not exists kw_competitor_recs (
  asin text not null,
  keyword text not null,
  match_type text not null default '',
  rank integer,
  bid numeric,
  fetched_at timestamptz not null default now(),
  primary key (asin, keyword, match_type)
);

-- The one-off test: does Amazon Ads suggest keywords for an ASIN that isn't yours?
alter table kw_finder_state add column if not exists competitor_recs_probe jsonb;

alter table kw_defence_alerts enable row level security;
alter table kw_competitor_recs enable row level security;
revoke all on kw_defence_alerts, kw_competitor_recs from anon, authenticated;
