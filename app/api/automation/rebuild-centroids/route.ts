import { list, put } from "@vercel/blob";
import { isAutomationAuthorized } from "@/lib/automation/auth";
import { getBlobJson } from "@/lib/blob/getBlobJson";
import { normalizeAuthor } from "@/lib/investors/normalizeAuthor";
import { fetchInvestorVectorsByIds, upsertInvestorVector } from "@/lib/upstash/vectorIndex";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
const INVESTORS_PREFIX = "investors/";
const SOOFI_AUTHOR_NORMALIZED = "soofisafavi";
type CentroidSegmentType = "post_full" | "article_full";
const DEFAULT_SEGMENT_TYPES = new Set<CentroidSegmentType>(["post_full", "article_full"]);
const SOOFI_SEGMENT_TYPES = new Set<CentroidSegmentType>(["article_full"]);

type RebuildRequest = {
  authors?: string[];
  apply?: boolean;
  maxAuthors?: number;
  fetchBatchSize?: number;
};

type AuthorCentroidRecord = {
  version: 1;
  authorNormalized: string;
  author: string;
  company?: string;
  count: number;
  embeddingDimensions: number;
  centroid: number[];
  segmentTypes: Array<CentroidSegmentType>;
  lastSourceUri?: string;
  updatedAt: string;
  updatedAtTs: number;
};

type AuthorRebuildResult = {
  authorNormalized: string;
  status: "rebuilt" | "dry-run" | "skipped-no-candidates" | "skipped-no-vectors" | "error";
  candidateIds: number;
  fetchedVectors: number;
  usedVectors: number;
  mismatchedDimensions: number;
  centroidDimensions: number;
  centroidCount: number;
  centroidBlobPath?: string;
  centroidVectorId?: string;
  author?: string;
  company?: string;
  error?: string;
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "n", "off"].includes(normalized)) return false;
  return fallback;
}

function parsePositiveInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(normalizeWhitespace(value), 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

function parseAuthors(raw: unknown): string[] {
  const source = Array.isArray(raw)
    ? raw
    : normalizeWhitespace(raw)
        .split(/[,\n]/)
        .map((row) => row.trim());
  const seen = new Set<string>();
  const authors: string[] = [];
  for (const row of source) {
    const normalized = normalizeAuthor(normalizeWhitespace(row));
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    authors.push(normalized);
  }
  return authors;
}

function inferSegmentTypeFromBlobPath(pathname: string, authorNormalized: string): string {
  const prefix = `${INVESTORS_PREFIX}${authorNormalized}/`;
  const relativePath = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname;
  const fileName = relativePath.split("/").pop() || relativePath;
  const normalized = fileName.toLowerCase();
  if (/^post(?:-[^.]+)?\.json$/.test(normalized)) return "post_full";
  if (/^article-full(?:-[^.]+)?\.json$/.test(normalized)) return "article_full";
  return "";
}

function centroidSegmentTypesForAuthor(authorNormalized: string): Set<CentroidSegmentType> {
  return normalizeAuthor(authorNormalized) === SOOFI_AUTHOR_NORMALIZED
    ? SOOFI_SEGMENT_TYPES
    : DEFAULT_SEGMENT_TYPES;
}

function centroidSegmentTypeListForAuthor(authorNormalized: string): Array<CentroidSegmentType> {
  return normalizeAuthor(authorNormalized) === SOOFI_AUTHOR_NORMALIZED
    ? ["article_full"]
    : ["post_full", "article_full"];
}

function shouldUseVector(
  id: string,
  authorNormalized: string,
  metadataSegmentType: unknown,
  allowedSegmentTypes: Set<CentroidSegmentType>
): boolean {
  const segmentType = normalizeWhitespace(String(metadataSegmentType || "")).toLowerCase();
  if (allowedSegmentTypes.has(segmentType as CentroidSegmentType)) return true;
  const fromPath = inferSegmentTypeFromBlobPath(id, authorNormalized);
  return allowedSegmentTypes.has(fromPath as CentroidSegmentType);
}

function averageEmbeddings(embeddings: number[][]): {
  centroid: number[];
  count: number;
  dimensions: number;
  mismatchedDimensions: number;
} {
  if (!embeddings.length) {
    return {
      centroid: [],
      count: 0,
      dimensions: 0,
      mismatchedDimensions: 0,
    };
  }

  const dimensions = embeddings[0]?.length || 0;
  if (!dimensions) {
    return {
      centroid: [],
      count: 0,
      dimensions: 0,
      mismatchedDimensions: embeddings.length,
    };
  }

  const sum = new Array<number>(dimensions).fill(0);
  let count = 0;
  let mismatchedDimensions = 0;
  for (const embedding of embeddings) {
    if (!Array.isArray(embedding) || embedding.length !== dimensions) {
      mismatchedDimensions += 1;
      continue;
    }
    const row = new Array<number>(dimensions).fill(0);
    let valid = true;
    for (let i = 0; i < dimensions; i += 1) {
      const value = Number(embedding[i]);
      if (!Number.isFinite(value)) {
        valid = false;
        break;
      }
      row[i] = value;
    }
    if (valid) {
      for (let i = 0; i < dimensions; i += 1) {
        sum[i] += row[i];
      }
      count += 1;
    } else {
      mismatchedDimensions += 1;
    }
  }

  if (!count) {
    return {
      centroid: [],
      count: 0,
      dimensions,
      mismatchedDimensions: mismatchedDimensions || embeddings.length,
    };
  }

  return {
    centroid: sum.map((value) => value / count),
    count,
    dimensions,
    mismatchedDimensions,
  };
}

function chunk<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    out.push(values.slice(i, i + size));
  }
  return out;
}

