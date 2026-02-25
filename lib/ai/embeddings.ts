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

  try {
    const { embedding } = await embed({
      model: gateway.embeddingModel(EMBEDDING_MODEL),
      value: query,
    });

    return embedding;
  } catch (error) {
    // Provide more context for debugging
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    // Check if it's a JSON parsing error (HTML response)
    if (errorMessage.includes("Unexpected token '<'")) {
      throw new Error(
        "AI Gateway API returned HTML instead of JSON. This usually means the API key is invalid or the endpoint is unreachable. Check AI_GATEWAY_API_KEY environment variable."
      );
    }

    throw new Error(`Embedding generation failed: ${errorMessage}`);
  }
}

