import { head, list, put } from "@vercel/blob";

export const MONITOR_WATCHLIST_PREFIX = "automation/x-monitor-watchlist/";
const MONITOR_WATCHLIST_CURRENT_PATH = `${MONITOR_WATCHLIST_PREFIX}current.json`;
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;

export type ManagedWatchAuthor = {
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
  const rows = Array.isArray(value)
    ? value.map((row) => normalizeWhitespace(row))
    : [];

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
  const author = normalizeWhitespace(row.author);
  const handle = normalizeHandle(row.handle);
  if (!author || !handle) return null;

  return {
    author,
    authorAliases: normalizeAuthorAliases(row.authorAliases, author),
    handle,
    handleAliases: normalizeHandleAliases(row.handleAliases, handle),
    company: normalizeWhitespace(row.company),
    companyHandle: normalizeHandle(row.companyHandle),
    createdAt: safeIso(row.createdAt) || new Date().toISOString(),
  };
}

function normalizeDoc(raw: unknown): ManagedWatchlistDocument {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rows = Array.isArray(source.authors) ? source.authors : [];

  const deduped = new Map<string, ManagedWatchAuthor>();
  for (const rawRow of rows) {
    const row = normalizeAuthorRow(rawRow);
    if (!row) continue;
    if (deduped.has(row.handle)) continue;
    deduped.set(row.handle, row);
  }

  const authors = [...deduped.values()].sort((a, b) => a.author.localeCompare(b.author));
  return {
    version: 1,
    updatedAt: safeIso(source.updatedAt) || new Date().toISOString(),
    authors,
  };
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
    const metadata = BLOB_TOKEN
      ? await head(pathname, { token: BLOB_TOKEN })
      : await head(pathname);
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
  try {
    const doc =
      (await loadWatchlistByPath(MONITOR_WATCHLIST_CURRENT_PATH)) ||
      (await loadLatestWatchlistBlob());
    return doc?.authors || [];
  } catch {
    return [];
  }
}

export async function saveManagedWatchAuthors(authors: ManagedWatchAuthor[]): Promise<string> {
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

  const current = await loadManagedWatchAuthors();
  const byHandle = new Map(current.map((row) => [row.handle, row]));

  const added: ManagedWatchAuthor = {
    author,
    authorAliases: [],
    handle,
    handleAliases: [],
    company,
    companyHandle,
    createdAt: new Date().toISOString(),
  };

  byHandle.set(handle, added);
  const next = [...byHandle.values()].sort((a, b) => a.author.localeCompare(b.author));
  const pathname = await saveManagedWatchAuthors(next);
  return { authors: next, pathname, added };
}

export async function updateManagedWatchAuthor(input: {
  originalHandle: string;
  author: string;
  handle: string;
  company?: string;
  companyHandle?: string;
}): Promise<{ authors: ManagedWatchAuthor[]; pathname: string; updated: ManagedWatchAuthor }> {
  const originalHandle = normalizeHandle(input.originalHandle);
  const author = normalizeWhitespace(input.author);
  const handle = normalizeHandle(input.handle);
  const company = normalizeWhitespace(input.company);
  const companyHandle = normalizeHandle(input.companyHandle);

  if (!originalHandle) throw new Error("Original handle is required.");
  if (!author) throw new Error("Author is required.");
  if (!handle) throw new Error("Handle is required.");
  if (!/^[a-z0-9_]{1,15}$/.test(handle)) {
    throw new Error("Handle must be 1-15 chars using letters, numbers, or underscore.");
  }
  if (companyHandle && !/^[a-z0-9_]{1,15}$/.test(companyHandle)) {
    throw new Error("Company X handle must be 1-15 chars using letters, numbers, or underscore.");
  }

  const current = await loadManagedWatchAuthors();
  const existing = current.find((row) => row.handle === originalHandle);
  if (!existing) {
    throw new Error(`Managed author @${originalHandle} was not found.`);
  }

  const byHandle = new Map(current.map((row) => [row.handle, row]));
  if (originalHandle !== handle) {
    byHandle.delete(originalHandle);
  }

  const updated: ManagedWatchAuthor = {
    author,
    authorAliases: normalizeAuthorAliases(
      author === existing.author
        ? existing.authorAliases
        : [existing.author, ...(existing.authorAliases || [])],
      author
    ),
    handle,
    handleAliases: normalizeHandleAliases(
      handle === existing.handle
        ? existing.handleAliases
        : [existing.handle, ...(existing.handleAliases || [])],
      handle
    ),
    company,
    companyHandle,
    createdAt: existing.createdAt || new Date().toISOString(),
  };

  byHandle.set(handle, updated);
  const next = [...byHandle.values()].sort((a, b) => a.author.localeCompare(b.author));
  const pathname = await saveManagedWatchAuthors(next);
  return { authors: next, pathname, updated };
}
