import type { MonitorAutomationSettings } from "@/lib/automation/monitor-settings";
import type { ManagedWatchAuthor } from "@/lib/automation/watchlist";
import { requirePostgresSql } from "@/lib/db/postgres";

export const AUTOMATION_SETTINGS_KEY = "x-monitor";
export const MONITOR_STATE_KEY = "x-monitor";
export const MONITOR_RUN_LOCK_KEY = "x-monitor";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

export type MonitorRunLockInput = {
  owner: string;
  startedAt: string;
  dryRun: boolean;
  forceRun: boolean;
  authorFilter?: string;
  ttlSeconds: number;
};

export type MonitorRunLockRecord = {
  key: string;
  owner: string;
  acquiredAt: string;
  expiresAt: string;
  startedAt: string;
  dryRun: boolean;
  forceRun: boolean;
  authorFilter: string;
  updatedAt: string;
};

export type MonitorRunRecord<T extends JsonValue = JsonObject> = {
  id: string;
  runKey: string;
  startedAt: string;
  finishedAt: string;
  summary: T;
  createdAt: string;
};

export type TrackedXPostInteractionType = "original" | "reply" | "quote" | "repost" | "unknown" | "";

export type TrackedXPostDetectionMethod = "x_api_metadata" | "heuristic" | "";

export type TrackedXPostUpsertInput = {
  authorNormalized: string;
  author: string;
  authorHandle: string;
  sourceUri: string;
  statusId: string;
  title?: string;
  postDate?: string;
  contentCreatedAt?: string;
  interactionType?: TrackedXPostInteractionType;
  interactionParentStatusId?: string;
  interactionParentAuthorHandle?: string;
  interactionDetectionMethod?: TrackedXPostDetectionMethod;
  replyTargetHandles?: string[];
  isReplyToOther?: boolean;
  isInRag?: boolean;
  seenAt?: string;
  ragReason?: string;
  runKey?: string;
  metadata?: JsonValue;
};

export type AuthorRagConsumptionSummaryRow = {
  authorNormalized: string;
  author: string;
  records: number;
  uniqueSources: number;
  publishDateFrom: string;
  publishDateTo: string;
  contentCreatedAtFrom: string;
  contentCreatedAtTo: string;
  indexedAtFrom: string;
  indexedAtTo: string;
  uniquePublishDates: number;
  missingDateFields: number;
};

export type AuthorRepliesDailyActivityRecord = {
  date: string;
  posts: number;
  replies: number;
  articlePosts: number;
  postPosts: number;
  articleReplies: number;
  postReplies: number;
};

export type AuthorRepliesActivityEventRecord = {
  activityAt: string;
  isReply: boolean;
  contentType: "post" | "article";
};

export type AuthorRepliesByHandleEventRecord = {
  handle: string;
  activityAt: string;
  contentType: "post" | "article";
};

export type AuthorReplyTargetRecord = {
  handle: string;
  knownAuthor: string;
  replyRecords: number;
  articleReplyRecords: number;
  postReplyRecords: number;
  firstReplyDate: string;
  lastReplyDate: string;
  sourceExamples: string[];
};

export type AuthorRepliesReportRecord = {
  generatedAt: string;
  author: string;
  prefix: string;
  totals: {
    scannedRecords: number;
    replyRecords: number;
    articleRecords: number;
    postRecords: number;
    articleReplyRecords: number;
    postReplyRecords: number;
    uniqueReplyTargets: number;
    fetchErrors: number;
  };
  dailyActivity: AuthorRepliesDailyActivityRecord[];
  activityEvents: AuthorRepliesActivityEventRecord[];
  replyActivityEvents: AuthorRepliesByHandleEventRecord[];
  replies: AuthorReplyTargetRecord[];
};

type AliasType = "author" | "handle";

type ManagedAuthorBaseRow = {
  id: string;
  canonicalAuthor: string;
  canonicalAuthorNormalized: string;
  primaryHandle: string;
  primaryHandleNormalized: string;
  company: string;
  companyNormalized: string;
  companyHandle: string;
  companyHandleNormalized: string;
  isActive: boolean;
  source: string;
  metadata: JsonValue;
  createdAt: string;
  updatedAt: string;
};

type ManagedAuthorAliasRow = {
  authorId: string;
  aliasType: AliasType;
  aliasValue: string;
  normalizedAlias: string;
};

export type ManagedAuthorRecord = ManagedAuthorBaseRow & {
  authorAliases: string[];
  handleAliases: string[];
};

export type ManagedAuthorUpsertInput = {
  id?: string;
  originalHandle?: string;
  author: string;
  handle?: string;
  company?: string;
  companyHandle?: string;
  authorAliases?: string[];
  handleAliases?: string[];
  isActive?: boolean;
  source?: string;
  metadata?: JsonValue;
  mergeWithExisting?: boolean;
};

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAuthorKey(value: unknown): string {
  return normalizeWhitespace(value).toLowerCase();
}

function normalizeHandle(value: unknown): string {
  return normalizeWhitespace(value).replace(/^@+/, "").toLowerCase();
}

