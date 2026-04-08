import { list } from "@vercel/blob";
import { loadManagedWatchAuthors } from "../lib/automation/watchlist";
import {
  loadAuthorRagConsumptionSummaryFromDb,
  upsertTrackedXPostInDb,
} from "../lib/db/monitor-admin";
import { isPostgresConfigured } from "../lib/db/postgres";

type BackfillOptions = {
  author?: string;
  maxAuthors: number;
  perAuthorBlobLimit: number;
  listPageSize: number;
  fetchConcurrency: number;
  force: boolean;
};

type AuthorBackfillResult = {
  author: string;
  handle: string;
  prefix: string;
  blobsListed: number;
  scannedRecords: number;
  syncedRecords: number;
  replyRecords: number;
  skippedRecords: number;
  fetchErrors: number;
  skippedBecauseAlreadyBackfilled: boolean;
};

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAuthor(value: string): string {
  return normalizeWhitespace(value).replace(/\s+/g, "").toLowerCase();
}

function normalizeAuthorKeyLoose(value: unknown): string {
  return normalizeWhitespace(value).replace(/\s+/g, "").toLowerCase();
}

function normalizeHandle(value: unknown): string {
  return normalizeWhitespace(value).replace(/^@+/, "").toLowerCase();
}

function normalizeInteractionType(
  value: unknown
): "" | "original" | "reply" | "quote" | "repost" | "unknown" {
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

function normalizeDetectionMethod(value: unknown): "" | "x_api_metadata" | "heuristic" {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (normalized === "x_api_metadata" || normalized === "heuristic") {
    return normalized;
  }
  return "";
}

function extractLeadingMentionHandles(content: unknown): string[] {
  let text = normalizeWhitespace(content);
  if (!text) return [];

  text = text.replace(/^[\s"'([{<]+/, "");
  text = text.replace(/^([.]+)\s*/, "");

  const handles: string[] = [];
  while (true) {
    const match = text.match(/^@([A-Za-z0-9_]{1,15})\b/);
    if (!match) break;
    handles.push(match[1].toLowerCase());
    text = text.slice(match[0].length);
    text = text.replace(/^[\s,.:;!?/\\\-–—)\]]+/, "");
  }

  return Array.from(new Set(handles));
}

function classifyReplyRecord(
  record: {
    content?: unknown;
    interactionType?: unknown;
    interactionParentAuthorHandle?: unknown;
  },
  selfHandle: string
): { isReplyToOther: boolean; targetHandles: string[] } {
  const interactionType = normalizeInteractionType(record.interactionType);
  const parentAuthorHandle = normalizeHandle(record.interactionParentAuthorHandle);
  const heuristicHandles = extractLeadingMentionHandles(record.content).filter(
    (handle) => handle && handle !== selfHandle
  );

  if (interactionType === "reply") {
    return {
      isReplyToOther: !parentAuthorHandle || parentAuthorHandle !== selfHandle,
      targetHandles:
        parentAuthorHandle && parentAuthorHandle !== selfHandle ? [parentAuthorHandle] : [],
    };
  }

  if (interactionType === "quote" || interactionType === "repost") {
    return {
      isReplyToOther: false,
      targetHandles: [],
    };
  }

  return {
    isReplyToOther: heuristicHandles.length > 0,
    targetHandles: heuristicHandles,
  };
}

function inferStructuredSegmentFromBlobPath(pathname: string, prefix: string): string {
  const relativePath = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname;
  const fileName = relativePath.split("/").pop() || relativePath;
  const normalized = fileName.toLowerCase();
  if (normalized === "_schema-v2-ready.json" || normalized === "_schema-v2-pending.json") {
    return "schema_marker";
  }
  if (/^post(?:-[^.]+)?\.json$/.test(normalized)) return "post_full";
  if (/^article-full(?:-[^.]+)?\.json$/.test(normalized)) return "article_full";
  if (/^article-paragraph(?:-[^.]+)?\.json$/.test(normalized)) return "article_paragraph";
  return "";
}

function looksLikeXStatusUrl(sourceUri: unknown, expectedHandle: string): boolean {
  const normalizedSourceUri = normalizeWhitespace(sourceUri);
  if (!normalizedSourceUri) return false;

  const match = normalizedSourceUri.match(
    /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/]+)\/status\/\d+/i
  );
  if (!match) return false;

  return match[1]?.toLowerCase() === expectedHandle.toLowerCase();
}

function isLikelyAuthoredXPostRecord(
  pathname: string,
  prefix: string,
  sourceUri: unknown,
  selfHandle: string
): boolean {
  const inferredSegmentType = inferStructuredSegmentFromBlobPath(pathname, prefix);
  if (inferredSegmentType === "post_full" || inferredSegmentType === "article_full") return true;
  if (inferredSegmentType === "article_paragraph" || inferredSegmentType === "schema_marker") {
    return false;
  }

  return looksLikeXStatusUrl(sourceUri, selfHandle);
}

