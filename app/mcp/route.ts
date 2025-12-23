import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import { embedQuery } from "@/lib/ai/embeddings";
import { normalizeAuthor } from "@/lib/investors/normalizeAuthor";
import { queryInvestorVector, upsertInvestorVector } from "@/lib/upstash/vectorIndex";
import { getBlobJson } from "@/lib/blob/getBlobJson";
import { putBlobJson, deleteBlobJson } from "@/lib/blob/putBlobJson";

/**
 * Verify bearer token for write operations.
 * Returns AuthInfo with write:investors scope if token matches MCP_WRITE_TOKEN.
 */
async function verifyToken(
  req: Request,
  bearerToken?: string
): Promise<AuthInfo | undefined> {
  const authHeader = req.headers.get("authorization");
  console.log("[verifyToken] Raw Authorization header:", authHeader ? `${authHeader.slice(0, 20)}...` : "undefined");
  console.log("[verifyToken] bearerToken received:", bearerToken ? `${bearerToken.slice(0, 8)}...` : "undefined");
  console.log("[verifyToken] MCP_WRITE_TOKEN exists:", !!process.env.MCP_WRITE_TOKEN);
  
  if (!bearerToken) return undefined;

  const writeToken = process.env.MCP_WRITE_TOKEN;
  if (!writeToken) {
    console.log("[verifyToken] No MCP_WRITE_TOKEN env var set");
    return undefined;
  }

  const tokenBuffer = Buffer.from(bearerToken);
  const writeTokenBuffer = Buffer.from(writeToken);

  console.log("[verifyToken] Token lengths:", tokenBuffer.length, writeTokenBuffer.length);

  if (tokenBuffer.length !== writeTokenBuffer.length) {
    console.log("[verifyToken] Token length mismatch");
    return undefined;
  }

  const crypto = await import("crypto");
  const isValid = crypto.timingSafeEqual(tokenBuffer, writeTokenBuffer);

  console.log("[verifyToken] Token valid:", isValid);

  if (!isValid) return undefined;

  return {
    token: bearerToken,
    scopes: ["write:investors"],
    clientId: "write-client",
  };
}

// StreamableHttp server
const handler = createMcpHandler(
  (server) => {
    // Original echo tool
    server.registerTool(
      "echo",
      {
        description: "Echo a message back to the user",
        inputSchema: { message: z.string() },
      },
      async ({ message }) => {
        return {
          content: [{ type: "text", text: `Tool echo: ${message}` }],
        };
      }
    );

    // Investor content query tool
    server.registerTool(
      "queryInvestorContent",
      {
        description: "Query relevant investor content using semantic search. Returns matching documents from the knowledge base with their full content from blob storage.",
        inputSchema: {
          query: z.string().min(1).describe("The search query to find relevant investor content"),
          author: z.string().optional().describe("Optional author name to filter results (e.g., 'Paul Graham')"),
          topK: z.number().int().min(1).max(20).optional().describe("Number of results to return (1-20, default: 5)"),
        },
      },
      async ({ query, author, topK: topKInput }) => {
        const topK = topKInput ?? 5;

        try {
          // Normalize author if provided
          const authorNormalized = author ? normalizeAuthor(author) : undefined;

          // Generate embedding for the query
          const embedding = await embedQuery(query);

          // Query Upstash Vector
          const vectorResults = await queryInvestorVector({
            embedding,
            authorNormalized,
            topK,
          });

          // Fetch blob content for each result
          const matches = await Promise.all(
            vectorResults.map(async (result) => {
              const blobKey = result.metadata.blobKey;

              let blob: unknown = null;
              let blobError: string | undefined;

              try {
                blob = await getBlobJson(blobKey);
              } catch (error) {
                blobError =
                  error instanceof Error ? error.message : "Failed to fetch blob content";
              }

              const match: Record<string, unknown> = {
                id: result.id,
                score: result.score,
                key: blobKey,
                metadata: result.metadata,
                blob,
              };

              if (blobError) {
                match.blobError = blobError;
              }

              return match;
            })
          );

          // Build response
          const response: Record<string, unknown> = {
            query,
            topK,
            matchCount: matches.length,
            matches,
          };

          if (author) {
            response.author = author;
          }
          if (authorNormalized) {
            response.authorNormalized = authorNormalized;
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(response, null, 2),
              },
            ],
          };
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : "Unknown error occurred";

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    error: errorMessage,
                    query,
                    author,
                  },
                  null,
                  2
                ),
              },
            ],
            isError: true,
          };
        }
      }
    );

    // Add investor paragraph tool (requires write:investors scope)
    server.registerTool(
      "addInvestorParagraph",
      {
        description: "Add a new investor paragraph to the knowledge base. Requires authentication with write:investors scope. Stores the paragraph in Vercel Blob and indexes it in Upstash Vector for semantic search.",
        inputSchema: {
          content: z
            .string()
            .min(10)
            .max(10000)
            .describe("The paragraph text content (10-10000 characters)"),
          author: z
            .string()
            .min(1)
            .max(200)
            .describe("The primary author name (e.g., 'Paul Graham')"),
          title: z
            .string()
            .max(500)
            .optional()
            .describe("Optional title or context for the paragraph"),
          authors: z
            .array(z.string())
            .optional()
            .describe("Optional list of all authors if multiple"),
          sourceUri: z
            .string()
            .url()
            .optional()
            .describe("Optional source URL where the content was originally published"),
        },
      },
      async ({ content, author, title, authors, sourceUri }, extra) => {
        const authInfo = extra.authInfo as AuthInfo | undefined;
        if (!authInfo?.scopes?.includes("write:investors")) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    error: "Unauthorized",
                    message:
                      "This tool requires authentication with write:investors scope. Please provide a valid Authorization header with Bearer token.",
                  },
                  null,
                  2
                ),
              },
            ],
            isError: true,
          };
        }

        try {
          const authorNormalized = normalizeAuthor(author);

          const textToEmbed = title ? `${title}\n\n${content}` : content;
          const embedding = await embedQuery(textToEmbed);

          const blobContent = {
            content,
            author,
            title,
            authors,
            sourceUri,
            createdAt: new Date().toISOString(),
          };

          const blobPath = `investors/${authorNormalized}/paragraph`;
          const blobResult = await putBlobJson(blobPath, blobContent);

          try {
            await upsertInvestorVector({
              id: blobResult.pathname,
              embedding,
              metadata: {
                blobKey: blobResult.pathname,
                authorNormalized,
                title,
                sourceUri,
                createdAt: blobContent.createdAt,
                kind: "paragraph",
              },
            });
          } catch (vectorError) {
            try {
              await deleteBlobJson(blobResult.url);
            } catch {
              console.error("Failed to cleanup blob after vector upsert failure");
            }
            throw vectorError;
          }

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    success: true,
                    vectorId: blobResult.pathname,
                    blobKey: blobResult.pathname,
                    blobUrl: blobResult.url,
                    authorNormalized,
                    createdAt: blobContent.createdAt,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        } catch (error) {
          const errorMessage =
            error instanceof Error ? error.message : "Unknown error occurred";

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    error: errorMessage,
                    author,
                    title,
                  },
                  null,
                  2
                ),
              },
            ],
            isError: true,
          };
        }
      }
    );
  },
  {
    capabilities: {
      tools: {},
    },
  },
  {
    basePath: "",
    verboseLogs: true,
    maxDuration: 60,
  }
);

const authHandler = withMcpAuth(handler, verifyToken, {
  required: false,
});

export { authHandler as GET, authHandler as POST, authHandler as DELETE };