function normalizeAliases(values: unknown[], type: AliasType, primary: string): string[] {
  const normalizedPrimary = type === "handle" ? normalizeHandle(primary) : normalizeAuthorKey(primary);
  const seen = new Set<string>();
  const out: string[] = [];

  for (const value of values) {
    const clean = type === "handle" ? normalizeHandle(value) : normalizeWhitespace(value);
    const normalized = type === "handle" ? clean : normalizeAuthorKey(clean);
    if (!clean || !normalized || normalized === normalizedPrimary || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(clean);
  }

  return out;
}

function normalizeIsoDate(value: unknown): string {
  const normalized = normalizeWhitespace(value);
  if (!normalized) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return normalized;
  const parsed = Date.parse(normalized);
  if (Number.isNaN(parsed)) return "";
  return new Date(parsed).toISOString().slice(0, 10);
}

function normalizeIsoDateTime(value: unknown): string {
  const normalized = normalizeWhitespace(value);
  if (!normalized) return "";
  const parsed = Date.parse(normalized);
  if (Number.isNaN(parsed)) return "";
  return new Date(parsed).toISOString();
}

function normalizeTrackedInteractionType(value: unknown): TrackedXPostInteractionType {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (
    normalized === "original" ||
    normalized === "reply" ||
    normalized === "quote" ||
    normalized === "repost" ||
    normalized === "unknown"
  ) {
    return normalized;
  }
  return "";
}

function normalizeTrackedDetectionMethod(value: unknown): TrackedXPostDetectionMethod {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (normalized === "x_api_metadata" || normalized === "heuristic") {
    return normalized;
  }
  return "";
}

function normalizeReplyTargetHandles(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const value of values) {
    const handle = normalizeHandle(value);
    if (!handle || seen.has(handle)) continue;
    seen.add(handle);
    out.push(handle);
  }

  return out;
}

function assertHandle(handle: string, label: string): void {
  if (!handle) return;
  if (!/^[a-z0-9_]{1,15}$/.test(handle)) {
    throw new Error(`${label} must be 1-15 chars using letters, numbers, or underscore.`);
  }
}

function baseRowSelection() {
  return `
    select
      id::text as "id",
      canonical_author as "canonicalAuthor",
      canonical_author_normalized as "canonicalAuthorNormalized",
      primary_handle as "primaryHandle",
      primary_handle_normalized as "primaryHandleNormalized",
      company as "company",
      company_normalized as "companyNormalized",
      company_handle as "companyHandle",
      company_handle_normalized as "companyHandleNormalized",
      is_active as "isActive",
      source as "source",
      metadata as "metadata",
      created_at::text as "createdAt",
      updated_at::text as "updatedAt"
    from managed_authors
  `;
}

async function listManagedAuthorBaseRows(): Promise<ManagedAuthorBaseRow[]> {
  const sql = requirePostgresSql();
  return sql.unsafe<ManagedAuthorBaseRow[]>(
    `${baseRowSelection()} where is_active = true order by canonical_author_normalized asc`
  );
}

async function listManagedAuthorAliasRows(authorIds?: string[]): Promise<ManagedAuthorAliasRow[]> {
  const sql = requirePostgresSql();
  if (!authorIds?.length) {
    return sql<ManagedAuthorAliasRow[]>`
      select
        author_id::text as "authorId",
        alias_type as "aliasType",
        alias_value as "aliasValue",
        normalized_alias as "normalizedAlias"
      from managed_author_aliases
      order by author_id asc, alias_type asc, normalized_alias asc
    `;
  }

  return sql<ManagedAuthorAliasRow[]>`
    select
      author_id::text as "authorId",
      alias_type as "aliasType",
      alias_value as "aliasValue",
      normalized_alias as "normalizedAlias"
    from managed_author_aliases
    where author_id = any(${authorIds}::uuid[])
    order by author_id asc, alias_type asc, normalized_alias asc
  `;
}

function hydrateManagedAuthors(
  baseRows: ManagedAuthorBaseRow[],
  aliasRows: ManagedAuthorAliasRow[]
): ManagedAuthorRecord[] {
  const aliasesByAuthorId = new Map<string, ManagedAuthorAliasRow[]>();
  for (const aliasRow of aliasRows) {
    const rows = aliasesByAuthorId.get(aliasRow.authorId) || [];
    rows.push(aliasRow);
    aliasesByAuthorId.set(aliasRow.authorId, rows);
  }

  return baseRows.map((row) => {
    const aliases = aliasesByAuthorId.get(row.id) || [];
    const authorAliases = aliases
      .filter((alias) => alias.aliasType === "author")
      .map((alias) => alias.aliasValue);
    const handleAliases = aliases
      .filter((alias) => alias.aliasType === "handle")
      .map((alias) => alias.aliasValue);
    return {
      ...row,
      authorAliases,
      handleAliases,
    };
  });
}

function toManagedWatchAuthor(row: ManagedAuthorRecord): ManagedWatchAuthor {
  return {
    id: row.id,
    author: row.canonicalAuthor,
    authorAliases: row.authorAliases,
    handle: row.primaryHandle,
    handleAliases: row.handleAliases,
    company: row.company,
    companyHandle: row.companyHandle,
    createdAt: row.createdAt,
  };
}

async function getManagedAuthorById(id: string): Promise<ManagedAuthorRecord | null> {
  if (!normalizeWhitespace(id)) return null;

  const sql = requirePostgresSql();
  const baseRows = await sql<ManagedAuthorBaseRow[]>`
    select
      id::text as "id",
      canonical_author as "canonicalAuthor",
      canonical_author_normalized as "canonicalAuthorNormalized",
      primary_handle as "primaryHandle",
      primary_handle_normalized as "primaryHandleNormalized",
      company as "company",
      company_normalized as "companyNormalized",
      company_handle as "companyHandle",
      company_handle_normalized as "companyHandleNormalized",
      is_active as "isActive",
      source as "source",
      metadata as "metadata",
      created_at::text as "createdAt",
      updated_at::text as "updatedAt"
    from managed_authors
    where id = ${id}::uuid
    limit 1
  `;
  if (!baseRows.length) return null;

  const aliasRows = await listManagedAuthorAliasRows([baseRows[0].id]);
  return hydrateManagedAuthors(baseRows, aliasRows)[0] || null;
}

