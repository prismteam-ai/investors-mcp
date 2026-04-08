import { list } from "@vercel/blob";
import { upsertTrackedXPostInDb } from "../lib/db/monitor-admin";
import { isPostgresConfigured } from "../lib/db/postgres";

type SyncOptions = {
  author: string;
  handle: string;
  prefix: string;
  limit: number;
  maxBlobs: number;
  concurrency: number;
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

function parseArgs(argv: string[]): SyncOptions {
  const options: SyncOptions = {
    author: "Soofi Safavi",
    handle: "ssafavi",
    prefix: "",
    limit: 1000,
    maxBlobs: Number.POSITIVE_INFINITY,
    concurrency: 20,
  };

  for (let index = 2; index < argv.length; index += 1) {
    const arg = String(argv[index] || "");
    if (arg === "--author") {
      options.author = normalizeWhitespace(argv[index + 1]) || options.author;
      index += 1;
      continue;
    }
    if (arg === "--handle") {
      options.handle = normalizeHandle(argv[index + 1]) || options.handle;
      index += 1;
      continue;
    }
    if (arg === "--prefix") {
      options.prefix = normalizeWhitespace(argv[index + 1]);
      index += 1;
      continue;
    }
    if (arg === "--limit") {
      const parsed = Number.parseInt(String(argv[index + 1] || ""), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 1000) options.limit = parsed;
      index += 1;
      continue;
    }
    if (arg === "--max-blobs") {
      const parsed = Number.parseInt(String(argv[index + 1] || ""), 10);
      if (Number.isFinite(parsed) && parsed > 0) options.maxBlobs = parsed;
      index += 1;
      continue;
    }
    if (arg === "--concurrency") {
      const parsed = Number.parseInt(String(argv[index + 1] || ""), 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 200) options.concurrency = parsed;
      index += 1;
      continue;
    }
  }

  if (!options.prefix) {
    options.prefix = `investors/${normalizeAuthor(options.author)}/`;
  }

  return options;
}

async function listAllBlobs(prefix: string, limit: number, maxBlobs: number, token: string) {
  const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
  let cursor: string | undefined;

  while (blobs.length < maxBlobs) {
    const page = await list({
      token,
      prefix,
      limit,
      cursor,
    });
    blobs.push(...page.blobs);
    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }

  return blobs.slice(0, maxBlobs);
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

async function main(): Promise<void> {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Postgres is not configured. Set POSTGRES_URL_NON_POOLING, POSTGRES_URL, or DATABASE_URL."
    );
  }

  const token = normalizeWhitespace(process.env.BLOB_READ_WRITE_TOKEN);
  if (!token) {
    throw new Error("BLOB_READ_WRITE_TOKEN is required.");
  }

  const options = parseArgs(process.argv);
  const blobs = await listAllBlobs(options.prefix, options.limit, options.maxBlobs, token);

  const fetched = await mapWithConcurrency(blobs, options.concurrency, async (blob) => {
    try {
      const response = await fetch(blob.url, {
        headers: { Authorization: `Bearer ${token}` },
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
    if (!isLikelyAuthoredXPostRecord(item.pathname, options.prefix, sourceUri, options.handle)) {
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
      options.handle
    );

    await upsertTrackedXPostInDb({
      authorNormalized: normalizeAuthor(options.author),
      author: normalizeWhitespace(item.record.author) || options.author,
      authorHandle: options.handle,
      sourceUri,
      statusId,
      title: normalizeWhitespace(item.record.title),
      postDate: normalizeWhitespace(item.record.date),
      contentCreatedAt: normalizeWhitespace(item.record.contentCreatedAt),
      interactionType: normalizeInteractionType(item.record.interactionType),
      interactionParentStatusId: normalizeWhitespace(item.record.interactionParentStatusId),
      interactionParentAuthorHandle: normalizeHandle(item.record.interactionParentAuthorHandle),
      interactionDetectionMethod:
        normalizeWhitespace(item.record.interactionDetectionMethod).toLowerCase() === "x_api_metadata"
          ? "x_api_metadata"
          : normalizeWhitespace(item.record.interactionDetectionMethod).toLowerCase() === "heuristic"
            ? "heuristic"
            : "",
      replyTargetHandles: classification.targetHandles,
      isReplyToOther: classification.isReplyToOther,
      metadata: {
        blobPathname: item.pathname,
        segmentType: normalizeWhitespace(item.record.segmentType),
        contentType: normalizeWhitespace(item.record.contentType),
      },
    });

    syncedRecords += 1;
    if (classification.isReplyToOther) {
      replyRecords += 1;
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        author: options.author,
        handle: options.handle,
        prefix: options.prefix,
        blobsListed: blobs.length,
        scannedRecords,
        syncedRecords,
        replyRecords,
        skippedRecords,
        fetchErrors,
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
