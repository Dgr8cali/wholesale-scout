-- The remote MCP server (step 6.11): Claude (a claude.ai custom connector) uses WS at /mcp with OAuth 2.1.
-- Clients register themselves (dynamic client registration), the owner approves on the consent page, and the client
-- gets a short-lived access token and a refresh token. Only hashes of codes and tokens are stored. Every tool call
-- is logged in mcp_audit (never a secret argument). A direct edit is previewed first and sent by its preview's id.
-- Changes made through MCP go in ads_change_log with source 'mcp'.

create table if not exists mcp_clients (
  id uuid primary key default gen_random_uuid(),
  client_id text not null unique,
  client_name text not null,
  redirect_uris text[] not null,
  created_at timestamptz not null default now(),
  -- Set when the owner first approves it (unapproved registrations aren't shown in Settings).
  approved_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table if not exists mcp_codes (
  code_hash text primary key,
  client_id text not null references mcp_clients (client_id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scopes text[] not null,
  resource text,
  email text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

create table if not exists mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  kind text not null check (kind in ('access', 'refresh')),
  client_id text not null references mcp_clients (client_id) on delete cascade,
  -- One approval's tokens share a grant: reusing a spent refresh token revokes the whole grant.
  grant_id uuid not null,
  scopes text[] not null,
  resource text,
  email text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists mcp_tokens_client on mcp_tokens (client_id);
create index if not exists mcp_tokens_grant on mcp_tokens (grant_id);

create table if not exists mcp_audit (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  client_id text,
  tool text not null,
  ok boolean not null,
  error text,
  -- The arguments with anything secret-looking taken out.
  args jsonb,
  ms integer
);
create index if not exists mcp_audit_at on mcp_audit (at desc);
create index if not exists mcp_audit_client on mcp_audit (client_id, at desc);

create table if not exists mcp_edit_previews (
  id uuid primary key default gen_random_uuid(),
  client_id text not null,
  inputs jsonb not null,
  confirm jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

alter table mcp_clients enable row level security;
alter table mcp_codes enable row level security;
alter table mcp_tokens enable row level security;
alter table mcp_audit enable row level security;
alter table mcp_edit_previews enable row level security;

alter table ads_change_log drop constraint if exists ads_change_log_source_check;
alter table ads_change_log add constraint ads_change_log_source_check check (source in ('approved', 'auto', 'dayparting', 'manual', 'launch', 'mcp'));