async function getManagedAuthorByHandleNormalized(
  handleNormalized: string
): Promise<ManagedAuthorRecord | null> {
  if (!handleNormalized) return null;

  const sql = requirePostgresSql();
  const baseRows = await sql<ManagedAuthorBaseRow[]>`
    select
      id::text as "id",
      canonical_author as "canonicalAuthor",
      canonical_author_normalized as "canonicalAuthorNormalized",
      primary_handle as "primaryHandle",
      primary_handle_normalized as "primaryHandleNormalized",
      company as "company",
      company_normalized as "companyNormalized",
      company_handle as "companyHandle",
      company_handle_normalized as "companyHandleNormalized",
      is_active as "isActive",
      source as "source",
      metadata as "metadata",
      created_at::text as "createdAt",
      updated_at::text as "updatedAt"
    from managed_authors
    where primary_handle_normalized = ${handleNormalized}
    limit 1
  `;
  if (!baseRows.length) return null;

  const aliasRows = await listManagedAuthorAliasRows([baseRows[0].id]);
  return hydrateManagedAuthors(baseRows, aliasRows)[0] || null;
}

async function getManagedAuthorByAuthorNormalized(
  authorNormalized: string
): Promise<ManagedAuthorRecord | null> {
  if (!authorNormalized) return null;

  const sql = requirePostgresSql();
  const baseRows = await sql<ManagedAuthorBaseRow[]>`
    select
      id::text as "id",
      canonical_author as "canonicalAuthor",
      canonical_author_normalized as "canonicalAuthorNormalized",
      primary_handle as "primaryHandle",
      primary_handle_normalized as "primaryHandleNormalized",
      company as "company",
      company_normalized as "companyNormalized",
      company_handle as "companyHandle",
      company_handle_normalized as "companyHandleNormalized",
      is_active as "isActive",
      source as "source",
      metadata as "metadata",
      created_at::text as "createdAt",
      updated_at::text as "updatedAt"
    from managed_authors
    where canonical_author_normalized = ${authorNormalized}
    limit 1
  `;
  if (!baseRows.length) return null;

  const aliasRows = await listManagedAuthorAliasRows([baseRows[0].id]);
  return hydrateManagedAuthors(baseRows, aliasRows)[0] || null;
}

async function replaceAliases(
  authorId: string,
  authorAliases: string[],
  handleAliases: string[]
): Promise<void> {
  const sql = requirePostgresSql();
  await sql.begin(async (tx) => {
    const query = tx as unknown as typeof sql;
    await query`delete from managed_author_aliases where author_id = ${authorId}::uuid`;

    for (const alias of authorAliases) {
      await query`
        insert into managed_author_aliases (
          author_id,
          alias_type,
          alias_value,
          normalized_alias
        ) values (
          ${authorId}::uuid,
          'author',
          ${alias},
          ${normalizeAuthorKey(alias)}
        )
        on conflict (alias_type, normalized_alias)
        do nothing
      `;
    }

    for (const alias of handleAliases) {
      await query`
        insert into managed_author_aliases (
          author_id,
          alias_type,
          alias_value,
          normalized_alias
        ) values (
          ${authorId}::uuid,
          'handle',
          ${alias},
          ${normalizeHandle(alias)}
        )
        on conflict (alias_type, normalized_alias)
        do nothing
      `;
    }
  });
}

async function saveManagedAuthorBaseRow(
  existingId: string | undefined,
  values: {
    author: string;
    handle: string;
    company: string;
    companyHandle: string;
    isActive: boolean;
    source: string;
    metadata: JsonValue;
  }
): Promise<ManagedAuthorBaseRow> {
  const sql = requirePostgresSql();

  const rows = existingId
    ? await sql<ManagedAuthorBaseRow[]>`
        update managed_authors
        set
          canonical_author = ${values.author},
          canonical_author_normalized = ${normalizeAuthorKey(values.author)},
          primary_handle = ${values.handle},
          primary_handle_normalized = ${values.handle},
          company = ${values.company},
          company_normalized = ${normalizeAuthorKey(values.company)},
          company_handle = ${values.companyHandle},
          company_handle_normalized = ${values.companyHandle},
          is_active = ${values.isActive},
          source = ${values.source},
          metadata = ${JSON.stringify(values.metadata)}::jsonb
        where id = ${existingId}::uuid
        returning
          id::text as "id",
          canonical_author as "canonicalAuthor",
          canonical_author_normalized as "canonicalAuthorNormalized",
          primary_handle as "primaryHandle",
          primary_handle_normalized as "primaryHandleNormalized",
          company as "company",
          company_normalized as "companyNormalized",
          company_handle as "companyHandle",
          company_handle_normalized as "companyHandleNormalized",
          is_active as "isActive",
          source as "source",
          metadata as "metadata",
          created_at::text as "createdAt",
          updated_at::text as "updatedAt"
      `
    : await sql<ManagedAuthorBaseRow[]>`
        insert into managed_authors (
          canonical_author,
          canonical_author_normalized,
          primary_handle,
          primary_handle_normalized,
          company,
          company_normalized,
          company_handle,
          company_handle_normalized,
          is_active,
          source,
          metadata
        ) values (
          ${values.author},
          ${normalizeAuthorKey(values.author)},
          ${values.handle},
          ${values.handle},
          ${values.company},
          ${normalizeAuthorKey(values.company)},
          ${values.companyHandle},
          ${values.companyHandle},
          ${values.isActive},
          ${values.source},
          ${JSON.stringify(values.metadata)}::jsonb
        )
        on conflict (canonical_author_normalized)
        do update set
          canonical_author = excluded.canonical_author,
          primary_handle = excluded.primary_handle,
          primary_handle_normalized = excluded.primary_handle_normalized,
          company = excluded.company,
          company_normalized = excluded.company_normalized,
          company_handle = excluded.company_handle,
          company_handle_normalized = excluded.company_handle_normalized,
          is_active = excluded.is_active,
          source = excluded.source,
          metadata = excluded.metadata
        returning
          id::text as "id",
          canonical_author as "canonicalAuthor",
          canonical_author_normalized as "canonicalAuthorNormalized",
          primary_handle as "primaryHandle",
          primary_handle_normalized as "primaryHandleNormalized",
          company as "company",
          company_normalized as "companyNormalized",
          company_handle as "companyHandle",
          company_handle_normalized as "companyHandleNormalized",
          is_active as "isActive",
          source as "source",
          metadata as "metadata",
          created_at::text as "createdAt",
          updated_at::text as "updatedAt"
      `;

  const row = rows[0];
  if (!row) throw new Error("Failed to upsert managed author.");
  return row;
}

