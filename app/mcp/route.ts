import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { z } from "zod";
import { list } from "@vercel/blob";
import { embedQuery } from "@/lib/ai/embeddings";
import { normalizeAuthor } from "@/lib/investors/normalizeAuthor";
import { authorProfiles } from "@/lib/investors/authorProfiles";
import { queryInvestorVector, upsertInvestorVector } from "@/lib/upstash/vectorIndex";
import { getBlobJson } from "@/lib/blob/getBlobJson";
import { putBlobJson, deleteBlobJson } from "@/lib/blob/putBlobJson";

const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;

const contentTypeSchema = z
  .enum(["post", "article"])
  .describe("Content type filter ('post' or 'article')");

const segmentTypeSchema = z
  .enum(["post_full", "article_full", "article_paragraph"])
  .describe(
    "Segmentation type: post_full for posts, article_full for whole article embeddings, article_paragraph for paragraph-level article embeddings"
  );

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

function normalizeContentType(value: unknown): "post" | "article" | undefined {
  const normalized = String(value || "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (normalized === "post") return "post";
  if (normalized === "article") return "article";
  return undefined;
}

function normalizeSegmentType(
  value: unknown
): "post_full" | "article_full" | "article_paragraph" | undefined {
  const normalized = String(value || "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (normalized === "post_full") return "post_full";
  if (normalized === "article_full") return "article_full";
  if (normalized === "article_paragraph") return "article_paragraph";
  return undefined;
}

function parseValidIsoDate(value: unknown): string {
  const normalized = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return "";
  const ts = Date.parse(`${normalized}T00:00:00.000Z`);
  return Number.isFinite(ts) ? normalized : "";
}

function parseValidIsoDateTime(value: unknown): string {
  const normalized = String(value || "").trim();
  if (!normalized) return "";
  const ts = Date.parse(normalized);
  if (!Number.isFinite(ts)) return "";
  return new Date(ts).toISOString();
}

function inferContentTypeFromRecord(record: {
  contentType?: unknown;
  segmentType?: unknown;
  kind?: unknown;
  sourceUri?: unknown;
}): "post" | "article" | undefined {
  const segmentType = normalizeSegmentType(record.segmentType);
  if (segmentType === "post_full") return "post";
  if (segmentType === "article_full" || segmentType === "article_paragraph") return "article";

  const kind = String(record.kind || "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (kind === "post_full" || kind === "post") return "post";
  if (kind === "article_full" || kind === "article_paragraph") return "article";

  const explicit = normalizeContentType(record.contentType);
  if (explicit) return explicit;

  const sourceUri = String(record.sourceUri || "").toLowerCase();
  if (!sourceUri) return undefined;
  if (sourceUri.includes("/i/article/")) return "article";
  if (sourceUri.includes("/status/")) return "post";

  try {
    const host = new URL(sourceUri).hostname.replace(/^www\./, "");
    if (host === "x.com" || host === "twitter.com") return "post";
  } catch {
    // ignore URL parse issues
  }

  return "article";
}

function inferSegmentTypeFromRecord(record: {
  segmentType?: unknown;
  kind?: unknown;
  contentType?: unknown;
}): "post_full" | "article_full" | "article_paragraph" | undefined {
  const explicitSegmentType = normalizeSegmentType(record.segmentType);
  if (explicitSegmentType) return explicitSegmentType;

  const kind = String(record.kind || "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (kind === "post_full") return "post_full";
  if (kind === "article_full") return "article_full";
  if (kind === "article_paragraph" || kind === "paragraph") return "article_paragraph";
  if (kind === "post") return "post_full";

  const contentType = normalizeContentType(record.contentType);
  if (contentType === "post") return "post_full";
  if (contentType === "article") return "article_full";
  return undefined;
}

function stringWithin(value: string, from?: string, to?: string): boolean {
  if (from && value < from) return false;
  if (to && value > to) return false;
  return true;
}

function dateWithin(value: string, from?: string, to?: string): boolean {
  if (!value) return false;
  return stringWithin(value, from, to);
}

function dateTimeWithin(value: string, from?: string, to?: string): boolean {
  if (!value) return false;
  return stringWithin(value, from, to);
}

function toExcerpt(content: string, maxLength = 280): string {
  const normalized = content.replace(/\r/g, "").replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength)}...`;
}

async function listBlobPathnames(prefix: string): Promise<string[]> {
  const pathnames: string[] = [];
  let cursor: string | undefined;

  while (true) {
    let response: Awaited<ReturnType<typeof list>>;
    try {
      response = BLOB_TOKEN
        ? await list({ token: BLOB_TOKEN, prefix, limit: 1000, cursor })
        : await list({ prefix, limit: 1000, cursor });
    } catch {
      response = await list({ prefix, limit: 1000, cursor });
    }
    pathnames.push(...response.blobs.map((blob) => blob.pathname));
    if (!response.hasMore || !response.cursor) break;
    cursor = response.cursor;
  }

  return pathnames;
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  if (values.length === 0) return [];
  const results = new Array<R>(values.length);
  let current = 0;

  async function worker(): Promise<void> {
    while (true) {
      const index = current;
      current += 1;
      if (index >= values.length) break;
      results[index] = await mapper(values[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(values.length, concurrency) }, () => worker());
  await Promise.all(workers);
  return results;
}

type InvestorBlobRecord = {
  content?: unknown;
  author?: unknown;
  company?: unknown;
  date?: unknown;
  contentCreatedAt?: unknown;
  createdAt?: unknown;
  title?: unknown;
  sourceUri?: unknown;
  contentType?: unknown;
  kind?: unknown;
  segmentType?: unknown;
  segmentIndex?: unknown;
  segmentCount?: unknown;
  authors?: unknown;
};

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
          "Query relevant investor content using semantic search. Returns matching documents from the knowledge base with their full content from blob storage. Supports filtering by author, company, content type, segment type, publication date, and content/index creation datetime.",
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
          contentType: contentTypeSchema.optional(),
          segmentType: segmentTypeSchema.optional(),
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
          contentType,
          segmentType,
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
          const normalizedContentType = normalizeContentType(contentType);
          const normalizedSegmentType = normalizeSegmentType(segmentType);

          // Generate embedding for the query
          const embedding = await embedQuery(query);

          // Query Upstash Vector
          const vectorResults = await queryInvestorVector({
            embedding,
            authorNormalized,
            company,
            contentType: normalizedContentType,
            segmentType: normalizedSegmentType,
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
          if (normalizedContentType) {
            response.contentType = normalizedContentType;
          }
          if (normalizedSegmentType) {
            response.segmentType = normalizedSegmentType;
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
                    contentType,
                    segmentType,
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

    // Investor content listing tool (exact filtering, pagination, and segmentation)
    server.registerTool(
      "listInvestorContent",
      {
        description:
          "List investor records by exact filters (author/date/content type) with pagination. Use this when you need complete sets like 'all Soofi Safavi articles this year' instead of semantic top-K search.",
        inputSchema: {
          author: z
            .string()
            .min(1)
            .describe("Author name to scope records (e.g., 'Soofi Safavi')"),
          company: z
            .string()
            .optional()
            .describe("Optional company filter"),
          contentType: contentTypeSchema.optional(),
          segmentType: segmentTypeSchema.optional(),
          year: z
            .number()
            .int()
            .min(2006)
            .max(2100)
            .optional()
            .describe("Optional year shortcut; applied to date/contentCreatedAt if explicit ranges are omitted"),
          dateFrom: isoDateSchema
            .optional()
            .describe("Optional publication date lower bound (inclusive, YYYY-MM-DD)"),
          dateTo: isoDateSchema
            .optional()
            .describe("Optional publication date upper bound (inclusive, YYYY-MM-DD)"),
          contentCreatedAtFrom: isoDateTimeSchema
            .optional()
            .describe("Optional original content datetime lower bound (inclusive)"),
          contentCreatedAtTo: isoDateTimeSchema
            .optional()
            .describe("Optional original content datetime upper bound (inclusive)"),
          createdAtFrom: isoDateTimeSchema
            .optional()
            .describe("Optional index-time datetime lower bound (inclusive)"),
          createdAtTo: isoDateTimeSchema
            .optional()
            .describe("Optional index-time datetime upper bound (inclusive)"),
          limit: z
            .number()
            .int()
            .min(1)
            .max(500)
            .optional()
            .describe("Max rows to return (default: 100)"),
          offset: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe("Pagination offset (default: 0)"),
          includeContent: z
            .boolean()
            .optional()
            .describe("Include full content body in each returned row (default: false)"),
          sortBy: z
            .enum(["contentCreatedAt", "date", "createdAt", "title"])
            .optional()
            .describe("Sort field (default: contentCreatedAt)"),
          sortOrder: z
            .enum(["asc", "desc"])
            .optional()
            .describe("Sort order (default: desc)"),
        },
      },
      async ({
        author,
        company,
        contentType,
        segmentType,
        year,
        dateFrom,
        dateTo,
        contentCreatedAtFrom,
        contentCreatedAtTo,
        createdAtFrom,
        createdAtTo,
        limit,
        offset,
        includeContent,
        sortBy,
        sortOrder,
      }) => {
        try {
          const authorNormalized = normalizeAuthor(author);
          const normalizedCompany = String(company || "").trim().toLowerCase();
          const normalizedContentType = normalizeContentType(contentType);
          const normalizedSegmentType = normalizeSegmentType(segmentType);

          let effectiveDateFrom = dateFrom || "";
          let effectiveDateTo = dateTo || "";
          let effectiveContentCreatedAtFrom = contentCreatedAtFrom || "";
          let effectiveContentCreatedAtTo = contentCreatedAtTo || "";
          const normalizedCreatedAtFrom = createdAtFrom ? normalizeIsoDateTime(createdAtFrom) : "";
          const normalizedCreatedAtTo = createdAtTo ? normalizeIsoDateTime(createdAtTo) : "";

          if (year !== undefined) {
            if (!effectiveDateFrom) effectiveDateFrom = `${year}-01-01`;
            if (!effectiveDateTo) effectiveDateTo = `${year}-12-31`;
            if (!effectiveContentCreatedAtFrom) {
              effectiveContentCreatedAtFrom = normalizeIsoDateTime(`${year}-01-01T00:00:00.000Z`);
            }
            if (!effectiveContentCreatedAtTo) {
              effectiveContentCreatedAtTo = normalizeIsoDateTime(
                `${year}-12-31T23:59:59.999Z`
              );
            }
          }

          if (
            effectiveDateFrom &&
            effectiveDateTo &&
            toIsoDateEpochMs(effectiveDateFrom) > toIsoDateEpochMs(effectiveDateTo)
          ) {
            throw new Error("dateFrom must be less than or equal to dateTo");
          }

          if (
            effectiveContentCreatedAtFrom &&
            effectiveContentCreatedAtTo &&
            toIsoDateTimeEpochMs(normalizeIsoDateTime(effectiveContentCreatedAtFrom)) >
              toIsoDateTimeEpochMs(normalizeIsoDateTime(effectiveContentCreatedAtTo))
          ) {
            throw new Error(
              "contentCreatedAtFrom must be less than or equal to contentCreatedAtTo"
            );
          }

          if (
            normalizedCreatedAtFrom &&
            normalizedCreatedAtTo &&
            toIsoDateTimeEpochMs(normalizedCreatedAtFrom) >
              toIsoDateTimeEpochMs(normalizedCreatedAtTo)
          ) {
            throw new Error("createdAtFrom must be less than or equal to createdAtTo");
          }

          const prefix = `investors/${authorNormalized}/`;
          const blobPathnames = await listBlobPathnames(prefix);
          const rows = await mapWithConcurrency(
            blobPathnames,
            20,
            async (pathname): Promise<Record<string, unknown> | null> => {
              const blob = await getBlobJson<InvestorBlobRecord>(pathname).catch(() => null);
              if (!blob) return null;

              const rowAuthor = String(blob.author || author).trim();
              const rowCompany = String(blob.company || "").trim();
              const rowTitle = String(blob.title || "").trim();
              const rowSourceUri = String(blob.sourceUri || "").trim();
              const rowDateRaw = String(blob.date || "").trim();
              const rowDate =
                parseValidIsoDate(rowDateRaw) || parseValidIsoDate(rowDateRaw.slice(0, 10));
              const rowContentCreatedAt = parseValidIsoDateTime(blob.contentCreatedAt);
              const rowCreatedAt = parseValidIsoDateTime(blob.createdAt);
              const rowContent = String(blob.content || "").trim();
              const rowContentType = inferContentTypeFromRecord({
                contentType: blob.contentType,
                segmentType: blob.segmentType,
                kind: blob.kind,
                sourceUri: blob.sourceUri,
              });
              const rowSegmentType = inferSegmentTypeFromRecord({
                segmentType: blob.segmentType,
                kind: blob.kind,
                contentType: blob.contentType,
              });

              if (normalizedCompany && rowCompany.toLowerCase() !== normalizedCompany) return null;
              if (normalizedContentType && rowContentType !== normalizedContentType) return null;
              if (normalizedSegmentType && rowSegmentType !== normalizedSegmentType) return null;
              if (effectiveDateFrom || effectiveDateTo) {
                if (!dateWithin(rowDate, effectiveDateFrom || undefined, effectiveDateTo || undefined)) {
                  return null;
                }
              }
              if (effectiveContentCreatedAtFrom || effectiveContentCreatedAtTo) {
                if (
                  !dateTimeWithin(
                    rowContentCreatedAt,
                    effectiveContentCreatedAtFrom || undefined,
                    effectiveContentCreatedAtTo || undefined
                  )
                ) {
                  return null;
                }
              }
              if (normalizedCreatedAtFrom || normalizedCreatedAtTo) {
                if (
                  !dateTimeWithin(
                    rowCreatedAt,
                    normalizedCreatedAtFrom || undefined,
                    normalizedCreatedAtTo || undefined
                  )
                ) {
                  return null;
                }
              }

              const row: Record<string, unknown> = {
                key: pathname,
                author: rowAuthor,
                authorNormalized,
                company: rowCompany || undefined,
                title: rowTitle || undefined,
                sourceUri: rowSourceUri || undefined,
                date: rowDate || undefined,
                contentCreatedAt: rowContentCreatedAt || undefined,
                createdAt: rowCreatedAt || undefined,
                contentType: rowContentType || undefined,
                segmentType: rowSegmentType || undefined,
                kind: String(blob.kind || "").trim() || undefined,
                segmentIndex: Number.isFinite(Number(blob.segmentIndex))
                  ? Number(blob.segmentIndex)
                  : undefined,
                segmentCount: Number.isFinite(Number(blob.segmentCount))
                  ? Number(blob.segmentCount)
                  : undefined,
              };

              if (includeContent) {
                row.content = rowContent;
              } else {
                row.excerpt = toExcerpt(rowContent);
              }

              return row;
            }
          );

          const filteredRows = rows.filter((row): row is Record<string, unknown> => Boolean(row));
          const sortField = sortBy || "contentCreatedAt";
          const order = sortOrder || "desc";
          filteredRows.sort((left, right) => {
            const leftValue = String(left[sortField] || "");
            const rightValue = String(right[sortField] || "");
            if (leftValue === rightValue) return 0;
            if (!leftValue) return 1;
            if (!rightValue) return -1;
            if (order === "asc") return leftValue < rightValue ? -1 : 1;
            return leftValue > rightValue ? -1 : 1;
          });

          const pageLimit = limit ?? 100;
          const pageOffset = offset ?? 0;
          const pageRows = filteredRows.slice(pageOffset, pageOffset + pageLimit);

          const response = {
            author,
            authorNormalized,
            filters: {
              company: company || undefined,
              contentType: normalizedContentType,
              segmentType: normalizedSegmentType,
              year,
              dateFrom: effectiveDateFrom || undefined,
              dateTo: effectiveDateTo || undefined,
              contentCreatedAtFrom: effectiveContentCreatedAtFrom || undefined,
              contentCreatedAtTo: effectiveContentCreatedAtTo || undefined,
              createdAtFrom: createdAtFrom || undefined,
              createdAtTo: createdAtTo || undefined,
            },
            totalMatches: filteredRows.length,
            returnedCount: pageRows.length,
            offset: pageOffset,
            limit: pageLimit,
            sortBy: sortField,
            sortOrder: order,
            records: pageRows,
          };

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(response, null, 2),
              },
            ],
          };
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    error: errorMessage,
                    author,
                    company,
                    contentType,
                    segmentType,
                    year,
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
        description:
          "Add a new investor content segment to the knowledge base. Requires authentication with write:investors scope. Stores the segment in Vercel Blob and indexes it in Upstash Vector for semantic search.",
        inputSchema: {
          content: z
            .string()
            .min(10)
            .max(10000)
            .describe("The segment text content (10-10000 characters)"),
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
          contentType: contentTypeSchema
            .optional()
            .describe("Optional content type classification"),
          segmentType: segmentTypeSchema
            .optional()
            .describe(
              "Optional segmentation type. If omitted: article defaults to article_paragraph, post defaults to post_full."
            ),
          segmentIndex: z
            .number()
            .int()
            .min(1)
            .max(5000)
            .optional()
            .describe("Optional 1-based segment index for article_paragraph segments"),
          segmentCount: z
            .number()
            .int()
            .min(1)
            .max(5000)
            .optional()
            .describe("Optional total number of segments for article-paragraph segmentation"),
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
        {
          content,
          author,
          company,
          contentType,
          segmentType,
          segmentIndex,
          segmentCount,
          date,
          contentCreatedAt,
          title,
          authors,
          sourceUri,
        },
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
          const normalizedContentType = normalizeContentType(contentType);
          const normalizedSegmentType =
            normalizeSegmentType(segmentType) ||
            (normalizedContentType === "article" ? "article_paragraph" : "post_full");
          const segmentKind = normalizedSegmentType;
          const normalizedSegmentIndex =
            typeof segmentIndex === "number" && Number.isFinite(segmentIndex)
              ? Math.max(1, Math.trunc(segmentIndex))
              : undefined;
          const normalizedSegmentCount =
            typeof segmentCount === "number" && Number.isFinite(segmentCount)
              ? Math.max(1, Math.trunc(segmentCount))
              : undefined;
          const blobBasePath =
            normalizedSegmentType === "article_full"
              ? `investors/${authorNormalized}/article-full`
              : normalizedSegmentType === "article_paragraph"
                ? `investors/${authorNormalized}/article-paragraph`
                : `investors/${authorNormalized}/post`;

          const textToEmbed = title ? `${title}\n\n${content}` : content;
          const embedding = await embedQuery(textToEmbed);

          const blobContent = {
            content,
            author,
            company,
            contentType: normalizedContentType,
            segmentType: normalizedSegmentType,
            segmentIndex: normalizedSegmentIndex,
            segmentCount: normalizedSegmentCount,
            kind: segmentKind,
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

          const blobPath = blobBasePath;
          const blobResult = await putBlobJson(blobPath, blobContent);

          try {
            await upsertInvestorVector({
              id: blobResult.pathname,
              embedding,
              metadata: {
                blobKey: blobResult.pathname,
                authorNormalized,
                company,
                contentType: normalizedContentType,
                segmentType: normalizedSegmentType,
                segmentIndex: normalizedSegmentIndex,
                segmentCount: normalizedSegmentCount,
                date,
                dateTs,
                contentCreatedAt: normalizedContentCreatedAt,
                contentCreatedAtTs,
                title,
                sourceUri,
                createdAt: blobContent.createdAt,
                createdAtTs: indexedAtTs,
                kind: segmentKind,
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
                    contentType: normalizedContentType,
                    segmentType: normalizedSegmentType,
                    segmentIndex: normalizedSegmentIndex,
                    segmentCount: normalizedSegmentCount,
                    kind: segmentKind,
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
