import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { list } from "@vercel/blob";
import { embedQuery } from "@/lib/ai/embeddings";
import {
  canonicalizeAuthor,
  normalizeAuthor,
  resolveAuthorAliases,
} from "@/lib/investors/normalizeAuthor";
import { authorProfiles } from "@/lib/investors/authorProfiles";
import {
  fetchInvestorVectorsByIds,
  queryInvestorVector,
  upsertInvestorVector,
} from "@/lib/upstash/vectorIndex";
import { getBlobJson } from "@/lib/blob/getBlobJson";
import { putBlobJson, deleteBlobJson } from "@/lib/blob/putBlobJson";
import { registerAgentCapabilityPitchBuilderTool } from "@/lib/mcp/agentCapabilityPitchBuilder";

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

function centroidVectorId(authorNormalized: string): string {
  return `investors/${authorNormalized}/_centroid.json`;
}

function parseAuthorNormalizedFromBlobPath(pathname: string): string {
  const match = String(pathname || "").match(/^investors\/([^/]+)\//i);
  return String(match?.[1] || "").trim().toLowerCase();
}

async function listBlobPathnamesForAuthor(author: string): Promise<string[]> {
  const authorKeys = resolveAuthorAliases(author);
  const groups = await Promise.all(
    authorKeys.map((authorKey) => listBlobPathnames(`investors/${authorKey}/`))
  );
  return Array.from(new Set(groups.flat()));
}

function pickFirstMatchingValue<T>(
  values: Map<string, T>,
  author: string
): { key: string; value: T } | null {
  for (const alias of resolveAuthorAliases(author)) {
    const value = values.get(alias);
    if (value) return { key: alias, value };
  }
  return null;
}

function cosineSimilarity(left: number[], right: number[]): number | null {
  if (!left.length || !right.length) return null;
  if (left.length !== right.length) return null;

  let dot = 0;
  let leftNormSq = 0;
  let rightNormSq = 0;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    dot += a * b;
    leftNormSq += a * a;
    rightNormSq += b * b;
  }

  if (leftNormSq <= 0 || rightNormSq <= 0) return null;
  return dot / (Math.sqrt(leftNormSq) * Math.sqrt(rightNormSq));
}

function scoreFromCosine(rawCosine: number): number {
  const scaled = ((rawCosine + 1) / 2) * 100;
  const bounded = Math.max(0, Math.min(100, scaled));
  return Math.round(bounded * 100) / 100;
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

function extractLeadingMentionHandles(content: unknown): string[] {
  let text = String(content || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return [];

  text = text.replace(/^[\s"'([{<]+/, "");
  text = text.replace(/^([.]+)\s*/, "");

  const handles: string[] = [];
  while (true) {
    const match = text.match(/^@([A-Za-z0-9_]{1,15})\b/);
    if (!match) break;
    handles.push(match[1].toLowerCase());
    text = text.slice(match[0].length).replace(/^[\s,.:;!?/\\\-)\]]+/, "");
  }

  return Array.from(new Set(handles));
}

function extractStatusIdFromSourceUri(sourceUri: string): string {
  const normalized = String(sourceUri || "").trim();
  const match = normalized.match(/\/status\/(\d{8,25})/i);
  return match?.[1] || "";
}

function extractStatusTargetsFromRequest(request: string): {
  targetUrls: string[];
  targetStatusIds: string[];
  targetHandles: string[];
  quotedSnippet: string;
} {
  const normalized = String(request || "");
  const urls = Array.from(
    normalized.matchAll(
      /https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{8,25})/gi
    )
  );
  const targetUrls = urls.map((row) => row[0]);
  const targetStatusIds = Array.from(
    new Set(
      urls
        .map((row) => String(row[2] || "").trim())
        .concat(
          Array.from(normalized.matchAll(/\b(\d{15,25})\b/g)).map((row) =>
            String(row[1] || "").trim()
          )
        )
        .filter(Boolean)
    )
  );
  const targetHandles = Array.from(
    new Set(
      urls
        .map((row) => String(row[1] || "").toLowerCase())
        .concat(
          Array.from(normalized.matchAll(/@([A-Za-z0-9_]{1,15})\b/g)).map((row) =>
            String(row[1] || "").toLowerCase()
          )
        )
        .filter((handle) => Boolean(handle) && !["soofi", "ssafavi", "soofisafavi"].includes(handle))
    )
  );

  const quotedSnippet =
    normalized.match(/"([^"]{6,300})"/)?.[1]?.trim() ||
    normalized.match(/'([^']{6,300})'/)?.[1]?.trim() ||
    "";

  return { targetUrls, targetStatusIds, targetHandles, quotedSnippet };
}

function normalizeUtcDateStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function parseTimeframeFromRequest(request: string): {
  fromIso?: string;
  toIso?: string;
  label: string;
} | null {
  const raw = String(request || "").trim();
  const text = raw.toLowerCase();
  const now = new Date();

  const betweenMatch = text.match(/\bbetween\s+(\d{4}-\d{2}-\d{2})\s+(?:and|to)\s+(\d{4}-\d{2}-\d{2})\b/);
  if (betweenMatch) {
    const from = `${betweenMatch[1]}T00:00:00.000Z`;
    const to = `${betweenMatch[2]}T23:59:59.999Z`;
    if (Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to))) {
      return { fromIso: from, toIso: to, label: `between ${betweenMatch[1]} and ${betweenMatch[2]}` };
    }
  }

  const sinceMatch = text.match(/\bsince\s+(\d{4}-\d{2}-\d{2})\b/);
  if (sinceMatch) {
    const from = `${sinceMatch[1]}T00:00:00.000Z`;
    if (Number.isFinite(Date.parse(from))) {
      return { fromIso: from, toIso: now.toISOString(), label: `since ${sinceMatch[1]}` };
    }
  }

  const relativeMatch = text.match(
    /\b(?:within|last|past)\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|m|h|d|w|y)\b/
  );
  if (relativeMatch) {
    const amount = Math.max(1, Number.parseInt(relativeMatch[1], 10));
    const unit = relativeMatch[2];
    const from = new Date(now.getTime());
    if (/^(minutes?|mins?|m)$/i.test(unit)) {
      from.setUTCMinutes(from.getUTCMinutes() - amount);
    } else if (/^(hours?|hrs?|h)$/i.test(unit)) {
      from.setUTCHours(from.getUTCHours() - amount);
    } else if (/^(days?|d)$/i.test(unit)) {
      from.setUTCDate(from.getUTCDate() - amount);
    } else if (/^(weeks?|w)$/i.test(unit)) {
      from.setUTCDate(from.getUTCDate() - amount * 7);
    } else if (/^(months?)$/i.test(unit)) {
      from.setUTCMonth(from.getUTCMonth() - amount);
    } else if (/^(years?|y)$/i.test(unit)) {
      from.setUTCFullYear(from.getUTCFullYear() - amount);
    }
    return {
      fromIso: from.toISOString(),
      toIso: now.toISOString(),
      label: `last ${amount} ${unit}`,
    };
  }

  if (/\btoday\b/.test(text)) {
    return {
      fromIso: normalizeUtcDateStart(now).toISOString(),
      toIso: now.toISOString(),
      label: "today",
    };
  }

  if (/\byesterday\b/.test(text)) {
    const startToday = normalizeUtcDateStart(now);
    const startYesterday = new Date(startToday.getTime() - 24 * 60 * 60 * 1000);
    return {
      fromIso: startYesterday.toISOString(),
      toIso: new Date(startToday.getTime() - 1).toISOString(),
      label: "yesterday",
    };
  }

  if (/\bthis week\b/.test(text)) {
    const startToday = normalizeUtcDateStart(now);
    const dayOfWeek = (startToday.getUTCDay() + 6) % 7; // Monday = 0
    const weekStart = new Date(startToday.getTime() - dayOfWeek * 24 * 60 * 60 * 1000);
    return { fromIso: weekStart.toISOString(), toIso: now.toISOString(), label: "this week" };
  }

  if (/\bthis month\b/.test(text)) {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return { fromIso: monthStart.toISOString(), toIso: now.toISOString(), label: "this month" };
  }

  if (/\bthis year\b/.test(text)) {
    const yearStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
    return { fromIso: yearStart.toISOString(), toIso: now.toISOString(), label: "this year" };
  }

  return null;
}

function detectDidRespondIntent(request: string): boolean {
  const text = String(request || "").toLowerCase();
  if (/\b(did|has)\s+soofi\b.*\b(respond|reply|replied)\b/.test(text)) return true;
  if (/\bsoofi\b.*\brespond(ed|s)?\s+to\b/.test(text)) return true;
  return false;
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
  interactionType?: unknown;
  interactionParentStatusId?: unknown;
  interactionParentAuthorHandle?: unknown;
  interactionConversationId?: unknown;
  interactionInReplyToUserId?: unknown;
  interactionReferencedStatusIds?: unknown;
  interactionDetectionMethod?: unknown;
};

type AuthorCentroidBlobRecord = {
  authorNormalized?: unknown;
  author?: unknown;
  company?: unknown;
  count?: unknown;
  centroid?: unknown;
  updatedAt?: unknown;
  lastSourceUri?: unknown;
};

