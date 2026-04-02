import { Index } from "@upstash/vector";

export interface VectorMetadata {
  blobKey: string;
  authorNormalized?: string;
  company?: string;
  contentType?: string;
  segmentType?: string;
  segmentIndex?: number;
  segmentCount?: number;
  title?: string;
  sourceUri?: string;
  date?: string;
  dateTs?: number;
  contentCreatedAt?: string;
  contentCreatedAtTs?: number;
  createdAt?: string;
  createdAtTs?: number;
  kind?: string;
  [key: string]: unknown;
}

export interface VectorQueryResult {
  id: string;
  score: number;
  metadata: VectorMetadata;
}

export interface VectorFetchResult {
  id: string;
  embedding?: number[];
  metadata?: VectorMetadata;
}

export interface QueryInvestorVectorParams {
  embedding: number[];
  authorNormalized?: string;
  authorNormalizeds?: string[];
  company?: string;
  contentType?: string;
  segmentType?: string;
  dateFromTs?: number;
  dateToTs?: number;
  contentCreatedAtFromTs?: number;
  contentCreatedAtToTs?: number;
  createdAtFromTs?: number;
  createdAtToTs?: number;
  topK?: number;
}

export interface UpsertInvestorVectorParams {
  /** Unique identifier for the vector (typically the blob pathname) */
  id: string;
  /** The embedding vector (3072 dimensions for text-embedding-3-large) */
  embedding: number[];
  /** Metadata to store with the vector */
  metadata: VectorMetadata;
}

/**
 * Escape single quotes in a string for use in Upstash Vector filter expressions.
 * Prevents filter injection and malformed filter syntax.
 */
function escapeFilterValue(value: string): string {
  return value.replace(/'/g, "\\'");
}

let indexInstance: Index | null = null;

/**
 * Get or create the Upstash Vector index instance.
 * Requires UPSTASH_VECTOR_REST_URL and UPSTASH_VECTOR_REST_TOKEN environment variables.
 */
function getIndex(): Index {
  if (indexInstance) {
    return indexInstance;
  }

  const url = process.env.UPSTASH_VECTOR_REST_URL;
  const token = process.env.UPSTASH_VECTOR_REST_TOKEN;

  if (!url || !token) {
    throw new Error(
      "UPSTASH_VECTOR_REST_URL and UPSTASH_VECTOR_REST_TOKEN environment variables are required"
    );
  }

  indexInstance = new Index({ url, token });
  return indexInstance;
}

/**
 * Query the Upstash Vector index for investor content.
 *
 * @param params.embedding - The query embedding vector (3072 dimensions for text-embedding-3-large)
 * @param params.authorNormalized - Optional normalized author name to filter results
 * @param params.company - Optional company name to filter results
 * @param params.topK - Number of results to return (default: 5)
 * @returns Array of matching vectors with their metadata
 */
export async function queryInvestorVector({
  embedding,
  authorNormalized,
  authorNormalizeds,
  company,
  contentType,
  segmentType,
  dateFromTs,
  dateToTs,
  contentCreatedAtFromTs,
  contentCreatedAtToTs,
  createdAtFromTs,
  createdAtToTs,
  topK = 5,
}: QueryInvestorVectorParams): Promise<VectorQueryResult[]> {
  const index = getIndex();

  const requestedAuthors = Array.from(
    new Set(
      (Array.isArray(authorNormalizeds) ? authorNormalizeds : [])
        .concat(authorNormalized ? [authorNormalized] : [])
        .map((value) => String(value || "").trim())
        .filter(Boolean)
    )
  );

  const authorFilters = requestedAuthors.length ? requestedAuthors : [undefined];
  const mergedResults = new Map<string, VectorQueryResult>();

  for (const authorFilter of authorFilters) {
    const queryOptions: {
      vector: number[];
      topK: number;
      includeMetadata: true;
      filter?: string;
    } = {
      vector: embedding,
      topK,
      includeMetadata: true,
    };

    const filters: string[] = [];
    if (authorFilter) {
      filters.push(`authorNormalized = '${escapeFilterValue(authorFilter)}'`);
    }
    if (company) {
      filters.push(`company = '${escapeFilterValue(company)}'`);
    }
    if (contentType) {
      filters.push(`contentType = '${escapeFilterValue(contentType)}'`);
    }
    if (segmentType) {
      filters.push(`segmentType = '${escapeFilterValue(segmentType)}'`);
    }
    if (dateFromTs !== undefined) {
      filters.push(`dateTs >= ${dateFromTs}`);
    }
    if (dateToTs !== undefined) {
      filters.push(`dateTs <= ${dateToTs}`);
    }
    if (contentCreatedAtFromTs !== undefined) {
      filters.push(`contentCreatedAtTs >= ${contentCreatedAtFromTs}`);
    }
    if (contentCreatedAtToTs !== undefined) {
      filters.push(`contentCreatedAtTs <= ${contentCreatedAtToTs}`);
    }
    if (createdAtFromTs !== undefined) {
      filters.push(`createdAtTs >= ${createdAtFromTs}`);
    }
    if (createdAtToTs !== undefined) {
      filters.push(`createdAtTs <= ${createdAtToTs}`);
    }

    if (filters.length > 0) {
      queryOptions.filter = filters.join(" AND ");
    }

    const results = await index.query(queryOptions);
    for (const result of results) {
      if (!result.metadata) continue;
      const mapped: VectorQueryResult = {
        id: String(result.id),
        score: result.score,
        metadata: result.metadata as VectorMetadata,
      };
      const existing = mergedResults.get(mapped.id);
      if (!existing || mapped.score > existing.score) {
        mergedResults.set(mapped.id, mapped);
      }
    }
  }

  return Array.from(mergedResults.values())
    .sort((left, right) => right.score - left.score)
    .slice(0, topK);
}

/**
 * Upsert a vector record into the Upstash Vector index.
 *
 * @param params.id - Unique identifier for the vector (typically the blob pathname)
 * @param params.embedding - The embedding vector (3072 dimensions for text-embedding-3-large)
 * @param params.metadata - Metadata to store with the vector (must include blobKey)
 * @returns The result of the upsert operation
 *
 * @example
 * await upsertInvestorVector({
 *   id: "investors/paulgraham/paragraph-abc123.json",
 *   embedding: [...], // 3072-dimensional vector
 *   metadata: {
 *     blobKey: "investors/paulgraham/paragraph-abc123.json",
 *     authorNormalized: "paulgraham",
 *     title: "How to Get Startup Ideas",
 *     kind: "paragraph",
 *   },
 * });
 */
export async function upsertInvestorVector({
  id,
  embedding,
  metadata,
}: UpsertInvestorVectorParams): Promise<string> {
  const index = getIndex();

  const result = await index.upsert({
    id,
    vector: embedding,
    metadata,
  });

  return result;
}

/**
 * Fetch vectors by ids from Upstash Vector.
 *
 * @param ids - Vector ids to fetch.
 * @returns Vectors with optional embedding + metadata.
 */
export async function fetchInvestorVectorsByIds(ids: string[]): Promise<VectorFetchResult[]> {
  if (!ids.length) return [];
  const index = getIndex();
  const rows = await index.fetch(ids, {
    includeVectors: true,
    includeMetadata: true,
  });

  return rows
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .map((row) => ({
      id: String(row.id),
      embedding: Array.isArray(row.vector) ? row.vector : undefined,
      metadata: row.metadata as VectorMetadata | undefined,
    }));
}

