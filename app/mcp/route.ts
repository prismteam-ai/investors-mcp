import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import { embedQuery } from "@/lib/ai/embeddings";
import { normalizeAuthor } from "@/lib/investors/normalizeAuthor";
import { authorProfiles } from "@/lib/investors/authorProfiles";
import { queryInvestorVector, upsertInvestorVector } from "@/lib/upstash/vectorIndex";
import { getBlobJson } from "@/lib/blob/getBlobJson";
import { putBlobJson, deleteBlobJson } from "@/lib/blob/putBlobJson";

/**
 * Verify bearer token for write operations.
 * Returns AuthInfo with write:investors scope if token matches MCP_WRITE_TOKEN.
 */
async function verifyToken(
  _req: Request,
  bearerToken?: string
): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined;

  const writeToken = process.env.MCP_WRITE_TOKEN;
  if (!writeToken) {
    return undefined;
  }

  const tokenBuffer = Buffer.from(bearerToken);
  const writeTokenBuffer = Buffer.from(writeToken);

  if (tokenBuffer.length !== writeTokenBuffer.length) {
    return undefined;
  }

  const crypto = await import("crypto");
  const isValid = crypto.timingSafeEqual(tokenBuffer, writeTokenBuffer);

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
        description: "Query relevant investor content using semantic search. Returns matching documents from the knowledge base with their full content from blob storage. Supports filtering by author and company.",
        inputSchema: {
          query: z.string().min(1).describe("The search query to find relevant investor content"),
          author: z.string().optional().describe("Optional author name to filter results (e.g., 'Paul Graham')"),
          company: z.string().optional().describe("Optional company name to filter results (e.g., '16z', 'Y Combinator')"),
          topK: z.number().int().min(1).max(20).optional().describe("Number of results to return (1-20, default: 5)"),
        },
      },
      async ({ query, author, company, topK: topKInput }) => {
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
            company,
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

          // Collect relevant author keys for profile lookup
          const relevantAuthors = new Set<string>();
          if (authorNormalized) {
            relevantAuthors.add(authorNormalized);
          }
          for (const result of vectorResults) {
            const matchAuthor = result.metadata?.authorNormalized;
            if (matchAuthor) {
              relevantAuthors.add(matchAuthor);
            }
          }

          // Build authorProfiles map for relevant authors
          const matchedProfiles: Record<string, string> = {};
          for (const key of relevantAuthors) {
            if (authorProfiles[key]) {
              matchedProfiles[key] = authorProfiles[key];
            }
          }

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
          if (company) {
            response.company = company;
          }
          if (Object.keys(matchedProfiles).length > 0) {
            response.authorProfiles = matchedProfiles;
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
                    company,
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
          company: z
            .string()
            .max(200)
            .optional()
            .describe("Optional company/organization name (e.g., '16z', 'Y Combinator')"),
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional()
            .describe("Optional publication date in ISO format (YYYY-MM-DD)"),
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
      async ({ content, author, company, date, title, authors, sourceUri }, extra) => {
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
            company,
            date,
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
                company,
                date,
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
                    company,
                    date,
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
