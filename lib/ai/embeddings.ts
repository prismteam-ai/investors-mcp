import { embed } from "ai";
import { gateway } from "@ai-sdk/gateway";

const EMBEDDING_MODEL = "openai/text-embedding-3-large";

/**
 * Generate an embedding vector for the given query text using Vercel AI Gateway.
 * Uses openai/text-embedding-3-large which produces 3072-dimensional vectors.
 *
 * Requires AI_GATEWAY_API_KEY environment variable to be set.
 */
export async function embedQuery(query: string): Promise<number[]> {
  if (!process.env.AI_GATEWAY_API_KEY) {
    throw new Error(
      "AI_GATEWAY_API_KEY environment variable is required for embeddings"
    );
  }

  const { embedding } = await embed({
    model: gateway.textEmbeddingModel(EMBEDDING_MODEL),
    value: query,
  });

  return embedding;
}

