# Postgres Monitor Admin Migration

This project currently stores the managed polling watchlist and automation settings as whole JSON documents in Vercel Blob:

- watchlist: `automation/x-monitor-watchlist/current.json`
- settings: `automation/x-monitor-settings/current.json`
- monitor state: `automation/x-monitor-state/latest.json`

This migration moves the mutable admin state into Postgres while leaving immutable polling run history in Blob for now.

## Scope

Phase 1 moves:

- managed watchlist authors
- watchlist aliases
- automation settings
- monitor state

Phase 1 does not move:

- historical run summaries in `automation/x-monitor-runs/`
- RAG investor content blobs

That split keeps the first cut small and removes the main Blob rewrite problem: row-level edits to managed authors.

## Files Added

- SQL migration: [db/migrations/0001_monitor_admin.sql](/workspaces/investors-mcp/db/migrations/0001_monitor_admin.sql)
- Postgres client: [lib/db/postgres.ts](/workspaces/investors-mcp/lib/db/postgres.ts)
- Query helpers: [lib/db/monitor-admin.ts](/workspaces/investors-mcp/lib/db/monitor-admin.ts)
- Import script: [scripts/migrate-monitor-admin-to-postgres.ts](/workspaces/investors-mcp/scripts/migrate-monitor-admin-to-postgres.ts)

## Environment

The DB layer checks these environment variables in order:

1. `POSTGRES_URL_NON_POOLING`
2. `POSTGRES_URL`
3. `DATABASE_URL`

For Neon on Vercel, prefer `POSTGRES_URL_NON_POOLING` for migration scripts and write-heavy admin code.

## Schema Summary

### `managed_authors`

One row per editable managed author.

Key fields:

- canonical author name
- primary X handle
- optional company and company handle
- source
- active flag
- metadata json

### `managed_author_aliases`

Lookup rows for:

- author aliases
- handle aliases

This avoids fragile whole-document alias merging and supports stable row-level edits.

### `automation_settings`

Singleton JSON config table keyed by setting name.

Initial key:

- `x-monitor`

### `monitor_state`

Singleton JSON state table keyed by state name.

Initial key:

- `x-monitor`

## Cutover Plan

1. Provision Neon and inject `POSTGRES_URL_NON_POOLING` into local and Vercel environments.
2. Run [db/migrations/0001_monitor_admin.sql](/workspaces/investors-mcp/db/migrations/0001_monitor_admin.sql) in Neon.
3. Run the import script:

```bash
pnpm tsx scripts/migrate-monitor-admin-to-postgres.ts
```

4. Verify imported rows:

- `managed_authors`
- `managed_author_aliases`
- `automation_settings`
- `monitor_state`

5. Change read paths to:

- DB first
- Blob fallback only if DB returns empty or is unconfigured

6. Change write paths to:

- DB first
- optionally dual-write Blob for one deploy as rollback insurance

7. After one stable deploy window, remove Blob writes for watchlist/settings/state.

## Recommended Refactor Order

### 1. Watchlist

Refactor [lib/automation/watchlist.ts](/workspaces/investors-mcp/lib/automation/watchlist.ts):

- `loadManagedWatchAuthors()`
- `addManagedWatchAuthor()`
- `updateManagedWatchAuthor()`

Target behavior:

- DB-first reads using `listManagedWatchAuthorsFromDb()`
- DB writes using `upsertManagedWatchAuthorInDb()`
- optional Blob fallback only during cutover

This should happen first because it unblocks editable Authors in RAG.

### 2. Automation Settings

Refactor [lib/automation/monitor-settings.ts](/workspaces/investors-mcp/lib/automation/monitor-settings.ts):

- `loadMonitorSettings()`
- `saveMonitorSettings()`

Target behavior:

- load from `automation_settings`
- save to `automation_settings`

### 3. Monitor State

Refactor [app/api/automation/monitor-x/route.ts](/workspaces/investors-mcp/app/api/automation/monitor-x/route.ts):

- replace Blob-backed state load/save with `monitor_state`
- keep run summaries in Blob

### 4. Optional Run Index

If reporting queries become slower or more complex, add a separate `monitor_runs` table later that stores:

- core indexed columns
- `run_blob_path`
- compact `summary jsonb`

The full run payload can still remain in Blob.

## Why This Split

Mutable admin/config data belongs in Postgres because it needs:

- row-level edits
- safer concurrent writes
- alias lookups
- stable IDs
- eventual auditability

Immutable run history can stay in Blob longer because it is append-heavy and already modeled as full JSON payloads.

## Validation Checklist

- Add a managed author in the UI and confirm a new `managed_authors` row appears.
- Edit a managed author and confirm alias rows update correctly.
- Load/save automation settings and confirm the `automation_settings` row changes.
- Run `/api/automation/monitor-x` and confirm cursor/state updates in `monitor_state`.
- Confirm reporting still loads historical runs from Blob.