type ParsedAuthorCentroid = {
  authorNormalized: string;
  author: string;
  company: string;
  count: number;
  centroid: number[];
  updatedAt: string;
  lastSourceUri: string;
  blobPath: string;
};

function parseAuthorNormalizedFromCentroidPath(pathname: string): string {
  const match = pathname.match(/^investors\/([^/]+)\/_centroid\.json$/i);
  return String(match?.[1] || "").trim().toLowerCase();
}

function parseAuthorCentroidBlobRecord(
  pathname: string,
  record: AuthorCentroidBlobRecord | null
): ParsedAuthorCentroid | null {
  if (!record || !Array.isArray(record.centroid)) return null;
  const centroid = record.centroid.map((value) => Number(value));
  if (!centroid.length || centroid.some((value) => !Number.isFinite(value))) return null;

  const pathAuthorNormalized = parseAuthorNormalizedFromCentroidPath(pathname);
  const authorNormalized = normalizeAuthor(String(record.authorNormalized || "")) || pathAuthorNormalized;
  if (!authorNormalized) return null;

  const count = Number.parseInt(String(record.count || ""), 10);
  const parsedCount = Number.isFinite(count) && count > 0 ? count : 0;
  const author = String(record.author || "").trim() || authorNormalized;
  const company = String(record.company || "").trim();
  const updatedAt = String(record.updatedAt || "").trim();
  const lastSourceUri = String(record.lastSourceUri || "").trim();

  return {
    authorNormalized,
    author,
    company,
    count: parsedCount,
    centroid,
    updatedAt,
    lastSourceUri,
    blobPath: pathname,
  };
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

function registerTools(server: McpServer) {
    registerAgentCapabilityPitchBuilderTool(server);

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
          const authorNormalized = author ? canonicalizeAuthor(author) : undefined;
          const authorNormalizeds = author ? resolveAuthorAliases(author) : undefined;
          const normalizedContentType = normalizeContentType(contentType);
          const normalizedSegmentType = normalizeSegmentType(segmentType);

          // Generate embedding for the query
          const embedding = await embedQuery(query);

          // Query Upstash Vector
          const vectorResults = await queryInvestorVector({
            embedding,
            authorNormalized,
            authorNormalizeds,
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
          if (authorNormalizeds?.length) {
            for (const key of authorNormalizeds) {
              relevantAuthors.add(key);
            }
          } else if (authorNormalized) {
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
          if ((authorNormalizeds?.length || 0) > 1) {
            response.authorResolvedKeys = authorNormalizeds;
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
          const authorNormalized = canonicalizeAuthor(author);
          const authorResolvedKeys = resolveAuthorAliases(author);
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

          const blobPathnames = await listBlobPathnamesForAuthor(author);
          const rows = await mapWithConcurrency(
            blobPathnames,
            20,
            async (pathname): Promise<Record<string, unknown> | null> => {
              const storedAuthorNormalized = parseAuthorNormalizedFromBlobPath(pathname);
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
                authorNormalized: storedAuthorNormalized || authorNormalized,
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
            ...(authorResolvedKeys.length > 1 ? { authorResolvedKeys } : {}),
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

    server.registerTool(
      "querySoofiResponses",
      {
        description:
          "Natural-language query tool for Soofi responses. Examples: 'did soofi respond to this post https://x.com/.../status/...', 'query all of soofi's responses within last 7 days'.",
        inputSchema: {
          request: z
            .string()
            .min(1)
            .describe("Natural-language request about Soofi responses"),
          author: z
            .string()
            .optional()
            .describe("Optional author override (default: Soofi Safavi)"),
          limit: z
            .number()
            .int()
            .min(1)
            .max(200)
            .optional()
            .describe("Max responses to return (default: 50)"),
          includeContent: z
            .boolean()
            .optional()
            .describe("Include full response content instead of excerpt"),
        },
      },
      async ({ request, author, limit, includeContent }) => {
        try {
          const responseAuthor = String(author || "Soofi Safavi").trim() || "Soofi Safavi";
          const authorNormalized = canonicalizeAuthor(responseAuthor);
          const authorResolvedKeys = resolveAuthorAliases(responseAuthor);
          const blobPathnames = await listBlobPathnamesForAuthor(responseAuthor);

          type SoofiResponseRow = {
            key: string;
            sourceUri: string;
            statusId: string;
            title: string;
            content: string;
            excerpt: string;
            replyHandles: string[];
            interactionType: "original" | "reply" | "quote" | "repost" | "unknown" | "";
            parentStatusId: string;
            parentAuthorHandle: string;
            interactionConversationId: string;
            interactionDetectionMethod: "x_api_metadata" | "heuristic" | "";
            responseDetection: "metadata" | "heuristic";
            date: string;
            contentCreatedAt: string;
            createdAt: string;
            sortTs: number;
          };

          const rows = await mapWithConcurrency(
            blobPathnames,
            20,
            async (pathname): Promise<SoofiResponseRow | null> => {
              const blob = await getBlobJson<InvestorBlobRecord>(pathname).catch(() => null);
              if (!blob) return null;

              const rowContent = String(blob.content || "").trim();
              if (!rowContent) return null;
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
              if (rowContentType !== "post") return null;
              if (rowSegmentType && rowSegmentType !== "post_full") return null;

              const interactionTypeRaw = String(blob.interactionType || "").trim().toLowerCase();
              const interactionType: SoofiResponseRow["interactionType"] =
                interactionTypeRaw === "reply" ||
                interactionTypeRaw === "quote" ||
                interactionTypeRaw === "repost" ||
                interactionTypeRaw === "original" ||
                interactionTypeRaw === "unknown"
                  ? interactionTypeRaw
                  : "";
              const parentStatusId = String(blob.interactionParentStatusId || "").trim();
              const parentAuthorHandle = String(blob.interactionParentAuthorHandle || "")
                .trim()
                .toLowerCase();
              const interactionConversationId = String(blob.interactionConversationId || "").trim();
              const interactionDetectionMethodRaw = String(blob.interactionDetectionMethod || "")
                .trim()
                .toLowerCase();
              const interactionDetectionMethod: SoofiResponseRow["interactionDetectionMethod"] =
                interactionDetectionMethodRaw === "x_api_metadata" ||
                interactionDetectionMethodRaw === "heuristic"
                  ? interactionDetectionMethodRaw
                  : "";

              const heuristicReplyHandles = extractLeadingMentionHandles(rowContent);
              const isMetadataResponse = interactionType === "reply" || interactionType === "quote";
              const isHeuristicResponse = !isMetadataResponse && heuristicReplyHandles.length > 0;
              if (!isMetadataResponse && !isHeuristicResponse) return null;

              const replyHandles = Array.from(
                new Set(
                  [parentAuthorHandle, ...heuristicReplyHandles]
                    .map((value) => value.trim().toLowerCase())
                    .filter(Boolean)
                )
              );

              const sourceUri = String(blob.sourceUri || "").trim();
              const contentCreatedAt = parseValidIsoDateTime(blob.contentCreatedAt);
              const dateRaw = String(blob.date || "").trim();
              const date = parseValidIsoDate(dateRaw) || parseValidIsoDate(dateRaw.slice(0, 10));
              const createdAt = parseValidIsoDateTime(blob.createdAt);
              const fallbackDateIso = date ? `${date}T00:00:00.000Z` : "";
              const sortIso = contentCreatedAt || fallbackDateIso || createdAt;
              const sortTs = Number.isFinite(Date.parse(sortIso)) ? Date.parse(sortIso) : 0;

              return {
                key: pathname,
                sourceUri,
                statusId: extractStatusIdFromSourceUri(sourceUri),
                title: String(blob.title || "").trim(),
                content: rowContent,
                excerpt: toExcerpt(rowContent, 320),
                replyHandles,
                interactionType,
                parentStatusId,
                parentAuthorHandle,
                interactionConversationId,
                interactionDetectionMethod,
                responseDetection: isMetadataResponse ? "metadata" : "heuristic",
                date,
                contentCreatedAt,
                createdAt,
                sortTs,
              };
            }
          );

          const dedupedBySource = new Map<string, SoofiResponseRow>();
          for (const row of rows) {
            if (!row) continue;
            const dedupeKey =
              row.sourceUri.trim().toLowerCase() ||
              (row.statusId ? `status:${row.statusId}` : row.key.toLowerCase());
            const existing = dedupedBySource.get(dedupeKey);
            if (!existing || row.sortTs > existing.sortTs) {
              dedupedBySource.set(dedupeKey, row);
            }
          }
          const allResponseRows = Array.from(dedupedBySource.values()).sort(
            (left, right) => right.sortTs - left.sortTs
          );

          const timeframe = parseTimeframeFromRequest(request);
          const fromTs = timeframe?.fromIso ? Date.parse(timeframe.fromIso) : Number.NEGATIVE_INFINITY;
          const toTs = timeframe?.toIso ? Date.parse(timeframe.toIso) : Number.POSITIVE_INFINITY;
          const responseRows = allResponseRows.filter(
            (row) => Number.isFinite(row.sortTs) && row.sortTs >= fromTs && row.sortTs <= toTs
          );

          const targets = extractStatusTargetsFromRequest(request);
          const didRespondIntent = detectDidRespondIntent(request);
          const hasTarget =
            targets.targetUrls.length > 0 ||
            targets.targetStatusIds.length > 0 ||
            targets.targetHandles.length > 0 ||
            targets.quotedSnippet.length > 0;

          if (didRespondIntent) {
            if (!hasTarget) {
              return {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify(
                      {
                        error:
                          "No target post identifier found. Provide an X post URL, status ID, handle, or quoted snippet.",
                        request,
                        examples: [
                          "did soofi respond to this post https://x.com/jbrukh/status/2030779376137109952",
                          "did soofi respond to @jbrukh in the last 7 days",
                        ],
                      },
                      null,
                      2
                    ),
                  },
                ],
                isError: true,
              };
            }

            const targetStatusIds = new Set(
              targets.targetStatusIds.map((value) => String(value || "").trim()).filter(Boolean)
            );
            const matched = responseRows
              .map((row) => {
                const contentLower = row.content.toLowerCase();
                const reasons: string[] = [];
                for (const targetUrl of targets.targetUrls) {
                  if (contentLower.includes(targetUrl.toLowerCase())) {
                    reasons.push(`target-url:${targetUrl}`);
                  }
                }
                if (row.parentStatusId && targetStatusIds.has(row.parentStatusId)) {
                  reasons.push(`parent-status-id:${row.parentStatusId}`);
                }
                for (const statusId of targetStatusIds) {
                  if (new RegExp(`/status/${statusId}\\b`, "i").test(contentLower)) {
                    reasons.push(`target-status-id:${statusId}`);
                  }
                }
                for (const handle of targets.targetHandles) {
                  if (row.parentAuthorHandle === handle.toLowerCase()) {
                    reasons.push(`parent-author-handle:@${handle}`);
                  }
                  if (row.replyHandles.includes(handle.toLowerCase())) {
                    reasons.push(`reply-handle:@${handle}`);
                  }
                }
                if (
                  targets.quotedSnippet &&
                  contentLower.includes(targets.quotedSnippet.toLowerCase())
                ) {
                  reasons.push("quoted-snippet");
                }
                if (!reasons.length) return null;
                return { row, reasons };
              })
              .filter((row): row is { row: SoofiResponseRow; reasons: string[] } => Boolean(row))
              .sort((left, right) => right.row.sortTs - left.row.sortTs);

            const matchLimit = limit ?? 25;
            const matches = matched.slice(0, matchLimit).map(({ row, reasons }) => ({
              sourceUri: row.sourceUri || undefined,
              statusId: row.statusId || undefined,
              contentCreatedAt: row.contentCreatedAt || undefined,
              date: row.date || undefined,
              interactionType: row.interactionType || undefined,
              parentStatusId: row.parentStatusId || undefined,
              parentAuthorHandle: row.parentAuthorHandle ? `@${row.parentAuthorHandle}` : undefined,
              interactionDetectionMethod: row.interactionDetectionMethod || undefined,
              responseDetection: row.responseDetection,
              replyHandles: row.replyHandles,
              matchReasons: reasons,
              ...(includeContent ? { content: row.content } : { excerpt: row.excerpt }),
            }));

            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      request,
                      author: responseAuthor,
                      authorNormalized,
                      ...(authorResolvedKeys.length > 1 ? { authorResolvedKeys } : {}),
                      mode: "didRespondToPost",
                      timeframe: timeframe || { label: "all-time" },
                      didRespond: matches.length > 0,
                      totalMatches: matched.length,
                      returnedMatches: matches.length,
                      target: {
                        urls: targets.targetUrls,
                        statusIds: targets.targetStatusIds,
                        handles: targets.targetHandles.map((handle) => `@${handle}`),
                        quotedSnippet: targets.quotedSnippet || undefined,
                      },
                      matches,
                    },
                    null,
                    2
                  ),
                },
              ],
            };
          }

          const listLimit = limit ?? 50;
          const rowsToReturn = responseRows.slice(0, listLimit).map((row) => ({
            sourceUri: row.sourceUri || undefined,
            statusId: row.statusId || undefined,
            contentCreatedAt: row.contentCreatedAt || undefined,
            date: row.date || undefined,
            interactionType: row.interactionType || undefined,
            parentStatusId: row.parentStatusId || undefined,
            parentAuthorHandle: row.parentAuthorHandle ? `@${row.parentAuthorHandle}` : undefined,
            interactionDetectionMethod: row.interactionDetectionMethod || undefined,
            responseDetection: row.responseDetection,
            replyHandles: row.replyHandles,
            ...(includeContent ? { content: row.content } : { excerpt: row.excerpt }),
          }));

          const byTargetHandle = new Map<string, number>();
          for (const row of responseRows) {
            if (row.parentAuthorHandle) {
              byTargetHandle.set(
                row.parentAuthorHandle,
                (byTargetHandle.get(row.parentAuthorHandle) || 0) + 1
              );
              continue;
            }
            for (const handle of row.replyHandles) {
              byTargetHandle.set(handle, (byTargetHandle.get(handle) || 0) + 1);
            }
          }
          const topTargets = Array.from(byTargetHandle.entries())
            .sort((left, right) => right[1] - left[1])
            .slice(0, 10)
            .map(([handle, count]) => ({ handle: `@${handle}`, count }));

          const hasTimeframeHint = /\b(within|last|past|since|between|today|yesterday|this week|this month|this year)\b/i.test(
            request
          );

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    request,
                    author: responseAuthor,
                    authorNormalized,
                    ...(authorResolvedKeys.length > 1 ? { authorResolvedKeys } : {}),
                    mode: "listResponses",
                    timeframe: timeframe || { label: "all-time" },
                    ...(hasTimeframeHint && !timeframe
                      ? {
                          timeframeWarning:
                            "A timeframe hint was detected but could not be parsed. Supported examples: 'last 24h', 'last 7 days', 'since 2026-01-01', 'between 2026-02-01 and 2026-02-29'.",
                        }
                      : {}),
                    totalResponsesInScope: responseRows.length,
                    returnedCount: rowsToReturn.length,
                    limit: listLimit,
                    topReplyTargets: topTargets,
                    responses: rowsToReturn,
                  },
                  null,
                  2
                ),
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
                    request,
                    author: author || "Soofi Safavi",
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

    server.registerTool(
      "queryAuthorCentroidSimilarity",
      {
        description:
          "Compute centroid similarity between two authors. Uses stored author centroid vectors (post_full + article_full) and returns raw cosine plus a normalized 1-100 score.",
        inputSchema: {
          authorA: z.string().min(1).describe("First author name (e.g., 'Soofi Safavi')"),
          authorB: z
            .string()
            .optional()
            .describe("Second author name (defaults to 'Soofi Safavi')"),
        },
      },
      async ({ authorA, authorB }) => {
        try {
          const leftAuthor = String(authorA || "").trim();
          const rightAuthor = String(authorB || "Soofi Safavi").trim() || "Soofi Safavi";
          if (!leftAuthor) {
            throw new Error("authorA is required.");
          }

          const leftNormalized = canonicalizeAuthor(leftAuthor);
          const rightNormalized = canonicalizeAuthor(rightAuthor);
          if (!leftNormalized || !rightNormalized) {
            throw new Error("Unable to normalize one or both author names.");
          }

          const leftAliases = resolveAuthorAliases(leftAuthor);
          const rightAliases = resolveAuthorAliases(rightAuthor);
          const ids = Array.from(
            new Set(
              leftAliases
                .concat(rightAliases)
                .map((authorKey) => centroidVectorId(authorKey))
            )
          );

          const vectors = await fetchInvestorVectorsByIds(ids);
          const embeddingById = new Map<string, number[]>();
          for (const row of vectors) {
            if (!Array.isArray(row.embedding) || !row.embedding.length) continue;
            embeddingById.set(row.id, row.embedding);
          }

          const leftMatch = leftAliases
            .map((authorKey) => ({
              authorKey,
              centroidId: centroidVectorId(authorKey),
              embedding: embeddingById.get(centroidVectorId(authorKey)),
            }))
            .find((row) => Boolean(row.embedding));
          const rightMatch = rightAliases
            .map((authorKey) => ({
              authorKey,
              centroidId: centroidVectorId(authorKey),
              embedding: embeddingById.get(centroidVectorId(authorKey)),
            }))
            .find((row) => Boolean(row.embedding));
          const leftEmbedding = leftMatch?.embedding;
          const rightEmbedding = rightMatch?.embedding;
          if (!leftEmbedding || !rightEmbedding) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      error: "Missing centroid embedding for one or both authors.",
                      authorA: leftAuthor,
                      authorANormalized: leftNormalized,
                      ...(leftAliases.length > 1 ? { authorAResolvedKeys: leftAliases } : {}),
                      authorB: rightAuthor,
                      authorBNormalized: rightNormalized,
                      ...(rightAliases.length > 1 ? { authorBResolvedKeys: rightAliases } : {}),
                      centroidIdA: leftMatch?.centroidId || centroidVectorId(leftNormalized),
                      centroidIdB: rightMatch?.centroidId || centroidVectorId(rightNormalized),
                      foundCentroidA: Boolean(leftEmbedding),
                      foundCentroidB: Boolean(rightEmbedding),
                    },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

          const rawCosine = cosineSimilarity(leftEmbedding, rightEmbedding);
          if (rawCosine === null || !Number.isFinite(rawCosine)) {
            throw new Error("Unable to compute similarity from centroid embeddings.");
          }

          const raw = Math.round(rawCosine * 1_000_000) / 1_000_000;
          const score = scoreFromCosine(rawCosine);

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    authorA: leftAuthor,
                    authorANormalized: leftNormalized,
                    ...(leftAliases.length > 1 ? { authorAResolvedKeys: leftAliases } : {}),
                    authorB: rightAuthor,
                    authorBNormalized: rightNormalized,
                    ...(rightAliases.length > 1 ? { authorBResolvedKeys: rightAliases } : {}),
                    centroidIdA: leftMatch?.centroidId || centroidVectorId(leftNormalized),
                    centroidIdB: rightMatch?.centroidId || centroidVectorId(rightNormalized),
                    rawCosineSimilarity: raw,
                    similarityScore1To100: score,
                  },
                  null,
                  2
                ),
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
                    authorA,
                    authorB: authorB || "Soofi Safavi",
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

    server.registerTool(
      "queryClosestAuthorsToSoofi",
      {
        description:
          "Answer questions like 'which authors have the closest worldview to Soofi?' by ranking author centroids against Soofi's centroid.",
        inputSchema: {
          topK: z
            .number()
            .int()
            .min(1)
            .max(200)
            .optional()
            .describe("How many closest authors to return (default: 10)"),
          anchorAuthor: z
            .string()
            .optional()
            .describe("Anchor author name (defaults to 'Soofi Safavi')"),
          minSourceCount: z
            .number()
            .int()
            .min(1)
            .max(100_000)
            .optional()
            .describe("Minimum centroid source count required (default: 1)"),
          scopeAuthors: z
            .array(z.string().min(1))
            .optional()
            .describe("Optional list of authors to compare (defaults to all centroided authors)"),
        },
      },
      async ({ topK, anchorAuthor, minSourceCount, scopeAuthors }) => {
        try {
          const anchorAuthorName = String(anchorAuthor || "Soofi Safavi").trim() || "Soofi Safavi";
          const anchorAuthorNormalized = canonicalizeAuthor(anchorAuthorName);
          if (!anchorAuthorNormalized) {
            throw new Error("Unable to normalize anchor author.");
          }

          const limit = topK ?? 10;
          const minCount = minSourceCount ?? 1;
          const scopedNormalizedAuthors = new Set(
            (Array.isArray(scopeAuthors) ? scopeAuthors : [])
              .map((value) => canonicalizeAuthor(String(value || "")))
              .filter(Boolean)
          );

          const allPathnames = await listBlobPathnames("investors/");
          const centroidPathnames = allPathnames.filter((pathname) =>
            /^investors\/[^/]+\/_centroid\.json$/i.test(pathname)
          );

          const centroidRows = await mapWithConcurrency(
            centroidPathnames,
            20,
            async (pathname): Promise<ParsedAuthorCentroid | null> => {
              const blob = await getBlobJson<AuthorCentroidBlobRecord>(pathname).catch(() => null);
              return parseAuthorCentroidBlobRecord(pathname, blob);
            }
          );

          const byAuthorNormalized = new Map<string, ParsedAuthorCentroid>();
          for (const row of centroidRows) {
            if (!row) continue;
            const canonicalAuthorNormalized = canonicalizeAuthor(row.authorNormalized);
            const normalizedRow = {
              ...row,
              authorNormalized: canonicalAuthorNormalized,
            };
            const existing = byAuthorNormalized.get(canonicalAuthorNormalized);
            if (!existing) {
              byAuthorNormalized.set(canonicalAuthorNormalized, normalizedRow);
              continue;
            }

            const existingUpdatedAtTs = Number.isFinite(Date.parse(existing.updatedAt))
              ? Date.parse(existing.updatedAt)
              : 0;
            const rowUpdatedAtTs = Number.isFinite(Date.parse(normalizedRow.updatedAt))
              ? Date.parse(normalizedRow.updatedAt)
              : 0;

            if (
              normalizedRow.count > existing.count ||
              (normalizedRow.count === existing.count && rowUpdatedAtTs >= existingUpdatedAtTs)
            ) {
              byAuthorNormalized.set(canonicalAuthorNormalized, normalizedRow);
            }
          }

          const anchorMatch = pickFirstMatchingValue(byAuthorNormalized, anchorAuthorName);
          const anchorCentroid = anchorMatch?.value;
          if (!anchorCentroid) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    {
                      error: "Anchor centroid not found.",
                      anchorAuthor: anchorAuthorName,
                      anchorAuthorNormalized,
                      anchorAuthorResolvedKeys: resolveAuthorAliases(anchorAuthorName),
                      availableCentroidAuthors: byAuthorNormalized.size,
                    },
                    null,
                    2
                  ),
                },
              ],
              isError: true,
            };
          }

          const anchorResolvedKeys = new Set(resolveAuthorAliases(anchorAuthorName));
          const rankings: Array<{
            author: string;
            authorNormalized: string;
            company?: string;
            centroidCount: number;
            centroidUpdatedAt?: string;
            centroidBlobPath: string;
            lastSourceUri?: string;
            rawCosineSimilarity: number;
            similarityScore1To100: number;
          }> = [];

          for (const row of byAuthorNormalized.values()) {
            if (anchorResolvedKeys.has(row.authorNormalized)) continue;
            if (row.count < minCount) continue;
            if (scopedNormalizedAuthors.size && !scopedNormalizedAuthors.has(row.authorNormalized)) {
              continue;
            }

            const rawCosine = cosineSimilarity(anchorCentroid.centroid, row.centroid);
            if (rawCosine === null || !Number.isFinite(rawCosine)) continue;

            rankings.push({
              author: row.author,
              authorNormalized: row.authorNormalized,
              company: row.company || undefined,
              centroidCount: row.count,
              centroidUpdatedAt: row.updatedAt || undefined,
              centroidBlobPath: row.blobPath,
              lastSourceUri: row.lastSourceUri || undefined,
              rawCosineSimilarity: Math.round(rawCosine * 1_000_000) / 1_000_000,
              similarityScore1To100: scoreFromCosine(rawCosine),
            });
          }

          rankings.sort((left, right) => right.rawCosineSimilarity - left.rawCosineSimilarity);

          const returned = rankings.slice(0, limit).map((row, index) => ({
            rank: index + 1,
            ...row,
          }));

          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    anchorAuthor: anchorCentroid.author,
                    anchorAuthorNormalized,
                    ...(anchorResolvedKeys.size > 1
                      ? { anchorAuthorResolvedKeys: Array.from(anchorResolvedKeys) }
                      : {}),
                    anchorCentroidCount: anchorCentroid.count,
                    totalCentroidAuthors: byAuthorNormalized.size,
                    comparedAuthors: rankings.length,
                    returnedCount: returned.length,
                    topK: limit,
                    minSourceCount: minCount,
                    ...(scopedNormalizedAuthors.size
                      ? {
                          scopeAuthors: Array.from(scopedNormalizedAuthors),
                        }
                      : {}),
                    rankings: returned,
                  },
                  null,
                  2
                ),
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
                    anchorAuthor: anchorAuthor || "Soofi Safavi",
                    topK: topK ?? 10,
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
}