export async function listManagedWatchAuthorsFromDb(): Promise<ManagedWatchAuthor[]> {
  const baseRows = await listManagedAuthorBaseRows();
  if (!baseRows.length) return [];
  const aliasRows = await listManagedAuthorAliasRows(baseRows.map((row) => row.id));
  return hydrateManagedAuthors(baseRows, aliasRows).map(toManagedWatchAuthor);
}

export async function upsertManagedWatchAuthorInDb(
  input: ManagedAuthorUpsertInput
): Promise<ManagedWatchAuthor> {
  const author = normalizeWhitespace(input.author);
  const requestedHandle = normalizeHandle(input.handle);
  const requestedCompany = normalizeWhitespace(input.company);
  const requestedCompanyHandle = normalizeHandle(input.companyHandle);

  if (!author) throw new Error("Author is required.");
  assertHandle(requestedHandle, "Handle");
  assertHandle(requestedCompanyHandle, "Company X handle");

  const mergeWithExisting = input.mergeWithExisting ?? false;
  const originalHandleNormalized = normalizeHandle(input.originalHandle);
  const authorNormalized = normalizeAuthorKey(author);

  const existing =
    (input.id ? await getManagedAuthorById(input.id) : null) ||
    (originalHandleNormalized ? await getManagedAuthorByHandleNormalized(originalHandleNormalized) : null) ||
    (requestedHandle ? await getManagedAuthorByHandleNormalized(requestedHandle) : null) ||
    (authorNormalized ? await getManagedAuthorByAuthorNormalized(authorNormalized) : null);

  const handle = mergeWithExisting ? requestedHandle || existing?.primaryHandle || "" : requestedHandle;
  const company = mergeWithExisting ? requestedCompany || existing?.company || "" : requestedCompany;
  const companyHandle = mergeWithExisting
    ? requestedCompanyHandle || existing?.companyHandle || ""
    : requestedCompanyHandle;

  const authorAliases = normalizeAliases(
    [
      ...(input.authorAliases || []),
      ...(existing?.authorAliases || []),
      existing && existing.canonicalAuthor !== author ? existing.canonicalAuthor : "",
    ],
    "author",
    author
  );
  const handleAliases = handle
    ? normalizeAliases(
        [
          ...(input.handleAliases || []),
          ...(existing?.handleAliases || []),
          existing && existing.primaryHandle && existing.primaryHandle !== handle
            ? existing.primaryHandle
            : "",
        ],
        "handle",
        handle
      )
    : [];

  const isActive = input.isActive ?? existing?.isActive ?? true;
  const source = normalizeWhitespace(input.source) || existing?.source || "manual";
  const metadata = input.metadata ?? existing?.metadata ?? {};

  const row = await saveManagedAuthorBaseRow(existing?.id, {
    author,
    handle,
    company,
    companyHandle,
    isActive,
    source,
    metadata,
  });

  await replaceAliases(row.id, authorAliases, handleAliases);
  const next = await getManagedAuthorById(row.id);
  if (!next) throw new Error(`Failed to reload managed author ${row.id}.`);
  return toManagedWatchAuthor(next);
}

async function loadJsonRecordFromTable<T extends JsonValue>(
  tableName: "automation_settings" | "monitor_state",
  key: string
): Promise<T | null> {
  const sql = requirePostgresSql();
  const rows = await sql<{ value: T }[]>`
    select value
    from ${sql(tableName)}
    where key = ${key}
    limit 1
  `;
  const value = rows[0]?.value;
  if (typeof value !== "string") {
    return value ?? null;
  }

  try {
    return JSON.parse(value) as T;
  } catch {
    return value as T;
  }
}

async function saveJsonRecordToTable<T extends JsonValue>(
  tableName: "automation_settings" | "monitor_state",
  key: string,
  value: T
): Promise<T> {
  const sql = requirePostgresSql();
  await sql`
    insert into ${sql(tableName)} (key, value)
    values (${key}, ${sql.json(value)})
    on conflict (key)
    do update set
      value = excluded.value,
      updated_at = now()
  `;
  return value;
}

export async function loadAutomationSettingsFromDb<T extends JsonValue = MonitorAutomationSettings>(
  key = AUTOMATION_SETTINGS_KEY
): Promise<T | null> {
  return loadJsonRecordFromTable<T>("automation_settings", key);
}

export async function saveAutomationSettingsToDb<T extends JsonValue = MonitorAutomationSettings>(
  key: string,
  value: T
): Promise<T> {
  return saveJsonRecordToTable("automation_settings", key, value);
}

export async function loadMonitorStateFromDb<T extends JsonValue = JsonObject>(
  key = MONITOR_STATE_KEY
): Promise<T | null> {
  return loadJsonRecordFromTable<T>("monitor_state", key);
}

export async function saveMonitorStateToDb<T extends JsonValue = JsonObject>(
  key: string,
  value: T
): Promise<T> {
  return saveJsonRecordToTable("monitor_state", key, value);
}

function normalizeRunKey(value: string): string {
  return normalizeWhitespace(value).slice(0, 160);
}

function isMissingColumnError(error: unknown, columns: string[]): boolean {
  const code = (error as { code?: string } | null)?.code;
  if (code !== "42703") return false;
  const message = String((error as { message?: string } | null)?.message || "").toLowerCase();
  return columns.some((column) => message.includes(column.toLowerCase()));
}

function toMonitorRunLockRecord(row: {
  key: string;
  owner: string;
  acquiredAt: string;
  expiresAt: string;
  startedAt: string;
  dryRun: boolean;
  forceRun: boolean;
  authorFilter: string;
  updatedAt: string;
}): MonitorRunLockRecord {
  return row;
}

