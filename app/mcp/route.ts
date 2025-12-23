import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { embedQuery } from "@/lib/ai/embeddings";
import { normalizeAuthor } from "@/lib/investors/normalizeAuthor";
import { queryInvestorVector } from "@/lib/upstash/vectorIndex";
import { getBlobJson } from "@/lib/blob/getBlobJson";

// StreamableHttp server
const handler = createMcpHandler(
  (server) => {
    // Original echo tool
    // @ts-expect-error - mcp-handler types cause deep instantiation issues with TypeScript
    server.tool("echo", "Echo a message back to the user", { message: z.string() }, async (args) => {
      const { message } = args as { message: string };
      return {
        content: [{ type: "text", text: `Tool echo: ${message}` }],
      };
    });

    // Investor content query tool
    // @ts-expect-error - mcp-handler types cause deep instantiation issues with TypeScript
    server.tool(
      "queryInvestorContent",
      "Query relevant investor content using semantic search. Returns matching documents from the knowledge base with their full content from blob storage.",
      {
        query: z.string().min(1).describe("The search query to find relevant investor content"),
        author: z.string().optional().describe("Optional author name to filter results (e.g., 'Paul Graham')"),
        topK: z.number().int().min(1).max(20).optional().describe("Number of results to return (1-20, default: 5)"),
      },
      async (args) => {
        const { query, author, topK: topKInput } = args as {
          query: string;
          author?: string;
          topK?: number;
        };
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
  },
  {
    capabilities: {
      tools: {
        echo: {
          description: "Echo a message",
        },
        queryInvestorContent: {
          description:
            "Query relevant investor content using semantic search with optional author filtering. Returns matching documents with full blob content.",
        },
      },
    },
  },
  {
    basePath: "",
    verboseLogs: true,
    maxDuration: 60,
    disableSse: true,
  }
);

export { handler as GET, handler as POST, handler as DELETE };
