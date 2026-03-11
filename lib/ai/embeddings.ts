import { embed } from "ai";
import { createGateway } from "@ai-sdk/gateway";

const EMBEDDING_MODEL = "openai/text-embedding-3-large";
if (process.env.AI_GATEWAY_API_KEY) {
  // Prefer Vercel runtime OIDC when an invalid/stale static gateway key is present.
  delete process.env.AI_GATEWAY_API_KEY;
}
const gateway = createGateway();

const MAX_EMBED_RETRIES = 5;
const MIN_EMBED_CHARS = 500;
const EMBED_TRUNCATION_RATIO = 0.75;

function isMaxContextError(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("maximum context length") ||
    normalized.includes("please reduce your prompt") ||
    normalized.includes("too many tokens")
  );
}

/**
 * Generate an embedding vector for the given query text using Vercel AI Gateway.
 * Uses openai/text-embedding-3-large which produces 3072-dimensional vectors.
 *
 * Authentication is resolved by the Gateway provider:
 * - API key when explicitly configured by caller
 * - otherwise Vercel OIDC token (recommended for deployed/runtime contexts)
 */
export async function embedQuery(query: string): Promise<number[]> {
  let value = query;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= MAX_EMBED_RETRIES; attempt += 1) {
    try {
      const { embedding } = await embed({
        model: gateway.embeddingModel(EMBEDDING_MODEL),
        value,
      });

      return embedding;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      lastError = error instanceof Error ? error : new Error(errorMessage);
      if (!isMaxContextError(errorMessage) || value.length <= MIN_EMBED_CHARS) {
        break;
      }

      const nextLength = Math.max(
        MIN_EMBED_CHARS,
        Math.floor(value.length * EMBED_TRUNCATION_RATIO)
      );
      if (nextLength >= value.length) {
        break;
      }
      value = value.slice(0, nextLength);
    }
  }

  try {
    throw lastError || new Error("Embedding generation failed.");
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

