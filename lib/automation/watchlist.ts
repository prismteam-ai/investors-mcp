import { isPostgresConfigured } from "@/lib/db/postgres";
import { listManagedWatchAuthorsFromDb, upsertManagedWatchAuthorInDb } from "@/lib/db/monitor-admin";

const DB_WATCHLIST_PATH = "db://managed_authors";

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

function ensurePostgresConfigured(): void {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Managed authors are Postgres-backed. Set POSTGRES_URL_NON_POOLING, DATABASE_URL_UNPOOLED, POSTGRES_URL, or DATABASE_URL."
    );
  }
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

function mergeManagedWatchAuthors(
  ...lists: Array<ManagedWatchAuthor[] | null | undefined>
): ManagedWatchAuthor[] {
  const deduped: ManagedWatchAuthor[] = [];
  const seen = new Set<string>();
  for (const listRows of lists) {
    for (const row of listRows || []) {
      const normalized = normalizeAuthorRow(row);
      if (!normalized) continue;
      const keys = [
        normalized.id ? `id:${normalized.id}` : "",
        normalized.handle ? `handle:${normalized.handle}` : "",
        normalized.author ? `author:${normalized.author.toLowerCase()}` : "",
      ].filter(Boolean);
      if (keys.some((key) => seen.has(key))) continue;
      deduped.push(normalized);
      for (const key of keys) seen.add(key);
    }
  }
  return deduped.sort((a, b) => a.author.localeCompare(b.author));
}

export async function loadManagedWatchAuthors(): Promise<ManagedWatchAuthor[]> {
  ensurePostgresConfigured();
  return listManagedWatchAuthorsFromDb();
}

export async function saveManagedWatchAuthors(authors: ManagedWatchAuthor[]): Promise<string> {
  ensurePostgresConfigured();
  const normalizedAuthors = mergeManagedWatchAuthors(authors);
  for (const row of normalizedAuthors) {
    await upsertManagedWatchAuthorInDb({
      id: row.id || undefined,
      originalHandle: row.handle || undefined,
      author: row.author,
      handle: row.handle || undefined,
      company: row.company,
      companyHandle: row.companyHandle,
      authorAliases: row.authorAliases,
      handleAliases: row.handleAliases,
      source: "manual",
      isActive: true,
    });
  }
  return DB_WATCHLIST_PATH;
}

export async function addManagedWatchAuthor(input: {
  author: string;
  handle: string;
  company?: string;
  companyHandle?: string;
}): Promise<{ authors: ManagedWatchAuthor[]; pathname: string; added: ManagedWatchAuthor }> {
  ensurePostgresConfigured();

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

  const added = await upsertManagedWatchAuthorInDb({
    author,
    handle,
    company,
    companyHandle,
    source: "manual",
    isActive: true,
  });
  const authors = await loadManagedWatchAuthors();
  return { authors, pathname: `${DB_WATCHLIST_PATH}/${added.id}`, added };
}

export async function updateManagedWatchAuthor(input: {
  id?: string;
  originalHandle?: string;
  author: string;
  handle?: string;
  company?: string;
  companyHandle?: string;
  isActive?: boolean;
}): Promise<{ authors: ManagedWatchAuthor[]; pathname: string; updated: ManagedWatchAuthor }> {
  ensurePostgresConfigured();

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
  if (!existing && originalHandle) {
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
    isActive: input.isActive ?? true,
  });
  const authors = await loadManagedWatchAuthors();
  return { authors, pathname: `${DB_WATCHLIST_PATH}/${persisted.id}`, updated: persisted };
}
