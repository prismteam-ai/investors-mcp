create table if not exists monitor_run_locks (
  key text primary key,
  owner text not null,
  acquired_at timestamptz not null,
  expires_at timestamptz not null,
  started_at timestamptz not null,
  dry_run boolean not null,
  force_run boolean not null,
  author_filter text not null default '',
  updated_at timestamptz not null default now()
);

drop trigger if exists monitor_run_locks_set_updated_at on monitor_run_locks;
create trigger monitor_run_locks_set_updated_at
before update on monitor_run_locks
for each row
execute function set_updated_at();

create table if not exists monitor_runs (
  id uuid primary key default gen_random_uuid(),
  run_key text not null unique,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  summary jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists monitor_runs_started_at_idx
  on monitor_runs (started_at desc);
