import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { load } from "cheerio";
import { generateText } from "ai";
import { head, list, put } from "@vercel/blob";
import fallbackIngestionReport from "@/data/reports/ingestion-report.json";
import { createPreferredGateway } from "@/lib/ai/gateway";
import { embedQuery } from "@/lib/ai/embeddings";
import { getBlobJson } from "@/lib/blob/getBlobJson";
import { deleteBlobJson, putBlobJson } from "@/lib/blob/putBlobJson";
import { isDashboardAdminAuthorized } from "@/lib/dashboard-auth";
import { normalizeAuthor } from "@/lib/investors/normalizeAuthor";
import { queryInvestorVector, upsertInvestorVector } from "@/lib/upstash/vectorIndex";
import { isAutomationAuthorized } from "@/lib/automation/auth";
import {
  DRAFT_RESPONSE_PROMPT_SLOTS,
  DEFAULT_DRAFT_RESPONSE_PROMPT,
  DEFAULT_RESPONSE_TONES,
  loadMonitorSettings,
  type MonitorAutomationSettings,
} from "@/lib/automation/monitor-settings";
import { loadManagedWatchAuthors } from "@/lib/automation/watchlist";
import {
  acquireMonitorRunLockInDb,
  MONITOR_STATE_KEY,
  type JsonObject,
  loadMonitorStateFromDb,
  releaseMonitorRunLockInDb,
  saveMonitorRunToDb,
  saveMonitorStateToDb,
  upsertTrackedXPostInDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

const gateway = createPreferredGateway();
const TWITTER_EPOCH_MS = BigInt("1288834974657");
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
const DB_STATE_PATH = `db://monitor_state/${MONITOR_STATE_KEY}`;
const DB_RUNS_PREFIX = "db://monitor_runs";
const DEFAULT_X_WEB_ARTICLE_ENTITY_QUERY_ID = "i1GUp3zg_bzMUQdEuT3XPg";
const DEFAULT_X_WEB_ARTICLE_ENTITY_OPERATION = "ArticleEntityResultByRestId";
const X_V2_TWEET_FIELDS =
  "article,author_id,conversation_id,created_at,entities,in_reply_to_user_id,note_tweet,referenced_tweets,text";
const X_V2_TWEET_EXPANSIONS =
  "author_id,article.cover_media,article.media_entities,referenced_tweets.id,referenced_tweets.id.author_id";
const DRAFT_SYSTEM_PROMPT =
  "You draft concise, high-signal responses for Soofi Safavi on X. Match his tone: direct, thesis-driven, and practical. Avoid hype and avoid claims not supported by provided context. Do not mirror the target author's wording. Ground each response in a specific point from the provided Soofi context.";
const DEFAULT_FETCH_TIMEOUT_MS = (() => {
  const parsed = Number.parseInt(
    String(process.env.AUTOMATION_NETWORK_FETCH_TIMEOUT_MS || ""),
    10
  );
  if (!Number.isFinite(parsed)) return 20_000;
  if (parsed < 3_000) return 3_000;
  if (parsed > 170_000) return 170_000;
  return parsed;
})();
let cachedDiscoveredXWebBearerToken: string | null | undefined = undefined;
let cachedDiscoveredArticleEntityQueryId: string | null | undefined = undefined;
const xWebGuestTokenByBearer = new Map<string, string>();
const SOOFI_AUTHOR_NORMALIZED = "soofisafavi";
const DEFAULT_CENTROID_SEGMENT_TYPES: Array<"post_full" | "article_full"> = [
  "post_full",
  "article_full",
];
const SOOFI_CENTROID_SEGMENT_TYPES: Array<"post_full" | "article_full"> = ["article_full"];

type IngestionReport = {
  authors: Array<{
    author: string;
    companies: string[];
  }>;
};

type WatchAuthor = {
  author: string;
  handle: string;
  company: string;
};

type PostReferenceAttribution = {
  author: string;
  handle: string;
  sourceUri: string;
  statusId: string;
};

type ReferencedStatus = {
  statusId: string;
  handle?: string;
};

type MonitorState = {
  version: 1;
  updatedAt: string;
  cursor: number;
  lastSeenStatusIdByHandle: Record<string, string>;
  asanaTaskedSourceUrisByHandle?: Record<string, string[]>;
  asanaTaskedStatusIdsByHandle?: Record<string, string[]>;
  lastRunStartedAt?: string;
};

type ParsedPost = {
  statusId: string;
  sourceUri: string;
  text: string;
  header: string;
  date: string;
  contentCreatedAt: string;
  contentType: "post" | "article";
  canonicalSource: boolean;
  referencedStatuses?: ReferencedStatus[];
  interaction?: {
    type: "original" | "reply" | "quote" | "repost" | "unknown";
    parentStatusId?: string;
    parentAuthorHandle?: string;
    conversationId?: string;
    inReplyToUserId?: string;
    referencedStatusIds?: string[];
    detectionMethod: "x_api_metadata" | "heuristic";
  };
  referenceIngestOnly?: boolean;
  referenceTaskOnly?: boolean;
  references?: PostReferenceAttribution[];
  targetWatch?: WatchAuthor;
};

type PostInteraction = NonNullable<ParsedPost["interaction"]>;

type SoofiContextMatch = {
  score: number;
  sourceUri?: string;
  title?: string;
  contentType?: "post" | "article";
  segmentType?: "post_full" | "article_full" | "article_paragraph";
  segmentIndex?: number;
  segmentCount?: number;
  date?: string;
  contentCreatedAt?: string;
  contentSnippet: string;
};

type AsanaResult =
  | { created: true; gid: string; permalinkUrl: string }
  | { created: false; reason: string };

type ProcessedPost = {
  sourceUri: string;
  statusId: string;
  ingestedToRag: boolean;
  ingestedAuthor?: string;
  referenceIngestOnly?: boolean;
  ragSkippedReason?: string;
  asana: AsanaResult;
};

type ToneDraft = {
  tone: string;
  text: string;
};

type ContextualComparison = {
  relevanceScore: number;
  summary: string;
  sharedThemes: string[];
  sharedPerspectives: string[];
  bestMatchTitle?: string;
  bestMatchSourceUri?: string;
};

type SoofiArticleSimilarity = {
  rawScore: number;
  score: number;
  title: string;
  sourceUri: string;
  excerpt: string;
  contextExcerpt: string;
  supportingParagraphs: string[];
};

type SoofiArticleRecommendation = SoofiArticleSimilarity & {
  whyRecommended: string;
  suggestedResponse: string;
  suggestedResponses: Array<{
    promptIndex: number;
    promptLabel: string;
    prompt: string;
    text: string;
  }>;
};

type AsanaRecommendationResponse = {
  promptIndex: number;
  promptLabel: string;
  prompt: string;
  text: string;
};

type CreatedAsanaRecommendationSubtask = {
  gid: string;
  name: string;
  permalinkUrl: string;
  recommendation: SoofiArticleRecommendation;
  response: AsanaRecommendationResponse;
};

type SoofiArticleParagraphSimilarity = {
  rawScore: number;
  score: number;
  title: string;
  sourceUri: string;
  excerpt: string;
  segmentIndex?: number;
  segmentCount?: number;
};

type AuthorCentroidRecord = {
  version: 1;
  authorNormalized: string;
  author: string;
  company?: string;
  count: number;
  embeddingDimensions: number;
  centroid: number[];
  segmentTypes: Array<"post_full" | "article_full">;
  lastSourceUri?: string;
  updatedAt: string;
  updatedAtTs: number;
};

type AsanaTaskSummary = {
  gid: string;
  name: string;
  notes: string;
  permalinkUrl: string;
};

const asanaTaskCacheByProject = new Map<
  string,
  { fetchedAtMs: number; rows: AsanaTaskSummary[] }
>();

async function fetchWithTimeout(
  input: URL | RequestInfo,
  init?: RequestInit,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS
): Promise<Response> {
  if (init?.signal) {
    return globalThis.fetch(input, init);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  // Node timers keep the event loop alive unless unref'd.
  if (typeof timeout.unref === "function") timeout.unref();
  try {
    return await globalThis.fetch(input, {
      ...(init || {}),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutLabel: string
): Promise<T> {
  return await new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${timeoutLabel} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer);
        reject(error);
      });
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\r/g, "").replace(/\s+/g, " ").trim();
}

function normalizeAuthorForBlobPath(author: string, fallbackStatusId = ""): string {
  const normalized = normalizeAuthor(normalizeWhitespace(author || ""));
  const cleaned = normalized.replace(/[^a-z0-9_-]/g, "");
  if (cleaned) return cleaned;
  const fallback = normalizeWhitespace(fallbackStatusId).replace(/[^0-9]/g, "");
  if (fallback) return `xuser${fallback}`;
  return "unknownauthor";
}

function normalizeParagraphWhitespace(value: string): string {
  return value
    .replace(/\r/g, "")
    .replace(/\t/g, " ")
    .replace(/\u00a0/g, " ")
    .replace(/[ ]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncateToHeader(text: string, maxLength = 80): string {
  const cleaned = normalizeWhitespace(text);
  if (cleaned.length <= maxLength) return cleaned;
  const truncated = cleaned.slice(0, maxLength);
  const lastSpace = truncated.lastIndexOf(" ");
  if (lastSpace > maxLength * 0.5) {
    return `${truncated.slice(0, lastSpace)}...`;
  }
  return `${truncated}...`;
}

function parseBoolean(value: string | null, defaultValue: boolean): boolean {
  if (!value) return defaultValue;
  const normalized = value.toLowerCase();
  if (["1", "true", "yes", "y"].includes(normalized)) return true;
  if (["0", "false", "no", "n"].includes(normalized)) return false;
  return defaultValue;
}

function parsePositiveInt(
  value: string | null,
  defaultValue: number,
  min = 1,
  max = 100
): number {
  if (!value) return defaultValue;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

function parseNonNegativeInt(
  value: string | null,
  defaultValue: number,
  max = 10_000
): number {
  if (value === null || value === undefined || value === "") return defaultValue;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  if (parsed < 0) return 0;
  if (parsed > max) return max;
  return parsed;
}

function clampRelevanceScore(value: unknown, fallback: number): number {
  const parsed = Number.parseFloat(String(value ?? ""));
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  if (rounded < 1) return 1;
  if (rounded > 100) return 100;
  return rounded;
}

function normalizeStringList(value: unknown, maxLength: number): string[] {
  const rows = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/\r?\n|,/)
      : [];
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const cleaned = normalizeWhitespace(String(row || "")).slice(0, maxLength);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(cleaned);
    if (deduped.length >= 6) break;
  }
  return deduped;
}

function normalizeVectorScoreTo100(rawScore: number): number {
  if (!Number.isFinite(rawScore)) return 1;
  if (rawScore >= 0 && rawScore <= 1) {
    return clampRelevanceScore(Math.round(1 + rawScore * 99), 1);
  }
  if (rawScore >= -1 && rawScore <= 1) {
    return clampRelevanceScore(Math.round(1 + ((rawScore + 1) / 2) * 99), 1);
  }
  if (rawScore > 1 && rawScore <= 100) {
    return clampRelevanceScore(Math.round(rawScore), 1);
  }
  if (rawScore > 100) return 100;
  return 1;
}

function clampArticleSimilarityThreshold(value: number): number {
  if (!Number.isFinite(value)) return 0.7;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function clampAsanaTaskSimilarityThreshold(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function shouldSkipAsanaTaskForAuthor(author: string): boolean {
  return normalizeAuthorForBlobPath(author) === SOOFI_AUTHOR_NORMALIZED;
}

function parseSoofiContextContentTypeScope(value: string | undefined): "post" | "article" | "all" {
  const normalized = normalizeWhitespace(String(value || "")).toLowerCase();
  if (normalized === "post" || normalized === "article" || normalized === "all") return normalized;
  return "article";
}

function parseSoofiContextSegmentTypeScope(
  value: string | undefined
): "post_full" | "article_full" | "article_paragraph" | "all" {
  const normalized = normalizeWhitespace(String(value || "")).toLowerCase();
  if (
    normalized === "post_full" ||
    normalized === "article_full" ||
    normalized === "article_paragraph" ||
    normalized === "all"
  ) {
    return normalized;
  }
  return "article_full";
}

function toNormalizedSet(values: string[] | undefined): Set<string> {
  if (!Array.isArray(values)) return new Set<string>();
  return new Set(values.map((value) => normalizeWhitespace(value)).filter(Boolean));
}

function toLowerSet(values: string[] | undefined): Set<string> {
  return new Set(Array.from(toNormalizedSet(values)).map((value) => value.toLowerCase()));
}

function trimRecent(values: Iterable<string>, limit: number): string[] {
  const deduped = Array.from(new Set(Array.from(values).map((value) => normalizeWhitespace(value).toLowerCase())));
  if (deduped.length <= limit) return deduped;
  return deduped.slice(deduped.length - limit);
}

function statusIdToIso(statusId: string): string {
  const timestampMs = (BigInt(statusId) >> BigInt(22)) + TWITTER_EPOCH_MS;
  return new Date(Number(timestampMs)).toISOString();
}

function extractStatusId(urlOrPath: string): string | null {
  const match = urlOrPath.match(/\/status\/(\d+)/);
  return match ? match[1] : null;
}

function parseStatusLinksFromText(value: string): ReferencedStatus[] {
  const text = String(value || "");
  const pattern = /(?:https?:\/\/)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/gi;
  const out: ReferencedStatus[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(pattern)) {
    const handle = normalizeWhitespace(String(match[1] || "")).toLowerCase();
    const statusId = normalizeWhitespace(String(match[2] || ""));
    if (!statusId) continue;
    if (seen.has(statusId)) continue;
    seen.add(statusId);
    out.push({ statusId, ...(handle ? { handle } : {}) });
  }
  return out;
}

function mergeReferencedStatuses(values: ReferencedStatus[]): ReferencedStatus[] {
  const byId = new Map<string, ReferencedStatus>();
  for (const row of values) {
    const statusId = normalizeWhitespace(row.statusId);
    if (!statusId) continue;
    const existing = byId.get(statusId);
    if (!existing) {
      byId.set(statusId, {
        statusId,
        ...(row.handle ? { handle: row.handle.toLowerCase() } : {}),
      });
      continue;
    }
    if (!existing.handle && row.handle) {
      existing.handle = row.handle.toLowerCase();
    }
  }
  return Array.from(byId.values());
}

function extractReferencedStatusesFromTweet(
  tweet: Record<string, unknown>,
  ownStatusId: string
): ReferencedStatus[] {
  const out: ReferencedStatus[] = [];
  const ownId = normalizeWhitespace(ownStatusId);

  const referencedTweets =
    tweet.referenced_tweets && Array.isArray(tweet.referenced_tweets)
      ? (tweet.referenced_tweets as Array<Record<string, unknown>>)
      : [];
  for (const row of referencedTweets) {
    const id = normalizeWhitespace(String(row.id || ""));
    if (!id || id === ownId) continue;
    out.push({ statusId: id });
  }

  const seen = new Set<unknown>();
  const walk = (node: unknown): void => {
    if (node === null || node === undefined) return;
    if (typeof node === "string") {
      out.push(...parseStatusLinksFromText(node));
      return;
    }
    if (typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }
    for (const nested of Object.values(node as Record<string, unknown>)) {
      walk(nested);
    }
  };

  walk(tweet);
  const deduped = mergeReferencedStatuses(out).filter((row) => row.statusId !== ownId);
  return deduped;
}

function buildInteractionFromTweet(
  tweet: Record<string, unknown>,
  referencedStatuses: ReferencedStatus[],
  usersById?: Map<string, { id: string; username?: string; name?: string }>,
  allTweetsById?: Map<string, Record<string, unknown>>
): ParsedPost["interaction"] {
  const referencedTweets =
    tweet.referenced_tweets && Array.isArray(tweet.referenced_tweets)
      ? (tweet.referenced_tweets as Array<Record<string, unknown>>)
      : [];
  const referencedStatusIds: string[] = [];
  let repliedToStatusId = "";
  let quotedStatusId = "";
  let repostedStatusId = "";
  let fallbackStatusId = "";

  for (const row of referencedTweets) {
    const id = normalizeWhitespace(String(row.id || ""));
    if (!id) continue;
    if (!referencedStatusIds.includes(id)) referencedStatusIds.push(id);
    const rowType = normalizeWhitespace(String(row.type || "")).toLowerCase();
    if (!repliedToStatusId && rowType === "replied_to") repliedToStatusId = id;
    else if (!quotedStatusId && rowType === "quoted") quotedStatusId = id;
    else if (!repostedStatusId && rowType === "retweeted") repostedStatusId = id;
    else if (!fallbackStatusId && rowType) fallbackStatusId = id;
  }

  const interactionType: PostInteraction["type"] = repliedToStatusId
    ? "reply"
    : quotedStatusId
      ? "quote"
      : repostedStatusId
        ? "repost"
        : fallbackStatusId
          ? "unknown"
          : "original";
  const parentStatusId =
    repliedToStatusId || quotedStatusId || repostedStatusId || fallbackStatusId || "";

  for (const row of referencedStatuses) {
    const id = normalizeWhitespace(row.statusId);
    if (!id) continue;
    if (!referencedStatusIds.includes(id)) referencedStatusIds.push(id);
  }

  const byStatusHandle = new Map(
    referencedStatuses
      .map((row) => [normalizeWhitespace(row.statusId), normalizeWhitespace(row.handle || "").toLowerCase()] as const)
      .filter(([id]) => Boolean(id))
  );

  let parentAuthorHandle = parentStatusId ? byStatusHandle.get(parentStatusId) || "" : "";
  const inReplyToUserId = normalizeWhitespace(String(tweet.in_reply_to_user_id || ""));
  if (!parentAuthorHandle && inReplyToUserId && usersById?.has(inReplyToUserId)) {
    parentAuthorHandle = normalizeWhitespace(String(usersById.get(inReplyToUserId)?.username || "")).toLowerCase();
  }
  if (!parentAuthorHandle && parentStatusId && allTweetsById?.has(parentStatusId)) {
    const parentTweet = allTweetsById.get(parentStatusId) || {};
    const parentAuthorId = normalizeWhitespace(String(parentTweet.author_id || ""));
    if (parentAuthorId && usersById?.has(parentAuthorId)) {
      parentAuthorHandle = normalizeWhitespace(String(usersById.get(parentAuthorId)?.username || "")).toLowerCase();
    }
  }

  const conversationId = normalizeWhitespace(String(tweet.conversation_id || ""));
  return {
    type: interactionType,
    ...(parentStatusId ? { parentStatusId } : {}),
    ...(parentAuthorHandle ? { parentAuthorHandle } : {}),
    ...(conversationId ? { conversationId } : {}),
    ...(inReplyToUserId ? { inReplyToUserId } : {}),
    ...(referencedStatusIds.length ? { referencedStatusIds } : {}),
    detectionMethod: "x_api_metadata",
  };
}

function buildHeuristicInteractionFromText(
  text: string,
  referencedStatuses: ReferencedStatus[]
): ParsedPost["interaction"] | undefined {
  const referencedStatusIds = Array.from(
    new Set(
      referencedStatuses
        .map((row) => normalizeWhitespace(row.statusId))
        .filter(Boolean)
    )
  );
  const first = referencedStatuses[0];
  const parentStatusId = normalizeWhitespace(first?.statusId || "");
  const parentAuthorHandle = normalizeWhitespace(first?.handle || "").toLowerCase();
  if (!referencedStatusIds.length && !/@[A-Za-z0-9_]{1,15}\b/.test(String(text || ""))) {
    return undefined;
  }
  return {
    type: parentStatusId ? "unknown" : "original",
    ...(parentStatusId ? { parentStatusId } : {}),
    ...(parentAuthorHandle ? { parentAuthorHandle } : {}),
    ...(referencedStatusIds.length ? { referencedStatusIds } : {}),
    detectionMethod: "heuristic",
  };
}

function mergeReferenceAttributions(values: PostReferenceAttribution[]): PostReferenceAttribution[] {
  const out: PostReferenceAttribution[] = [];
  const seen = new Set<string>();
  for (const row of values) {
    const sourceUri = normalizeWhitespace(row.sourceUri);
    const statusId = normalizeWhitespace(row.statusId);
    if (!sourceUri || !statusId) continue;
    const handle = normalizeWhitespace(row.handle).toLowerCase();
    const author = normalizeWhitespace(row.author);
    const key = `${sourceUri.toLowerCase()}|${statusId}|${handle}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      sourceUri,
      statusId,
      handle,
      author: author || handle || "reference",
    });
  }
  return out;
}

function handleFromText(handleText: string): string {
  return handleText.replace("@", "").replace(/\s+/g, "").trim().toLowerCase();
}

function statusIdFromHash(handle: string, text: string): string {
  const hash = createHash("sha256")
    .update(`${handle.toLowerCase()}\n${normalizeWhitespace(text)}`)
    .digest("hex")
    .slice(0, 16);
  return BigInt(`0x${hash}`).toString(10);
}

function markdownLinksToText(value: string): string {
  return value.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_whole, label, url) => {
    const normalizedLabel = String(label || "");
    const normalizedUrl = normalizeWhitespace(String(url || ""));
    if (/^Image\s+\d+/i.test(normalizedLabel)) return "";
    if (/(?:https?:\/\/)?x\.com\/i\/article\/\d+/i.test(normalizedUrl)) {
      return `${normalizedLabel} ${normalizedUrl}`.trim();
    }
    return normalizedLabel;
  });
}

function parseTwitterCreatedAt(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString();
}

function inferContentType(sourceUri: string, text: string): "post" | "article" {
  const normalizedSource = normalizeWhitespace(sourceUri).toLowerCase();
  const normalizedText = normalizeWhitespace(text).toLowerCase();
  if (normalizedSource.includes("/i/article/")) return "article";
  if (/(?:https?:\/\/)?x\.com\/i\/article\/[a-z0-9]+/i.test(normalizedText)) return "article";
  return "post";
}

function extractLeadingMentionHandles(content: string): string[] {
  let text = normalizeWhitespace(content || "");
  if (!text) return [];

  text = text.replace(/^[\s"'([{<]+/, "");
  text = text.replace(/^([.]+)\s*/, "");

  const handles: string[] = [];
  while (true) {
    const match = text.match(/^@([A-Za-z0-9_]{1,15})\b/);
    if (!match) break;
    const handle = handleFromText(match[1] || "");
    if (handle) handles.push(handle);
    text = text.slice(match[0].length);
    text = text.replace(/^[\s,.:;!?/\\\-–—)\]]+/, "");
  }

  return Array.from(new Set(handles));
}

function classifyReplyTrackingTargets(post: ParsedPost, authorHandle: string): {
  isReplyToOther: boolean;
  replyTargetHandles: string[];
} {
  const selfHandle = handleFromText(authorHandle);
  const interactionType = post.interaction?.type || "";
  const parentAuthorHandle = handleFromText(post.interaction?.parentAuthorHandle || "");
  const heuristicMentionHandles = extractLeadingMentionHandles(post.text).filter(
    (handle) => handle && handle !== selfHandle
  );

  if (interactionType === "reply") {
    return {
      isReplyToOther: !parentAuthorHandle || parentAuthorHandle !== selfHandle,
      replyTargetHandles:
        parentAuthorHandle && parentAuthorHandle !== selfHandle ? [parentAuthorHandle] : [],
    };
  }

  if (interactionType === "quote" || interactionType === "repost") {
    return {
      isReplyToOther: false,
      replyTargetHandles: [],
    };
  }

  return {
    isReplyToOther: heuristicMentionHandles.length > 0,
    replyTargetHandles: heuristicMentionHandles,
  };
}

async function trackProcessedPostInDb(
  post: ParsedPost,
  watch: WatchAuthor,
  options?: {
    isInRag?: boolean;
    ragReason?: string;
    runKey?: string;
    seenAt?: string;
  }
): Promise<void> {
  const authorNormalized = normalizeAuthorForBlobPath(watch.author, post.statusId);
  const classification = classifyReplyTrackingTargets(post, watch.handle);

  await upsertTrackedXPostInDb({
    authorNormalized,
    author: watch.author,
    authorHandle: watch.handle,
    sourceUri: post.sourceUri,
    statusId: post.statusId,
    title: post.header,
    postDate: post.date,
    contentCreatedAt: post.contentCreatedAt,
    interactionType: post.interaction?.type || "",
    interactionParentStatusId: post.interaction?.parentStatusId || "",
    interactionParentAuthorHandle: post.interaction?.parentAuthorHandle || "",
    interactionDetectionMethod: post.interaction?.detectionMethod || "",
    replyTargetHandles: classification.replyTargetHandles,
    isReplyToOther: classification.isReplyToOther,
    isInRag: Boolean(options?.isInRag),
    ragReason: options?.ragReason || "",
    runKey: options?.runKey || "",
    seenAt: options?.seenAt || "",
    metadata: {
      contentType: post.contentType,
      canonicalSource: Boolean(post.canonicalSource),
      referenceIngestOnly: Boolean(post.referenceIngestOnly),
      referenceTaskOnly: Boolean(post.referenceTaskOnly),
      referencesCount: Array.isArray(post.references) ? post.references.length : 0,
    },
  });
}

function pickFirstString(values: unknown[]): string {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const normalized = normalizeWhitespace(value);
    if (normalized) return normalized;
  }
  return "";
}

function pickFirstParagraphString(values: unknown[]): string {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const normalized = normalizeParagraphWhitespace(value);
    if (normalized) return normalized;
  }
  return "";
}

function collectBodyStrings(value: unknown, parentKey = "", out: string[] = []): string[] {
  if (typeof value === "string") {
    const normalized = normalizeWhitespace(value);
    if (!normalized) return out;
    if (
      normalized.length >= 30 ||
      /^(text|body|content|summary|description|excerpt|paragraph)$/i.test(parentKey)
    ) {
      out.push(normalized);
    }
    return out;
  }

  if (!value || typeof value !== "object") {
    return out;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      collectBodyStrings(entry, parentKey, out);
    }
    return out;
  }

  for (const [key, nested] of Object.entries(value)) {
    if (/^(id|url|uri|media|cover|image|video|photo|entity|entities)$/i.test(key)) {
      continue;
    }
    collectBodyStrings(nested, key, out);
  }

  return out;
}

function buildTextFromXApiTweet(tweet: unknown): { header: string; text: string; contentType: "post" | "article" } | null {
  const row = (tweet && typeof tweet === "object" ? tweet : {}) as Record<string, unknown>;
  const article =
    row.article && typeof row.article === "object"
      ? (row.article as Record<string, unknown>)
      : null;

  const articleTitle = article
    ? pickFirstString([article.title, article.headline, article.name])
    : "";

  let body = article
    ? pickFirstParagraphString([
        article.plain_text,
        article.plainText,
        article.body,
        article.text,
        article.content,
        article.full_text,
        article.preview_text,
        article.summary,
        article.description,
        article.excerpt,
      ])
    : "";

  if (article && !body) {
    const fragments = collectBodyStrings(article);
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const fragment of fragments) {
      const key = fragment.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (articleTitle && key === articleTitle.toLowerCase()) continue;
      deduped.push(fragment);
      if (deduped.length >= 8) break;
    }
    body = deduped.join("\n\n");
  }

  const noteTweetText = normalizeParagraphWhitespace(
    String(
      row.note_tweet && typeof row.note_tweet === "object"
        ? ((row.note_tweet as Record<string, unknown>).text ?? "")
        : ""
    )
  );
  const shortText = normalizeParagraphWhitespace(String(row.text ?? ""));
  const fallbackTweetText = noteTweetText || shortText;
  if (!body && fallbackTweetText) {
    body = fallbackTweetText;
  }

  const content = articleTitle && body ? `${articleTitle}\n\n${body}` : articleTitle || body;
  const normalizedContent = normalizeParagraphWhitespace(content);
  if (!normalizedContent) return null;

  return {
    header: articleTitle || truncateToHeader(normalizedContent),
    text: normalizedContent,
    contentType: article ? "article" : "post",
  };
}

function normalizeBearerToken(value: string): string {
  const normalized = normalizeWhitespace(value || "");
  if (!normalized) return "";
  try {
    const decoded = decodeURIComponent(normalized);
    return normalizeWhitespace(decoded || normalized);
  } catch {
    return normalized;
  }
}

function extractArticleRestIdFromText(value: string): string {
  const text = String(value || "");
  const patterns = [
    /(?:https?:\/\/)?x\.com\/i\/article\/(\d{8,})/i,
    /(?:https?:\/\/)?twitter\.com\/i\/article\/(\d{8,})/i,
    /\/article\/(\d{8,})/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1];
  }
  return "";
}

function extractArticleRestIdFromTweet(tweet: Record<string, unknown>): string {
  const article =
    tweet.article && typeof tweet.article === "object"
      ? (tweet.article as Record<string, unknown>)
      : null;
  if (!article) return "";

  const directCandidates = [
    article.rest_id,
    article.id,
    article.article_id,
    article.entity_id,
    article.id_str,
  ];
  for (const candidate of directCandidates) {
    const value = normalizeWhitespace(String(candidate || ""));
    if (/^\d{8,}$/.test(value)) return value;
  }

  const urlCandidates = [
    article.url,
    article.link,
    article.canonical_url,
    article.permalink,
    article.short_url,
    article.share_url,
  ];
  for (const candidate of urlCandidates) {
    const restId = extractArticleRestIdFromText(String(candidate || ""));
    if (restId) return restId;
  }

  const serialized = JSON.stringify(article);
  return extractArticleRestIdFromText(serialized);
}

function shouldAttemptFullArticleFetch(articleText: string, articleRestId: string): boolean {
  if (!articleRestId) return false;
  const normalized = normalizeParagraphWhitespace(articleText || "");
  if (!normalized) return true;
  if (normalized.length < 1400) return true;
  if (/[.…]\s*$/.test(normalized)) return true;
  if (/\bthis page is not supported\b/i.test(normalized)) return true;
  if (/(?:https?:\/\/)?x\.com\/i\/article\/\d+/i.test(normalized)) return true;
  return false;
}

function isLikelyNarrativeText(value: string): boolean {
  const normalized = normalizeParagraphWhitespace(value || "");
  if (normalized.length < 30) return false;
  if (/^https?:\/\//i.test(normalized)) return false;
  if (/^x\.com\//i.test(normalized)) return false;
  const words = normalized.split(/\s+/).filter(Boolean);
  return words.length >= 6;
}

function dedupeNarrativeFragments(values: string[], limit = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = normalizeParagraphWhitespace(value || "");
    if (!isLikelyNarrativeText(normalized)) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
    if (out.length >= limit) break;
  }
  return out;
}

function toArticleEnrichmentFromUnknown(value: unknown): { header: string; text: string } | null {
  const candidates: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();

  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }

    const row = node as Record<string, unknown>;
    const keys = Object.keys(row);
    if (
      keys.some((key) =>
        /(article|title|headline|plain_text|full_text|preview_text|summary|description|content|body|paragraph|rich)/i.test(
          key
        )
      )
    ) {
      candidates.push(row);
    }
    for (const nested of Object.values(row)) walk(nested);
  };

  walk(value);

  let best: { header: string; text: string } | null = null;
  let bestLength = 0;
  for (const candidate of candidates) {
    const title = pickFirstString([
      candidate.title,
      candidate.headline,
      candidate.name,
      candidate.display_title,
    ]);
    let body = pickFirstParagraphString([
      candidate.plain_text,
      candidate.plainText,
      candidate.body,
      candidate.text,
      candidate.content,
      candidate.full_text,
      candidate.preview_text,
      candidate.summary,
      candidate.description,
      candidate.excerpt,
      candidate.markdown,
    ]);

    if (!body) {
      const fragments = dedupeNarrativeFragments(collectBodyStrings(candidate));
      body = fragments.join("\n\n");
    }

    const combined = normalizeParagraphWhitespace(title && body ? `${title}\n\n${body}` : title || body);
    if (!combined) continue;
    if (combined.length <= bestLength) continue;
    bestLength = combined.length;
    best = {
      header: title || truncateToHeader(combined),
      text: combined,
    };
  }

  if (!best) return null;
  if (best.text.length < 80) return null;
  if (/\bthis page is not supported\b/i.test(best.text)) return null;
  if (/\bdon['’]t miss what['’]s happening\b/i.test(best.text)) return null;
  return best;
}

function extractAssignedJsonPayload(html: string, marker: string): string {
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return "";
  let index = markerIndex + marker.length;
  while (index < html.length && /\s/.test(html[index])) index += 1;

  const opening = html[index];
  if (opening !== "{" && opening !== "[") return "";
  const closing = opening === "{" ? "}" : "]";

  let depth = 0;
  let inString = false;
  let stringQuote = "";
  let escaping = false;
  for (let i = index; i < html.length; i += 1) {
    const char = html[i];
    if (inString) {
      if (escaping) {
        escaping = false;
        continue;
      }
      if (char === "\\") {
        escaping = true;
        continue;
      }
      if (char === stringQuote) {
        inString = false;
        stringQuote = "";
      }
      continue;
    }

    if (char === `"` || char === `'`) {
      inString = true;
      stringQuote = char;
      continue;
    }
    if (char === opening) depth += 1;
    if (char === closing) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(index, i + 1);
      }
    }
  }
  return "";
}

function parseMainBundleUrlFromArticleHtml(html: string): string {
  const match = html.match(/https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/main\.[a-f0-9]+a?\.js/i);
  return normalizeWhitespace(match?.[0] || "");
}

function parseTwitterArticlesBundleHashFromArticleHtml(html: string): string {
  const match = html.match(/"bundle\.TwitterArticles":"([a-f0-9]{7,8})"/i);
  return normalizeWhitespace(match?.[1] || "");
}

async function discoverXWebBearerTokenFromArticlePage(articleRestId: string): Promise<string> {
  if (cachedDiscoveredXWebBearerToken !== undefined) {
    return cachedDiscoveredXWebBearerToken || "";
  }

  try {
    const articleUrl = `https://x.com/i/article/${encodeURIComponent(articleRestId)}`;
    const articleResponse = await fetchWithTimeout(articleUrl, {
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      },
      cache: "no-store",
    });
    if (!articleResponse.ok) {
      cachedDiscoveredXWebBearerToken = null;
      return "";
    }

    const html = await articleResponse.text();
    const mainBundleUrl = parseMainBundleUrlFromArticleHtml(html);
    if (!mainBundleUrl) {
      cachedDiscoveredXWebBearerToken = null;
      return "";
    }

    const mainResponse = await fetchWithTimeout(mainBundleUrl, {
      headers: {
        accept: "*/*",
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      },
      cache: "no-store",
    });
    if (!mainResponse.ok) {
      cachedDiscoveredXWebBearerToken = null;
      return "";
    }

    const mainBundle = await mainResponse.text();
    const match = mainBundle.match(/AAAA[A-Za-z0-9%_\-=]{60,}/);
    const token = normalizeBearerToken(match?.[0] || "");
    cachedDiscoveredXWebBearerToken = token || null;
    return token;
  } catch {
    cachedDiscoveredXWebBearerToken = null;
    return "";
  }
}