async function getMonitorRunLockByKey(key: string): Promise<MonitorRunLockRecord | null> {
  const sql = requirePostgresSql();
  const rows = await sql<MonitorRunLockRecord[]>`
    select
      key,
      owner,
      acquired_at::text as "acquiredAt",
      expires_at::text as "expiresAt",
      started_at::text as "startedAt",
      dry_run as "dryRun",
      force_run as "forceRun",
      author_filter as "authorFilter",
      updated_at::text as "updatedAt"
    from monitor_run_locks
    where key = ${key}
    limit 1
  `;
  return rows[0] ? toMonitorRunLockRecord(rows[0]) : null;
}

export async function acquireMonitorRunLockInDb(
  input: MonitorRunLockInput,
  key = MONITOR_RUN_LOCK_KEY
): Promise<{ acquired: true; lock: MonitorRunLockRecord } | { acquired: false; lock?: MonitorRunLockRecord }> {
  const sql = requirePostgresSql();
  const owner = normalizeWhitespace(input.owner);
  const startedAt = normalizeWhitespace(input.startedAt);
  const authorFilter = normalizeWhitespace(input.authorFilter);
  if (!owner) throw new Error("Lock owner is required.");
  if (!startedAt) throw new Error("Lock startedAt is required.");

  const rows = await sql<MonitorRunLockRecord[]>`
    insert into monitor_run_locks (
      key,
      owner,
      acquired_at,
      expires_at,
      started_at,
      dry_run,
      force_run,
      author_filter
    ) values (
      ${key},
      ${owner},
      now(),
      now() + (${Math.max(1, input.ttlSeconds)}::text || ' seconds')::interval,
      ${startedAt}::timestamptz,
      ${input.dryRun},
      ${input.forceRun},
      ${authorFilter}
    )
    on conflict (key)
    do update set
      owner = excluded.owner,
      acquired_at = excluded.acquired_at,
      expires_at = excluded.expires_at,
      started_at = excluded.started_at,
      dry_run = excluded.dry_run,
      force_run = excluded.force_run,
      author_filter = excluded.author_filter,
      updated_at = now()
    where monitor_run_locks.expires_at <= now()
    returning
      key,
      owner,
      acquired_at::text as "acquiredAt",
      expires_at::text as "expiresAt",
      started_at::text as "startedAt",
      dry_run as "dryRun",
      force_run as "forceRun",
      author_filter as "authorFilter",
      updated_at::text as "updatedAt"
  `;

  if (rows[0]) {
    return { acquired: true, lock: toMonitorRunLockRecord(rows[0]) };
  }

  const existing = await getMonitorRunLockByKey(key);
  return existing ? { acquired: false, lock: existing } : { acquired: false };
}

export async function releaseMonitorRunLockInDb(owner: string, key = MONITOR_RUN_LOCK_KEY): Promise<void> {
  const sql = requirePostgresSql();
  await sql`
    delete from monitor_run_locks
    where key = ${key}
      and owner = ${normalizeWhitespace(owner)}
  `;
}

export async function saveMonitorRunToDb<T extends JsonValue = JsonObject>(
  input: {
    runKey: string;
    startedAt: string;
    finishedAt: string;
    summary: T;
  }
): Promise<MonitorRunRecord<T>> {
  const sql = requirePostgresSql();
  const runKey = normalizeRunKey(input.runKey);
  if (!runKey) throw new Error("Run key is required.");

  const rows = await sql<MonitorRunRecord<T>[]>`
    insert into monitor_runs (
      run_key,
      started_at,
      finished_at,
      summary
    ) values (
      ${runKey},
      ${input.startedAt}::timestamptz,
      ${input.finishedAt}::timestamptz,
      ${sql.json(input.summary)}
    )
    on conflict (run_key)
    do update set
      started_at = excluded.started_at,
      finished_at = excluded.finished_at,
      summary = excluded.summary
    returning
      id::text as "id",
      run_key as "runKey",
      started_at::text as "startedAt",
      finished_at::text as "finishedAt",
      summary as "summary",
      created_at::text as "createdAt"
  `;
  const row = rows[0];
  if (!row) throw new Error("Failed to save monitor run.");
  return row;
}

export async function listRecentMonitorRunsFromDb<T extends JsonValue = JsonObject>(
  limit = 500
): Promise<MonitorRunRecord<T>[]> {
  const sql = requirePostgresSql();
  return sql<MonitorRunRecord<T>[]>`
    select
      id::text as "id",
      run_key as "runKey",
      started_at::text as "startedAt",
      finished_at::text as "finishedAt",
      summary as "summary",
      created_at::text as "createdAt"
    from monitor_runs
    order by started_at desc
    limit ${Math.max(1, Math.min(limit, 2000))}
  `;
}

