alter table managed_authors
  alter column primary_handle set default '',
  alter column primary_handle_normalized set default '';

alter table managed_authors
  drop constraint if exists managed_authors_primary_handle_format_check;

alter table managed_authors
  add constraint managed_authors_primary_handle_format_check
    check (
      primary_handle_normalized = ''
      or primary_handle_normalized ~ '^[a-z0-9_]{1,15}$'
    );

alter table managed_authors
  drop constraint if exists managed_authors_primary_handle_normalized_key;

create unique index if not exists managed_authors_primary_handle_unique_idx
  on managed_authors (primary_handle_normalized)
  where primary_handle_normalized <> '';
