import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import { embedQuery } from "@/lib/ai/embeddings";
import { normalizeAuthor } from "@/lib/investors/normalizeAuthor";
import { authorProfiles } from "@/lib/investors/authorProfiles";
import { queryInvestorVector, upsertInvestorVector } from "@/lib/upstash/vectorIndex";
import { getBlobJson } from "@/lib/blob/getBlobJson";
import { putBlobJson, deleteBlobJson } from "@/lib/blob/putBlobJson";

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("ISO date in YYYY-MM-DD format");

const isoDateTimeSchema = z
  .string()
  .datetime({ offset: true })
  .describe("ISO 8601 datetime with timezone (e.g., 2025-01-15T10:30:00.000Z)");

function normalizeIsoDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ISO datetime: ${value}`);
  }
  return date.toISOString();
}

function toIsoDateEpochMs(isoDate: string): number {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  const timestamp = date.getTime();
  if (Number.isNaN(timestamp)) {
    throw new Error(`Invalid ISO date: ${isoDate}`);
  }
  return timestamp;
}

function toIsoDateTimeEpochMs(isoDateTime: string): number {
  const timestamp = new Date(isoDateTime).getTime();
  if (Number.isNaN(timestamp)) {
    throw new Error(`Invalid ISO datetime: ${isoDateTime}`);
  }
  return timestamp;
}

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
        description:
          "Query relevant investor content using semantic search. Returns matching documents from the knowledge base with their full content from blob storage. Supports filtering by author, company, publication date, and content/index creation datetime.",
        inputSchema: {
          query: z
            .string()
            .min(1)
            .describe("The search query to find relevant investor content"),
          author: z
            .string()
            .optional()
            .describe("Optional author name to filter results (e.g., 'Paul Graham')"),
          company: z
            .string()
            .optional()
            .describe("Optional company name to filter results (e.g., '16z', 'Y Combinator')"),
          dateFrom: isoDateSchema
            .optional()
            .describe("Optional publication date lower bound (inclusive, YYYY-MM-DD)"),
          dateTo: isoDateSchema
            .optional()
            .describe("Optional publication date upper bound (inclusive, YYYY-MM-DD)"),
          contentCreatedAtFrom: isoDateTimeSchema
            .optional()
            .describe(
              "Optional original content creation datetime lower bound (inclusive, ISO 8601 datetime with timezone)"
            ),
          contentCreatedAtTo: isoDateTimeSchema
            .optional()
            .describe(
              "Optional original content creation datetime upper bound (inclusive, ISO 8601 datetime with timezone)"
            ),
          createdAtFrom: isoDateTimeSchema
            .optional()
            .describe(
              "Optional indexed record creation datetime lower bound (inclusive, ISO 8601 datetime with timezone)"
            ),
          createdAtTo: isoDateTimeSchema
            .optional()
            .describe(
              "Optional indexed record creation datetime upper bound (inclusive, ISO 8601 datetime with timezone)"
            ),
          topK: z
            .number()
            .int()
            .min(1)
            .max(20)
            .optional()
            .describe("Number of results to return (1-20, default: 5)"),
        },
      },
      async (
        {
          query,
          author,
          company,
          dateFrom,
          dateTo,
          contentCreatedAtFrom,
          contentCreatedAtTo,
          createdAtFrom,
          createdAtTo,
          topK: topKInput,
        }
      ) => {
        const topK = topKInput ?? 5;

        try {
          const dateFromTs = dateFrom ? toIsoDateEpochMs(dateFrom) : undefined;
          const dateToTs = dateTo ? toIsoDateEpochMs(dateTo) : undefined;
          const normalizedContentCreatedAtFrom = contentCreatedAtFrom
            ? normalizeIsoDateTime(contentCreatedAtFrom)
            : undefined;
          const normalizedContentCreatedAtTo = contentCreatedAtTo
            ? normalizeIsoDateTime(contentCreatedAtTo)
            : undefined;
          const contentCreatedAtFromTs = normalizedContentCreatedAtFrom
            ? toIsoDateTimeEpochMs(normalizedContentCreatedAtFrom)
            : undefined;
          const contentCreatedAtToTs = normalizedContentCreatedAtTo
            ? toIsoDateTimeEpochMs(normalizedContentCreatedAtTo)
            : undefined;
          const normalizedCreatedAtFrom = createdAtFrom
            ? normalizeIsoDateTime(createdAtFrom)
            : undefined;
          const normalizedCreatedAtTo = createdAtTo
            ? normalizeIsoDateTime(createdAtTo)
            : undefined;
          const createdAtFromTs = normalizedCreatedAtFrom
            ? toIsoDateTimeEpochMs(normalizedCreatedAtFrom)
            : undefined;
          const createdAtToTs = normalizedCreatedAtTo
            ? toIsoDateTimeEpochMs(normalizedCreatedAtTo)
            : undefined;

          if (
            dateFromTs !== undefined &&
            dateToTs !== undefined &&
            dateFromTs > dateToTs
          ) {
            throw new Error("dateFrom must be less than or equal to dateTo");
          }
          if (
            contentCreatedAtFromTs !== undefined &&
            contentCreatedAtToTs !== undefined &&
            contentCreatedAtFromTs > contentCreatedAtToTs
          ) {
            throw new Error(
              "contentCreatedAtFrom must be less than or equal to contentCreatedAtTo"
            );
          }
          if (
            createdAtFromTs !== undefined &&
            createdAtToTs !== undefined &&
            createdAtFromTs > createdAtToTs
          ) {
            throw new Error("createdAtFrom must be less than or equal to createdAtTo");
          }

          // Normalize author if provided
          const authorNormalized = author ? normalizeAuthor(author) : undefined;

          // Generate embedding for the query
          const embedding = await embedQuery(query);

          // Query Upstash Vector
          const vectorResults = await queryInvestorVector({
            embedding,
            authorNormalized,
            company,
            dateFromTs,
            dateToTs,
            contentCreatedAtFromTs,
            contentCreatedAtToTs,
            createdAtFromTs,
            createdAtToTs,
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
          if (dateFrom) {
            response.dateFrom = dateFrom;
          }
          if (dateTo) {
            response.dateTo = dateTo;
          }
          if (normalizedContentCreatedAtFrom) {
            response.contentCreatedAtFrom = normalizedContentCreatedAtFrom;
          }
          if (normalizedContentCreatedAtTo) {
            response.contentCreatedAtTo = normalizedContentCreatedAtTo;
          }
          if (normalizedCreatedAtFrom) {
            response.createdAtFrom = normalizedCreatedAtFrom;
          }
          if (normalizedCreatedAtTo) {
            response.createdAtTo = normalizedCreatedAtTo;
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
                    dateFrom,
                    dateTo,
                    contentCreatedAtFrom,
                    contentCreatedAtTo,
                    createdAtFrom,
                    createdAtTo,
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
          contentCreatedAt: isoDateTimeSchema
            .optional()
            .describe(
              "Optional original content creation datetime in ISO 8601 format with timezone"
            ),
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
      async (
        { content, author, company, date, contentCreatedAt, title, authors, sourceUri },
        extra
      ) => {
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
          const indexedAt = new Date().toISOString();
          const indexedAtTs = toIsoDateTimeEpochMs(indexedAt);
          const dateTs = date ? toIsoDateEpochMs(date) : undefined;
          const normalizedContentCreatedAt = contentCreatedAt
            ? normalizeIsoDateTime(contentCreatedAt)
            : date
              ? normalizeIsoDateTime(`${date}T00:00:00.000Z`)
              : undefined;
          const contentCreatedAtTs = normalizedContentCreatedAt
            ? toIsoDateTimeEpochMs(normalizedContentCreatedAt)
            : undefined;

          const textToEmbed = title ? `${title}\n\n${content}` : content;
          const embedding = await embedQuery(textToEmbed);

          const blobContent = {
            content,
            author,
            company,
            date,
            dateTs,
            contentCreatedAt: normalizedContentCreatedAt,
            contentCreatedAtTs,
            title,
            authors,
            sourceUri,
            createdAt: indexedAt,
            createdAtTs: indexedAtTs,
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
                dateTs,
                contentCreatedAt: normalizedContentCreatedAt,
                contentCreatedAtTs,
                title,
                sourceUri,
                createdAt: blobContent.createdAt,
                createdAtTs: indexedAtTs,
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
                    dateTs,
                    contentCreatedAt: normalizedContentCreatedAt,
                    contentCreatedAtTs,
                    createdAt: blobContent.createdAt,
                    createdAtTs: indexedAtTs,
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
