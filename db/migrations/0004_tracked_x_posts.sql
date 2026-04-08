create table if not exists tracked_x_posts (
  id uuid primary key default gen_random_uuid(),
  author_normalized text not null,
  author text not null,
  author_handle text not null,
  source_uri text not null,
  source_uri_normalized text not null,
  status_id text not null,
  title text not null default '',
  post_date date,
  content_created_at timestamptz,
  interaction_type text not null default '',
  interaction_parent_status_id text not null default '',
  interaction_parent_author_handle text not null default '',
  interaction_detection_method text not null default '',
  reply_target_handles text[] not null default '{}'::text[],
  is_reply_to_other boolean not null default false,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tracked_x_posts_author_handle_format_check
    check (author_handle ~ '^[a-z0-9_]{1,15}$'),
  constraint tracked_x_posts_interaction_type_check
    check (interaction_type in ('', 'original', 'reply', 'quote', 'repost', 'unknown')),
  constraint tracked_x_posts_detection_method_check
    check (interaction_detection_method in ('', 'x_api_metadata', 'heuristic')),
  unique (author_normalized, status_id)
);

create index if not exists tracked_x_posts_author_created_idx
  on tracked_x_posts (author_normalized, content_created_at desc, created_at desc);

create index if not exists tracked_x_posts_reply_idx
  on tracked_x_posts (author_normalized, is_reply_to_other, content_created_at desc, created_at desc);

create index if not exists tracked_x_posts_source_uri_idx
  on tracked_x_posts (source_uri_normalized);

create index if not exists tracked_x_posts_reply_targets_gin_idx
  on tracked_x_posts using gin (reply_target_handles);

drop trigger if exists tracked_x_posts_set_updated_at on tracked_x_posts;
create trigger tracked_x_posts_set_updated_at
before update on tracked_x_posts
for each row
execute function set_updated_at();