export async function upsertTrackedXPostInDb(input: TrackedXPostUpsertInput): Promise<void> {
  const sql = requirePostgresSql();
  const authorNormalized = normalizeAuthorKey(input.authorNormalized);
  const author = normalizeWhitespace(input.author);
  const authorHandle = normalizeHandle(input.authorHandle);
  const sourceUri = normalizeWhitespace(input.sourceUri);
  const sourceUriNormalized = sourceUri.toLowerCase();
  const statusId = normalizeWhitespace(input.statusId);

  if (!authorNormalized) throw new Error("Tracked X post authorNormalized is required.");
  if (!author) throw new Error("Tracked X post author is required.");
  if (!authorHandle) throw new Error("Tracked X post authorHandle is required.");
  if (!sourceUri) throw new Error("Tracked X post sourceUri is required.");
  if (!statusId) throw new Error("Tracked X post statusId is required.");

  const title = normalizeWhitespace(input.title);
  const postDate = normalizeIsoDate(input.postDate);
  const contentCreatedAt = normalizeIsoDateTime(input.contentCreatedAt);
  const interactionType = normalizeTrackedInteractionType(input.interactionType);
  const interactionParentStatusId = normalizeWhitespace(input.interactionParentStatusId);
  const interactionParentAuthorHandle = normalizeHandle(input.interactionParentAuthorHandle);
  const interactionDetectionMethod = normalizeTrackedDetectionMethod(input.interactionDetectionMethod);
  const replyTargetHandles = normalizeReplyTargetHandles(input.replyTargetHandles || []);
  const isReplyToOther = Boolean(input.isReplyToOther);
  const isInRag = Boolean(input.isInRag);
  const seenAt = normalizeIsoDateTime(input.seenAt) || new Date().toISOString();
  const seenInRagAt = isInRag ? seenAt : "";
  const ragReason = normalizeWhitespace(input.ragReason);
  const runKey = normalizeRunKey(input.runKey || "");
  const metadata =
    input.metadata && typeof input.metadata === "object" ? input.metadata : ({} as JsonValue);

  try {
    await sql`
      insert into tracked_x_posts (
        author_normalized,
        author,
        author_handle,
        source_uri,
        source_uri_normalized,
        status_id,
        title,
        post_date,
        content_created_at,
        interaction_type,
        interaction_parent_status_id,
        interaction_parent_author_handle,
        interaction_detection_method,
        reply_target_handles,
        is_reply_to_other,
        is_in_rag,
        first_seen_in_rag_at,
        last_seen_in_rag_at,
        last_seen_at,
        last_rag_reason,
        last_run_key,
        metadata
      ) values (
        ${authorNormalized},
        ${author},
        ${authorHandle},
        ${sourceUri},
        ${sourceUriNormalized},
        ${statusId},
        ${title},
        ${postDate || null},
        ${contentCreatedAt || null},
        ${interactionType},
        ${interactionParentStatusId},
        ${interactionParentAuthorHandle},
        ${interactionDetectionMethod},
        ${replyTargetHandles},
        ${isReplyToOther},
        ${isInRag},
        ${seenInRagAt || null},
        ${seenInRagAt || null},
        ${seenAt}::timestamptz,
        ${ragReason},
        ${runKey},
        ${sql.json(metadata)}
      )
      on conflict (author_normalized, status_id)
      do update set
        author = excluded.author,
        author_handle = excluded.author_handle,
        source_uri = excluded.source_uri,
        source_uri_normalized = excluded.source_uri_normalized,
        title = excluded.title,
        post_date = excluded.post_date,
        content_created_at = excluded.content_created_at,
        interaction_type = excluded.interaction_type,
        interaction_parent_status_id = excluded.interaction_parent_status_id,
        interaction_parent_author_handle = excluded.interaction_parent_author_handle,
        interaction_detection_method = excluded.interaction_detection_method,
        reply_target_handles = excluded.reply_target_handles,
        is_reply_to_other = excluded.is_reply_to_other,
        is_in_rag = tracked_x_posts.is_in_rag or excluded.is_in_rag,
        first_seen_in_rag_at = coalesce(
          tracked_x_posts.first_seen_in_rag_at,
          case
            when excluded.is_in_rag then excluded.first_seen_in_rag_at
            else null
          end
        ),
        last_seen_in_rag_at = case
          when excluded.is_in_rag then coalesce(excluded.last_seen_in_rag_at, now())
          else tracked_x_posts.last_seen_in_rag_at
        end,
        last_seen_at = coalesce(excluded.last_seen_at, now()),
        last_rag_reason = excluded.last_rag_reason,
        last_run_key = excluded.last_run_key,
        metadata = excluded.metadata,
        updated_at = now()
    `;
  } catch (error) {
    if (
      !isMissingColumnError(error, [
        "is_in_rag",
        "first_seen_in_rag_at",
        "last_seen_in_rag_at",
        "last_seen_at",
        "last_rag_reason",
        "last_run_key",
      ])
    ) {
      throw error;
    }

    await sql`
      insert into tracked_x_posts (
        author_normalized,
        author,
        author_handle,
        source_uri,
        source_uri_normalized,
        status_id,
        title,
        post_date,
        content_created_at,
        interaction_type,
        interaction_parent_status_id,
        interaction_parent_author_handle,
        interaction_detection_method,
        reply_target_handles,
        is_reply_to_other,
        metadata
      ) values (
        ${authorNormalized},
        ${author},
        ${authorHandle},
        ${sourceUri},
        ${sourceUriNormalized},
        ${statusId},
        ${title},
        ${postDate || null},
        ${contentCreatedAt || null},
        ${interactionType},
        ${interactionParentStatusId},
        ${interactionParentAuthorHandle},
        ${interactionDetectionMethod},
        ${replyTargetHandles},
        ${isReplyToOther},
        ${sql.json(metadata)}
      )
      on conflict (author_normalized, status_id)
      do update set
        author = excluded.author,
        author_handle = excluded.author_handle,
        source_uri = excluded.source_uri,
        source_uri_normalized = excluded.source_uri_normalized,
        title = excluded.title,
        post_date = excluded.post_date,
        content_created_at = excluded.content_created_at,
        interaction_type = excluded.interaction_type,
        interaction_parent_status_id = excluded.interaction_parent_status_id,
        interaction_parent_author_handle = excluded.interaction_parent_author_handle,
        interaction_detection_method = excluded.interaction_detection_method,
        reply_target_handles = excluded.reply_target_handles,
        is_reply_to_other = excluded.is_reply_to_other,
        metadata = excluded.metadata,
        updated_at = now()
    `;
  }
}

