alter table if exists tracked_x_posts
  add column if not exists is_in_rag boolean not null default false,
  add column if not exists first_seen_in_rag_at timestamptz,
  add column if not exists last_seen_in_rag_at timestamptz,
  add column if not exists last_seen_at timestamptz not null default now(),
  add column if not exists last_rag_reason text not null default '',
  add column if not exists last_run_key text not null default '';

create index if not exists tracked_x_posts_author_in_rag_idx
  on tracked_x_posts (author_normalized, is_in_rag, content_created_at desc, created_at desc);

create index if not exists tracked_x_posts_last_seen_idx
  on tracked_x_posts (last_seen_at desc);