async function listBlobsByPrefix(prefix: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  while (true) {
    let page: Awaited<ReturnType<typeof list>>;
    try {
      page = BLOB_TOKEN
        ? await list({ token: BLOB_TOKEN, prefix, limit: 1000, cursor })
        : await list({ prefix, limit: 1000, cursor });
    } catch {
      page = await list({ prefix, limit: 1000, cursor });
    }
    for (const blob of page.blobs) out.push(blob.pathname);
    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }
  return out;
}

async function discoverAllAuthors(maxAuthors: number): Promise<string[]> {
  const seen = new Set<string>();
  let cursor: string | undefined;

  while (seen.size < maxAuthors) {
    let page: Awaited<ReturnType<typeof list>>;
    try {
      page = BLOB_TOKEN
        ? await list({ token: BLOB_TOKEN, prefix: INVESTORS_PREFIX, limit: 1000, cursor })
        : await list({ prefix: INVESTORS_PREFIX, limit: 1000, cursor });
    } catch {
      page = await list({ prefix: INVESTORS_PREFIX, limit: 1000, cursor });
    }

    for (const blob of page.blobs) {
      const relativePath = blob.pathname.startsWith(INVESTORS_PREFIX)
        ? blob.pathname.slice(INVESTORS_PREFIX.length)
        : blob.pathname;
      const authorNormalized = normalizeAuthor(relativePath.split("/")[0] || "");
      if (!authorNormalized) continue;
      seen.add(authorNormalized);
      if (seen.size >= maxAuthors) break;
    }

    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }

  return [...seen].sort((a, b) => a.localeCompare(b));
}

async function loadAuthorDisplayFields(
  authorNormalized: string,
  candidateIds: string[]
): Promise<{ author: string; company: string; lastSourceUri: string }> {
  for (const id of candidateIds) {
    try {
      const record = await getBlobJson<{ author?: string; company?: string; sourceUri?: string }>(id);
      return {
        author: normalizeWhitespace(record?.author || "") || authorNormalized,
        company: normalizeWhitespace(record?.company || ""),
        lastSourceUri: normalizeWhitespace(record?.sourceUri || ""),
      };
    } catch {
      // try next
    }
  }
  return {
    author: authorNormalized,
    company: "",
    lastSourceUri: "",
  };
}

async function rebuildAuthorCentroid(params: {
  authorNormalized: string;
  apply: boolean;
  fetchBatchSize: number;
}): Promise<AuthorRebuildResult> {
  const { authorNormalized, apply, fetchBatchSize } = params;
  const prefix = `${INVESTORS_PREFIX}${authorNormalized}/`;
  const allowedSegmentTypes = centroidSegmentTypesForAuthor(authorNormalized);
  const segmentTypesForAuthor = centroidSegmentTypeListForAuthor(authorNormalized);
  const allPaths = await listBlobsByPrefix(prefix);
  const candidateIds = allPaths.filter(
    (pathname) =>
      allowedSegmentTypes.has(
        inferSegmentTypeFromBlobPath(pathname, authorNormalized) as CentroidSegmentType
      )
  );

  if (!candidateIds.length) {
    return {
      authorNormalized,
      status: "skipped-no-candidates",
      candidateIds: 0,
      fetchedVectors: 0,
      usedVectors: 0,
      mismatchedDimensions: 0,
      centroidDimensions: 0,
      centroidCount: 0,
    };
  }

  const batches = chunk(candidateIds, fetchBatchSize);
  const vectors: number[][] = [];
  let fetchedVectors = 0;
  for (const batch of batches) {
    const rows = await fetchInvestorVectorsByIds(batch);
    fetchedVectors += rows.length;
    for (const row of rows) {
      if (!shouldUseVector(row.id, authorNormalized, row.metadata?.segmentType, allowedSegmentTypes))
        continue;
      if (!Array.isArray(row.embedding) || !row.embedding.length) continue;
      vectors.push(row.embedding);
    }
  }

  const averaged = averageEmbeddings(vectors);
  const display = await loadAuthorDisplayFields(authorNormalized, candidateIds);

  if (!averaged.count || !averaged.centroid.length) {
    return {
      authorNormalized,
      status: "skipped-no-vectors",
      candidateIds: candidateIds.length,
      fetchedVectors,
      usedVectors: 0,
      mismatchedDimensions: averaged.mismatchedDimensions,
      centroidDimensions: 0,
      centroidCount: 0,
      author: display.author,
      company: display.company || undefined,
    };
  }

  const centroidBlobPath = `${prefix}_centroid.json`;
  const updatedAt = new Date().toISOString();
  const updatedAtTs = Date.parse(updatedAt);
  const payload: AuthorCentroidRecord = {
    version: 1,
    authorNormalized,
    author: display.author,
    company: display.company || undefined,
    count: averaged.count,
    embeddingDimensions: averaged.dimensions,
    centroid: averaged.centroid,
    segmentTypes: segmentTypesForAuthor,
    lastSourceUri: display.lastSourceUri || undefined,
    updatedAt,
    updatedAtTs,
  };

  if (apply) {
    await put(centroidBlobPath, JSON.stringify(payload), {
      ...(BLOB_TOKEN ? { token: BLOB_TOKEN } : {}),
      access: "public",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
    });
    await upsertInvestorVector({
      id: centroidBlobPath,
      embedding: averaged.centroid,
      metadata: {
        blobKey: centroidBlobPath,
        authorNormalized,
        company: display.company || undefined,
        contentType: "author",
        segmentType: "author_centroid",
        title: `${display.author} centroid`,
        sourceUri: display.lastSourceUri || undefined,
        createdAt: updatedAt,
        createdAtTs: updatedAtTs,
        kind: "author_centroid",
        sourceCount: averaged.count,
        segmentTypes: segmentTypesForAuthor,
      },
    });
  }

  return {
    authorNormalized,
    status: apply ? "rebuilt" : "dry-run",
    candidateIds: candidateIds.length,
    fetchedVectors,
    usedVectors: averaged.count,
    mismatchedDimensions: averaged.mismatchedDimensions,
    centroidDimensions: averaged.dimensions,
    centroidCount: averaged.count,
    centroidBlobPath,
    centroidVectorId: centroidBlobPath,
    author: display.author,
    company: display.company || undefined,
  };
}