export async function loadAuthorRagConsumptionSummaryFromDb(): Promise<AuthorRagConsumptionSummaryRow[]> {
  const sql = requirePostgresSql();
  type SummaryRow = {
    authorNormalized: string;
    author: string | null;
    records: number | null;
    uniqueSources: number | null;
    publishDateFrom: string | null;
    publishDateTo: string | null;
    contentCreatedAtFrom: string | null;
    contentCreatedAtTo: string | null;
    indexedAtFrom: string | null;
    indexedAtTo: string | null;
    uniquePublishDates: number | null;
    missingDateFields: number | null;
  };

  const mapRows = (rows: SummaryRow[]): AuthorRagConsumptionSummaryRow[] => {
    return rows
      .map((row) => ({
        authorNormalized: normalizeAuthorKey(row.authorNormalized),
        author: normalizeWhitespace(row.author),
        records: Number(row.records) || 0,
        uniqueSources: Number(row.uniqueSources) || 0,
        publishDateFrom: normalizeWhitespace(row.publishDateFrom),
        publishDateTo: normalizeWhitespace(row.publishDateTo),
        contentCreatedAtFrom: normalizeIsoDateTime(row.contentCreatedAtFrom),
        contentCreatedAtTo: normalizeIsoDateTime(row.contentCreatedAtTo),
        indexedAtFrom: normalizeIsoDateTime(row.indexedAtFrom),
        indexedAtTo: normalizeIsoDateTime(row.indexedAtTo),
        uniquePublishDates: Number(row.uniquePublishDates) || 0,
        missingDateFields: Number(row.missingDateFields) || 0,
      }))
      .filter((row) => Boolean(row.authorNormalized));
  };

  try {
    const rows = await sql<SummaryRow[]>`
      select
        author_normalized as "authorNormalized",
        max(author) as "author",
        count(distinct source_uri_normalized)::int as "records",
        count(distinct source_uri_normalized)::int as "uniqueSources",
        min(coalesce(content_created_at::date, post_date, created_at::date))::text as "publishDateFrom",
        max(coalesce(content_created_at::date, post_date, created_at::date))::text as "publishDateTo",
        min(content_created_at)::text as "contentCreatedAtFrom",
        max(content_created_at)::text as "contentCreatedAtTo",
        min(first_seen_in_rag_at)::text as "indexedAtFrom",
        max(coalesce(last_seen_in_rag_at, first_seen_in_rag_at))::text as "indexedAtTo",
        count(distinct coalesce(content_created_at::date, post_date)) filter (
          where coalesce(content_created_at::date, post_date) is not null
        )::int as "uniquePublishDates",
        count(*) filter (where content_created_at is null and post_date is null)::int as "missingDateFields"
      from tracked_x_posts
      where is_in_rag = true
      group by author_normalized
      order by author_normalized asc
    `;
    return mapRows(rows);
  } catch (error) {
    if (!isMissingColumnError(error, ["is_in_rag", "first_seen_in_rag_at", "last_seen_in_rag_at"])) {
      throw error;
    }

    const rows = await sql<SummaryRow[]>`
      select
        author_normalized as "authorNormalized",
        max(author) as "author",
        count(distinct source_uri_normalized)::int as "records",
        count(distinct source_uri_normalized)::int as "uniqueSources",
        min(coalesce(content_created_at::date, post_date, created_at::date))::text as "publishDateFrom",
        max(coalesce(content_created_at::date, post_date, created_at::date))::text as "publishDateTo",
        min(content_created_at)::text as "contentCreatedAtFrom",
        max(content_created_at)::text as "contentCreatedAtTo",
        min(created_at)::text as "indexedAtFrom",
        max(created_at)::text as "indexedAtTo",
        count(distinct coalesce(content_created_at::date, post_date)) filter (
          where coalesce(content_created_at::date, post_date) is not null
        )::int as "uniquePublishDates",
        count(*) filter (where content_created_at is null and post_date is null)::int as "missingDateFields"
      from tracked_x_posts
      group by author_normalized
      order by author_normalized asc
    `;
    return mapRows(rows);
  }
}

