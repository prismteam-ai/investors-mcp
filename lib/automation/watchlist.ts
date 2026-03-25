import { head, list, put } from "@vercel/blob";
import { isPostgresConfigured } from "@/lib/db/postgres";
import { listManagedWatchAuthorsFromDb, upsertManagedWatchAuthorInDb } from "@/lib/db/monitor-admin";

export const MONITOR_WATCHLIST_PREFIX = "automation/x-monitor-watchlist/";
const MONITOR_WATCHLIST_CURRENT_PATH = `${MONITOR_WATCHLIST_PREFIX}current.json`;
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
const DB_WATCHLIST_PATH = "db://managed_authors";
const MONITOR_ADMIN_DUAL_WRITE_BLOB = /^(1|true|yes|on)$/i.test(
  String(process.env.MONITOR_ADMIN_DUAL_WRITE_BLOB || "")
);

export type ManagedWatchAuthor = {
  id: string;
  author: string;
  authorAliases: string[];
  handle: string;
  handleAliases: string[];
  company: string;
  companyHandle: string;
  createdAt: string;
};

type ManagedWatchlistDocument = {
  version: 1;
  updatedAt: string;
  authors: ManagedWatchAuthor[];
};

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeHandle(handle: unknown): string {
  return normalizeWhitespace(handle).replace(/^@+/, "").toLowerCase();
}

function normalizeHandleAliases(value: unknown, handle: string): string[] {
  const rows = Array.isArray(value) ? value.map((row) => normalizeHandle(row)) : [];

  const deduped: string[] = [];
  const seen = new Set<string>();
  const normalizedHandle = normalizeHandle(handle);

  for (const row of rows) {
    const cleaned = normalizeHandle(row);
    if (!cleaned) continue;
    if (cleaned === normalizedHandle || seen.has(cleaned)) continue;
    seen.add(cleaned);
    deduped.push(cleaned);
  }

  return deduped;
}

function normalizeAuthorAliases(value: unknown, author: string): string[] {
  const rows = Array.isArray(value) ? value.map((row) => normalizeWhitespace(row)) : [];

  const deduped: string[] = [];
  const seen = new Set<string>();
  const normalizedAuthor = normalizeWhitespace(author).toLowerCase();

  for (const row of rows) {
    const cleaned = normalizeWhitespace(row);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!key || key === normalizedAuthor || seen.has(key)) continue;
    seen.add(key);
    deduped.push(cleaned);
  }

  return deduped;
}

function safeIso(value: unknown): string {
  const ts = Date.parse(String(value || ""));
  if (Number.isNaN(ts)) return "";
  return new Date(ts).toISOString();
}

function normalizeAuthorRow(raw: unknown): ManagedWatchAuthor | null {
  const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const id = normalizeWhitespace(row.id);
  const author = normalizeWhitespace(row.author);
  const handle = normalizeHandle(row.handle);
  if (!author) return null;

  return {
    id,
    author,
    authorAliases: normalizeAuthorAliases(row.authorAliases, author),
    handle,
    handleAliases: handle ? normalizeHandleAliases(row.handleAliases, handle) : [],
    company: normalizeWhitespace(row.company),
    companyHandle: normalizeHandle(row.companyHandle),
    createdAt: safeIso(row.createdAt) || new Date().toISOString(),
  };
}

function managedAuthorKeys(row: ManagedWatchAuthor): string[] {
  const keys: string[] = [];
  if (row.id) keys.push(`id:${row.id}`);
  if (row.handle) keys.push(`handle:${row.handle}`);
  const normalizedAuthor = normalizeWhitespace(row.author).toLowerCase();
  if (normalizedAuthor) keys.push(`author:${normalizedAuthor}`);
  return keys;
}

function normalizeDoc(raw: unknown): ManagedWatchlistDocument {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rows = Array.isArray(source.authors) ? source.authors : [];

  const deduped: ManagedWatchAuthor[] = [];
  const seen = new Set<string>();
  for (const rawRow of rows) {
    const row = normalizeAuthorRow(rawRow);
    if (!row) continue;
    const keys = managedAuthorKeys(row);
    if (keys.some((key) => seen.has(key))) continue;
    deduped.push(row);
    for (const key of keys) seen.add(key);
  }

  const authors = deduped.sort((a, b) => a.author.localeCompare(b.author));
  return {
    version: 1,
    updatedAt: safeIso(source.updatedAt) || new Date().toISOString(),
    authors,
  };
}