async function discoverArticleEntityQueryIdFromArticlePage(articleRestId: string): Promise<string> {
  if (cachedDiscoveredArticleEntityQueryId !== undefined) {
    return cachedDiscoveredArticleEntityQueryId || "";
  }

  try {
    const articleUrl = `https://x.com/i/article/${encodeURIComponent(articleRestId)}`;
    const articleResponse = await fetchWithTimeout(articleUrl, {
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      },
      cache: "no-store",
    });
    if (!articleResponse.ok) {
      cachedDiscoveredArticleEntityQueryId = null;
      return "";
    }

    const html = await articleResponse.text();
    const hash = parseTwitterArticlesBundleHashFromArticleHtml(html);
    if (!hash) {
      cachedDiscoveredArticleEntityQueryId = null;
      return "";
    }

    const bundleUrl = `https://abs.twimg.com/responsive-web/client-web/bundle.TwitterArticles.${hash}a.js`;
    const bundleResponse = await fetchWithTimeout(bundleUrl, {
      headers: {
        accept: "*/*",
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      },
      cache: "no-store",
    });
    if (!bundleResponse.ok) {
      cachedDiscoveredArticleEntityQueryId = null;
      return "";
    }

    const bundle = await bundleResponse.text();
    const match = bundle.match(/queryId:"([^"]+)",operationName:"ArticleEntityResultByRestId"/);
    const queryId = normalizeWhitespace(match?.[1] || "");
    cachedDiscoveredArticleEntityQueryId = queryId || null;
    return queryId;
  } catch {
    cachedDiscoveredArticleEntityQueryId = null;
    return "";
  }
}

async function getXWebGuestToken(bearerToken: string): Promise<string> {
  const normalized = normalizeBearerToken(bearerToken);
  if (!normalized) return "";
  const cached = xWebGuestTokenByBearer.get(normalized);
  if (cached) return cached;

  try {
    const response = await fetchWithTimeout("https://api.x.com/1.1/guest/activate.json", {
      method: "POST",
      headers: {
        authorization: `Bearer ${normalized}`,
        accept: "application/json",
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      },
      cache: "no-store",
    });
    if (!response.ok) return "";
    const json = (await response.json()) as { guest_token?: string };
    const guestToken = normalizeWhitespace(String(json.guest_token || ""));
    if (!guestToken) return "";
    xWebGuestTokenByBearer.set(normalized, guestToken);
    return guestToken;
  } catch {
    return "";
  }
}

async function fetchArticleEntityFromXWeb(articleRestId: string): Promise<{ header: string; text: string } | null> {
  const explicitQueryId = normalizeWhitespace(process.env.X_WEB_ARTICLE_ENTITY_QUERY_ID || "");
  const operationName =
    normalizeWhitespace(process.env.X_WEB_ARTICLE_ENTITY_OPERATION || "") ||
    DEFAULT_X_WEB_ARTICLE_ENTITY_OPERATION;
  const discoveredQueryId =
    explicitQueryId || (await discoverArticleEntityQueryIdFromArticlePage(articleRestId)) || DEFAULT_X_WEB_ARTICLE_ENTITY_QUERY_ID;

  const envWebBearer = normalizeBearerToken(process.env.X_WEB_BEARER_TOKEN || "");
  const envApiBearer = normalizeBearerToken(process.env.X_BEARER_TOKEN || "");
  const discoveredWebBearer = await discoverXWebBearerTokenFromArticlePage(articleRestId);
  const bearerCandidates = Array.from(
    new Set([envWebBearer, envApiBearer, discoveredWebBearer].filter(Boolean))
  );
  if (!bearerCandidates.length) return null;
  const xAuthToken = normalizeWhitespace(process.env.X_AUTH_TOKEN || "");
  const xCsrfToken = normalizeWhitespace(process.env.X_CT0 || process.env.X_CSRF_TOKEN || "");
  const xCookieHeader =
    xAuthToken && xCsrfToken ? `auth_token=${xAuthToken}; ct0=${xCsrfToken}` : "";

  const features = {
    profile_label_improvements_pcf_label_in_post_enabled: true,
    responsive_web_profile_redirect_enabled: false,
    rweb_tipjar_consumption_enabled: true,
    verified_phone_label_enabled: false,
    responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
    responsive_web_graphql_timeline_navigation_enabled: true,
  };
  const fieldToggles = {
    withPayments: false,
    withAuxiliaryUserLabels: false,
  };

  const variableCandidates: Array<Record<string, string>> = [
    { rest_id: articleRestId },
    { restId: articleRestId },
    { articleId: articleRestId },
    { id: articleRestId },
    { articleRestId },
  ];

  for (const bearerToken of bearerCandidates) {
    const guestToken = await getXWebGuestToken(bearerToken);
    const guestTokenCandidates = guestToken ? [guestToken, ""] : [""];

    for (const guestTokenValue of guestTokenCandidates) {
      for (const variables of variableCandidates) {
        try {
          const url = new URL(`https://x.com/i/api/graphql/${discoveredQueryId}/${operationName}`);
          url.searchParams.set("variables", JSON.stringify(variables));
          url.searchParams.set("features", JSON.stringify(features));
          url.searchParams.set("fieldToggles", JSON.stringify(fieldToggles));

          const headers: Record<string, string> = {
            authorization: `Bearer ${bearerToken}`,
            "x-twitter-active-user": "yes",
            "x-twitter-client-language": "en",
            accept: "application/json",
            "user-agent":
              "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
          };
          if (guestTokenValue) headers["x-guest-token"] = guestTokenValue;
          if (xCookieHeader) headers.cookie = xCookieHeader;
          if (xCsrfToken) headers["x-csrf-token"] = xCsrfToken;

          const response = await fetchWithTimeout(url, {
            headers,
            cache: "no-store",
          });
          if (!response.ok) continue;

          const json = await response.json();
          const parsed = toArticleEnrichmentFromUnknown(json);
          if (parsed && parsed.text.length >= 120) return parsed;
        } catch {
          // continue fallback chain
        }
      }
    }
  }

  return null;
}