export async function loadAuthorRepliesReportFromDb(params: {
  authorNormalized: string;
  author?: string;
  prefix?: string;
}): Promise<AuthorRepliesReportRecord | null> {
  const sql = requirePostgresSql();
  const authorNormalized = normalizeAuthorKey(params.authorNormalized);
  if (!authorNormalized) return null;

  const resolvedContentTypeSql = `
    case
      when lower(coalesce(metadata->>'contentType', '')) in ('post', 'article')
        then lower(coalesce(metadata->>'contentType', ''))
      when lower(coalesce(metadata->>'segmentType', '')) in ('article_full', 'article_paragraph')
        then 'article'
      when lower(coalesce(metadata->>'segmentType', '')) = 'post_full'
        then 'post'
      when source_uri ~* '/i/article/'
        then 'article'
      else 'post'
    end
  `;

  const totalsRows = await sql<
    Array<{
      author: string | null;
      scannedRecords: number;
      replyRecords: number;
      articleRecords: number;
      postRecords: number;
      articleReplyRecords: number;
      postReplyRecords: number;
      uniqueReplyTargets: number;
    }>
  >`
    with classified as (
      select
        *,
        ${sql.unsafe(resolvedContentTypeSql)} as "contentType"
      from tracked_x_posts
      where author_normalized = ${authorNormalized}
    ),
    reply_targets as (
      select distinct target.handle
      from classified
      cross join lateral unnest(reply_target_handles) as target(handle)
    )
    select
      max(author) as "author",
      count(*)::int as "scannedRecords",
      count(*) filter (where is_reply_to_other)::int as "replyRecords",
      count(*) filter (where "contentType" = 'article')::int as "articleRecords",
      count(*) filter (where "contentType" = 'post')::int as "postRecords",
      count(*) filter (where is_reply_to_other and "contentType" = 'article')::int as "articleReplyRecords",
      count(*) filter (where is_reply_to_other and "contentType" = 'post')::int as "postReplyRecords",
      coalesce((select count(*)::int from reply_targets), 0)::int as "uniqueReplyTargets"
    from classified
  `;

  const totalsRow = totalsRows[0];
  if (!totalsRow || totalsRow.scannedRecords === 0) return null;

  const dailyActivity = await sql<AuthorRepliesDailyActivityRecord[]>`
    with classified as (
      select
        *,
        ${sql.unsafe(resolvedContentTypeSql)} as "contentType"
      from tracked_x_posts
      where author_normalized = ${authorNormalized}
    )
    select
      coalesce(content_created_at::date, post_date, created_at::date)::text as "date",
      count(*) filter (where not is_reply_to_other)::int as "posts",
      count(*) filter (where is_reply_to_other)::int as "replies",
      count(*) filter (where not is_reply_to_other and "contentType" = 'article')::int as "articlePosts",
      count(*) filter (where not is_reply_to_other and "contentType" = 'post')::int as "postPosts",
      count(*) filter (where is_reply_to_other and "contentType" = 'article')::int as "articleReplies",
      count(*) filter (where is_reply_to_other and "contentType" = 'post')::int as "postReplies"
    from classified
    group by 1
    order by 1 desc
  `;

  const replies = await sql<
    Array<{
      handle: string;
      replyRecords: number;
      articleReplyRecords: number;
      postReplyRecords: number;
      firstReplyDate: string;
      lastReplyDate: string;
      sourceExamples: string[] | null;
    }>
  >`
    with classified as (
      select
        *,
        ${sql.unsafe(resolvedContentTypeSql)} as "contentType"
      from tracked_x_posts
      where author_normalized = ${authorNormalized}
    )
    select
      target.handle as "handle",
      count(*)::int as "replyRecords",
      count(*) filter (where "contentType" = 'article')::int as "articleReplyRecords",
      count(*) filter (where "contentType" = 'post')::int as "postReplyRecords",
      min(coalesce(content_created_at::date, post_date, created_at::date))::text as "firstReplyDate",
      max(coalesce(content_created_at::date, post_date, created_at::date))::text as "lastReplyDate",
      array_remove(array_agg(distinct source_uri), null) as "sourceExamples"
    from classified
    cross join lateral unnest(reply_target_handles) as target(handle)
    where is_reply_to_other = true
    group by target.handle
    order by count(*) desc, target.handle asc
  `;

  const activityEvents = await sql<AuthorRepliesActivityEventRecord[]>`
    with classified as (
      select
        *,
        ${sql.unsafe(resolvedContentTypeSql)} as "contentType"
      from tracked_x_posts
      where author_normalized = ${authorNormalized}
    )
    select
      coalesce(content_created_at, (post_date::timestamp at time zone 'UTC'), created_at)::text as "activityAt",
      is_reply_to_other as "isReply",
      "contentType"
    from classified
  `;

  const replyActivityEvents = await sql<AuthorRepliesByHandleEventRecord[]>`
    with classified as (
      select
        *,
        ${sql.unsafe(resolvedContentTypeSql)} as "contentType"
      from tracked_x_posts
      where author_normalized = ${authorNormalized}
    )
    select
      target.handle as "handle",
      coalesce(content_created_at, (post_date::timestamp at time zone 'UTC'), created_at)::text as "activityAt",
      "contentType"
    from classified
    cross join lateral unnest(reply_target_handles) as target(handle)
    where is_reply_to_other = true
  `;

  return {
    generatedAt: new Date().toISOString(),
    author: normalizeWhitespace(totalsRow.author) || normalizeWhitespace(params.author),
    prefix: normalizeWhitespace(params.prefix),
    totals: {
      scannedRecords: Number(totalsRow.scannedRecords) || 0,
      replyRecords: Number(totalsRow.replyRecords) || 0,
      articleRecords: Number(totalsRow.articleRecords) || 0,
      postRecords: Number(totalsRow.postRecords) || 0,
      articleReplyRecords: Number(totalsRow.articleReplyRecords) || 0,
      postReplyRecords: Number(totalsRow.postReplyRecords) || 0,
      uniqueReplyTargets: Number(totalsRow.uniqueReplyTargets) || 0,
      fetchErrors: 0,
    },
    dailyActivity: dailyActivity.map((row) => ({
      date: normalizeWhitespace(row.date),
      posts: Number(row.posts) || 0,
      replies: Number(row.replies) || 0,
      articlePosts: Number(row.articlePosts) || 0,
      postPosts: Number(row.postPosts) || 0,
      articleReplies: Number(row.articleReplies) || 0,
      postReplies: Number(row.postReplies) || 0,
    })),
    activityEvents: activityEvents
      .map((row) => {
        const contentType: "post" | "article" =
          normalizeWhitespace(row.contentType).toLowerCase() === "article" ? "article" : "post";
        return {
          activityAt: normalizeIsoDateTime(row.activityAt),
          isReply: Boolean(row.isReply),
          contentType,
        };
      })
      .filter((row) => Boolean(row.activityAt)),
    replyActivityEvents: replyActivityEvents
      .map((row) => {
        const contentType: "post" | "article" =
          normalizeWhitespace(row.contentType).toLowerCase() === "article" ? "article" : "post";
        return {
          handle: normalizeHandle(row.handle),
          activityAt: normalizeIsoDateTime(row.activityAt),
          contentType,
        };
      })
      .filter((row) => Boolean(row.handle) && Boolean(row.activityAt)),
    replies: replies.map((row) => ({
      handle: normalizeHandle(row.handle),
      knownAuthor: "",
      replyRecords: Number(row.replyRecords) || 0,
      articleReplyRecords: Number(row.articleReplyRecords) || 0,
      postReplyRecords: Number(row.postReplyRecords) || 0,
      firstReplyDate: normalizeWhitespace(row.firstReplyDate),
      lastReplyDate: normalizeWhitespace(row.lastReplyDate),
      sourceExamples: Array.isArray(row.sourceExamples)
        ? row.sourceExamples.map((value) => normalizeWhitespace(value)).filter(Boolean)
        : [],
    })),
  };
}