function mergeManagedWatchAuthors(
  ...lists: Array<ManagedWatchAuthor[] | null | undefined>
): ManagedWatchAuthor[] {
  const deduped: ManagedWatchAuthor[] = [];
  const seen = new Set<string>();
  for (const listRows of lists) {
    for (const row of listRows || []) {
      const normalized = normalizeAuthorRow(row);
      if (!normalized) continue;
      const keys = managedAuthorKeys(normalized);
      if (keys.some((key) => seen.has(key))) continue;
      deduped.push(normalized);
      for (const key of keys) seen.add(key);
    }
  }
  return deduped.sort((a, b) => a.author.localeCompare(b.author));
}

async function loadLatestWatchlistBlob(): Promise<ManagedWatchlistDocument | null> {
  let cursor: string | undefined = undefined;
  let latestBlob: Awaited<ReturnType<typeof list>>["blobs"][number] | null = null;

  while (true) {
    let page: Awaited<ReturnType<typeof list>> | null = null;
    try {
      page = BLOB_TOKEN
        ? await list({
            token: BLOB_TOKEN,
            prefix: MONITOR_WATCHLIST_PREFIX,
            limit: 1000,
            cursor,
          })
        : await list({
            prefix: MONITOR_WATCHLIST_PREFIX,
            limit: 1000,
            cursor,
          });
    } catch {
      page = await list({
        prefix: MONITOR_WATCHLIST_PREFIX,
        limit: 1000,
        cursor,
      });
    }
    for (const blob of page.blobs) {
      if (!latestBlob || blob.uploadedAt.getTime() > latestBlob.uploadedAt.getTime()) {
        latestBlob = blob;
      }
    }

    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }

  if (!latestBlob) return null;

  const result = await fetch(latestBlob.url, { cache: "no-store" });
  if (!result.ok) return null;

  const raw = await result.json();
  return normalizeDoc(raw);
}

async function loadWatchlistByPath(pathname: string): Promise<ManagedWatchlistDocument | null> {
  let url = "";
  try {
    const metadata = BLOB_TOKEN ? await head(pathname, { token: BLOB_TOKEN }) : await head(pathname);
    url = metadata.url;
  } catch {
    try {
      const metadata = await head(pathname);
      url = metadata.url;
    } catch {
      return null;
    }
  }

  try {
    const result = await fetch(url, { cache: "no-store" });
    if (!result.ok) return null;
    const raw = await result.json();
    return normalizeDoc(raw);
  } catch {
    return null;
  }
}