async function createTransportForRequest() {
  const server = new McpServer(
    {
      name: "investors-mcp",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  registerTools(server);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await server.connect(transport);
  return transport;
}

export async function GET(request: Request) {
  const acceptHeader = request.headers.get("accept") || "";
  if (acceptHeader.includes("text/event-stream")) {
    const encoder = new TextEncoder();
    let heartbeatId: ReturnType<typeof setInterval> | undefined;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(": connected\n\n"));

        heartbeatId = setInterval(() => {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        }, 15000);
      },
      cancel() {
        if (heartbeatId) {
          clearInterval(heartbeatId);
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        Allow: "POST",
      },
    });
  }

  return new Response(
    JSON.stringify({
      name: "investors-mcp",
      status: "ok",
      transport: "streamable-http",
      endpoint: "/mcp",
      methods: ["POST"],
      authentication: {
        read: "none",
        write: "bearer",
      },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        Allow: "POST",
        "Cache-Control": "no-store",
      },
    }
  );
}

export async function POST(request: Request) {
  const authHeader = request.headers.get("Authorization");
  const bearerToken = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7)
    : undefined;
  const authInfo = await verifyToken(request, bearerToken);

  const transport = await createTransportForRequest();
  return transport.handleRequest(request, { authInfo });
}

export async function DELETE() {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed.",
      },
      id: null,
    }),
    {
      status: 405,
      headers: {
        "Content-Type": "application/json",
        Allow: "POST",
      },
    }
  );
}