function parseRequest(req: Request, body: unknown): RebuildRequest {
  const url = new URL(req.url);
  const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const rawAuthors = source.authors ?? source.author ?? url.searchParams.getAll("author");
  const authorsFromArray = parseAuthors(rawAuthors);
  const authorsFromCsv = parseAuthors(url.searchParams.get("authors"));
  const authors = Array.from(new Set([...authorsFromArray, ...authorsFromCsv]));

  const apply = parseBoolean(source.apply ?? url.searchParams.get("apply"), false);
  const maxAuthors = parsePositiveInt(source.maxAuthors ?? url.searchParams.get("maxAuthors"), 500, 1, 2000);
  const fetchBatchSize = parsePositiveInt(
    source.fetchBatchSize ?? url.searchParams.get("fetchBatchSize"),
    100,
    1,
    250
  );

  return {
    ...(authors.length ? { authors } : {}),
    apply,
    maxAuthors,
    fetchBatchSize,
  };
}

async function handle(req: Request): Promise<Response> {
  if (!isAutomationAuthorized(req)) {
    return jsonResponse(401, {
      error: "unauthorized",
      message:
        "Missing or invalid automation token. Provide Authorization: Bearer <AUTOMATION_TRIGGER_TOKEN> or CRON_SECRET.",
    });
  }

  try {
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const parsed = parseRequest(req, body);
    const authors =
      parsed.authors && parsed.authors.length ? parsed.authors : await discoverAllAuthors(parsed.maxAuthors || 500);

    const results: AuthorRebuildResult[] = [];
    for (const authorNormalized of authors) {
      try {
        results.push(
          await rebuildAuthorCentroid({
            authorNormalized,
            apply: Boolean(parsed.apply),
            fetchBatchSize: parsed.fetchBatchSize || 100,
          })
        );
      } catch (error) {
        results.push({
          authorNormalized,
          status: "error",
          candidateIds: 0,
          fetchedVectors: 0,
          usedVectors: 0,
          mismatchedDimensions: 0,
          centroidDimensions: 0,
          centroidCount: 0,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const totals = {
      authorsRequested: authors.length,
      rebuilt: results.filter((row) => row.status === "rebuilt").length,
      dryRun: results.filter((row) => row.status === "dry-run").length,
      skippedNoCandidates: results.filter((row) => row.status === "skipped-no-candidates").length,
      skippedNoVectors: results.filter((row) => row.status === "skipped-no-vectors").length,
      errors: results.filter((row) => row.status === "error").length,
      candidateIds: results.reduce((sum, row) => sum + row.candidateIds, 0),
      fetchedVectors: results.reduce((sum, row) => sum + row.fetchedVectors, 0),
      usedVectors: results.reduce((sum, row) => sum + row.usedVectors, 0),
    };

    return jsonResponse(200, {
      ok: true,
      apply: Boolean(parsed.apply),
      mode: parsed.apply ? "apply" : "dry-run",
      generatedAt: new Date().toISOString(),
      totals,
      results,
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "centroid-rebuild-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function GET(req: Request): Promise<Response> {
  return handle(req);
}

export async function POST(req: Request): Promise<Response> {
  return handle(req);
}
