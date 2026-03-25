create extension if not exists pgcrypto;

create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists managed_authors (
  id uuid primary key default gen_random_uuid(),
  canonical_author text not null,
  canonical_author_normalized text not null unique,
  primary_handle text not null,
  primary_handle_normalized text not null unique,
  company text not null default '',
  company_normalized text not null default '',
  company_handle text not null default '',
  company_handle_normalized text not null default '',
  is_active boolean not null default true,
  source text not null default 'manual',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint managed_authors_primary_handle_format_check
    check (primary_handle_normalized ~ '^[a-z0-9_]{1,15}$'),
  constraint managed_authors_company_handle_format_check
    check (
      company_handle_normalized = ''
      or company_handle_normalized ~ '^[a-z0-9_]{1,15}$'
    )
);

create index if not exists managed_authors_active_idx
  on managed_authors (is_active, canonical_author_normalized);

drop trigger if exists managed_authors_set_updated_at on managed_authors;
create trigger managed_authors_set_updated_at
before update on managed_authors
for each row
execute function set_updated_at();

create table if not exists managed_author_aliases (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references managed_authors(id) on delete cascade,
  alias_type text not null,
  alias_value text not null,
  normalized_alias text not null,
  created_at timestamptz not null default now(),
  constraint managed_author_aliases_type_check
    check (alias_type in ('author', 'handle')),
  constraint managed_author_aliases_handle_format_check
    check (
      alias_type <> 'handle'
      or normalized_alias ~ '^[a-z0-9_]{1,15}$'
    ),
  unique (alias_type, normalized_alias)
);

create index if not exists managed_author_aliases_author_idx
  on managed_author_aliases (author_id, alias_type);

create table if not exists automation_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

drop trigger if exists automation_settings_set_updated_at on automation_settings;
create trigger automation_settings_set_updated_at
before update on automation_settings
for each row
execute function set_updated_at();

create table if not exists monitor_state (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

drop trigger if exists monitor_state_set_updated_at on monitor_state;
create trigger monitor_state_set_updated_at
before update on monitor_state
for each row
execute function set_updated_at();
