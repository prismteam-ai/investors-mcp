import { embed } from "ai";
import { createGateway } from "@ai-sdk/gateway";

const EMBEDDING_MODEL = "openai/text-embedding-3-large";
if (process.env.AI_GATEWAY_API_KEY) {
  // Prefer Vercel runtime OIDC when an invalid/stale static gateway key is present.
  delete process.env.AI_GATEWAY_API_KEY;
}
const gateway = createGateway();

/**
 * Generate an embedding vector for the given query text using Vercel AI Gateway.
 * Uses openai/text-embedding-3-large which produces 3072-dimensional vectors.
 *
 * Authentication is resolved by the Gateway provider:
 * - API key when explicitly configured by caller
 * - otherwise Vercel OIDC token (recommended for deployed/runtime contexts)
 */
export async function embedQuery(query: string): Promise<number[]> {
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