export async function loadManagedWatchAuthors(): Promise<ManagedWatchAuthor[]> {
  let dbAuthors: ManagedWatchAuthor[] = [];
  if (isPostgresConfigured()) {
    try {
      dbAuthors = await listManagedWatchAuthorsFromDb();
    } catch (error) {
      console.warn("Failed to load managed watchlist from Postgres; falling back to Blob.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  try {
    const doc =
      (await loadWatchlistByPath(MONITOR_WATCHLIST_CURRENT_PATH)) || (await loadLatestWatchlistBlob());
    return mergeManagedWatchAuthors(dbAuthors, doc?.authors || []);
  } catch {
    return mergeManagedWatchAuthors(dbAuthors, []);
  }
}

async function saveManagedWatchAuthorsToBlob(authors: ManagedWatchAuthor[]): Promise<string> {
  const cleanRows = normalizeDoc({ authors }).authors;
  const payload: ManagedWatchlistDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    authors: cleanRows,
  };

  const pathname = `${MONITOR_WATCHLIST_PREFIX}${Date.now()}.json`;
  const putOptions = {
    ...(BLOB_TOKEN ? { token: BLOB_TOKEN } : {}),
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  } as const;
  const blob = await put(pathname, JSON.stringify(payload), putOptions);
  await put(MONITOR_WATCHLIST_CURRENT_PATH, JSON.stringify(payload), putOptions);

  return blob.pathname;
}

export async function saveManagedWatchAuthors(authors: ManagedWatchAuthor[]): Promise<string> {
  return saveManagedWatchAuthorsToBlob(authors);
}

export async function addManagedWatchAuthor(input: {
  author: string;
  handle: string;
  company?: string;
  companyHandle?: string;
}): Promise<{ authors: ManagedWatchAuthor[]; pathname: string; added: ManagedWatchAuthor }> {
  const author = normalizeWhitespace(input.author);
  const handle = normalizeHandle(input.handle);
  const company = normalizeWhitespace(input.company);
  const companyHandle = normalizeHandle(input.companyHandle);

  if (!author) throw new Error("Author is required.");
  if (!handle) throw new Error("Handle is required.");
  if (!/^[a-z0-9_]{1,15}$/.test(handle)) {
    throw new Error("Handle must be 1-15 chars using letters, numbers, or underscore.");
  }
  if (companyHandle && !/^[a-z0-9_]{1,15}$/.test(companyHandle)) {
    throw new Error("Company X handle must be 1-15 chars using letters, numbers, or underscore.");
  }

  if (isPostgresConfigured()) {
    try {
      const added = await upsertManagedWatchAuthorInDb({
        author,
        handle,
        company,
        companyHandle,
        source: "manual",
        isActive: true,
      });
      const authors = await loadManagedWatchAuthors();
      const pathname = MONITOR_ADMIN_DUAL_WRITE_BLOB
        ? await saveManagedWatchAuthorsToBlob(authors)
        : `${DB_WATCHLIST_PATH}/${added.id}`;
      return { authors, pathname, added };
    } catch (error) {
      console.warn("Failed to write managed watchlist to Postgres; falling back to Blob.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const current = await loadManagedWatchAuthors();
  const added: ManagedWatchAuthor = {
    id: "",
    author,
    authorAliases: [],
    handle,
    handleAliases: [],
    company,
    companyHandle,
    createdAt: new Date().toISOString(),
  };

  const next = mergeManagedWatchAuthors(current, [added]);
  const pathname = await saveManagedWatchAuthorsToBlob(next);
  return { authors: next, pathname, added };
}

export async function updateManagedWatchAuthor(input: {
  id?: string;
  originalHandle?: string;
  author: string;
  handle?: string;
  company?: string;
  companyHandle?: string;
}): Promise<{ authors: ManagedWatchAuthor[]; pathname: string; updated: ManagedWatchAuthor }> {
  const id = normalizeWhitespace(input.id);
  const originalHandle = normalizeHandle(input.originalHandle);
  const author = normalizeWhitespace(input.author);
  const handle = normalizeHandle(input.handle);
  const company = normalizeWhitespace(input.company);
  const companyHandle = normalizeHandle(input.companyHandle);

  if (!author) throw new Error("Author is required.");
  if (handle && !/^[a-z0-9_]{1,15}$/.test(handle)) {
    throw new Error("Handle must be 1-15 chars using letters, numbers, or underscore.");
  }
  if (companyHandle && !/^[a-z0-9_]{1,15}$/.test(companyHandle)) {
    throw new Error("Company X handle must be 1-15 chars using letters, numbers, or underscore.");
  }

  const current = await loadManagedWatchAuthors();
  const existing = current.find((row) => (id ? row.id === id : row.handle === originalHandle));
  if (!existing && !isPostgresConfigured()) {
    if (!originalHandle) {
      throw new Error("Original handle is required when Postgres is not configured.");
    }
    throw new Error(`Managed author @${originalHandle} was not found.`);
  }

  const updated: ManagedWatchAuthor = {
    id: existing?.id || id,
    author,
    authorAliases: normalizeAuthorAliases(
      author === existing?.author
        ? existing?.authorAliases
        : [existing?.author || "", ...(existing?.authorAliases || [])],
      author
    ),
    handle,
    handleAliases: handle
      ? normalizeHandleAliases(
          handle === existing?.handle
            ? existing?.handleAliases
            : [existing?.handle || "", ...(existing?.handleAliases || [])],
          handle
        )
      : [],
    company,
    companyHandle,
    createdAt: existing?.createdAt || new Date().toISOString(),
  };

  if (isPostgresConfigured()) {
    try {
      const persisted = await upsertManagedWatchAuthorInDb({
        id,
        originalHandle,
        author,
        handle,
        company,
        companyHandle,
        authorAliases: updated.authorAliases,
        handleAliases: updated.handleAliases,
        source: "manual",
        isActive: true,
      });
      const authors = await loadManagedWatchAuthors();
      const pathname = MONITOR_ADMIN_DUAL_WRITE_BLOB
        ? await saveManagedWatchAuthorsToBlob(authors)
        : `${DB_WATCHLIST_PATH}/${persisted.id}`;
      return { authors, pathname, updated: persisted };
    } catch (error) {
      console.warn("Failed to update managed watchlist in Postgres; falling back to Blob.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const byHandle = new Map(current.map((row) => [row.handle, row]));
  if (originalHandle && originalHandle !== handle) {
    byHandle.delete(originalHandle);
  }

  if (!handle) {
    throw new Error("Handle is required when Postgres is not configured.");
  }

  byHandle.set(handle, updated);
  const next = [...byHandle.values()].sort((a, b) => a.author.localeCompare(b.author));
  const pathname = await saveManagedWatchAuthorsToBlob(next);
  return { authors: next, pathname, updated };
}
