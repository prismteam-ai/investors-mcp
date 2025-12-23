import { Index } from "@upstash/vector";

export interface VectorMetadata {
  blobKey: string;
  authorNormalized?: string;
  [key: string]: unknown;
}

export interface VectorQueryResult {
  id: string;
  score: number;
  metadata: VectorMetadata;
}

export interface QueryInvestorVectorParams {
  embedding: number[];
  authorNormalized?: string;
  topK?: number;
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
 * @param params.topK - Number of results to return (default: 5)
 * @returns Array of matching vectors with their metadata
 */
export async function queryInvestorVector({
  embedding,
  authorNormalized,
  topK = 5,
}: QueryInvestorVectorParams): Promise<VectorQueryResult[]> {
  const index = getIndex();

  // Build the query options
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

  // Add filter if author is specified
  // Upstash Vector uses a filter string syntax: "field = 'value'"
  if (authorNormalized) {
    queryOptions.filter = `authorNormalized = '${authorNormalized}'`;
  }

  const results = await index.query(queryOptions);

  // Map results to our expected shape
  return results
    .filter((result) => result.metadata)
    .map((result) => ({
      id: String(result.id),
      score: result.score,
      metadata: result.metadata as VectorMetadata,
    }));
}