function extractStatusId(sourceUri: unknown): string {
  const match = normalizeWhitespace(sourceUri).match(/\/status\/(\d{8,25})/i);
  return match ? match[1] : "";
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let index = 0;

  async function worker() {
    while (true) {
      const current = index;
      index += 1;
      if (current >= values.length) break;
      results[current] = await mapper(values[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, values.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function parseArgs(argv: string[]): BackfillOptions {
  const options: BackfillOptions = {
    author: "",
    maxAuthors: Number.POSITIVE_INFINITY,
    perAuthorBlobLimit: Number.POSITIVE_INFINITY,
    listPageSize: 1000,
    fetchConcurrency: 20,
    force: false,
  };

  for (let index = 2; index < argv.length; index += 1) {
    const arg = String(argv[index] || "");
    if (arg === "--author") {
      options.author = normalizeWhitespace(argv[index + 1]);
      index += 1;
      continue;
    }
    if (arg === "--max-authors") {
      const parsed = Number.parseInt(String(argv[index + 1] || ""), 10);
      if (Number.isFinite(parsed) && parsed > 0) options.maxAuthors = parsed;
      index += 1;
      continue;
    }
    if (arg === "--max-blobs-per-author") {
      const parsed = Number.parseInt(String(argv[index + 1] || ""), 10);
      if (Number.isFinite(parsed) && parsed > 0) options.perAuthorBlobLimit = parsed;
      index += 1;
      continue;
    }
    if (arg === "--list-page-size") {
      const parsed = Number.parseInt(String(argv[index + 1] || ""), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000) options.listPageSize = parsed;
      index += 1;
      continue;
    }
    if (arg === "--fetch-concurrency") {
      const parsed = Number.parseInt(String(argv[index + 1] || ""), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 100) options.fetchConcurrency = parsed;
      index += 1;
      continue;
    }
    if (arg === "--force") {
      options.force = true;
      continue;
    }
  }

  return options;
}

async function listAuthorBlobs(
  prefix: string,
  token: string,
  pageSize: number,
  maxBlobs: number
): Promise<Awaited<ReturnType<typeof list>>["blobs"]> {
  const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
  let cursor: string | undefined;

  while (blobs.length < maxBlobs) {
    const page = await list({
      token,
      prefix,
      limit: pageSize,
      cursor,
    });
    blobs.push(...page.blobs);
    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }

  return blobs.slice(0, maxBlobs);
}

async function backfillSingleAuthor(params: {
  author: string;
  handle: string;
  token: string;
  options: BackfillOptions;
}): Promise<AuthorBackfillResult> {
  const author = normalizeWhitespace(params.author);
  const handle = normalizeHandle(params.handle);
  const prefix = `investors/${normalizeAuthor(author)}/`;
  const runKey = `manual-backfill:${new Date().toISOString()}`;

  const blobs = await listAuthorBlobs(
    prefix,
    params.token,
    params.options.listPageSize,
    params.options.perAuthorBlobLimit
  );
  if (!blobs.length) {
    return {
      author,
      handle,
      prefix,
      blobsListed: 0,
      scannedRecords: 0,
      syncedRecords: 0,
      replyRecords: 0,
      skippedRecords: 0,
      fetchErrors: 0,
      skippedBecauseAlreadyBackfilled: false,
    };
  }

  const fetched = await mapWithConcurrency(blobs, params.options.fetchConcurrency, async (blob) => {
    try {
      const response = await fetch(blob.url, {
        headers: { Authorization: `Bearer ${params.token}` },
        cache: "no-store",
      });
      if (!response.ok) {
        return { ok: false as const, pathname: blob.pathname, error: `HTTP ${response.status}` };
      }
      return {
        ok: true as const,
        pathname: blob.pathname,
        record: (await response.json()) as Record<string, unknown>,
      };
    } catch (error) {
      return {
        ok: false as const,
        pathname: blob.pathname,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  let scannedRecords = 0;
  let syncedRecords = 0;
  let replyRecords = 0;
  let fetchErrors = 0;
  let skippedRecords = 0;

  for (const item of fetched) {
    if (!item.ok) {
      fetchErrors += 1;
      continue;
    }

    const sourceUri = normalizeWhitespace(item.record.sourceUri);
    if (!isLikelyAuthoredXPostRecord(item.pathname, prefix, sourceUri, handle)) {
      skippedRecords += 1;
      continue;
    }

    const statusId = extractStatusId(sourceUri);
    if (!statusId) {
      skippedRecords += 1;
      continue;
    }

    scannedRecords += 1;
    const classification = classifyReplyRecord(
      {
        content: item.record.content,
        interactionType: item.record.interactionType,
        interactionParentAuthorHandle: item.record.interactionParentAuthorHandle,
      },
      handle
    );

    await upsertTrackedXPostInDb({
      authorNormalized: normalizeAuthor(author),
      author: normalizeWhitespace(item.record.author) || author,
      authorHandle: handle,
      sourceUri,
      statusId,
      title: normalizeWhitespace(item.record.title),
      postDate: normalizeWhitespace(item.record.date),
      contentCreatedAt: normalizeWhitespace(item.record.contentCreatedAt),
      interactionType: normalizeInteractionType(item.record.interactionType),
      interactionParentStatusId: normalizeWhitespace(item.record.interactionParentStatusId),
      interactionParentAuthorHandle: normalizeHandle(item.record.interactionParentAuthorHandle),
      interactionDetectionMethod: normalizeDetectionMethod(item.record.interactionDetectionMethod),
      replyTargetHandles: classification.targetHandles,
      isReplyToOther: classification.isReplyToOther,
      isInRag: true,
      ragReason: "blob-backfill",
      runKey,
      seenAt:
        normalizeWhitespace(item.record.createdAt) ||
        normalizeWhitespace(item.record.contentCreatedAt) ||
        new Date().toISOString(),
      metadata: {
        blobPathname: item.pathname,
        segmentType: normalizeWhitespace(item.record.segmentType),
        contentType: normalizeWhitespace(item.record.contentType),
      },
    });

    syncedRecords += 1;
    if (classification.isReplyToOther) replyRecords += 1;
  }

  return {
    author,
    handle,
    prefix,
    blobsListed: blobs.length,
    scannedRecords,
    syncedRecords,
    replyRecords,
    skippedRecords,
    fetchErrors,
    skippedBecauseAlreadyBackfilled: false,
  };
}

async function main(): Promise<void> {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Postgres is not configured. Set POSTGRES_URL_NON_POOLING, DATABASE_URL_UNPOOLED, POSTGRES_URL, or DATABASE_URL."
    );
  }

  const token = normalizeWhitespace(process.env.BLOB_READ_WRITE_TOKEN);
  if (!token) {
    throw new Error("BLOB_READ_WRITE_TOKEN is required.");
  }

  const options = parseArgs(process.argv);
  const watchedAuthors = await loadManagedWatchAuthors();

  const existingRows = await loadAuthorRagConsumptionSummaryFromDb().catch(() => []);
  const existingByAuthor = new Map<string, (typeof existingRows)[number]>();
  for (const row of existingRows) {
    const keyFromNormalized = normalizeAuthorKeyLoose(row.authorNormalized);
    const keyFromAuthor = normalizeAuthorKeyLoose(row.author);
    if (keyFromNormalized) existingByAuthor.set(keyFromNormalized, row);
    if (keyFromAuthor && !existingByAuthor.has(keyFromAuthor)) {
      existingByAuthor.set(keyFromAuthor, row);
    }
  }

  let selected = watchedAuthors.filter((row) => normalizeWhitespace(row.author) && normalizeHandle(row.handle));
  if (options.author) {
    const selectedKey = normalizeAuthor(options.author);
    selected = selected.filter((row) => normalizeAuthor(row.author) === selectedKey);
  }
  if (Number.isFinite(options.maxAuthors)) {
    selected = selected.slice(0, options.maxAuthors);
  }

  const results: AuthorBackfillResult[] = [];

  for (const row of selected) {
    const authorKey = normalizeAuthorKeyLoose(row.author);
    const existing = existingByAuthor.get(authorKey);
    if (!options.force && existing && existing.uniqueSources > 0) {
      results.push({
        author: row.author,
        handle: row.handle,
        prefix: `investors/${normalizeAuthor(row.author)}/`,
        blobsListed: 0,
        scannedRecords: 0,
        syncedRecords: 0,
        replyRecords: 0,
        skippedRecords: 0,
        fetchErrors: 0,
        skippedBecauseAlreadyBackfilled: true,
      });
      continue;
    }

    const result = await backfillSingleAuthor({
      author: row.author,
      handle: row.handle,
      token,
      options,
    });
    results.push(result);
    console.log(
      JSON.stringify(
        {
          author: result.author,
          handle: result.handle,
          syncedRecords: result.syncedRecords,
          scannedRecords: result.scannedRecords,
          skippedRecords: result.skippedRecords,
          fetchErrors: result.fetchErrors,
        },
        null,
        2
      )
    );
  }

  const totals = {
    selectedAuthors: selected.length,
    skippedAlreadyBackfilled: results.filter((row) => row.skippedBecauseAlreadyBackfilled).length,
    blobsListed: results.reduce((sum, row) => sum + row.blobsListed, 0),
    scannedRecords: results.reduce((sum, row) => sum + row.scannedRecords, 0),
    syncedRecords: results.reduce((sum, row) => sum + row.syncedRecords, 0),
    replyRecords: results.reduce((sum, row) => sum + row.replyRecords, 0),
    skippedRecords: results.reduce((sum, row) => sum + row.skippedRecords, 0),
    fetchErrors: results.reduce((sum, row) => sum + row.fetchErrors, 0),
  };

  console.log(
    JSON.stringify(
      {
        ok: true,
        options,
        totals,
      },
      null,
      2
    )
  );
}

void main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exitCode = 1;
});