async function fetchArticleEntityFromPublicPage(articleRestId: string): Promise<{ header: string; text: string } | null> {
  try {
    const articleUrl = `https://x.com/i/article/${encodeURIComponent(articleRestId)}`;
    const response = await fetchWithTimeout(articleUrl, {
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const html = await response.text();
    const statePayload = extractAssignedJsonPayload(html, "window.__INITIAL_STATE__=");
    if (!statePayload) return null;
    const state = JSON.parse(statePayload);
    const parsed = toArticleEnrichmentFromUnknown(state);
    if (!parsed || parsed.text.length < 120) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function fetchFullArticleByRestId(articleRestId: string): Promise<{ header: string; text: string } | null> {
  const fromEntityApi = await fetchArticleEntityFromXWeb(articleRestId);
  if (fromEntityApi) return fromEntityApi;
  return fetchArticleEntityFromPublicPage(articleRestId);
}

type XApiTweetsByIdsResponse = {
  status?: number;
  detail?: string;
  title?: string;
  data?: Array<Record<string, unknown>>;
  includes?: {
    users?: Array<Record<string, unknown>>;
    tweets?: Array<Record<string, unknown>>;
  };
};

async function fetchTweetsByIdsFromXApi(
  ids: string[],
  params: { bearerToken: string; baseUrl: string }
): Promise<{
  tweetsById: Map<string, Record<string, unknown>>;
  allTweetsById: Map<string, Record<string, unknown>>;
  usersById: Map<string, { id: string; username?: string; name?: string }>;
}> {
  const tweetsById = new Map<string, Record<string, unknown>>();
  const allTweetsById = new Map<string, Record<string, unknown>>();
  const usersById = new Map<string, { id: string; username?: string; name?: string }>();
  const uniqueIds = Array.from(
    new Set(
      ids
        .map((id) => normalizeWhitespace(id))
        .filter((id) => /^\d+$/.test(id))
    )
  );
  if (!uniqueIds.length) {
    return { tweetsById, allTweetsById, usersById };
  }

  for (let i = 0; i < uniqueIds.length; i += 100) {
    const chunk = uniqueIds.slice(i, i + 100);
    const query = new URLSearchParams({
      ids: chunk.join(","),
      "tweet.fields": X_V2_TWEET_FIELDS,
      expansions: X_V2_TWEET_EXPANSIONS,
      "user.fields": "id,name,username",
    });

    const response = await fetchWithTimeout(`${params.baseUrl}/2/tweets?${query.toString()}`, {
      headers: {
        authorization: `Bearer ${params.bearerToken}`,
        accept: "application/json",
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      },
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`X API HTTP ${response.status}`);
    }

    const json = (await response.json()) as XApiTweetsByIdsResponse;
    if (typeof json.status === "number" && json.status >= 400) {
      const detail = normalizeWhitespace(String(json.detail || json.title || "X API failed"));
      throw new Error(`X API ${json.status}: ${detail}`);
    }

    for (const tweet of json.data || []) {
      const id = normalizeWhitespace(String(tweet.id || ""));
      if (!id) continue;
      tweetsById.set(id, tweet);
      allTweetsById.set(id, tweet);
    }

    for (const tweet of json.includes?.tweets || []) {
      const id = normalizeWhitespace(String(tweet.id || ""));
      if (!id) continue;
      if (!allTweetsById.has(id)) allTweetsById.set(id, tweet);
    }

    for (const user of json.includes?.users || []) {
      const id = normalizeWhitespace(String(user.id || ""));
      if (!id) continue;
      const username = normalizeWhitespace(String(user.username || "")).toLowerCase();
      const name = normalizeWhitespace(String(user.name || ""));
      usersById.set(id, {
        id,
        ...(username ? { username } : {}),
        ...(name ? { name } : {}),
      });
    }
  }

  return { tweetsById, allTweetsById, usersById };
}

async function enrichPostsFromXApi(posts: ParsedPost[]): Promise<ParsedPost[]> {
  if (!posts.length) return posts;

  // Always set a best-effort fallback type, even without X API.
  const fallbackTyped = posts.map((post) => ({
    ...post,
    contentType: inferContentType(post.sourceUri, post.text),
  }));

  const bearerToken = normalizeWhitespace(process.env.X_BEARER_TOKEN || "");
  if (!bearerToken) {
    return fallbackTyped;
  }

  const ids = Array.from(
    new Set(
      fallbackTyped
        .map((post) => normalizeWhitespace(post.statusId))
        .filter((id) => /^\d+$/.test(id))
    )
  );

  if (!ids.length) return fallbackTyped;

  const baseUrl = normalizeWhitespace(process.env.X_MONITOR_X_API_ORIGIN || "https://api.x.com").replace(
    /\/$/,
    ""
  );
  let tweetsById = new Map<string, Record<string, unknown>>();
  let allTweetsById = new Map<string, Record<string, unknown>>();
  let usersById = new Map<string, { id: string; username?: string; name?: string }>();
  try {
    const fetchResult = await fetchTweetsByIdsFromXApi(ids, { bearerToken, baseUrl });
    tweetsById = fetchResult.tweetsById;
    allTweetsById = fetchResult.allTweetsById;
    usersById = fetchResult.usersById;
  } catch (error) {
    console.warn("X API enrichment unavailable for monitor run; using fallback type inference.", {
      error: error instanceof Error ? error.message : String(error),
    });
    return fallbackTyped;
  }

  const fullArticleCache = new Map<string, { header: string; text: string } | null>();
  const enriched: ParsedPost[] = [];

  for (const post of fallbackTyped) {
    const tweet = tweetsById.get(post.statusId);
    if (!tweet) {
      const referencedStatuses = mergeReferencedStatuses(parseStatusLinksFromText(post.text));
      const heuristicInteraction = buildHeuristicInteractionFromText(post.text, referencedStatuses);
      enriched.push({
        ...post,
        ...(heuristicInteraction ? { interaction: heuristicInteraction } : {}),
        ...(referencedStatuses.length ? { referencedStatuses } : {}),
      });
      continue;
    }

    const built = buildTextFromXApiTweet(tweet);
    const createdAt = parseTwitterCreatedAt(String(tweet.created_at || ""));
    const contentCreatedAt = createdAt || post.contentCreatedAt;
    const date = contentCreatedAt ? contentCreatedAt.slice(0, 10) : post.date;

    if (!built) {
      enriched.push({
        ...post,
        date,
        contentCreatedAt,
        contentType:
          post.contentType === "article"
            ? "article"
            : inferContentType(post.sourceUri, post.text),
        interaction: buildInteractionFromTweet(tweet, [], usersById, allTweetsById),
      });
      continue;
    }

    let finalHeader = built.header || post.header;
    let finalText = built.text || post.text;
    const inferredType =
      built.contentType === "article"
        ? "article"
        : inferContentType(post.sourceUri, built.text || post.text);
    const referencedStatuses = mergeReferencedStatuses([
      ...extractReferencedStatusesFromTweet(tweet, post.statusId),
      ...parseStatusLinksFromText(built.text || post.text),
    ]);

    if (inferredType === "article") {
      const articleRestId = extractArticleRestIdFromTweet(tweet) || extractArticleRestIdFromText(finalText);
      if (shouldAttemptFullArticleFetch(finalText, articleRestId)) {
        if (!fullArticleCache.has(articleRestId)) {
          // Primary path: X API v2 tweet fields (article/note/entities/text).
          // Fallback path: X web entity/public page fetch by article rest id.
          const xApiCandidate = buildTextFromXApiTweet(tweet);
          if (xApiCandidate?.contentType === "article" && xApiCandidate.text.length > post.text.length + 40) {
            fullArticleCache.set(articleRestId, { header: xApiCandidate.header, text: xApiCandidate.text });
          } else {
            const fullArticle = articleRestId ? await fetchFullArticleByRestId(articleRestId) : null;
            fullArticleCache.set(articleRestId, fullArticle);
          }
        }
        const fullArticle = fullArticleCache.get(articleRestId) || null;
        if (fullArticle && fullArticle.text.length > finalText.length + 40) {
          finalHeader = fullArticle.header || finalHeader;
          finalText = fullArticle.text;
        }
      }
    }

    enriched.push({
      ...post,
      header: finalHeader,
      text: finalText,
      date,
      contentCreatedAt,
      contentType: inferredType === "article" ? "article" : "post",
      interaction: buildInteractionFromTweet(tweet, referencedStatuses, usersById, allTweetsById),
      ...(referencedStatuses.length ? { referencedStatuses } : {}),
    });
  }

  return enriched;
}

async function fetchReferencedOriginalPosts(params: {
  sourcePosts: ParsedPost[];
  sourceWatch: WatchAuthor;
  watchByHandle: Map<string, WatchAuthor>;
}): Promise<ParsedPost[]> {
  const { sourcePosts, sourceWatch, watchByHandle } = params;
  if (!sourcePosts.length) return [];

  const maxChainDepth = parsePositiveInt(process.env.X_REFERENCE_CHAIN_MAX_DEPTH || null, 8, 1, 20);
  const maxChainStatuses = parsePositiveInt(
    process.env.X_REFERENCE_CHAIN_MAX_STATUSES || null,
    500,
    1,
    2500
  );

  const byReferencedStatus = new Map<
    string,
    {
      handles: Set<string>;
      references: PostReferenceAttribution[];
      depth: number;
    }
  >();
  const pendingStatusIds = new Set<string>();
  const fetchedStatusIds = new Set<string>();
  const referencedTaskOnlyByStatus = new Map<string, ParsedPost>();

  const queueReferencedStatus = (params: {
    statusId: string;
    depth: number;
    hintedHandle?: string;
    reference: PostReferenceAttribution;
  }): void => {
    const statusId = normalizeWhitespace(params.statusId);
    if (!/^\d+$/.test(statusId)) return;
    if (fetchedStatusIds.has(statusId)) return;
    const existing = byReferencedStatus.get(statusId);
    if (!existing) {
      byReferencedStatus.set(statusId, {
        handles: new Set<string>(),
        references: [params.reference],
        depth: params.depth,
      });
    } else {
      existing.references.push(params.reference);
      if (params.depth < existing.depth) existing.depth = params.depth;
    }
    if (params.hintedHandle) {
      byReferencedStatus.get(statusId)?.handles.add(params.hintedHandle.toLowerCase());
    }
    pendingStatusIds.add(statusId);
  };

  for (const post of sourcePosts) {
    const referencedStatuses = mergeReferencedStatuses([
      ...(post.referencedStatuses || []),
      ...parseStatusLinksFromText(post.text),
    ]);
    for (const referenced of referencedStatuses) {
      const referencedStatusId = normalizeWhitespace(referenced.statusId);
      if (!referencedStatusId || referencedStatusId === post.statusId) continue;
      queueReferencedStatus({
        statusId: referencedStatusId,
        depth: 1,
        hintedHandle: referenced.handle,
        reference: {
          author: sourceWatch.author,
          handle: sourceWatch.handle.toLowerCase(),
          sourceUri: post.sourceUri,
          statusId: post.statusId,
        },
      });
    }
  }

  if (!pendingStatusIds.size) return [];

  const bearerToken = normalizeWhitespace(process.env.X_BEARER_TOKEN || "");
  if (!bearerToken) return [];
  const baseUrl = normalizeWhitespace(process.env.X_MONITOR_X_API_ORIGIN || "https://api.x.com").replace(
    /\/$/,
    ""
  );

  while (pendingStatusIds.size > 0 && fetchedStatusIds.size < maxChainStatuses) {
    const remainingCapacity = maxChainStatuses - fetchedStatusIds.size;
    const ids = Array.from(pendingStatusIds)
      .filter((id) => /^\d+$/.test(id))
      .slice(0, Math.max(0, remainingCapacity));
    if (!ids.length) break;
    for (const id of ids) pendingStatusIds.delete(id);

    let fetched:
      | {
          tweetsById: Map<string, Record<string, unknown>>;
          allTweetsById: Map<string, Record<string, unknown>>;
          usersById: Map<string, { id: string; username?: string; name?: string }>;
        }
      | null = null;
    try {
      fetched = await fetchTweetsByIdsFromXApi(ids, { bearerToken, baseUrl });
    } catch (error) {
      console.warn("X API referenced-post fetch failed; skipping referenced traversal for this run.", {
        error: error instanceof Error ? error.message : String(error),
      });
      break;
    }
    if (!fetched) break;

    for (const statusId of ids) {
      fetchedStatusIds.add(statusId);
      const tweet = fetched.tweetsById.get(statusId);
      if (!tweet) continue;

      const built = buildTextFromXApiTweet(tweet);
      if (!built) continue;

      const bucket = byReferencedStatus.get(statusId);
      if (!bucket) continue;

      const authorId = normalizeWhitespace(String(tweet.author_id || ""));
      const user = authorId ? fetched.usersById.get(authorId) : undefined;
      const handleFromUser = normalizeWhitespace(String(user?.username || "")).toLowerCase();
      const handleFromRef = Array.from(bucket.handles.values())[0] || "";
      const resolvedHandle = handleFromUser || handleFromRef;
      const mappedWatch = resolvedHandle ? watchByHandle.get(resolvedHandle.toLowerCase()) : undefined;
      const fallbackAuthor =
        normalizeWhitespace(String(user?.name || "")) || resolvedHandle || `x-user-${statusId}`;
      const targetWatch: WatchAuthor = mappedWatch || {
        author: fallbackAuthor,
        handle: resolvedHandle,
        company: "",
      };
      const sourceUri = resolvedHandle
        ? `https://x.com/${resolvedHandle}/status/${statusId}`
        : `https://x.com/i/status/${statusId}`;
      const contentCreatedAt =
        parseTwitterCreatedAt(String(tweet.created_at || "")) ||
        statusIdToIso(statusId);
      const text = built.text;

      // Referenced chain posts are only task candidates when author is not targeted.
      if (!mappedWatch) {
        const references = mergeReferenceAttributions(bucket.references);
        const existing = referencedTaskOnlyByStatus.get(statusId);
        if (!existing) {
          referencedTaskOnlyByStatus.set(statusId, {
            statusId,
            sourceUri,
            text,
            header: built.header || truncateToHeader(text),
            date: contentCreatedAt.slice(0, 10),
            contentCreatedAt,
            contentType: built.contentType === "article" ? "article" : inferContentType(sourceUri, text),
            canonicalSource: false,
            interaction: buildInteractionFromTweet(tweet, [], fetched.usersById, fetched.allTweetsById),
            referenceIngestOnly: true,
            referenceTaskOnly: true,
            references,
            targetWatch,
          });
        } else {
          existing.references = mergeReferenceAttributions([...(existing.references || []), ...references]);
        }
      }

      if (bucket.depth >= maxChainDepth) continue;
      const referencedStatuses = mergeReferencedStatuses([
        ...extractReferencedStatusesFromTweet(tweet, statusId),
        ...parseStatusLinksFromText(text),
      ]);
      const attributionHandle = normalizeWhitespace(targetWatch.handle).toLowerCase();
      const attributionAuthor = normalizeWhitespace(targetWatch.author) || attributionHandle || "reference";
      for (const referenced of referencedStatuses) {
        const referencedStatusId = normalizeWhitespace(referenced.statusId);
        if (!referencedStatusId || referencedStatusId === statusId) continue;
        queueReferencedStatus({
          statusId: referencedStatusId,
          depth: bucket.depth + 1,
          hintedHandle: referenced.handle,
          reference: {
            author: attributionAuthor,
            handle: attributionHandle,
            sourceUri,
            statusId,
          },
        });
      }
    }
  }

  return Array.from(referencedTaskOnlyByStatus.values());
}

async function readJsonFile<T>(relativePath: string): Promise<T> {
  const absolutePath = join(process.cwd(), relativePath);
  const raw = await readFile(absolutePath, "utf-8");
  return JSON.parse(raw) as T;
}

async function loadJsonWithFallback<T>(relativePath: string, fallback: T): Promise<T> {
  try {
    return await readJsonFile<T>(relativePath);
  } catch {
    return fallback;
  }
}

async function loadWatchlist(): Promise<WatchAuthor[]> {
  const [ingestionReport, managedAuthors] = await Promise.all([
    loadJsonWithFallback<IngestionReport>(
      "data/reports/ingestion-report.json",
      fallbackIngestionReport as IngestionReport
    ),
    loadManagedWatchAuthors(),
  ]);

  const selectedAuthors =
    process.env.AUTOMATION_WATCH_AUTHORS?.split(",")
      .map((value) => value.trim())
      .filter(Boolean) ?? [];

  const selectedSet = new Set(selectedAuthors.map((value) => value.toLowerCase()));
  const companyByAuthor = new Map<string, string>();
  for (const row of ingestionReport.authors || []) {
    const normalizedAuthor = row.author.trim().toLowerCase();
    if (!normalizedAuthor) continue;
    companyByAuthor.set(normalizedAuthor, row.companies?.[0] || "");
  }

  const byHandle = new Map<string, WatchAuthor>();
  for (const row of managedAuthors) {
    if (/test|temporal|deploy/i.test(row.author)) continue;
    if (selectedSet.size > 0 && !selectedSet.has(row.author.toLowerCase())) continue;
    if (!row.handle) continue;

    const normalizedHandle = row.handle.toLowerCase();
    if (byHandle.has(normalizedHandle)) continue;

    byHandle.set(normalizedHandle, {
      author: row.author,
      handle: row.handle,
      company: row.company || companyByAuthor.get(row.author.trim().toLowerCase()) || "",
    });
  }

  return [...byHandle.values()].sort((a, b) => a.author.localeCompare(b.author));
}

async function loadBlobJsonByPath<T>(pathname: string): Promise<T | null> {
  let url = "";
  try {
    const metadata = BLOB_TOKEN
      ? await head(pathname, { token: BLOB_TOKEN })
      : await head(pathname);
    url = metadata.url;
  } catch {
    try {
      const metadata = await head(pathname);
      url = metadata.url;
    } catch {
      return null;
    }
  }

  try {
    const response = await fetchWithTimeout(url, { cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

async function saveBlobJsonAtPath(pathname: string, value: unknown): Promise<string> {
  const blob = await put(pathname, JSON.stringify(value), {
    ...(BLOB_TOKEN ? { token: BLOB_TOKEN } : {}),
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
  return blob.pathname;
}

async function acquireMonitorRunLock(params: {
  owner: string;
  startedAt: string;
  dryRun: boolean;
  forceRun: boolean;
  authorFilter: string;
  ttlSeconds: number;
}): Promise<
  | { acquired: true; lock: { owner: string; expiresAt: string } }
  | { acquired: false; reason: string; lock?: { owner: string; expiresAt: string } }
> {
  const result = await acquireMonitorRunLockInDb({
    owner: params.owner,
    startedAt: params.startedAt,
    dryRun: params.dryRun,
    forceRun: params.forceRun,
    authorFilter: params.authorFilter,
    ttlSeconds: params.ttlSeconds,
  });
  if (result.acquired) {
    return {
      acquired: true,
      lock: {
        owner: result.lock.owner,
        expiresAt: result.lock.expiresAt,
      },
    };
  }
  return {
    acquired: false,
    reason: result.lock ? "lock-held" : "lock-unavailable",
    ...(result.lock
      ? {
          lock: {
            owner: result.lock.owner,
            expiresAt: result.lock.expiresAt,
          },
        }
      : {}),
  };
}

async function releaseMonitorRunLock(owner: string): Promise<void> {
  await releaseMonitorRunLockInDb(owner);
}

function normalizeMonitorState(saved: MonitorState | null | undefined): MonitorState {
  if (saved && saved.version === 1) {
    if (!saved.asanaTaskedSourceUrisByHandle || typeof saved.asanaTaskedSourceUrisByHandle !== "object") {
      saved.asanaTaskedSourceUrisByHandle = {};
    }
    if (!saved.asanaTaskedStatusIdsByHandle || typeof saved.asanaTaskedStatusIdsByHandle !== "object") {
      saved.asanaTaskedStatusIdsByHandle = {};
    }
    return saved;
  }

  return {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    cursor: 0,
    lastSeenStatusIdByHandle: {},
    asanaTaskedSourceUrisByHandle: {},
    asanaTaskedStatusIdsByHandle: {},
  };
}

async function loadState(): Promise<MonitorState> {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Monitor state is Postgres-backed. Set POSTGRES_URL_NON_POOLING, DATABASE_URL_UNPOOLED, POSTGRES_URL, or DATABASE_URL."
    );
  }
  const saved = await loadMonitorStateFromDb<MonitorState>(MONITOR_STATE_KEY);
  return normalizeMonitorState(saved);
}

async function saveMonitorState(state: MonitorState): Promise<string> {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Monitor state is Postgres-backed. Set POSTGRES_URL_NON_POOLING, DATABASE_URL_UNPOOLED, POSTGRES_URL, or DATABASE_URL."
    );
  }
  await saveMonitorStateToDb(MONITOR_STATE_KEY, state);
  return DB_STATE_PATH;
}

async function persistMonitorRun(
  runKey: string,
  summary: JsonObject & {
    startedAt: string;
    finishedAt: string;
  }
): Promise<{ runId: string; runPath: string }> {
  const record = await saveMonitorRunToDb({
    runKey,
    startedAt: summary.startedAt,
    finishedAt: summary.finishedAt,
    summary,
  });
  return {
    runId: record.id,
    runPath: `${DB_RUNS_PREFIX}/${record.id}`,
  };
}

async function fetchLatestPostsForAuthor(
  watch: WatchAuthor,
  maxPosts: number
): Promise<ParsedPost[]> {
  const expectedHandle = watch.handle.toLowerCase();
  const origin = process.env.X_MONITOR_TWSTALKER_ORIGIN || "https://twstalker.com";
  const url = `${origin.replace(/\/$/, "")}/${encodeURIComponent(watch.handle)}`;

  const parseTwStalkerHtml = (html: string): ParsedPost[] => {
    const $ = load(html);
    const posts: ParsedPost[] = [];
    $("#tweets-tabs > .activity-posts").each((_, element) => {
      const wrapper = $(element);
      const statusHref =
        wrapper.find(".user-text3 span a[href*='/status/']").first().attr("href") ||
        wrapper.find("a[href*='/status/']").first().attr("href") ||
        "";
      const statusId = extractStatusId(statusHref);
      if (!statusId) return;

      const hrefHandleMatch = statusHref.match(/\/([^/]+)\/status\/\d+/);
      const authorHandleText = wrapper.find(".user-text3 h4 span").first().text();
      const parsedHandle = hrefHandleMatch
        ? handleFromText(hrefHandleMatch[1] || "")
        : handleFromText(authorHandleText);
      if (!parsedHandle || parsedHandle !== expectedHandle) return;

      const text = normalizeWhitespace(
        wrapper.find(".activity-descp > p").first().text() ||
          wrapper.find(".activity-descp").first().text()
      );
      if (text.length < 2) return;

      const contentCreatedAt = statusIdToIso(statusId);
      const date = contentCreatedAt.slice(0, 10);
      posts.push({
        statusId,
        sourceUri: `https://x.com/${expectedHandle}/status/${statusId}`,
        text,
        header: truncateToHeader(text),
        date,
        contentCreatedAt,
        contentType: inferContentType(`https://x.com/${expectedHandle}/status/${statusId}`, text),
        canonicalSource: true,
      });
    });
    return posts;
  };

  const parseJinaMarkdownFallback = (markdown: string): ParsedPost[] => {
    const lines = markdown.split(/\r?\n/);
    const statusHeaderPattern = new RegExp(
      String.raw`^\[####\s+.+@${expectedHandle}\]`,
      "i"
    );

    const dedupeStatusIds = new Set<string>();
    const posts: ParsedPost[] = [];

    const isNoiseLine = (rawLine: string): boolean => {
      if (!rawLine) return true;
      if (/^\[!\[Image\s+\d+/i.test(rawLine)) return true;
      if (/^\[[0-9]+\]\(http/i.test(rawLine)) return true;
      if (/^\[View Details\]/i.test(rawLine)) return true;
      if (/^(Title:|URL Source:|Markdown Content:)/i.test(rawLine)) return true;
      if (/^(Tweets|Followers|Following|Likes|Load More)$/i.test(rawLine)) return true;
      if (/^(seconds?|minutes?|hours?|days?|weeks?)\s+ago$/i.test(rawLine)) return true;
      return false;
    };

    const normalizeCandidateText = (rawLine: string): string => {
      return normalizeWhitespace(markdownLinksToText(rawLine));
    };

    const extractNearbyText = (lineIndex: number): string => {
      for (let j = lineIndex + 1; j < Math.min(lines.length, lineIndex + 10); j += 1) {
        const candidateLine = lines[j].trim();
        if (!candidateLine) continue;
        if (/^\[####\s/i.test(candidateLine)) break;
        if (/^\[View Details\]/i.test(candidateLine)) break;
        if (isNoiseLine(candidateLine)) continue;

        const candidateText = normalizeCandidateText(candidateLine);
        if (candidateText.length < 2) continue;
        return candidateText;
      }
      return "";
    };

    const pushParsed = (statusId: string, text: string) => {
      if (dedupeStatusIds.has(statusId) || text.length < 2) return;
      dedupeStatusIds.add(statusId);
      const contentCreatedAt = statusIdToIso(statusId);
      posts.push({
        statusId,
        sourceUri: `https://x.com/${expectedHandle}/status/${statusId}`,
        text,
        header: truncateToHeader(text),
        date: contentCreatedAt.slice(0, 10),
        contentCreatedAt,
        contentType: inferContentType(`https://x.com/${expectedHandle}/status/${statusId}`, text),
        canonicalSource: true,
      });
    };

    // Primary markdown strategy: parse explicit status headers for this handle.
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line || !statusHeaderPattern.test(line)) continue;

      const statusId = extractStatusId(line);
      if (!statusId) continue;
      const text = extractNearbyText(i);
      pushParsed(statusId, text);

      if (posts.length >= maxPosts) break;
    }

    if (posts.length >= maxPosts) {
      return posts.slice(0, maxPosts);
    }

    // Secondary markdown strategy: parse any status links belonging to expected handle.
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;

      const statusLinkMatch = line.match(
        /\((https?:\/\/twstalker\.com\/([^/)]+)\/status\/\d+)\)/i
      );
      if (!statusLinkMatch) continue;

      const linkHandle = handleFromText(statusLinkMatch[2] || "");
      if (linkHandle !== expectedHandle) continue;

      const statusId = extractStatusId(statusLinkMatch[1] || "");
      if (!statusId) continue;

      const text = extractNearbyText(i);
      pushParsed(statusId, text);
      if (posts.length >= maxPosts) break;
    }

    return posts.slice(0, maxPosts);
  };

  const dedupeBySource = (posts: ParsedPost[]): ParsedPost[] => {
    const dedupeStatusIds = new Set<string>();
    const deduped: ParsedPost[] = [];
    for (const post of posts) {
      if (dedupeStatusIds.has(post.statusId)) continue;
      dedupeStatusIds.add(post.statusId);
      deduped.push(post);
      if (deduped.length >= maxPosts) break;
    }
    return deduped;
  };

  const fetchFromXApiTimeline = async (): Promise<ParsedPost[]> => {
    const bearerToken = normalizeWhitespace(process.env.X_BEARER_TOKEN || "");
    if (!bearerToken) return [];

    const baseUrl = normalizeWhitespace(process.env.X_MONITOR_X_API_ORIGIN || "https://api.x.com").replace(
      /\/$/,
      ""
    );
    const userAgent =
      "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)";

    const userResponse = await fetchWithTimeout(
      `${baseUrl}/2/users/by/username/${encodeURIComponent(expectedHandle)}?user.fields=id,username,name`,
      {
        headers: {
          authorization: `Bearer ${bearerToken}`,
          accept: "application/json",
          "user-agent": userAgent,
        },
        cache: "no-store",
      }
    );
    if (!userResponse.ok) {
      throw new Error(`X timeline user lookup HTTP ${userResponse.status}`);
    }
    const userJson = (await userResponse.json()) as {
      status?: number;
      detail?: string;
      data?: { id?: string };
    };
    if (typeof userJson.status === "number" && userJson.status >= 400) {
      const detail = normalizeWhitespace(String(userJson.detail || "X timeline user lookup failed"));
      throw new Error(`X timeline user lookup ${userJson.status}: ${detail}`);
    }
    const userId = normalizeWhitespace(String(userJson.data?.id || ""));
    if (!userId) return [];

    const maxResults = Math.min(Math.max(maxPosts, 5), 100);
    const query = new URLSearchParams({
      max_results: String(maxResults),
      exclude: "retweets",
      "tweet.fields": X_V2_TWEET_FIELDS,
      expansions: X_V2_TWEET_EXPANSIONS,
      "user.fields": "id,name,username",
    });
    const timelineResponse = await fetchWithTimeout(`${baseUrl}/2/users/${userId}/tweets?${query.toString()}`, {
      headers: {
        authorization: `Bearer ${bearerToken}`,
        accept: "application/json",
        "user-agent": userAgent,
      },
      cache: "no-store",
    });
    if (!timelineResponse.ok) {
      throw new Error(`X timeline fetch HTTP ${timelineResponse.status}`);
    }
    const timelineJson = (await timelineResponse.json()) as XApiTweetsByIdsResponse;
    if (typeof timelineJson.status === "number" && timelineJson.status >= 400) {
      const detail = normalizeWhitespace(String(timelineJson.detail || timelineJson.title || "X timeline failed"));
      throw new Error(`X timeline ${timelineJson.status}: ${detail}`);
    }

    const posts: ParsedPost[] = [];
    const seen = new Set<string>();
    for (const tweet of timelineJson.data || []) {
      const statusId = normalizeWhitespace(String(tweet.id || ""));
      if (!/^\d+$/.test(statusId) || seen.has(statusId)) continue;
      seen.add(statusId);

      const built = buildTextFromXApiTweet(tweet);
      const fallbackText = normalizeParagraphWhitespace(String(tweet.text || ""));
      const text = normalizeParagraphWhitespace(built?.text || fallbackText);
      if (text.length < 2) continue;

      const createdAt =
        parseTwitterCreatedAt(String(tweet.created_at || "")) ||
        statusIdToIso(statusId);

      posts.push({
        statusId,
        sourceUri: `https://x.com/${expectedHandle}/status/${statusId}`,
        text,
        header: built?.header || truncateToHeader(text),
        date: createdAt.slice(0, 10),
        contentCreatedAt: createdAt,
        contentType:
          built?.contentType === "article"
            ? "article"
            : inferContentType(`https://x.com/${expectedHandle}/status/${statusId}`, text),
        canonicalSource: false,
      });

      if (posts.length >= maxPosts) break;
    }

    return posts;
  };

  let cachedXApiTimelinePosts: ParsedPost[] | null = null;
  let xApiTimelineError = "";
  const getXApiTimelinePosts = async (): Promise<ParsedPost[]> => {
    if (cachedXApiTimelinePosts) return cachedXApiTimelinePosts;
    try {
      cachedXApiTimelinePosts = dedupeBySource(await fetchFromXApiTimeline());
      if (cachedXApiTimelinePosts.length === 0) {
        xApiTimelineError = "X API timeline parsed 0 posts";
      }
    } catch (error) {
      xApiTimelineError = error instanceof Error ? error.message : String(error);
      cachedXApiTimelinePosts = [];
    }
    return cachedXApiTimelinePosts;
  };

  let primaryError = "";
  try {
    const response = await fetchWithTimeout(url, {
      headers: {
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
        accept: "text/html,application/xhtml+xml",
      },
      cache: "no-store",
    });

    if (response.ok) {
      const html = await response.text();
      const parsed = dedupeBySource(parseTwStalkerHtml(html));
      if (parsed.length > 0) {
        const xApiTimelinePosts = await getXApiTimelinePosts();
        const merged = dedupeBySource([...xApiTimelinePosts, ...parsed]).slice(0, maxPosts);
        return await enrichPostsFromXApi(merged);
      }
    } else if (![403, 429].includes(response.status)) {
      primaryError = `Primary fetch HTTP ${response.status}`;
    }
  } catch (error) {
    primaryError = error instanceof Error ? error.message : String(error);
  }

  const fallbackUrl = `https://r.jina.ai/http://twstalker.com/${encodeURIComponent(watch.handle)}`;
  let fallbackError = "";
  try {
    const fallbackResponse = await fetchWithTimeout(fallbackUrl, {
      headers: {
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
        accept: "text/plain,text/markdown,*/*",
      },
      cache: "no-store",
    });

    if (!fallbackResponse.ok) {
      fallbackError = `Fallback fetch HTTP ${fallbackResponse.status}`;
    } else {
      const fallbackMarkdown = await fallbackResponse.text();
      const fallbackPosts = dedupeBySource(parseJinaMarkdownFallback(fallbackMarkdown));
      if (fallbackPosts.length > 0) {
        const xApiTimelinePosts = await getXApiTimelinePosts();
        const merged = dedupeBySource([...xApiTimelinePosts, ...fallbackPosts]).slice(0, maxPosts);
        return await enrichPostsFromXApi(merged);
      }
      fallbackError = "Fallback parsed 0 posts";
    }
  } catch (error) {
    fallbackError = error instanceof Error ? error.message : String(error);
  }

  const xApiPosts = await getXApiTimelinePosts();
  if (xApiPosts.length > 0) {
    return await enrichPostsFromXApi(xApiPosts.slice(0, maxPosts));
  }

  console.warn(
    `No parseable posts for @${watch.handle}; returning empty list.`,
    JSON.stringify({ primaryError, fallbackError, xApiTimelineError })
  );
  return [];
}

async function loadAuthorSourceUriSet(authorNormalized: string): Promise<Set<string>> {
  const safeAuthorNormalized = normalizeAuthorForBlobPath(authorNormalized);
  const prefix = `investors/${safeAuthorNormalized}/`;
  const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
  let cursor: string | undefined = undefined;

  while (true) {
    let page: Awaited<ReturnType<typeof list>> | null = null;
    try {
      page = BLOB_TOKEN
        ? await list({ token: BLOB_TOKEN, prefix, limit: 1000, cursor })
        : await list({ prefix, limit: 1000, cursor });
    } catch {
      page = await list({ prefix, limit: 1000, cursor });
    }
    blobs.push(...page.blobs);
    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }

  const sourceUris = new Set<string>();
  for (const blob of blobs) {
    try {
      const record = await getBlobJson<{ sourceUri?: string }>(blob.pathname);
      const sourceUri = normalizeWhitespace(record?.sourceUri || "").toLowerCase();
      if (sourceUri) sourceUris.add(sourceUri);
    } catch {
      // ignore malformed records
    }
  }

  return sourceUris;
}

function splitArticleParagraphs(text: string, maxParagraphs = 200): string[] {
  const normalized = String(text || "").replace(/\r/g, "\n").replace(/\u00a0/g, " ").trim();
  if (!normalized) return [];

  // Strict mode: only treat blank-line boundaries as paragraph breaks.
  const paragraphs = normalized
    .split(/\n\s*\n+/)
    .map((block) => normalizeParagraphWhitespace(block).replace(/\n+/g, " ").trim())
    .filter(Boolean);

  if (paragraphs.length > 1) {
    return paragraphs.slice(0, maxParagraphs);
  }

  const singleParagraph = normalizeParagraphWhitespace(normalized).replace(/\n+/g, " ").trim();
  return singleParagraph ? [singleParagraph] : [];
}

function centroidSegmentTypesForAuthor(authorNormalized: string): Array<"post_full" | "article_full"> {
  const normalized = normalizeAuthor(normalizeWhitespace(authorNormalized));
  return normalized === SOOFI_AUTHOR_NORMALIZED
    ? SOOFI_CENTROID_SEGMENT_TYPES
    : DEFAULT_CENTROID_SEGMENT_TYPES;
}

function isCentroidSegmentTypeForAuthor(
  authorNormalized: string,
  segmentType: "post_full" | "article_full" | "article_paragraph"
): segmentType is "post_full" | "article_full" {
  const allowedSegmentTypes = centroidSegmentTypesForAuthor(authorNormalized);
  return (
    segmentType === "article_full" ||
    (segmentType === "post_full" && allowedSegmentTypes.includes("post_full"))
  );
}

function parseCentroidRecord(
  value: AuthorCentroidRecord | null,
  expectedDimensions: number
): { count: number; centroid: number[] } | null {
  if (!value) return null;
  const count = Number.parseInt(String(value.count || ""), 10);
  if (!Number.isFinite(count) || count <= 0) return null;
  if (!Array.isArray(value.centroid) || value.centroid.length !== expectedDimensions) return null;
  const centroid = value.centroid.map((row) => Number(row));
  if (centroid.some((row) => !Number.isFinite(row))) return null;
  return { count, centroid };
}

function buildUpdatedCentroid(existing: { count: number; centroid: number[] } | null, embedding: number[]): {
  count: number;
  centroid: number[];
} {
  if (!existing) {
    return {
      count: 1,
      centroid: [...embedding],
    };
  }
  const nextCount = existing.count + 1;
  const centroid = embedding.map(
    (value, index) => (existing.centroid[index] * existing.count + value) / nextCount
  );
  return {
    count: nextCount,
    centroid,
  };
}

async function updateAuthorCentroid(params: {
  authorNormalized: string;
  author: string;
  company: string;
  sourceUri: string;
  indexedAt: string;
  indexedAtTs: number;
  embedding: number[];
}): Promise<void> {
  const {
    authorNormalized,
    author,
    company,
    sourceUri,
    indexedAt,
    indexedAtTs,
    embedding,
  } = params;
  if (!embedding.length) return;
  const centroidSegmentTypes = centroidSegmentTypesForAuthor(authorNormalized);

  const centroidBlobPath = `investors/${authorNormalized}/_centroid.json`;
  const existingRaw = await loadBlobJsonByPath<AuthorCentroidRecord>(centroidBlobPath);
  const existing = parseCentroidRecord(existingRaw, embedding.length);
  const next = buildUpdatedCentroid(existing, embedding);

  const payload: AuthorCentroidRecord = {
    version: 1,
    authorNormalized,
    author,
    company: company || undefined,
    count: next.count,
    embeddingDimensions: next.centroid.length,
    centroid: next.centroid,
    segmentTypes: [...centroidSegmentTypes],
    lastSourceUri: sourceUri || undefined,
    updatedAt: indexedAt,
    updatedAtTs: indexedAtTs,
  };

  await saveBlobJsonAtPath(centroidBlobPath, payload);
  await upsertInvestorVector({
    id: centroidBlobPath,
    embedding: next.centroid,
    metadata: {
      blobKey: centroidBlobPath,
      authorNormalized,
      company: company || undefined,
      contentType: "author",
      segmentType: "author_centroid",
      title: `${author} centroid`,
      sourceUri: sourceUri || undefined,
      createdAt: indexedAt,
      createdAtTs: indexedAtTs,
      kind: "author_centroid",
      sourceCount: next.count,
      segmentTypes: [...centroidSegmentTypes],
    },
  });
}

async function ingestSegmentIntoRag(params: {
  post: ParsedPost;
  watch: WatchAuthor;
  authorNormalized: string;
  indexedAt: string;
  indexedAtTs: number;
  contentType: "post" | "article";
  segmentType: "post_full" | "article_full" | "article_paragraph";
  segmentIndex?: number;
  segmentCount?: number;
  content: string;
  title: string;
  references?: PostReferenceAttribution[];
}): Promise<void> {
  const {
    post,
    watch,
    authorNormalized,
    indexedAt,
    indexedAtTs,
    contentType,
    segmentType,
    segmentIndex,
    segmentCount,
    content,
    title,
    references,
  } = params;

  const dateTs = Date.parse(`${post.date}T00:00:00.000Z`);
  const contentCreatedAtTs = Date.parse(post.contentCreatedAt);
  const textToEmbed = title ? `${title}\n\n${content}` : content;
  const embedding = await embedQuery(textToEmbed);

  const blobPath =
    segmentType === "article_full"
      ? `investors/${authorNormalized}/article-full`
      : segmentType === "article_paragraph"
        ? `investors/${authorNormalized}/article-paragraph`
        : `investors/${authorNormalized}/post`;

  const blobContent = {
    content,
    author: watch.author,
    company: watch.company || undefined,
    date: post.date,
    dateTs,
    contentCreatedAt: post.contentCreatedAt,
    contentCreatedAtTs,
    title,
    authors: [watch.author],
    contentType,
    segmentType,
    segmentIndex,
    segmentCount,
    sourceUri: post.sourceUri,
    interactionType: post.interaction?.type || undefined,
    interactionParentStatusId: post.interaction?.parentStatusId || undefined,
    interactionParentAuthorHandle: post.interaction?.parentAuthorHandle || undefined,
    interactionConversationId: post.interaction?.conversationId || undefined,
    interactionInReplyToUserId: post.interaction?.inReplyToUserId || undefined,
    interactionReferencedStatusIds: post.interaction?.referencedStatusIds || undefined,
    interactionDetectionMethod: post.interaction?.detectionMethod || undefined,
    references: references && references.length ? references : undefined,
    referencedByAuthors:
      references && references.length
        ? Array.from(new Set(references.map((row) => row.author).filter(Boolean)))
        : undefined,
    referencedByHandles:
      references && references.length
        ? Array.from(new Set(references.map((row) => row.handle).filter(Boolean)))
        : undefined,
    ingestMode: post.referenceIngestOnly ? "referenced" : "direct",
    createdAt: indexedAt,
    createdAtTs: indexedAtTs,
    kind: segmentType,
  };

  const blob = await putBlobJson(blobPath, blobContent);

  try {
    await upsertInvestorVector({
      id: blob.pathname,
      embedding,
      metadata: {
        blobKey: blob.pathname,
        authorNormalized,
        company: watch.company || undefined,
        date: post.date,
        dateTs,
        contentCreatedAt: post.contentCreatedAt,
        contentCreatedAtTs,
        contentType,
        segmentType,
        segmentIndex,
        segmentCount,
        title,
        sourceUri: post.sourceUri,
        interactionType: post.interaction?.type || undefined,
        interactionParentStatusId: post.interaction?.parentStatusId || undefined,
        interactionParentAuthorHandle: post.interaction?.parentAuthorHandle || undefined,
        interactionConversationId: post.interaction?.conversationId || undefined,
        interactionInReplyToUserId: post.interaction?.inReplyToUserId || undefined,
        interactionReferencedStatusIds: post.interaction?.referencedStatusIds || undefined,
        interactionDetectionMethod: post.interaction?.detectionMethod || undefined,
        references: references && references.length ? references : undefined,
        referencedByAuthors:
          references && references.length
            ? Array.from(new Set(references.map((row) => row.author).filter(Boolean)))
            : undefined,
        referencedByHandles:
          references && references.length
            ? Array.from(new Set(references.map((row) => row.handle).filter(Boolean)))
            : undefined,
        ingestMode: post.referenceIngestOnly ? "referenced" : "direct",
        createdAt: indexedAt,
        createdAtTs: indexedAtTs,
        kind: segmentType,
      },
    });
  } catch (error) {
    await deleteBlobJson(blob.url).catch(() => undefined);
    throw error;
  }

  if (isCentroidSegmentTypeForAuthor(authorNormalized, segmentType)) {
    try {
      await updateAuthorCentroid({
        authorNormalized,
        author: watch.author,
        company: watch.company || "",
        sourceUri: post.sourceUri,
        indexedAt,
        indexedAtTs,
        embedding,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        `[x-monitor] failed to update centroid for ${watch.author} (${authorNormalized}): ${message}`
      );
    }
  }
}

async function ingestPostIntoRag(post: ParsedPost, watch: WatchAuthor): Promise<void> {
  const authorNormalized = normalizeAuthorForBlobPath(watch.author, post.statusId);
  const indexedAt = new Date().toISOString();
  const indexedAtTs = Date.parse(indexedAt);
  const contentType = post.contentType || inferContentType(post.sourceUri, post.text);

  if (contentType === "article") {
    const paragraphs = splitArticleParagraphs(post.text);
    const paragraphRows = paragraphs.length ? paragraphs : [normalizeParagraphWhitespace(post.text)].filter(Boolean);
    const segmentCount = paragraphRows.length || 1;

    await ingestSegmentIntoRag({
      post,
      watch,
      authorNormalized,
      indexedAt,
      indexedAtTs,
      contentType: "article",
      segmentType: "article_full",
      segmentCount,
      content: post.text,
      title: post.header,
      references: post.references,
    });

    for (let index = 0; index < paragraphRows.length; index += 1) {
      await ingestSegmentIntoRag({
        post,
        watch,
        authorNormalized,
        indexedAt,
        indexedAtTs,
        contentType: "article",
        segmentType: "article_paragraph",
        segmentIndex: index + 1,
        segmentCount,
        content: paragraphRows[index],
        title: post.header,
        references: post.references,
      });
    }
    return;
  }

  await ingestSegmentIntoRag({
    post,
    watch,
    authorNormalized,
    indexedAt,
    indexedAtTs,
    contentType: "post",
    segmentType: "post_full",
    segmentIndex: 1,
    segmentCount: 1,
    content: normalizeParagraphWhitespace(post.text),
    title: post.header,
    references: post.references,
  });
}

async function getSoofiContextMatches(
  postText: string,
  topK: number
): Promise<SoofiContextMatch[]> {
  const contextContentTypeScope = parseSoofiContextContentTypeScope(
    process.env.AUTOMATION_SOOFI_CONTEXT_CONTENT_TYPE
  );
  const contextSegmentTypeScope = parseSoofiContextSegmentTypeScope(
    process.env.AUTOMATION_SOOFI_CONTEXT_SEGMENT_TYPE
  );
  const embedding = await embedQuery(postText);
  const vectorResults = await queryInvestorVector({
    embedding,
    authorNormalized: "soofisafavi",
    contentType: contextContentTypeScope === "all" ? undefined : contextContentTypeScope,
    segmentType: contextSegmentTypeScope === "all" ? undefined : contextSegmentTypeScope,
    topK,
  });

  const matches: SoofiContextMatch[] = [];
  for (const result of vectorResults) {
    try {
      const blob = await getBlobJson<{
        content?: string;
        sourceUri?: string;
        title?: string;
        contentType?: string;
        segmentType?: string;
        segmentIndex?: number;
        segmentCount?: number;
        date?: string;
        contentCreatedAt?: string;
      }>(
        result.metadata.blobKey
      );
      const content = normalizeWhitespace(blob?.content || "");
      const blobContentType = String(blob?.contentType || "").toLowerCase();
      const metadataContentType = String(result.metadata.contentType || "").toLowerCase();
      const contentType =
        blobContentType === "article" || blobContentType === "post"
          ? blobContentType
          : metadataContentType === "article" || metadataContentType === "post"
            ? metadataContentType
            : undefined;
      const blobSegmentType = String(blob?.segmentType || "").toLowerCase();
      const metadataSegmentType = String(result.metadata.segmentType || "").toLowerCase();
      const segmentType =
        blobSegmentType === "post_full" ||
        blobSegmentType === "article_full" ||
        blobSegmentType === "article_paragraph"
          ? blobSegmentType
          : metadataSegmentType === "post_full" ||
              metadataSegmentType === "article_full" ||
              metadataSegmentType === "article_paragraph"
            ? metadataSegmentType
            : undefined;
      const date = normalizeWhitespace(
        String(blob?.date || result.metadata.date || "")
      );
      const contentCreatedAt = normalizeWhitespace(
        String(blob?.contentCreatedAt || result.metadata.contentCreatedAt || "")
      );
      matches.push({
        score: result.score,
        sourceUri: blob?.sourceUri,
        title: blob?.title,
        contentType,
        segmentType,
        segmentIndex: Number.isFinite(Number(blob?.segmentIndex))
          ? Number(blob?.segmentIndex)
          : Number.isFinite(Number(result.metadata.segmentIndex))
            ? Number(result.metadata.segmentIndex)
            : undefined,
        segmentCount: Number.isFinite(Number(blob?.segmentCount))
          ? Number(blob?.segmentCount)
          : Number.isFinite(Number(result.metadata.segmentCount))
            ? Number(result.metadata.segmentCount)
            : undefined,
        date: date || undefined,
        contentCreatedAt: contentCreatedAt || undefined,
        contentSnippet: content.slice(0, 300),
      });
    } catch {
      const metadataContentType = String(result.metadata.contentType || "").toLowerCase();
      const contentType =
        metadataContentType === "article" || metadataContentType === "post"
          ? metadataContentType
          : undefined;
      const metadataSegmentType = String(result.metadata.segmentType || "").toLowerCase();
      const segmentType =
        metadataSegmentType === "post_full" ||
        metadataSegmentType === "article_full" ||
        metadataSegmentType === "article_paragraph"
          ? metadataSegmentType
          : undefined;
      const date = normalizeWhitespace(String(result.metadata.date || ""));
      const contentCreatedAt = normalizeWhitespace(String(result.metadata.contentCreatedAt || ""));
      matches.push({
        score: result.score,
        sourceUri: result.metadata.sourceUri as string | undefined,
        title: result.metadata.title as string | undefined,
        contentType,
        segmentType,
        segmentIndex: Number.isFinite(Number(result.metadata.segmentIndex))
          ? Number(result.metadata.segmentIndex)
          : undefined,
        segmentCount: Number.isFinite(Number(result.metadata.segmentCount))
          ? Number(result.metadata.segmentCount)
          : undefined,
        date: date || undefined,
        contentCreatedAt: contentCreatedAt || undefined,
        contentSnippet: "",
      });
    }
  }

  return matches;
}

function buildContextBlock(contextMatches: SoofiContextMatch[]): string {
  return contextMatches
    .map((match, index) => {
      return [
        `Match ${index + 1} (score ${match.score.toFixed(4)}):`,
        match.contentType ? `Content Type: ${match.contentType}` : "Content Type: (unknown)",
        match.segmentType
          ? `Segment Type: ${match.segmentType}${
              match.segmentIndex
                ? ` (${match.segmentIndex}${match.segmentCount ? `/${match.segmentCount}` : ""})`
                : ""
            }`
          : "Segment Type: (unknown)",
        match.contentCreatedAt
          ? `Posted At: ${match.contentCreatedAt}`
          : match.date
            ? `Date: ${match.date}`
            : "Date: (unknown)",
        match.title ? `Title: ${match.title}` : "Title: (none)",
        match.sourceUri ? `Source: ${match.sourceUri}` : "Source: (none)",
        `Snippet: ${match.contentSnippet || "(none)"}`,
      ].join("\n");
    })
    .join("\n\n");
}

function buildFixedDraftPrompt(params: {
  watch: WatchAuthor;
  post: ParsedPost;
  contextBlock: string;
}): string {
  const { watch, post, contextBlock } = params;
  return [
    `Target author: ${watch.author} (@${watch.handle})`,
    `Target post URL: ${post.sourceUri}`,
    "",
    "Target post text:",
    post.text,
    "",
    "Relevant Soofi context from RAG:",
    contextBlock || "(no context found)",
    "",
    "Task:",
    "1) Infer the target post's main themes and perspective.",
    "2) Compare those themes/perspective with the Soofi context above.",
    "3) Draft one reply in Soofi's voice (max 700 chars).",
    "4) Do not restate or paraphrase the target post text.",
    "5) Anchor the reply in at least one concrete idea from Soofi context (for example: thesis, mechanism, tradeoff, or practical example).",
    "6) Reference the related Soofi article title or source when available.",
    "7) Keep it useful and specific. No hashtags. No emojis.",
    "8) Return only the drafted reply text.",
  ].join("\n");
}

function parseToneDraftsFromJson(rawText: string): ToneDraft[] {
  const firstBrace = rawText.indexOf("{");
  const lastBrace = rawText.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) return [];

  const jsonSlice = rawText.slice(firstBrace, lastBrace + 1);
  const parsed = JSON.parse(jsonSlice) as {
    responses?: Array<{ tone?: unknown; text?: unknown }>;
  };

  if (!Array.isArray(parsed.responses)) return [];

  const drafts: ToneDraft[] = [];
  const seen = new Set<string>();
  for (const row of parsed.responses) {
    const tone = normalizeWhitespace(String(row?.tone || ""));
    const text = normalizeWhitespace(String(row?.text || ""));
    if (!tone || !text) continue;
    const toneKey = tone.toLowerCase();
    if (seen.has(toneKey)) continue;
    seen.add(toneKey);
    drafts.push({ tone, text });
  }
  return drafts;
}

function fallbackContextualComparison(contextMatches: SoofiContextMatch[]): ContextualComparison {
  if (!contextMatches.length) {
    return {
      relevanceScore: 1,
      summary:
        "No clear thematic or perspective overlap was found because no Soofi context matches were returned.",
      sharedThemes: [],
      sharedPerspectives: [],
    };
  }

  const topMatch = contextMatches[0];
  const topScore = normalizeVectorScoreTo100(topMatch.score);
  return {
    relevanceScore: topScore,
    summary:
      "Similarity inferred from semantic retrieval. Confirm overlap by checking thesis and perspective alignment.",
    sharedThemes: [],
    sharedPerspectives: [],
    bestMatchTitle: topMatch.title || undefined,
    bestMatchSourceUri: topMatch.sourceUri || undefined,
  };
}

function buildContextualComparisonBlock(comparison: ContextualComparison): string {
  return [
    `Contextual relevance score (1-100): ${comparison.relevanceScore}`,
    `Shared themes: ${
      comparison.sharedThemes.length ? comparison.sharedThemes.join("; ") : "(none identified)"
    }`,
    `Shared perspectives: ${
      comparison.sharedPerspectives.length
        ? comparison.sharedPerspectives.join("; ")
        : "(none identified)"
    }`,
    `Comparison summary: ${comparison.summary || "(none)"}`,
    comparison.bestMatchTitle ? `Best matching Soofi article: ${comparison.bestMatchTitle}` : "",
    comparison.bestMatchSourceUri ? `Best match source: ${comparison.bestMatchSourceUri}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function parseDraftPayloadFromJson(rawText: string): {
  toneDrafts: ToneDraft[];
  contextualComparison?: ContextualComparison;
} {
  const firstBrace = rawText.indexOf("{");
  const lastBrace = rawText.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    return { toneDrafts: [] };
  }

  const jsonSlice = rawText.slice(firstBrace, lastBrace + 1);
  const parsed = JSON.parse(jsonSlice) as {
    responses?: Array<{ tone?: unknown; text?: unknown }>;
    relevance?: {
      score?: unknown;
      summary?: unknown;
      sharedThemes?: unknown;
      sharedPerspectives?: unknown;
      bestMatchTitle?: unknown;
      bestMatchSourceUri?: unknown;
    };
  };

  const toneDrafts = parseToneDraftsFromJson(jsonSlice);
  const relevance = parsed.relevance;
  if (!relevance || typeof relevance !== "object") {
    return { toneDrafts };
  }

  const score = clampRelevanceScore(relevance.score, 1);
  const summary = normalizeWhitespace(String(relevance.summary || ""));
  const sharedThemes = normalizeStringList(relevance.sharedThemes, 120);
  const sharedPerspectives = normalizeStringList(relevance.sharedPerspectives, 120);
  const bestMatchTitle = normalizeWhitespace(String(relevance.bestMatchTitle || "")).slice(0, 240);
  const bestMatchSourceUri = normalizeWhitespace(String(relevance.bestMatchSourceUri || "")).slice(0, 400);

  return {
    toneDrafts,
    contextualComparison: {
      relevanceScore: score,
      summary:
        summary ||
        "No explicit rationale was returned. Use shared themes/perspectives and best match for context.",
      sharedThemes,
      sharedPerspectives,
      bestMatchTitle: bestMatchTitle || undefined,
      bestMatchSourceUri: bestMatchSourceUri || undefined,
    },
  };
}

async function draftSoofiResponseForTone(params: {
  watch: WatchAuthor;
  post: ParsedPost;
  contextMatches: SoofiContextMatch[];
  contextualComparison: ContextualComparison;
  settings: MonitorAutomationSettings;
  tone: string;
}): Promise<string> {
  const { watch, post, contextMatches, contextualComparison, settings, tone } = params;
  const modelId = settings.modelId || process.env.RAG_AUTOREPLY_MODEL || "openai/gpt-4.1-mini";
  const contextBlock = buildContextBlock(contextMatches);
  const comparisonBlock = buildContextualComparisonBlock(contextualComparison);

  const basePrompt = buildFixedDraftPrompt({ watch, post, contextBlock });
  const prompt = [
    basePrompt,
    "",
    "Contextual comparison (themes + perspective overlap):",
    comparisonBlock,
    "",
    "Additional task:",
    `Draft exactly one response in this tone: ${tone}`,
    "Do not repeat, paraphrase, or lightly reword the target post.",
    "Anchor the response in at least one specific detail from the related Soofi context (thesis, mechanism, tradeoff, or concrete example).",
    "Reference the best matching Soofi article title or source URI when available.",
    "Max 700 characters. No hashtags. No emojis.",
    "Return only the drafted response text.",
  ].join("\n");

  try {
    const result = await generateText({
      model: gateway.languageModel(modelId),
      temperature: 0.35,
      maxOutputTokens: 260,
      system: DRAFT_SYSTEM_PROMPT,
      prompt,
    });

    return normalizeWhitespace(result.text);
  } catch (error) {
    const fallback =
      "Strong point. The key unlock is not just faster rails; it is verifiable, interoperable state " +
      "that makes new workflows possible. As that layer matures, adoption compounds.";

    console.error("Draft generation failed:", error);
    return fallback;
  }
}

async function draftSoofiToneResponses(params: {
  watch: WatchAuthor;
  post: ParsedPost;
  contextMatches: SoofiContextMatch[];
  settings: MonitorAutomationSettings;
}): Promise<{ toneDrafts: ToneDraft[]; contextualComparison: ContextualComparison }> {
  const { watch, post, contextMatches, settings } = params;
  const modelId = settings.modelId || process.env.RAG_AUTOREPLY_MODEL || "openai/gpt-4.1-mini";
  const configuredTones =
    Array.isArray(settings.responseTones) && settings.responseTones.length
      ? settings.responseTones
      : DEFAULT_RESPONSE_TONES;
  const tones = configuredTones
    .map((tone) => normalizeWhitespace(String(tone || "")))
    .filter(Boolean)
    .slice(0, 5);
  const toneList = tones.length > 0 ? tones : DEFAULT_RESPONSE_TONES.slice(0, 5);

  const contextBlock = buildContextBlock(contextMatches);
  const fallbackComparison = fallbackContextualComparison(contextMatches);
  const basePrompt = buildFixedDraftPrompt({ watch, post, contextBlock });
  const toneBlock = toneList.map((tone, index) => `${index + 1}. ${tone}`).join("\n");
  const multiPrompt = [
    basePrompt,
    "",
    "First task: compare the target post against Soofi context strictly by thematic and perspective alignment.",
    "Assign one contextual relevance score from 1-100:",
    "- 1 = no meaningful overlap in perspective/theme",
    "- 50 = some overlap but materially different framing",
    "- 100 = highly similar thesis and perspective",
    "",
    "Additional task:",
    "Create one response per tone below.",
    toneBlock,
    "",
    "Output format requirements:",
    '- Return strict JSON only, with schema: {"relevance":{"score":74,"summary":"...","sharedThemes":["..."],"sharedPerspectives":["..."],"bestMatchTitle":"...","bestMatchSourceUri":"..."},"responses":[{"tone":"...", "text":"..."}]}',
    "- relevance.score must be an integer between 1 and 100.",
    "- relevance.summary should explain why the perspectives/themes are similar or different.",
    "- sharedThemes and sharedPerspectives should be concise lists.",
    "- Use each tone label exactly once.",
    "- Each response must add a precise point from Soofi context and not restate the target post.",
    "- Each response should reference the best matching Soofi article title or source URI when available.",
    "- Max 700 characters per response.",
    "- No hashtags. No emojis.",
  ].join("\n");

  const byTone = new Map<string, string>();
  let contextualComparison = fallbackComparison;
  try {
    const result = await generateText({
      model: gateway.languageModel(modelId),
      temperature: 0.4,
      maxOutputTokens: 900,
      system: DRAFT_SYSTEM_PROMPT,
      prompt: multiPrompt,
    });
    const parsedPayload = parseDraftPayloadFromJson(result.text);
    if (parsedPayload.contextualComparison) {
      contextualComparison = {
        ...fallbackComparison,
        ...parsedPayload.contextualComparison,
      };
    }
    for (const parsed of parsedPayload.toneDrafts) {
      const key = parsed.tone.toLowerCase();
      if (!key || byTone.has(key)) continue;
      byTone.set(key, parsed.text);
    }
  } catch (error) {
    console.error("Tone draft generation failed:", error);
  }

  const missingTones = toneList.filter((tone) => !byTone.has(tone.toLowerCase()));
  if (missingTones.length) {
    const fallbackRows = await Promise.all(
      missingTones.map(async (tone) => {
        const text = await draftSoofiResponseForTone({
          watch,
          post,
          contextMatches,
          contextualComparison,
          settings,
          tone,
        });
        return { tone, text };
      })
    );
    for (const row of fallbackRows) {
      const key = row.tone.toLowerCase();
      if (!key || byTone.has(key)) continue;
      byTone.set(key, row.text);
    }
  }

  return {
    toneDrafts: toneList.map((tone) => ({
      tone,
      text:
        byTone.get(tone.toLowerCase()) ||
        "Strong point. The key unlock is shared state plus practical adoption.",
    })),
    contextualComparison,
  };
}

function buildAsanaTaskNotes(params: {
  watch: WatchAuthor;
  post: ParsedPost;
  contextMatches: SoofiContextMatch[];
  contextualComparison: ContextualComparison;
  toneDrafts: ToneDraft[];
}): string {
  const { watch, post, contextMatches, contextualComparison, toneDrafts } = params;
  const primaryDraft = toneDrafts[0]?.text || "";
  const uniqueReferences = Array.from(
    new Map(
      (post.references || []).map((row) => [
        `${normalizeWhitespace(row.sourceUri).toLowerCase()}|${normalizeWhitespace(row.statusId)}`,
        row,
      ])
    ).values()
  );

  const lines = [
    "Automation: X post response drafting",
    "",
    `Author: ${watch.author} (@${watch.handle})`,
    `Source URI: ${post.sourceUri}`,
    `Posted At: ${post.contentCreatedAt}`,
    ...(post.referenceIngestOnly ? ["Ingest Mode: Referenced original post"] : []),
    ...(uniqueReferences.length
      ? [
          "Referenced By:",
          ...uniqueReferences.slice(0, 8).map((row) => {
            const by = row.author
              ? `${row.author} (@${row.handle})`
              : row.handle
                ? `@${row.handle}`
                : "(unknown)";
            return `- ${by}: ${row.sourceUri}`;
          }),
        ]
      : []),
    "",
    "Contextual Relevance (themes + perspective overlap):",
    `Relevance Score (1-100): ${contextualComparison.relevanceScore}`,
    `Summary: ${contextualComparison.summary || "(none)"}`,
    `Shared Themes: ${
      contextualComparison.sharedThemes.length
        ? contextualComparison.sharedThemes.join("; ")
        : "(none identified)"
    }`,
    `Shared Perspectives: ${
      contextualComparison.sharedPerspectives.length
        ? contextualComparison.sharedPerspectives.join("; ")
        : "(none identified)"
    }`,
    contextualComparison.bestMatchTitle
      ? `Best Matching Soofi Article: ${contextualComparison.bestMatchTitle}`
      : "Best Matching Soofi Article: (none)",
    contextualComparison.bestMatchSourceUri
      ? `Best Match Source: ${contextualComparison.bestMatchSourceUri}`
      : "Best Match Source: (none)",
    "",
    "Original Post:",
    post.text,
    "",
    "Draft Response:",
    primaryDraft || "(none)",
    "",
    "Tone Variants (saved as subtasks):",
    ...(toneDrafts.length
      ? toneDrafts.map((row, index) => `${index + 1}. ${row.tone}`)
      : ["- (none)"]),
    "",
    "Soofi RAG Context Matches:",
  ];

  if (contextMatches.length === 0) {
    lines.push("- (none)");
  } else {
    for (const match of contextMatches) {
      lines.push(
        `- vectorScore=${match.score.toFixed(4)} | ${match.segmentType || "(segment?)"} | ${
          match.title || "(untitled)"
        } | ${match.sourceUri || "(no source)"}`
      );
      if (match.contentSnippet) {
        lines.push(`  snippet: ${match.contentSnippet}`);
      }
    }
  }

  return lines.join("\n");
}

function buildAsanaRecommendationSubtaskNotes(
  params: {
    recommendation: SoofiArticleRecommendation;
    post: ParsedPost;
    response: AsanaRecommendationResponse;
  }
): string {
  const { recommendation, post, response } = params;
  const isFailurePlaceholder = response.text.startsWith("LLM generation failed");
  const composeUrl = buildXReplyIntentUrl({
    statusId: post.statusId,
    text: isFailurePlaceholder ? "" : response.text,
  });

  return [
    "Approval action:",
    "Approve this task when the drafted reply is ready for manual posting.",
    "",
    "Source post/article:",
    post.sourceUri || "(none)",
    "",
    "Source status ID:",
    post.statusId || "(none)",
    "",
    "Prompt:",
    response.promptLabel,
    response.prompt || "(none)",
    "",
    "Draft response:",
    response.text || "(none)",
    ...(composeUrl ? ["", "Open in X:", composeUrl] : []),
    "",
    "Why recommended:",
    recommendation.whyRecommended || "(none)",
    "",
    ...(recommendation.supportingParagraphs.length
      ? [
          "Supporting article passages:",
          ...recommendation.supportingParagraphs.map((row) => `- ${row}`),
          "",
        ]
      : []),
    "Soofi article:",
    recommendation.title || "(untitled)",
    recommendation.sourceUri || "(no source)",
    "",
    `Similarity: raw=${recommendation.rawScore.toFixed(4)} | score=${recommendation.score}`,
  ].join("\n");
}

function buildXReplyIntentUrl(params: {
  statusId: string;
  text: string;
}): string {
  const statusId = normalizeWhitespace(params.statusId || "");
  const text = String(params.text || "").replace(/\r/g, "").trim();
  if (!statusId || !text) return "";

  const query = new URLSearchParams({
    in_reply_to: statusId,
    text,
  });
  return `https://twitter.com/intent/tweet?${query.toString()}`;
}

function getAsanaSimilarityScoreFieldGids(): {
  parentTaskFieldGid: string;
  subtaskFieldGid: string;
} {
  const shared = normalizeWhitespace(process.env.ASANA_SIMILARITY_SCORE_CUSTOM_FIELD_GID || "");
  const parentTaskFieldGid =
    normalizeWhitespace(process.env.ASANA_TASK_SIMILARITY_SCORE_CUSTOM_FIELD_GID || "") || shared;
  const subtaskFieldGid =
    normalizeWhitespace(process.env.ASANA_SUBTASK_SIMILARITY_SCORE_CUSTOM_FIELD_GID || "") ||
    shared ||
    parentTaskFieldGid;
  return {
    parentTaskFieldGid,
    subtaskFieldGid,
  };
}

function buildAsanaSimilarityCustomFields(
  customFieldGid: string,
  score: number | null | undefined
): Record<string, number> | null {
  const normalizedFieldGid = normalizeWhitespace(customFieldGid || "");
  if (!normalizedFieldGid) return null;
  if (!Number.isFinite(Number(score))) return null;
  return {
    [normalizedFieldGid]: Number(score),
  };
}

async function updateAsanaTaskSimilarityScore(params: {
  accessToken: string;
  taskGid: string;
  customFieldGid: string;
  score: number;
  context: string;
}): Promise<void> {
  const customFieldGid = normalizeWhitespace(params.customFieldGid || "");
  if (!customFieldGid) return;

  const response = await fetchWithTimeout(`https://app.asana.com/api/1.0/tasks/${params.taskGid}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${params.accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      data: {
        custom_fields: {
          [customFieldGid]: params.score,
        },
      },
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    console.warn("Asana similarity custom field update failed.", {
      context: params.context,
      taskGid: params.taskGid,
      customFieldGid,
      score: params.score,
      status: response.status,
      body: body.slice(0, 500),
    });
  }
}

async function createAsanaRecommendationSubtasks(params: {
  accessToken: string;
  parentTaskGid: string;
  post: ParsedPost;
  recommendations: SoofiArticleRecommendation[];
}): Promise<CreatedAsanaRecommendationSubtask[]> {
  const { accessToken, parentTaskGid, post, recommendations } = params;
  const { subtaskFieldGid } = getAsanaSimilarityScoreFieldGids();
  const created: CreatedAsanaRecommendationSubtask[] = [];
  for (const row of recommendations) {
    const responseRows: AsanaRecommendationResponse[] = row.suggestedResponses.length
      ? row.suggestedResponses
      : [
          {
            promptIndex: 1,
            promptLabel: "Prompt 1",
            prompt: "",
            text: row.suggestedResponse || "",
          },
        ];

    for (const responseRow of responseRows) {
      const articleLabel = row.title || row.sourceUri || "Soofi article";
      const subtaskName = `Approve X Reply - ${truncateToHeader(
        `${responseRow.promptLabel}: ${articleLabel}`,
        110
      )}`;
      const similarityCustomFields = buildAsanaSimilarityCustomFields(subtaskFieldGid, row.score);
      const payload: Record<string, unknown> = {
        name: subtaskName,
        notes: buildAsanaRecommendationSubtaskNotes({
          recommendation: row,
          post,
          response: responseRow,
        }),
        resource_subtype: "approval",
        approval_status: "pending",
      };
      if (similarityCustomFields) {
        payload.custom_fields = similarityCustomFields;
      }
      if (process.env.ASANA_ASSIGNEE_GID) {
        payload.assignee = process.env.ASANA_ASSIGNEE_GID;
      }

      const response = await fetchWithTimeout(
        `https://app.asana.com/api/1.0/tasks/${parentTaskGid}/subtasks?opt_fields=gid,name,permalink_url`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ data: payload }),
        }
      );

      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Asana subtask create failed: HTTP ${response.status} ${body.slice(0, 500)}`);
      }

      const json = (await response.json()) as {
        data?: {
          gid?: string;
          name?: string;
          permalink_url?: string;
        };
      };
      const gid = normalizeWhitespace(json.data?.gid || "");
      if (!gid) {
        throw new Error("Asana subtask create returned no gid");
      }

      created.push({
        gid,
        name: normalizeWhitespace(json.data?.name || subtaskName) || subtaskName,
        permalinkUrl: normalizeWhitespace(json.data?.permalink_url || ""),
        recommendation: row,
        response: responseRow,
      });

      await updateAsanaTaskSimilarityScore({
        accessToken,
        taskGid: gid,
        customFieldGid: subtaskFieldGid,
        score: row.rawScore,
        context: "subtask",
      });
    }
  }

  return created;
}

async function getTopSoofiArticleSimilarities(
  postText: string,
  topK: number
): Promise<SoofiArticleSimilarity[]> {
  const embedding = await embedQuery(postText);
  const vectorResults = await queryInvestorVector({
    embedding,
    authorNormalized: "soofisafavi",
    contentType: "article",
    segmentType: "article_full",
    topK,
  });

  const bySource = new Map<string, SoofiArticleSimilarity>();
  for (const result of vectorResults) {
    const fallbackSourceUri = normalizeWhitespace(String(result.metadata?.sourceUri || ""));
    let blob: { sourceUri?: string; title?: string; content?: string } | null = null;
    try {
      blob = await getBlobJson<{ sourceUri?: string; title?: string; content?: string }>(
        result.metadata.blobKey
      );
    } catch {
      blob = null;
    }

    const sourceUri = normalizeWhitespace(String(blob?.sourceUri || fallbackSourceUri));
    if (!sourceUri) continue;

    const titleFromBlob = normalizeWhitespace(String(blob?.title || ""));
    const content = normalizeWhitespace(String(blob?.content || ""));
    const title = titleFromBlob || truncateToHeader(content || sourceUri);
    const excerpt = content ? truncateToHeader(content, 320) : "";
    const contextExcerpt = content ? truncateToHeader(content, 1600) : excerpt;
    const rawScore = Number.isFinite(Number(result.score)) ? Number(result.score) : 0;
    const score = normalizeVectorScoreTo100(result.score);
    const key = sourceUri.toLowerCase();
    const existing = bySource.get(key);
    if (!existing || rawScore > existing.rawScore) {
      bySource.set(key, {
        rawScore,
        score,
        title,
        sourceUri,
        excerpt,
        contextExcerpt,
        supportingParagraphs: [],
      });
    }
  }

  return Array.from(bySource.values())
    .sort((left, right) => right.rawScore - left.rawScore)
    .slice(0, 3);
}

async function getTopSoofiArticleParagraphSimilarities(
  postText: string,
  topK: number
): Promise<SoofiArticleParagraphSimilarity[]> {
  const embedding = await embedQuery(postText);
  const vectorResults = await queryInvestorVector({
    embedding,
    authorNormalized: "soofisafavi",
    contentType: "article",
    segmentType: "article_paragraph",
    topK,
  });

  const out: SoofiArticleParagraphSimilarity[] = [];
  for (const result of vectorResults) {
    let blob:
      | {
          sourceUri?: string;
          title?: string;
          content?: string;
          segmentIndex?: number;
          segmentCount?: number;
        }
      | null = null;
    try {
      blob = await getBlobJson<{
        sourceUri?: string;
        title?: string;
        content?: string;
        segmentIndex?: number;
        segmentCount?: number;
      }>(result.metadata.blobKey);
    } catch {
      blob = null;
    }

    const sourceUri = normalizeWhitespace(
      String(blob?.sourceUri || result.metadata?.sourceUri || "")
    );
    if (!sourceUri) continue;
    const content = normalizeWhitespace(String(blob?.content || ""));
    const title = normalizeWhitespace(String(blob?.title || "")) || truncateToHeader(content || sourceUri);
    const excerpt = content ? truncateToHeader(content, 320) : "";
    const rawScore = Number.isFinite(Number(result.score)) ? Number(result.score) : 0;
    const score = normalizeVectorScoreTo100(result.score);
    const segmentIndex = Number.isFinite(Number(blob?.segmentIndex))
      ? Number(blob?.segmentIndex)
      : Number.isFinite(Number(result.metadata?.segmentIndex))
        ? Number(result.metadata?.segmentIndex)
        : undefined;
    const segmentCount = Number.isFinite(Number(blob?.segmentCount))
      ? Number(blob?.segmentCount)
      : Number.isFinite(Number(result.metadata?.segmentCount))
        ? Number(result.metadata?.segmentCount)
        : undefined;

    out.push({
      rawScore,
      score,
      title,
      sourceUri,
      excerpt,
      segmentIndex,
      segmentCount,
    });
  }

  return out
    .sort((left, right) => right.rawScore - left.rawScore)
    .slice(0, 3);
}

function parseAsanaArticleRecommendationPayload(rawText: string): {
  whyRecommended: string;
  suggestedResponses: Array<{
    promptIndex: number;
    suggestedResponse: string;
  }>;
} | null {
  const firstBrace = rawText.indexOf("{");
  const lastBrace = rawText.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) return null;

  const parsed = JSON.parse(rawText.slice(firstBrace, lastBrace + 1)) as {
    whyRecommended?: unknown;
    suggestedResponses?: Array<{
      promptIndex?: unknown;
      suggestedResponse?: unknown;
    }>;
  };

  const whyRecommended = normalizeWhitespace(String(parsed?.whyRecommended || "")).slice(0, 300);
  const suggestedResponses = (Array.isArray(parsed?.suggestedResponses) ? parsed.suggestedResponses : [])
    .map((responseRow) => {
      const promptIndex = Number.parseInt(String(responseRow?.promptIndex ?? ""), 10);
      const suggestedResponse = normalizeWhitespace(String(responseRow?.suggestedResponse || "")).slice(0, 280);
      if (!Number.isFinite(promptIndex) || promptIndex < 1 || promptIndex > DRAFT_RESPONSE_PROMPT_SLOTS) {
        return null;
      }
      if (!suggestedResponse) return null;
      return {
        promptIndex,
        suggestedResponse,
      };
    })
    .filter(
      (
        responseRow
      ): responseRow is {
        promptIndex: number;
        suggestedResponse: string;
      } => Boolean(responseRow)
    );

  if (!whyRecommended) return null;
  if (suggestedResponses.length === 0) return null;

  return {
    whyRecommended,
    suggestedResponses,
  };
}

function getConfiguredDraftResponsePrompts(settings: MonitorAutomationSettings): Array<{
  promptIndex: number;
  promptLabel: string;
  prompt: string;
}> {
  const configured =
    Array.isArray(settings.draftResponsePrompts) && settings.draftResponsePrompts.length > 0
      ? settings.draftResponsePrompts
      : [settings.draftResponsePrompt || DEFAULT_DRAFT_RESPONSE_PROMPT];

  const prompts = configured
    .slice(0, DRAFT_RESPONSE_PROMPT_SLOTS)
    .map((prompt, index) => ({
      promptIndex: index + 1,
      promptLabel: `Prompt ${index + 1}`,
      prompt: String(prompt || "").replace(/\r/g, "").trim(),
    }))
    .filter((row) => row.prompt);

  if (prompts.length > 0) {
    return prompts;
  }

  return [
    {
      promptIndex: 1,
      promptLabel: "Prompt 1",
      prompt: DEFAULT_DRAFT_RESPONSE_PROMPT,
    },
  ];
}

function getConfiguredResponseConstraints(settings: MonitorAutomationSettings): string[] {
  return Array.isArray(settings.responseConstraints)
    ? settings.responseConstraints
        .map((row) => normalizeWhitespace(String(row || "")).slice(0, 240))
        .filter(Boolean)
        .slice(0, 8)
    : [];
}

function buildAsanaArticleResponseConstraintsBlock(responseConstraints: string[]): string {
  return responseConstraints.length
    ? responseConstraints.map((row) => `- ${row}`).join("\n")
    : "- (none)";
}

function buildAsanaArticleSupportBlock(supportingParagraphs: string[]): string {
  return supportingParagraphs.length
    ? supportingParagraphs.map((row, index) => `Passage ${index + 1}: ${row}`).join("\n")
    : "(none)";
}

function buildAsanaArticlePromptSchemaExample(
  configuredPrompts: Array<{
    promptIndex: number;
  }>
): string {
  const rows = configuredPrompts.map(
    (row) => `{"promptIndex":${row.promptIndex},"suggestedResponse":"..."}`
  );
  return `{"whyRecommended":"...","suggestedResponses":[${rows.join(",")}]}`
}

async function recoverMissingAsanaArticleResponse(params: {
  modelId: string;
  post: ParsedPost;
  article: SoofiArticleSimilarity;
  supportingParagraphs: string[];
  responseConstraints: string[];
  promptConfig: {
    promptIndex: number;
    promptLabel: string;
    prompt: string;
  };
}): Promise<string> {
  const { modelId, post, article, supportingParagraphs, responseConstraints, promptConfig } = params;
  const articleContext = article.contextExcerpt || article.excerpt || "";
  const supportBlock = buildAsanaArticleSupportBlock(supportingParagraphs);
  const responseConstraintsBlock = buildAsanaArticleResponseConstraintsBlock(responseConstraints);
  const prompt = [
    "You are repairing one missing drafted response for one Asana approval subtask.",
    "Return only the drafted X reply text for the single prompt instruction below.",
    "",
    "Constraints:",
    "- Maximum 260 characters.",
    "- Clearly reflect the prompt instruction below.",
    "- Do not restate or paraphrase the target post.",
    "- Write in first person singular (use 'I', 'my', 'me').",
    "- Do not write in third person about Soofi.",
    "- Ground the response in a concrete point from the matched article context below.",
    '- Include one short phrase from the article excerpt or supporting passages in quotes.',
    "- End with one thought-provoking question.",
    "- Do not mention article titles, article URLs, or source links.",
    "- Do not use phrases like 'in my article', 'this article', 'that post', or 'that thread'.",
    "- No hashtags.",
    "- No emojis.",
    "",
    "Shared response constraints:",
    responseConstraintsBlock,
    "",
    "Return only the drafted reply text. Do not return JSON.",
    "",
    "Target post text:",
    post.text,
    "",
    "Matched Soofi article:",
    `sourceUri: ${article.sourceUri}`,
    `title: ${article.title || "(untitled)"}`,
    `similarityScoreRaw: ${article.rawScore}`,
    `similarityScore1to100: ${article.score}`,
    "",
    "Article excerpt:",
    articleContext || "(none)",
    "",
    "Supporting passages:",
    supportBlock,
    "",
    `${promptConfig.promptLabel}:`,
    promptConfig.prompt,
  ].join("\n");

  try {
    const result = await generateText({
      model: gateway.languageModel(modelId),
      temperature: 0.2,
      maxOutputTokens: 260,
      system: DRAFT_SYSTEM_PROMPT,
      prompt,
    });
    return normalizeWhitespace(result.text).slice(0, 280);
  } catch (error) {
    console.warn("Asana article prompt recovery failed.", {
      error: error instanceof Error ? error.message : String(error),
      sourceUri: post.sourceUri,
      articleSourceUri: article.sourceUri,
      promptIndex: promptConfig.promptIndex,
    });
    return "";
  }
}

async function buildSoofiArticleRecommendationsForAsana(params: {
  post: ParsedPost;
  topSimilarArticles: SoofiArticleSimilarity[];
  settings: MonitorAutomationSettings;
}): Promise<SoofiArticleRecommendation[]> {
  const { post, topSimilarArticles, settings } = params;
  if (!topSimilarArticles.length) return [];

  const modelId =
    process.env.AUTOMATION_ASANA_RECOMMENDATION_MODEL ||
    process.env.RAG_AUTOREPLY_MODEL ||
    "openai/gpt-4.1-mini";
  const configuredPrompts = getConfiguredDraftResponsePrompts(settings);
  const responseConstraints = getConfiguredResponseConstraints(settings);
  const paragraphTopK = Math.max(topSimilarArticles.length * 6, 12);
  let paragraphMatches: SoofiArticleParagraphSimilarity[] = [];
  try {
    paragraphMatches = await getTopSoofiArticleParagraphSimilarities(post.text, paragraphTopK);
  } catch (error) {
    console.warn("Article paragraph similarity lookup failed; continuing with article excerpts only.", {
      error: error instanceof Error ? error.message : String(error),
      sourceUri: post.sourceUri,
    });
  }

  const supportedSourceUris = new Set(topSimilarArticles.map((row) => row.sourceUri.toLowerCase()));
  const supportingParagraphsBySource = new Map<string, string[]>();
  for (const match of paragraphMatches) {
    const key = match.sourceUri.toLowerCase();
    if (!supportedSourceUris.has(key)) continue;
    const excerpt = normalizeWhitespace(match.excerpt || "").slice(0, 360);
    if (!excerpt) continue;
    const existing = supportingParagraphsBySource.get(key) || [];
    if (existing.some((row) => row === excerpt)) continue;
    existing.push(excerpt);
    supportingParagraphsBySource.set(key, existing.slice(0, 3));
  }

  return Promise.all(
    topSimilarArticles.map(async (article) => {
      const supportingParagraphs = supportingParagraphsBySource.get(article.sourceUri.toLowerCase()) || [];
      const articleContext = article.contextExcerpt || article.excerpt || "";
      const promptBlock = configuredPrompts
        .map((row) => [`${row.promptLabel}:`, row.prompt].join("\n"))
        .join("\n\n");
      const supportBlock = buildAsanaArticleSupportBlock(supportingParagraphs);
      const responseConstraintsBlock = buildAsanaArticleResponseConstraintsBlock(responseConstraints);
      const schemaExample = buildAsanaArticlePromptSchemaExample(configuredPrompts);
      const prompt = [
        "You are preparing one Asana approval subtask for one matched Soofi Safavi article.",
        "Return exactly one article-level recommendation and one drafted response per prompt instruction.",
        "",
        "Output requirements:",
        "1) whyRecommended: one concise sentence explaining why this specific article is relevant to the target post.",
        "2) suggestedResponses: one concise Soofi-style reply for each promptIndex below.",
        `3) suggestedResponses must contain exactly ${configuredPrompts.length} items, one for each configured promptIndex.`,
        "",
        "Constraints:",
        "- Keep whyRecommended under 35 words.",
        "- Keep each suggestedResponse under 260 characters.",
        "- Each suggestedResponse must clearly reflect its prompt instruction, not a generic response.",
        "- Do not restate or paraphrase the target post.",
        "- Write in first person singular (use 'I', 'my', 'me').",
        "- Do not write in third person about Soofi.",
        "- Ground each response in a concrete point from the matched article context below.",
        '- Include one short phrase from the article excerpt or supporting passages in quotes.',
        "- End each suggestedResponse with one thought-provoking question.",
        "- Do not mention article titles, article URLs, or source links in suggestedResponse.",
        "- Do not use phrases like 'in my article', 'this article', 'that post', or 'that thread'.",
        "- No hashtags.",
        "- No emojis.",
        "",
        "Shared response constraints:",
        responseConstraintsBlock,
        "",
        "Return strict JSON only with this schema:",
        schemaExample,
        "",
        "Target post text:",
        post.text,
        "",
        "Matched Soofi article:",
        `sourceUri: ${article.sourceUri}`,
        `title: ${article.title || "(untitled)"}`,
        `similarityScoreRaw: ${article.rawScore}`,
        `similarityScore1to100: ${article.score}`,
        "",
        "Article excerpt:",
        articleContext || "(none)",
        "",
        "Supporting passages:",
        supportBlock,
        "",
        "Prompt instructions:",
        promptBlock,
      ].join("\n");

      let parsed: ReturnType<typeof parseAsanaArticleRecommendationPayload> = null;
      let llmFailureReason = "";
      try {
        const result = await generateText({
          model: gateway.languageModel(modelId),
          temperature: 0.2,
          maxOutputTokens: 900,
          system: DRAFT_SYSTEM_PROMPT,
          prompt,
        });
        parsed = parseAsanaArticleRecommendationPayload(result.text);
        if (!parsed) {
          llmFailureReason = "invalid or empty model output";
        }
      } catch (error) {
        llmFailureReason = normalizeWhitespace(error instanceof Error ? error.message : String(error));
        console.warn("Asana article recommendation generation failed.", {
          error: llmFailureReason,
          sourceUri: post.sourceUri,
          articleSourceUri: article.sourceUri,
        });
      }

      const whyRecommended =
        parsed?.whyRecommended ||
        `This article is one of the closest thematic matches to the source post and offers reusable framing for a reply.`;
      const parsedResponsesByPromptIndex = new Map(
        (parsed?.suggestedResponses || []).map((row) => [row.promptIndex, row.suggestedResponse])
      );
      const missingPromptConfigs = configuredPrompts.filter(
        (promptConfig) => !parsedResponsesByPromptIndex.has(promptConfig.promptIndex)
      );
      const recoveredResponses = missingPromptConfigs.length
        ? await Promise.all(
            missingPromptConfigs.map(async (promptConfig) => ({
              promptIndex: promptConfig.promptIndex,
              suggestedResponse: await recoverMissingAsanaArticleResponse({
                modelId,
                post,
                article,
                supportingParagraphs,
                responseConstraints,
                promptConfig,
              }),
            }))
          )
        : [];
      for (const recovered of recoveredResponses) {
        if (!recovered.suggestedResponse) continue;
        parsedResponsesByPromptIndex.set(recovered.promptIndex, recovered.suggestedResponse);
      }
      const suggestedResponses = configuredPrompts.map((promptConfig) => {
        const matchedResponse = parsedResponsesByPromptIndex.get(promptConfig.promptIndex);
        const reason = llmFailureReason || "missing response output for this article";
        return {
          promptIndex: promptConfig.promptIndex,
          promptLabel: promptConfig.promptLabel,
          prompt: promptConfig.prompt,
          text:
            matchedResponse ||
            `LLM generation failed for ${promptConfig.promptLabel.toLowerCase()}: ${reason}.`,
        };
      });

      return {
        ...article,
        supportingParagraphs,
        whyRecommended,
        suggestedResponse:
          suggestedResponses[0]?.text ||
          "LLM generation failed: no suggested response was produced.",
        suggestedResponses,
      };
    })
  );
}

function buildAsanaSimilarityTaskNotes(params: {
  post: ParsedPost;
  topSimilarArticles: SoofiArticleRecommendation[];
  asanaTaskSimilarityThreshold: number;
  articleSimilarityThreshold: number;
  bestCandidateRawScore?: number | null;
}): string {
  const { post, topSimilarArticles } = params;
  const uniqueReferences = Array.from(
    new Map(
      (post.references || []).map((row) => [
        `${normalizeWhitespace(row.sourceUri).toLowerCase()}|${normalizeWhitespace(row.statusId)}`,
        row,
      ])
    ).values()
  );
  const lines = [
    "Source post/article:",
    post.sourceUri,
    "",
    `Type: ${post.contentType}`,
    ...(post.referenceIngestOnly
      ? ["Trigger: Targeted author replied/referenced another post"]
      : []),
    ...(uniqueReferences.length
      ? [
          "",
          "Targeted author linked post(s):",
          ...uniqueReferences.slice(0, 8).map((row) => {
            const by = row.author
              ? `${row.author} (@${row.handle})`
              : row.handle
                ? `@${row.handle}`
                : "(unknown)";
            return `- ${by}: ${row.sourceUri}`;
          }),
        ]
      : []),
    "",
    `Task creation threshold (raw similarity): ${params.asanaTaskSimilarityThreshold.toFixed(4)}`,
    `Recommendation threshold (raw similarity): ${params.articleSimilarityThreshold.toFixed(4)}`,
    params.bestCandidateRawScore !== undefined && params.bestCandidateRawScore !== null
      ? `Best article match before thresholding: ${params.bestCandidateRawScore.toFixed(4)}`
      : "Best article match before thresholding: (none)",
    "",
    "Top 3 similar Soofi Safavi articles (similarity score: raw + 1-100):",
  ];

  if (topSimilarArticles.length === 0) {
    lines.push("- none met the similarity threshold");
  } else {
    for (const [index, row] of topSimilarArticles.entries()) {
      lines.push(
        `${index + 1}. [raw=${row.rawScore.toFixed(4)} | score=${row.score}] ${row.title}`
      );
      lines.push(`   ${row.sourceUri}`);
      lines.push(`   Why recommended: ${row.whyRecommended}`);
      if (row.suggestedResponses.length > 0) {
        lines.push("   Suggested Soofi responses:");
        for (const responseRow of row.suggestedResponses) {
          lines.push(`   - ${responseRow.promptLabel}: ${responseRow.text}`);
        }
      } else {
        lines.push(`   Suggested Soofi response: ${row.suggestedResponse}`);
      }
    }
  }

  return lines.join("\n");
}

async function createAsanaTask(params: {
  watch: WatchAuthor;
  post: ParsedPost;
  dryRun: boolean;
  settings: MonitorAutomationSettings;
}): Promise<AsanaResult> {
  if (params.dryRun) {
    return { created: false, reason: "dry-run" };
  }

  if (shouldSkipAsanaTaskForAuthor(params.watch.author)) {
    return { created: false, reason: "excluded-soofi-author" };
  }

  const accessToken = process.env.ASANA_ACCESS_TOKEN;
  const projectGid = process.env.ASANA_PROJECT_GID;
  if (!accessToken || !projectGid) {
    return { created: false, reason: "missing-asana-config" };
  }

  const asanaExistingTaskDedupeEnabled = parseBoolean(
    process.env.AUTOMATION_ASANA_EXISTING_TASK_DEDUPE_ENABLED || null,
    true
  );
  if (asanaExistingTaskDedupeEnabled) {
    try {
      const existing = await findExistingAsanaTaskForPost({
        accessToken,
        projectGid,
        sourceUri: params.post.sourceUri,
        statusId: params.post.statusId,
      });
      if (existing) {
        return { created: false, reason: "already-tasked-existing-task" };
      }
    } catch (error) {
      console.warn("Asana existing-task dedupe check failed; continuing with create.", {
        error: error instanceof Error ? error.message : String(error),
        sourceUri: params.post.sourceUri,
      });
    }
  }

  const taskName = `Draft response: ${params.watch.author} - ${params.post.header}`;
  const similarityTopK = parsePositiveInt(
    process.env.AUTOMATION_ASANA_SIMILARITY_TOPK || null,
    40,
    3,
    200
  );
  const asanaEnrichmentEnabled = parseBoolean(
    process.env.AUTOMATION_ASANA_ENRICHMENT_ENABLED || null,
    true
  );
  const asanaEnrichmentTimeoutMs = parsePositiveInt(
    process.env.AUTOMATION_ASANA_ENRICHMENT_TIMEOUT_MS || null,
    12_000,
    2_000,
    60_000
  );
  const asanaTaskSimilarityThreshold = clampAsanaTaskSimilarityThreshold(
    params.settings.asanaTaskSimilarityThreshold
  );
  const articleSimilarityThreshold = clampArticleSimilarityThreshold(
    params.settings.articleSimilarityThreshold
  );
  let topArticleRecommendations: SoofiArticleRecommendation[] = [];
  let articlesMetThreshold = false;
  let bestCandidateRawScore: number | null = null;
  let taskNotes = buildAsanaSimilarityTaskNotes({
    post: params.post,
    topSimilarArticles: [],
    asanaTaskSimilarityThreshold,
    articleSimilarityThreshold,
    bestCandidateRawScore,
  });

  let topSimilarArticles: SoofiArticleSimilarity[] = [];
  if (asanaEnrichmentEnabled || asanaTaskSimilarityThreshold > 0) {
    try {
      topSimilarArticles = await withTimeout(
        getTopSoofiArticleSimilarities(params.post.text, similarityTopK),
        asanaEnrichmentTimeoutMs,
        "asana article similarity"
      );
      bestCandidateRawScore =
        topSimilarArticles.length > 0
          ? Math.max(...topSimilarArticles.map((row) => row.rawScore))
          : null;
    } catch (error) {
      if (asanaTaskSimilarityThreshold > 0) {
        console.warn("Asana similarity gating failed; skipping task create.", {
          error: error instanceof Error ? error.message : String(error),
          sourceUri: params.post.sourceUri,
        });
        return { created: false, reason: "similarity-check-failed" };
      }
      console.warn("Asana enrichment timed out or failed before recommendations; using minimal task notes.", {
        error: error instanceof Error ? error.message : String(error),
        sourceUri: params.post.sourceUri,
      });
    }
  }

  if (
    asanaTaskSimilarityThreshold > 0 &&
    (bestCandidateRawScore === null || bestCandidateRawScore < asanaTaskSimilarityThreshold)
  ) {
    const scoreLabel =
      bestCandidateRawScore === null ? "none" : bestCandidateRawScore.toFixed(4);
    return {
      created: false,
      reason: `below-similarity-threshold:${scoreLabel}<${asanaTaskSimilarityThreshold.toFixed(4)}`,
    };
  }

  if (asanaEnrichmentEnabled) {
    try {
      const thresholdQualifiedArticles = topSimilarArticles.filter(
        (row) => row.rawScore >= articleSimilarityThreshold
      );
      articlesMetThreshold = thresholdQualifiedArticles.length > 0;
      const recommendedArticles = await withTimeout(
        buildSoofiArticleRecommendationsForAsana({
          post: params.post,
          topSimilarArticles: thresholdQualifiedArticles,
          settings: params.settings,
        }),
        asanaEnrichmentTimeoutMs,
        "asana recommendations"
      );
      topArticleRecommendations = recommendedArticles;
      taskNotes = buildAsanaSimilarityTaskNotes({
        post: params.post,
        topSimilarArticles: recommendedArticles,
        asanaTaskSimilarityThreshold,
        articleSimilarityThreshold,
        bestCandidateRawScore,
      });
    } catch (error) {
      console.warn("Asana enrichment timed out or failed; using minimal task notes.", {
        error: error instanceof Error ? error.message : String(error),
        sourceUri: params.post.sourceUri,
      });
    }
  }

  const payload: Record<string, unknown> = {
    name: taskName,
    notes: taskNotes,
    projects: [projectGid],
  };
  const { parentTaskFieldGid } = getAsanaSimilarityScoreFieldGids();
  const topSimilarityScore =
    bestCandidateRawScore !== null
      ? bestCandidateRawScore
      : topArticleRecommendations.length > 0
        ? Math.max(...topArticleRecommendations.map((row) => row.rawScore))
        : null;
  const parentSimilarityCustomFields = buildAsanaSimilarityCustomFields(
    parentTaskFieldGid,
    topSimilarityScore
  );
  if (parentSimilarityCustomFields) {
    payload.custom_fields = parentSimilarityCustomFields;
  }

  if (articlesMetThreshold && process.env.ASANA_ARTICLE_THRESHOLD_ASSIGNEE_GID) {
    payload.assignee = process.env.ASANA_ARTICLE_THRESHOLD_ASSIGNEE_GID;
    payload.due_on = new Date().toISOString().slice(0, 10);
  } else if (process.env.ASANA_ASSIGNEE_GID) {
    payload.assignee = process.env.ASANA_ASSIGNEE_GID;
  }
  if (process.env.ASANA_WORKSPACE_GID) {
    payload.workspace = process.env.ASANA_WORKSPACE_GID;
  }

  const response = await fetchWithTimeout("https://app.asana.com/api/1.0/tasks?opt_fields=gid,permalink_url", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ data: payload }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Asana task create failed: HTTP ${response.status} ${body.slice(0, 500)}`);
  }

  const json = (await response.json()) as {
    data?: {
      gid?: string;
      permalink_url?: string;
    };
  };

  const gid = json.data?.gid;
  if (!gid) {
    throw new Error("Asana task create returned no gid");
  }

  if (process.env.ASANA_SECTION_GID) {
    const sectionResponse = await fetchWithTimeout(
      `https://app.asana.com/api/1.0/sections/${process.env.ASANA_SECTION_GID}/addTask`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ data: { task: gid } }),
      }
    );

    if (!sectionResponse.ok) {
      const sectionBody = await sectionResponse.text();
      throw new Error(
        `Asana addTaskToSection failed: HTTP ${sectionResponse.status} ${sectionBody.slice(0, 500)}`
      );
    }
  }

  if (parentTaskFieldGid && topSimilarityScore !== null) {
    await updateAsanaTaskSimilarityScore({
      accessToken,
      taskGid: gid,
      customFieldGid: parentTaskFieldGid,
      score: topSimilarityScore,
      context: "parent-task",
    });
  }

  if (topArticleRecommendations.length > 0) {
    await createAsanaRecommendationSubtasks({
      accessToken,
      parentTaskGid: gid,
      post: params.post,
      recommendations: topArticleRecommendations,
    });
  }

  return {
    created: true,
    gid,
    permalinkUrl: json.data?.permalink_url || "",
  };
}

async function listRecentAsanaProjectTasks(params: {
  accessToken: string;
  projectGid: string;
}): Promise<AsanaTaskSummary[]> {
  const { accessToken, projectGid } = params;
  const cacheKey = `${projectGid}`;
  const nowMs = Date.now();
  const cacheTtlMs = parsePositiveInt(
    process.env.AUTOMATION_ASANA_TASK_CACHE_TTL_MS || null,
    20_000,
    1_000,
    300_000
  );
  const cached = asanaTaskCacheByProject.get(cacheKey);
  if (cached && nowMs - cached.fetchedAtMs <= cacheTtlMs) {
    return cached.rows;
  }

  const maxScanTasks = parsePositiveInt(
    process.env.AUTOMATION_ASANA_DEDUPE_SCAN_TASKS || null,
    300,
    50,
    2_000
  );
  const pageSize = Math.min(100, maxScanTasks);
  const rows: AsanaTaskSummary[] = [];
  let offset = "";

  while (rows.length < maxScanTasks) {
    const query = new URLSearchParams({
      limit: String(pageSize),
      opt_fields: "gid,name,notes,permalink_url",
    });
    if (offset) query.set("offset", offset);
    const response = await fetchWithTimeout(
      `https://app.asana.com/api/1.0/projects/${projectGid}/tasks?${query.toString()}`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
        },
      }
    );
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Asana list project tasks failed: HTTP ${response.status} ${body.slice(0, 300)}`);
    }

    const json = (await response.json()) as {
      data?: Array<{
        gid?: string;
        name?: string;
        notes?: string;
        permalink_url?: string;
      }>;
      next_page?: {
        offset?: string;
      } | null;
    };

    for (const item of json.data || []) {
      const gid = normalizeWhitespace(String(item?.gid || ""));
      if (!gid) continue;
      rows.push({
        gid,
        name: normalizeWhitespace(String(item?.name || "")),
        notes: String(item?.notes || ""),
        permalinkUrl: normalizeWhitespace(String(item?.permalink_url || "")),
      });
      if (rows.length >= maxScanTasks) break;
    }

    const nextOffset = normalizeWhitespace(String(json.next_page?.offset || ""));
    if (!nextOffset) break;
    offset = nextOffset;
  }

  asanaTaskCacheByProject.set(cacheKey, { fetchedAtMs: nowMs, rows });
  return rows;
}

async function findExistingAsanaTaskForPost(params: {
  accessToken: string;
  projectGid: string;
  sourceUri: string;
  statusId: string;
}): Promise<AsanaTaskSummary | null> {
  const sourceKey = normalizeWhitespace(params.sourceUri).toLowerCase();
  const statusNeedle = normalizeWhitespace(params.statusId)
    ? `/status/${normalizeWhitespace(params.statusId)}`
    : "";
  if (!sourceKey && !statusNeedle) return null;

  const rows = await listRecentAsanaProjectTasks({
    accessToken: params.accessToken,
    projectGid: params.projectGid,
  });

  for (const row of rows) {
    const haystack = `${row.name}\n${row.notes}`.toLowerCase();
    if (sourceKey && haystack.includes(sourceKey)) return row;
    if (statusNeedle && haystack.includes(statusNeedle.toLowerCase())) return row;
  }

  return null;
}

async function handleMonitor(req: Request): Promise<Response> {
  if (!(await isDashboardAdminAuthorized(req))) {
    return jsonResponse(401, {
      error: "unauthorized",
      message: "Missing valid dashboard session or automation token.",
    });
  }
  if (!isPostgresConfigured()) {
    throw new Error(
      "Polling runtime metadata is Postgres-backed. Set POSTGRES_URL_NON_POOLING, DATABASE_URL_UNPOOLED, POSTGRES_URL, or DATABASE_URL."
    );
  }

  const startedAt = new Date().toISOString();
  const url = new URL(req.url);
  const settings = await loadMonitorSettings();

  const dryRun = parseBoolean(url.searchParams.get("dryRun"), false);
  const backfill = parseBoolean(url.searchParams.get("backfill"), false);
  const ingestToRag = parseBoolean(url.searchParams.get("ingestToRag"), true);
  const forceRun = parseBoolean(url.searchParams.get("force"), false);
  const batchSize = parsePositiveInt(
    url.searchParams.get("batchSize"),
    settings.defaultBatchSize,
    1,
    20
  );
  const maxPostsPerAuthor = parsePositiveInt(
    url.searchParams.get("maxPostsPerAuthor"),
    settings.defaultMaxPostsPerAuthor,
    1,
    100
  );
  const autoBackfillWindowHours = parseNonNegativeInt(
    process.env.AUTOMATION_AUTO_BACKFILL_WINDOW_HOURS || null,
    8,
    168
  );
  const autoBackfillMaxPostsPerAuthor = parsePositiveInt(
    process.env.AUTOMATION_AUTO_BACKFILL_MAX_POSTS_PER_AUTHOR || null,
    Math.max(maxPostsPerAuthor * 4, 80),
    maxPostsPerAuthor,
    200
  );
  const autoBackfillCutoffTs =
    autoBackfillWindowHours > 0 ? Date.now() - autoBackfillWindowHours * 60 * 60 * 1000 : Number.NaN;
  const topK = parsePositiveInt(url.searchParams.get("topK"), settings.defaultTopK, 1, 20);
  const maxNewPostsPerAuthorPerRun = parsePositiveInt(
    process.env.AUTOMATION_MAX_NEW_POSTS_PER_AUTHOR_PER_RUN || null,
    5,
    1,
    25
  );
  const runBudgetMs = parsePositiveInt(
    process.env.AUTOMATION_MONITOR_RUN_BUDGET_MS || null,
    120_000,
    30_000,
    150_000
  );
  const perAuthorFetchTimeoutMs = parsePositiveInt(
    process.env.AUTOMATION_PER_AUTHOR_FETCH_TIMEOUT_MS || null,
    35_000,
    5_000,
    120_000
  );
  const perPostIngestTimeoutMs = parsePositiveInt(
    process.env.AUTOMATION_PER_POST_INGEST_TIMEOUT_MS || null,
    15_000,
    5_000,
    120_000
  );
  const perPostAsanaTimeoutMs = parsePositiveInt(
    process.env.AUTOMATION_PER_POST_ASANA_TIMEOUT_MS || null,
    25_000,
    5_000,
    120_000
  );
  const startedAtMs = Date.now();
  const authorFilter = normalizeWhitespace(url.searchParams.get("author") || "").toLowerCase();
  const recordSkippedPolls = parseBoolean(
    process.env.AUTOMATION_RECORD_SKIPPED_POLLS || null,
    true
  );
  const runLockTtlSeconds = parsePositiveInt(
    process.env.AUTOMATION_MONITOR_RUN_LOCK_TTL_SECONDS || null,
    600,
    60,
    3600
  );
  const runLockOwner = `${startedAt}:${Math.random().toString(36).slice(2, 10)}`;
  const runKey = runLockOwner;
  let monitorLockAcquired = false;

  if (!dryRun) {
    const lockResult = await acquireMonitorRunLock({
      owner: runLockOwner,
      startedAt,
      dryRun,
      forceRun,
      authorFilter,
      ttlSeconds: runLockTtlSeconds,
    });
    if (!lockResult.acquired) {
      const runSummary = {
        runKey,
        startedAt,
        finishedAt: new Date().toISOString(),
        dryRun,
        backfill,
        ingestToRag,
        forceRun,
        batchSizeRequested: batchSize,
        maxPostsPerAuthor,
        topK,
        pollIntervalMinutes: settings.pollIntervalMinutes,
        skipped: true,
        skipReason: "lock-busy",
        lockReason: lockResult.reason,
        lockOwner: lockResult.lock?.owner || "",
        lockExpiresAt: lockResult.lock?.expiresAt || "",
        processedAuthorCount: 0,
        processedAuthors: [],
        statePath: "",
      };
      let persistedRun: { runId: string; runPath: string } | null = null;
      if (recordSkippedPolls) {
        persistedRun = await persistMonitorRun(runKey, runSummary);
      }
      return jsonResponse(200, {
        ok: true,
        ...runSummary,
        ...(persistedRun || {}),
      });
    }
    monitorLockAcquired = true;
  }

  try {

  if (settings.paused && !forceRun && !authorFilter) {
    const runSummary = {
      runKey,
      startedAt,
      finishedAt: new Date().toISOString(),
      dryRun,
      backfill,
      ingestToRag,
      forceRun,
      paused: true,
      batchSizeRequested: batchSize,
      maxPostsPerAuthor,
      topK,
      pollIntervalMinutes: settings.pollIntervalMinutes,
      skipped: true,
      skipReason: "paused",
      processedAuthorCount: 0,
      processedAuthors: [],
      statePath: "",
    };

    let persistedRun: { runId: string; runPath: string } | null = null;
    if (recordSkippedPolls) {
      persistedRun = await persistMonitorRun(runKey, runSummary);
    }

    return jsonResponse(200, {
      ok: true,
      ...runSummary,
      ...(persistedRun || {}),
    });
  }

  const watchlist = await loadWatchlist();
  if (watchlist.length === 0) {
    const runSummary = {
      runKey,
      startedAt,
      finishedAt: new Date().toISOString(),
      dryRun,
      backfill,
      ingestToRag,
      forceRun,
      batchSizeRequested: batchSize,
      maxPostsPerAuthor,
      topK,
      pollIntervalMinutes: settings.pollIntervalMinutes,
      skipped: true,
      skipReason: "watchlist-empty",
      processedAuthorCount: 0,
      processedAuthors: [],
      statePath: "",
    };

    const persistedRun = await persistMonitorRun(runKey, runSummary);
    console.warn("X monitor watchlist is empty; recorded skipped run.", {
      runPath: persistedRun.runPath,
    });

    return jsonResponse(200, {
      ok: true,
      message: "No authors in watchlist.",
      ...runSummary,
      ...persistedRun,
    });
  }

  const state = await loadState();

  const filtered = authorFilter
    ? watchlist.filter(
        (watch) =>
          watch.author.toLowerCase() === authorFilter || watch.handle.toLowerCase() === authorFilter
      )
    : watchlist;

  if (filtered.length === 0) {
    return jsonResponse(404, {
      error: "author-not-found",
      message: `No watched author matched '${authorFilter}'.`,
    });
  }

  const targetedWatchByHandle = new Map<string, WatchAuthor>(
    watchlist.map((watch) => [watch.handle.toLowerCase(), watch] as const)
  );

  const pollIntervalMs = settings.pollIntervalMinutes * 60_000;
  const lastRunTs = Date.parse(state.lastRunStartedAt || state.updatedAt || "");
  if (
    !authorFilter &&
    !dryRun &&
    !forceRun &&
    Number.isFinite(lastRunTs) &&
    Date.now() - lastRunTs < pollIntervalMs
  ) {
    const nextEligibleAt = new Date(lastRunTs + pollIntervalMs).toISOString();
    const runSummary = {
      runKey,
      startedAt,
      finishedAt: new Date().toISOString(),
      dryRun,
      backfill,
      ingestToRag,
      forceRun,
      batchSizeRequested: batchSize,
      maxPostsPerAuthor,
      topK,
      pollIntervalMinutes: settings.pollIntervalMinutes,
      skipped: true,
      skipReason: "poll-interval-not-reached",
      lastRunStartedAt: new Date(lastRunTs).toISOString(),
      nextEligibleAt,
      processedAuthorCount: 0,
      processedAuthors: [],
      statePath: "",
    };

    let persistedRun: { runId: string; runPath: string } | null = null;
    if (recordSkippedPolls) {
      persistedRun = await persistMonitorRun(runKey, runSummary);
    }
    console.info("X monitor skipped due poll interval not reached.", {
      pollIntervalMinutes: settings.pollIntervalMinutes,
      lastRunStartedAt: runSummary.lastRunStartedAt,
      nextEligibleAt,
      runPath: persistedRun?.runPath || "",
    });
    return jsonResponse(200, {
      ok: true,
      ...runSummary,
      ...(persistedRun || {}),
    });
  }

  const batch: WatchAuthor[] = [];
  if (authorFilter) {
    batch.push(...filtered);
  } else {
    const cursor = state.cursor % filtered.length;
    for (let i = 0; i < Math.min(batchSize, filtered.length); i += 1) {
      batch.push(filtered[(cursor + i) % filtered.length]);
    }
  }

  const existingSourceUriCache = new Map<string, Set<string>>();
  const globalAsanaTaskedSourceUris = new Set<string>();
  const globalAsanaTaskedStatusIds = new Set<string>();
  for (const rows of Object.values(state.asanaTaskedSourceUrisByHandle || {})) {
    for (const row of rows || []) {
      const normalized = normalizeWhitespace(String(row || "")).toLowerCase();
      if (normalized) globalAsanaTaskedSourceUris.add(normalized);
    }
  }
  for (const rows of Object.values(state.asanaTaskedStatusIdsByHandle || {})) {
    for (const row of rows || []) {
      const normalized = normalizeWhitespace(String(row || ""));
      if (normalized) globalAsanaTaskedStatusIds.add(normalized);
    }
  }

  const processedAuthors: Array<{
    author: string;
    handle: string;
    fetchedPosts: number;
    newPostsDetected: number;
    deferredNewPosts?: number;
    skippedAsBootstrap: boolean;
    processedPosts: ProcessedPost[];
    error?: string;
  }> = [];
  let budgetExceeded = false;
  let skippedAuthorsDueToBudget = 0;

  for (let watchIndex = 0; watchIndex < batch.length; watchIndex += 1) {
    if (Date.now() - startedAtMs >= runBudgetMs) {
      budgetExceeded = true;
      skippedAuthorsDueToBudget = Math.max(0, batch.length - watchIndex);
      break;
    }
    const watch = batch[watchIndex];
    const handleKey = watch.handle.toLowerCase();
    const asanaTaskedByHandle =
      state.asanaTaskedSourceUrisByHandle || (state.asanaTaskedSourceUrisByHandle = {});
    const asanaTaskedStatusByHandle =
      state.asanaTaskedStatusIdsByHandle || (state.asanaTaskedStatusIdsByHandle = {});
    const asanaTaskedSourceUris = toLowerSet(asanaTaskedByHandle[handleKey]);
    const asanaTaskedStatusIds = toNormalizedSet(asanaTaskedStatusByHandle[handleKey]);

    try {
      let fetchedPosts = await withTimeout(
        fetchLatestPostsForAuthor(watch, maxPostsPerAuthor),
        perAuthorFetchTimeoutMs,
        `fetch posts for @${watch.handle}`
      );
      let latestStatus = fetchedPosts[0]?.statusId;
      let lastSeen = state.lastSeenStatusIdByHandle[handleKey] || "";
      if (authorFilter && backfill && forceRun) {
        // Explicit targeted backfills should replay historical scope regardless of saved cursor.
        lastSeen = "";
      }

      if (!latestStatus) {
        processedAuthors.push({
          author: watch.author,
          handle: watch.handle,
          fetchedPosts: 0,
          newPostsDetected: 0,
          skippedAsBootstrap: false,
          processedPosts: [],
        });
        continue;
      }

      if (!state.lastSeenStatusIdByHandle[handleKey] && !backfill) {
        state.lastSeenStatusIdByHandle[handleKey] = latestStatus;
        processedAuthors.push({
          author: watch.author,
          handle: watch.handle,
          fetchedPosts: fetchedPosts.length,
          newPostsDetected: 0,
          skippedAsBootstrap: true,
          processedPosts: [],
        });
        continue;
      }

      let previousIndex = lastSeen
        ? fetchedPosts.findIndex((post) => post.statusId === lastSeen)
        : -1;

      const oldestFetchedTs = (() => {
        let oldest = Number.POSITIVE_INFINITY;
        for (const post of fetchedPosts) {
          const ts = Date.parse(post.contentCreatedAt);
          if (!Number.isFinite(ts)) continue;
          if (ts < oldest) oldest = ts;
        }
        return oldest;
      })();

      const shouldExpandFetchForCatchup =
        !backfill &&
        autoBackfillWindowHours > 0 &&
        (
          previousIndex === -1 ||
          (fetchedPosts.length >= maxPostsPerAuthor &&
            Number.isFinite(oldestFetchedTs) &&
            oldestFetchedTs >= autoBackfillCutoffTs)
        );

      if (shouldExpandFetchForCatchup) {
        const expanded = await fetchLatestPostsForAuthor(watch, autoBackfillMaxPostsPerAuthor);
        if (expanded.length > fetchedPosts.length) {
          fetchedPosts = expanded;
          latestStatus = fetchedPosts[0]?.statusId || latestStatus;
          previousIndex = lastSeen
            ? fetchedPosts.findIndex((post) => post.statusId === lastSeen)
            : -1;
        }
      }

      let newPostsNewestFirst = (() => {
        if (!lastSeen) return [...fetchedPosts];
        if (previousIndex === -1) {
          // If cursor/state drifted, recover missed posts from a bounded recent window automatically.
          if (!backfill && autoBackfillWindowHours > 0) {
            return fetchedPosts.filter((post) => {
              const ts = Date.parse(post.contentCreatedAt);
              return Number.isFinite(ts) && ts >= autoBackfillCutoffTs;
            });
          }
          return [...fetchedPosts];
        }
        return fetchedPosts.slice(0, previousIndex);
      })();

      if (!backfill && autoBackfillWindowHours > 0) {
        newPostsNewestFirst = newPostsNewestFirst.filter((post) => {
          const ts = Date.parse(post.contentCreatedAt);
          return Number.isFinite(ts) && ts >= autoBackfillCutoffTs;
        });
      }

      const allNewPosts = [...newPostsNewestFirst].reverse();
      const newPosts = allNewPosts.slice(0, maxNewPostsPerAuthorPerRun);
      const deferredNewPosts = Math.max(0, allNewPosts.length - newPosts.length);
      const referencedFetchTimeoutMs = parsePositiveInt(
        process.env.AUTOMATION_REFERENCE_FETCH_TIMEOUT_MS || null,
        12_000,
        2_000,
        60_000
      );
      let referencedOriginalPosts: ParsedPost[] = [];
      try {
        referencedOriginalPosts = await withTimeout(
          fetchReferencedOriginalPosts({
            sourcePosts: newPosts,
            sourceWatch: watch,
            watchByHandle: targetedWatchByHandle,
          }),
          referencedFetchTimeoutMs,
          "referenced-post fetch"
        );
      } catch (error) {
        console.warn("Referenced post traversal timed out/failed; continuing without references.", {
          handle: watch.handle,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const postsToProcess = [...newPosts, ...referencedOriginalPosts];

      const processedPosts: ProcessedPost[] = [];
      for (const post of postsToProcess) {
        const ingestWatch = post.targetWatch || watch;
        const sourceKey = post.sourceUri.toLowerCase();
        const statusKey = normalizeWhitespace(post.statusId);
        let ingestedToRag = false;
        let ragSkippedReason: string | undefined;
        if (post.referenceTaskOnly) {
          ragSkippedReason = "reference-task-only";
        } else {
          const ingestAuthorNormalized = normalizeAuthorForBlobPath(
            ingestWatch.author,
            post.statusId
          );
          const existingUris =
            existingSourceUriCache.get(ingestAuthorNormalized) ||
            (await loadAuthorSourceUriSet(ingestAuthorNormalized));
          existingSourceUriCache.set(ingestAuthorNormalized, existingUris);
          const alreadyInRag = existingUris.has(sourceKey);
          if (alreadyInRag) {
            ragSkippedReason = "already-in-rag";
          } else if (!dryRun && ingestToRag) {
            await withTimeout(
              ingestPostIntoRag(post, ingestWatch),
              perPostIngestTimeoutMs,
              `ingest ${post.statusId}`
            );
            existingUris.add(sourceKey);
            ingestedToRag = true;
          } else if (dryRun) {
            ragSkippedReason = "dry-run";
          } else if (!ingestToRag) {
            ragSkippedReason = "ingest-disabled";
          }
        }

        let asana: AsanaResult = { created: false, reason: "not-attempted" };
        const taskWatch = post.targetWatch || watch;
        const alreadyTaskedBySource =
          asanaTaskedSourceUris.has(sourceKey) || globalAsanaTaskedSourceUris.has(sourceKey);
        const alreadyTaskedByStatus = statusKey
          ? asanaTaskedStatusIds.has(statusKey) || globalAsanaTaskedStatusIds.has(statusKey)
          : false;
        if (!dryRun && (alreadyTaskedBySource || alreadyTaskedByStatus)) {
          asana = { created: false, reason: "already-tasked" };
          // Backfill both dedupe indexes so a partial old state self-heals.
          asanaTaskedSourceUris.add(sourceKey);
          globalAsanaTaskedSourceUris.add(sourceKey);
          if (statusKey) asanaTaskedStatusIds.add(statusKey);
          if (statusKey) globalAsanaTaskedStatusIds.add(statusKey);
        } else {
          try {
            asana = await withTimeout(
              createAsanaTask({
                watch: taskWatch,
                post,
                dryRun,
                settings,
              }),
              perPostAsanaTimeoutMs,
              `asana ${post.statusId}`
            );
          } catch (error) {
            const message = normalizeWhitespace(
              error instanceof Error ? error.message : String(error)
            );
            asana = {
              created: false,
              reason: `post-processing-failed: ${message.slice(0, 220)}`,
            };
          }
        }

        const dedupeHit = !asana.created && asana.reason.startsWith("already-tasked");
        if (!dryRun && (asana.created || dedupeHit)) {
          asanaTaskedSourceUris.add(sourceKey);
          globalAsanaTaskedSourceUris.add(sourceKey);
          if (statusKey) asanaTaskedStatusIds.add(statusKey);
          if (statusKey) globalAsanaTaskedStatusIds.add(statusKey);
        }

        if (!dryRun) {
          try {
            const seenAt = new Date().toISOString();
            const isInRag = ingestedToRag || ragSkippedReason === "already-in-rag";
            await withTimeout(
              trackProcessedPostInDb(post, ingestWatch, {
                isInRag,
                ragReason: ragSkippedReason || (ingestedToRag ? "ingested" : ""),
                runKey,
                seenAt,
              }),
              perPostIngestTimeoutMs,
              `track ${post.statusId}`
            );
          } catch (error) {
            const message = normalizeWhitespace(
              error instanceof Error ? error.message : String(error)
            );
            console.warn("Failed to upsert tracked_x_posts row; continuing.", {
              statusId: post.statusId,
              sourceUri: post.sourceUri,
              author: ingestWatch.author,
              handle: ingestWatch.handle,
              error: message.slice(0, 240),
            });
          }
        }

        processedPosts.push({
          sourceUri: post.sourceUri,
          statusId: post.statusId,
          ingestedToRag,
          ingestedAuthor: ingestWatch.author,
          referenceIngestOnly: post.referenceIngestOnly,
          asana,
          ragSkippedReason,
        });
      }

      const newestProcessedStatusId = newPosts.length
        ? newPosts[newPosts.length - 1]?.statusId || ""
        : "";
      state.lastSeenStatusIdByHandle[handleKey] = newestProcessedStatusId || latestStatus;
      asanaTaskedByHandle[handleKey] = trimRecent(asanaTaskedSourceUris, 1000);
      asanaTaskedStatusByHandle[handleKey] = trimRecent(asanaTaskedStatusIds, 1000);
      processedAuthors.push({
        author: watch.author,
        handle: watch.handle,
        fetchedPosts: fetchedPosts.length,
        newPostsDetected: allNewPosts.length,
        deferredNewPosts,
        skippedAsBootstrap: false,
        processedPosts,
      });
    } catch (error) {
      processedAuthors.push({
        author: watch.author,
        handle: watch.handle,
        fetchedPosts: 0,
        newPostsDetected: 0,
        skippedAsBootstrap: false,
        processedPosts: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!authorFilter) {
    const advancedBy = Math.min(processedAuthors.length, batch.length);
    state.cursor = (state.cursor + advancedBy) % filtered.length;
  }
  state.lastRunStartedAt = startedAt;
  state.updatedAt = new Date().toISOString();

  let statePath = "";
  if (!dryRun) {
    statePath = await saveMonitorState(state);
  }

  const runSummary = {
    runKey,
    startedAt,
    finishedAt: new Date().toISOString(),
    dryRun,
    backfill,
    ingestToRag,
    forceRun,
    batchSizeRequested: batchSize,
    maxPostsPerAuthor,
    topK,
    runBudgetMs,
    budgetExceeded,
    skippedAuthorsDueToBudget,
    pollIntervalMinutes: settings.pollIntervalMinutes,
    processedAuthorCount: processedAuthors.length,
    processedAuthors,
    statePath,
  };

  const persistedRun = await persistMonitorRun(runKey, runSummary);

  return jsonResponse(200, {
    ok: true,
    ...runSummary,
    ...persistedRun,
  });
  } finally {
    if (monitorLockAcquired) {
      await releaseMonitorRunLock(runLockOwner);
    }
  }
}

export async function GET(req: Request): Promise<Response> {
  try {
    return await handleMonitor(req);
  } catch (error) {
    return jsonResponse(500, {
      error: "monitor-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function POST(req: Request): Promise<Response> {
  return GET(req);
}
