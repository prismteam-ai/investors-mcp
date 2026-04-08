import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ComponentProps } from "react";
import { list } from "@vercel/blob";
import fallbackReport from "@/data/reports/ingestion-report.json";
import { loadManagedWatchAuthors } from "@/lib/automation/watchlist";
import {
  listRecentMonitorRunsFromDb,
  loadAuthorRagConsumptionSummaryFromDb,
  loadAuthorRepliesReportFromDb,
  type AuthorRagConsumptionSummaryRow,
  type JsonObject,
} from "@/lib/db/monitor-admin";
import { fetchInvestorVectorsByIds } from "@/lib/upstash/vectorIndex";
import { ReportingDashboard } from "./reporting-dashboard";

type DashboardProps = ComponentProps<typeof ReportingDashboard>;
type IngestionReport = DashboardProps["report"];
type MonitorRunsReport = NonNullable<DashboardProps["monitorRunsReport"]>;
type AuthorRepliesReport = NonNullable<DashboardProps["repliesReport"]>;
type MonitorAuthorError = {
  author: string;
  handle: string;
  error: string;
};
type AuthorIngestionDelta = {
  author: string;
  companies: Set<string>;
  sourceUris: Set<string>;
  publishDates: Set<string>;
  contentCreatedAtFrom: string;
  contentCreatedAtTo: string;
  indexedAtFrom: string;
  indexedAtTo: string;
};
type AuthorCentroidSimilarity = {
  score: number;
  raw: number;
};
type MonitorRunsLoadResult = {
  report?: MonitorRunsReport;
  authorDeltas: Map<string, AuthorIngestionDelta>;
};
type ParsedMonitorRun = MonitorRunsReport["runs"][number] & {
  ingestedByAuthor: AuthorIngestionDelta[];
};
export type ReportRouteTab = "authors" | "replies" | "polling";

const TWITTER_EPOCH_MS = BigInt("1288834974657");
const MONITOR_RUNS_PREFIX = "db://monitor_runs";
const MONITOR_RUNS_FETCH_LIMIT = 500;
const SOOFI_AUTHOR = "Soofi Safavi";
const SOOFI_PREFIX = "investors/soofisafavi/";
const SOOFI_SELF_HANDLE = "ssafavi";
const SOOFI_REPLIES_FETCH_LIMIT = 3000;

async function loadJson<T>(relativePath: string): Promise<T> {
  const absolutePath = join(process.cwd(), relativePath);
  const raw = await readFile(absolutePath, "utf-8");
  return JSON.parse(raw) as T;
}

function sum(values: number[]): number {
  return values.reduce((acc, value) => acc + value, 0);
}

function toNumber(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function safeIso(value: unknown): string {
  const timestamp = Date.parse(String(value || ""));
  if (Number.isNaN(timestamp)) return "";
  return new Date(timestamp).toISOString();
}

function compareIsoDesc(a: string, b: string): number {
  const tsA = Date.parse(a || "");
  const tsB = Date.parse(b || "");
  if (Number.isNaN(tsA) && Number.isNaN(tsB)) return 0;
  if (Number.isNaN(tsA)) return 1;
  if (Number.isNaN(tsB)) return -1;
  return tsB - tsA;
}

function compareDateAsc(a: string, b: string): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a.localeCompare(b);
}

function minDate(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return compareDateAsc(a, b) <= 0 ? a : b;
}

function maxDate(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return compareDateAsc(a, b) >= 0 ? a : b;
}

function normalizeSpace(value: unknown): string {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAuthor(value: string): string {
  return normalizeSpace(value).replace(/\s+/g, "").toLowerCase();
}

function inferStructuredSegmentFromBlobPath(pathname: string, prefix: string): string {
  const relativePath = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : pathname;
  const fileName = relativePath.split("/").pop() || relativePath;
  const normalized = fileName.toLowerCase();
  if (normalized === "_schema-v2-ready.json" || normalized === "_schema-v2-pending.json") {
    return "schema_marker";
  }
  if (/^post(?:-[^.]+)?\.json$/.test(normalized)) return "post_full";
  if (/^article-full(?:-[^.]+)?\.json$/.test(normalized)) {
    return "article_full";
  }
  if (/^article-paragraph(?:-[^.]+)?\.json$/.test(normalized)) {
    return "article_paragraph";
  }
  return "";
}

function looksLikeXStatusUrl(sourceUri: unknown, expectedHandle?: string): boolean {
  const normalizedSourceUri = normalizeSpace(sourceUri);
  if (!normalizedSourceUri) return false;

  const match = normalizedSourceUri.match(
    /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/]+)\/status\/\d+/i
  );
  if (!match) return false;
  if (!expectedHandle) return true;

  return match[1]?.toLowerCase() === expectedHandle.toLowerCase();
}

function isLikelyAuthoredXPostRecord(
  pathname: string,
  prefix: string,
  sourceUri: unknown,
  selfHandle?: string
): boolean {
  const inferredSegmentType = inferStructuredSegmentFromBlobPath(pathname, prefix);
  if (inferredSegmentType === "post_full" || inferredSegmentType === "article_full") return true;
  if (
    inferredSegmentType === "article_paragraph" ||
    inferredSegmentType === "schema_marker"
  ) {
    return false;
  }

  return looksLikeXStatusUrl(sourceUri, selfHandle);
}

function centroidVectorIdForAuthor(authorNormalized: string): string {
  return `investors/${authorNormalized}/_centroid.json`;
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

function scaleCosineToHundred(raw: number): number {
  const scaled = ((raw + 1) / 2) * 100;
  const bounded = Math.max(0, Math.min(100, scaled));
  return Math.round(bounded * 10) / 10;
}

async function listBlobPage(
  prefix: string,
  limit: number,
  cursor?: string
): Promise<Awaited<ReturnType<typeof list>> | null> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  try {
    return token
      ? await list({
          token,
          prefix,
          limit,
          cursor,
        })
      : await list({
          prefix,
          limit,
          cursor,
        });
  } catch {
    try {
      return await list({
        prefix,
        limit,
        cursor,
      });
    } catch {
      return null;
    }
  }
}

async function loadCentroidSimilarityByAuthor(
  authors: string[],
  anchorAuthor = SOOFI_AUTHOR
): Promise<{
  centroidSimilarityByAuthor: Map<string, AuthorCentroidSimilarity>;
}> {
  const similarityByAuthor = new Map<string, AuthorCentroidSimilarity>();
  const uniqueAuthors = Array.from(
    new Set(authors.map((author) => normalizeAuthor(author)).filter(Boolean))
  );
  if (!uniqueAuthors.length) {
    return {
      centroidSimilarityByAuthor: similarityByAuthor,
    };
  }

  const anchorAuthorNormalized = normalizeAuthor(anchorAuthor);
  if (!anchorAuthorNormalized) {
    return {
      centroidSimilarityByAuthor: similarityByAuthor,
    };
  }

  const ids = Array.from(
    new Set(
      [anchorAuthorNormalized, ...uniqueAuthors].map((authorNormalized) =>
        centroidVectorIdForAuthor(authorNormalized)
      )
    )
  );

  let vectors: Awaited<ReturnType<typeof fetchInvestorVectorsByIds>> = [];
  try {
    vectors = await fetchInvestorVectorsByIds(ids);
  } catch {
    return {
      centroidSimilarityByAuthor: similarityByAuthor,
    };
  }

  const embeddingById = new Map<string, number[]>();
  for (const row of vectors) {
    if (!Array.isArray(row.embedding) || !row.embedding.length) continue;
    embeddingById.set(row.id, row.embedding);
  }

  const anchorEmbedding = embeddingById.get(centroidVectorIdForAuthor(anchorAuthorNormalized));
  if (!anchorEmbedding) {
    return {
      centroidSimilarityByAuthor: similarityByAuthor,
    };
  }

  for (const authorNormalized of uniqueAuthors) {
    const candidateEmbedding = embeddingById.get(centroidVectorIdForAuthor(authorNormalized));
    if (!candidateEmbedding) continue;
    const raw = cosineSimilarity(candidateEmbedding, anchorEmbedding);
    if (raw === null || !Number.isFinite(raw)) continue;
    similarityByAuthor.set(authorNormalized, {
      score: scaleCosineToHundred(raw),
      raw: Math.round(raw * 1_000_000) / 1_000_000,
    });
  }

  return {
    centroidSimilarityByAuthor: similarityByAuthor,
  };
}

function parseIsoOrDate(value: unknown): { iso: string; ts: number } | null {
  const raw = normalizeSpace(value);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const iso = `${raw}T00:00:00.000Z`;
    const ts = Date.parse(iso);
    return Number.isNaN(ts) ? null : { iso, ts };
  }
  const ts = Date.parse(raw);
  if (Number.isNaN(ts)) return null;
  return { iso: new Date(ts).toISOString(), ts };
}

function extractLeadingMentionHandles(content: unknown): string[] {
  let text = normalizeSpace(content);
  if (!text) return [];

  text = text.replace(/^[\s"'([{<]+/, "");
  text = text.replace(/^([.]+)\s*/, "");

  const handles: string[] = [];
  while (true) {
    const match = text.match(/^@([A-Za-z0-9_]{1,15})\b/);
    if (!match) break;
    handles.push(match[1].toLowerCase());
    text = text.slice(match[0].length);
    text = text.replace(/^[\s,.:;!?/\\\-–—)\]]+/, "");
  }

  return Array.from(new Set(handles));
}

function normalizeInteractionType(
  value: unknown
): "" | "original" | "reply" | "quote" | "repost" | "unknown" {
  const normalized = normalizeSpace(value).toLowerCase();
  if (
    normalized === "original" ||
    normalized === "reply" ||
    normalized === "quote" ||
    normalized === "repost" ||
    normalized === "unknown"
  ) {
    return normalized;
  }
  return "";
}

function classifySoofiReplyRecord(
  record: {
    content?: unknown;
    interactionType?: unknown;
    interactionParentAuthorHandle?: unknown;
  },
  selfHandle: string
): {
  isReplyToOther: boolean;
  targetHandles: string[];
} {
  const interactionType = normalizeInteractionType(record.interactionType);
  const parentAuthorHandle = normalizeSpace(record.interactionParentAuthorHandle).toLowerCase();
  const heuristicHandles = extractLeadingMentionHandles(record.content).filter(
    (handle) => handle && handle !== selfHandle
  );

  if (interactionType === "reply") {
    const targetHandles =
      parentAuthorHandle && parentAuthorHandle !== selfHandle ? [parentAuthorHandle] : [];
    return {
      isReplyToOther: !parentAuthorHandle || parentAuthorHandle !== selfHandle,
      targetHandles,
    };
  }

  if (interactionType === "quote" || interactionType === "repost") {
    return {
      isReplyToOther: false,
      targetHandles: [],
    };
  }

  return {
    isReplyToOther: heuristicHandles.length > 0,
    targetHandles: heuristicHandles,
  };
}

function statusIdToIso(statusId: string): string {
  const value = normalizeSpace(statusId);
  if (!/^\d+$/.test(value)) return "";
  try {
    const timestampMs = (BigInt(value) >> BigInt(22)) + TWITTER_EPOCH_MS;
    return new Date(Number(timestampMs)).toISOString();
  } catch {
    return "";
  }
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let index = 0;

  async function worker() {
    while (true) {
      const current = index;
      index += 1;
      if (current >= values.length) break;
      results[current] = await mapper(values[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, values.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function buildHandleToAuthorMap(
  managedWatchAuthors: Awaited<ReturnType<typeof loadManagedWatchAuthors>>
): Map<string, string> {
  const handleToAuthor = new Map<string, string>();
  for (const row of managedWatchAuthors) {
    const author = normalizeSpace(row.author);
    const handles = [row.handle, ...(row.handleAliases || [])]
      .map((value) => normalizeSpace(value).toLowerCase())
      .filter(Boolean);
    if (!author) continue;
    for (const handle of handles) {
      if (handleToAuthor.has(handle)) continue;
      handleToAuthor.set(handle, author);
    }
  }
  return handleToAuthor;
}

async function loadSoofiRepliesReportFromDb(
  managedWatchAuthors: Awaited<ReturnType<typeof loadManagedWatchAuthors>>
): Promise<AuthorRepliesReport | undefined> {
  const report = await loadAuthorRepliesReportFromDb({
    authorNormalized: normalizeAuthor(SOOFI_AUTHOR),
    author: SOOFI_AUTHOR,
    prefix: SOOFI_PREFIX,
  }).catch(() => null);
  if (!report) return undefined;

  const handleToAuthor = buildHandleToAuthorMap(managedWatchAuthors);
  return {
    ...report,
    replies: report.replies.map((row) => ({
      ...row,
      knownAuthor: row.knownAuthor || handleToAuthor.get(row.handle) || "",
    })),
  };
}

async function loadSoofiRepliesReportFromBlobs(
  managedWatchAuthors: Awaited<ReturnType<typeof loadManagedWatchAuthors>>
): Promise<AuthorRepliesReport | undefined> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) return undefined;

  const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
  let cursor: string | undefined;

  while (blobs.length < SOOFI_REPLIES_FETCH_LIMIT) {
    const response = await list({
      token,
      prefix: SOOFI_PREFIX,
      limit: 1000,
      cursor,
    });
    blobs.push(...response.blobs);
    if (!response.hasMore || !response.cursor) break;
    cursor = response.cursor;
  }

  if (!blobs.length) return undefined;

  const handleToAuthor = buildHandleToAuthorMap(managedWatchAuthors);

  const fetched = await mapWithConcurrency(blobs.slice(0, SOOFI_REPLIES_FETCH_LIMIT), 20, async (blob) => {
    try {
      const response = await fetch(blob.url, { cache: "no-store" });
      if (!response.ok) {
        return { ok: false as const };
      }
      const record = await response.json();
      return { ok: true as const, record };
    } catch {
      return { ok: false as const };
    }
  });

  const targets = new Map<
    string,
    {
      handle: string;
      knownAuthor: string;
      replyRecords: number;
      firstTs: number | null;
      lastTs: number | null;
      firstReplyDate: string;
      lastReplyDate: string;
      sourceExamples: string[];
    }
  >();
  const dailyActivity = new Map<
    string,
    {
      date: string;
      posts: number;
      replies: number;
    }
  >();

  let scannedRecords = 0;
  let replyRecords = 0;
  let fetchErrors = 0;
  const activityEvents: Array<{ activityAt: string; isReply: boolean }> = [];
  const replyActivityEvents: Array<{ handle: string; activityAt: string }> = [];

  for (const [index, item] of fetched.entries()) {
    if (!item.ok) {
      fetchErrors += 1;
      continue;
    }

    const record = item.record || {};
    const blobPathname = blobs[index]?.pathname || "";
    if (
      !isLikelyAuthoredXPostRecord(
        blobPathname,
        SOOFI_PREFIX,
        (record as { sourceUri?: string }).sourceUri,
        SOOFI_SELF_HANDLE
      )
    ) {
      continue;
    }

    scannedRecords += 1;
    const replyClassification = classifySoofiReplyRecord(
      record as {
        content?: string;
        interactionType?: string;
        interactionParentAuthorHandle?: string;
      },
      SOOFI_SELF_HANDLE
    );

    const parsedDate =
      parseIsoOrDate((record as { contentCreatedAt?: string }).contentCreatedAt) ||
      parseIsoOrDate((record as { date?: string }).date) ||
      parseIsoOrDate((record as { createdAt?: string }).createdAt);
    const activityDate = parsedDate?.iso.slice(0, 10) || "";
    if (parsedDate?.iso) {
      activityEvents.push({
        activityAt: parsedDate.iso,
        isReply: replyClassification.isReplyToOther,
      });
    }

    if (activityDate && !dailyActivity.has(activityDate)) {
      dailyActivity.set(activityDate, {
        date: activityDate,
        posts: 0,
        replies: 0,
      });
    }

    if (!replyClassification.isReplyToOther) {
      if (activityDate) {
        dailyActivity.get(activityDate)!.posts += 1;
      }
      continue;
    }

    replyRecords += 1;
    if (activityDate) {
      dailyActivity.get(activityDate)!.replies += 1;
    }

    for (const handle of replyClassification.targetHandles) {
      if (!handle) continue;

      if (!targets.has(handle)) {
        targets.set(handle, {
          handle,
          knownAuthor: handleToAuthor.get(handle) || "",
          replyRecords: 0,
          firstTs: null,
          lastTs: null,
          firstReplyDate: "",
          lastReplyDate: "",
          sourceExamples: [],
        });
      }

      const entry = targets.get(handle)!;
      entry.replyRecords += 1;

      if (parsedDate) {
        if (entry.firstTs === null || parsedDate.ts < entry.firstTs) {
          entry.firstTs = parsedDate.ts;
          entry.firstReplyDate = parsedDate.iso.slice(0, 10);
        }
        if (entry.lastTs === null || parsedDate.ts > entry.lastTs) {
          entry.lastTs = parsedDate.ts;
          entry.lastReplyDate = parsedDate.iso.slice(0, 10);
        }
        replyActivityEvents.push({
          handle,
          activityAt: parsedDate.iso,
        });
      }

      const sourceUri = normalizeSpace((record as { sourceUri?: string }).sourceUri);
      if (sourceUri && !entry.sourceExamples.includes(sourceUri)) {
        entry.sourceExamples.push(sourceUri);
      }
    }
  }

  const replies = Array.from(targets.values())
    .sort((a, b) => {
      if (b.replyRecords !== a.replyRecords) return b.replyRecords - a.replyRecords;
      return a.handle.localeCompare(b.handle);
    })
    .map(({ firstTs: _firstTs, lastTs: _lastTs, ...row }) => row);
  const dailyActivityRows = Array.from(dailyActivity.values()).sort((a, b) => b.date.localeCompare(a.date));

  return {
    generatedAt: new Date().toISOString(),
    author: SOOFI_AUTHOR,
    prefix: SOOFI_PREFIX,
    totals: {
      scannedRecords,
      replyRecords,
      uniqueReplyTargets: replies.length,
      fetchErrors,
    },
    dailyActivity: dailyActivityRows,
    activityEvents,
    replyActivityEvents,
    replies,
  };
}

function mergeIngestionReportWithDeltas(
  baseReport: IngestionReport,
  deltas: Map<string, AuthorIngestionDelta>
): IngestionReport {
  if (!deltas.size) return baseReport;

  const rows = baseReport.authors.map((row) => ({ ...row, companies: [...row.companies] }));
  const byAuthor = new Map<string, (typeof rows)[number]>(
    rows.map((row) => [normalizeSpace(row.author).toLowerCase(), row])
  );

  for (const delta of deltas.values()) {
    const key = normalizeSpace(delta.author).toLowerCase();
    if (!key) continue;

    let row = byAuthor.get(key);
    if (!row) {
      row = {
        author: delta.author,
        records: 0,
        uniqueSources: 0,
        companies: [],
        publishDateFrom: "",
        publishDateTo: "",
        contentCreatedAtFrom: "",
        contentCreatedAtTo: "",
        indexedAtFrom: "",
        indexedAtTo: "",
        uniquePublishDates: 0,
        missingDateFields: 0,
      };
      rows.push(row);
      byAuthor.set(key, row);
    }

    row.records += delta.sourceUris.size;
    row.uniqueSources += delta.sourceUris.size;
    row.publishDateFrom = minDate(row.publishDateFrom, delta.publishDates.size ? [...delta.publishDates].sort()[0] : "");
    row.publishDateTo = maxDate(
      row.publishDateTo,
      delta.publishDates.size ? [...delta.publishDates].sort()[delta.publishDates.size - 1] : ""
    );
    row.contentCreatedAtFrom = minDate(row.contentCreatedAtFrom, delta.contentCreatedAtFrom);
    row.contentCreatedAtTo = maxDate(row.contentCreatedAtTo, delta.contentCreatedAtTo);
    row.indexedAtFrom = minDate(row.indexedAtFrom, delta.indexedAtFrom);
    row.indexedAtTo = maxDate(row.indexedAtTo, delta.indexedAtTo);
    row.uniquePublishDates += delta.publishDates.size;

    for (const company of delta.companies) {
      if (!company) continue;
      if (!row.companies.includes(company)) {
        row.companies.push(company);
      }
    }
    row.companies.sort((a, b) => a.localeCompare(b));
  }

  rows.sort((a, b) => a.author.localeCompare(b.author));

  return {
    ...baseReport,
    generatedAt: new Date().toISOString(),
    totals: {
      ...baseReport.totals,
      authors: rows.length,
      records: rows.reduce((acc, row) => acc + row.records, 0),
      uniqueSources: rows.reduce((acc, row) => acc + row.uniqueSources, 0),
    },
    authors: rows,
  };
}

function mergeIngestionReportWithRows(
  baseReport: IngestionReport,
  supplementalRows: IngestionReport["authors"]
): IngestionReport {
  if (!supplementalRows.length) return baseReport;

  const byAuthor = new Map<string, IngestionReport["authors"][number]>();
  for (const row of baseReport.authors) {
    byAuthor.set(normalizeAuthor(row.author), {
      ...row,
      companies: [...row.companies],
    });
  }

  for (const row of supplementalRows) {
    const key = normalizeAuthor(row.author);
    if (!key) continue;
    byAuthor.set(key, {
      ...row,
      companies: [...row.companies],
    });
  }

  const authors = Array.from(byAuthor.values()).sort((a, b) => a.author.localeCompare(b.author));
  return {
    ...baseReport,
    generatedAt: new Date().toISOString(),
    totals: {
      ...baseReport.totals,
      authors: authors.length,
      records: authors.reduce((sum, row) => sum + row.records, 0),
      uniqueSources: authors.reduce((sum, row) => sum + row.uniqueSources, 0),
    },
    authors,
  };
}

function mergeIngestionReportWithConsumptionRows(
  baseReport: IngestionReport,
  consumptionRows: AuthorRagConsumptionSummaryRow[]
): IngestionReport {
  if (!consumptionRows.length) return baseReport;

  const byAuthor = new Map<string, IngestionReport["authors"][number]>();
  for (const row of baseReport.authors) {
    byAuthor.set(normalizeAuthor(row.author), {
      ...row,
      companies: [...row.companies],
    });
  }

  for (const row of consumptionRows) {
    const key = normalizeAuthor(row.author || row.authorNormalized);
    if (!key) continue;

    const existing = byAuthor.get(key);
    byAuthor.set(key, {
      author: normalizeSpace(row.author) || existing?.author || row.authorNormalized,
      records: Math.max(0, row.records),
      uniqueSources: Math.max(0, row.uniqueSources),
      companies: existing ? [...existing.companies] : [],
      publishDateFrom: row.publishDateFrom || existing?.publishDateFrom || "",
      publishDateTo: row.publishDateTo || existing?.publishDateTo || "",
      contentCreatedAtFrom: row.contentCreatedAtFrom || existing?.contentCreatedAtFrom || "",
      contentCreatedAtTo: row.contentCreatedAtTo || existing?.contentCreatedAtTo || "",
      indexedAtFrom: row.indexedAtFrom || existing?.indexedAtFrom || "",
      indexedAtTo: row.indexedAtTo || existing?.indexedAtTo || "",
      uniquePublishDates: Math.max(0, row.uniquePublishDates),
      missingDateFields: Math.max(0, row.missingDateFields),
    });
  }

  const authors = Array.from(byAuthor.values()).sort((a, b) => a.author.localeCompare(b.author));
  return {
    ...baseReport,
    generatedAt: new Date().toISOString(),
    totals: {
      ...baseReport.totals,
      authors: authors.length,
      records: authors.reduce((sum, row) => sum + row.records, 0),
      uniqueSources: authors.reduce((sum, row) => sum + row.uniqueSources, 0),
    },
    authors,
  };
}

function applyAuthorSimilarityToReport(
  report: IngestionReport,
  centroidSimilarityByAuthor: Map<string, AuthorCentroidSimilarity>
): IngestionReport {
  return {
    ...report,
    authors: report.authors.map((row) => ({
      ...row,
      centroidSimilarityScore: centroidSimilarityByAuthor.get(normalizeAuthor(row.author))?.score,
      centroidSimilarityRaw: centroidSimilarityByAuthor.get(normalizeAuthor(row.author))?.raw,
    })),
  };
}

async function loadAuthorRowsFromBlobs(
  managedAuthors: Array<{ author: string; company?: string }>
): Promise<IngestionReport["authors"]> {
  const uniqueAuthors = Array.from(
    new Map(
      managedAuthors
        .map((row) => {
          const author = normalizeSpace(row.author);
          const authorNormalized = normalizeAuthor(author);
          if (!authorNormalized) return null;
          return [authorNormalized, { author, company: normalizeSpace(row.company) }] as const;
        })
        .filter(
          (
            row
          ): row is readonly [string, { author: string; company: string }] => Boolean(row)
        )
    ).values()
  );

  const rows = await mapWithConcurrency(uniqueAuthors, 4, async ({ author, company }) => {
    const authorNormalized = normalizeAuthor(author);
    if (!authorNormalized) return null;

    const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
    let cursor: string | undefined;
    const prefix = `investors/${authorNormalized}/`;

    while (true) {
      const page = await listBlobPage(prefix, 1000, cursor);
      if (!page) break;
      blobs.push(...page.blobs);
      if (!page.hasMore || !page.cursor) break;
      cursor = page.cursor;
    }

    if (!blobs.length) return null;

    const sourceUris = new Set<string>();
    const publishDates = new Set<string>();
    const companies = new Set<string>(company ? [company] : []);
    let resolvedAuthor = author;
    let contentCreatedAtFrom = "";
    let contentCreatedAtTo = "";
    let indexedAtFrom = "";
    let indexedAtTo = "";
    let missingDateFields = 0;

    const records = await mapWithConcurrency(blobs, 20, async (blob) => {
      try {
        const response = await fetch(blob.url, { cache: "no-store" });
        if (!response.ok) return null;
        return (await response.json()) as Record<string, unknown>;
      } catch {
        return null;
      }
    });

    for (const [index, record] of records.entries()) {
      if (!record) continue;

      const inferredSegmentType = inferStructuredSegmentFromBlobPath(blobs[index]?.pathname || "", prefix);
      if (!["post_full", "article_full", "article_paragraph"].includes(inferredSegmentType)) {
        continue;
      }

      const recordAuthor = normalizeSpace(record.author);
      if (recordAuthor) resolvedAuthor = recordAuthor;

      const recordCompany = normalizeSpace(record.company);
      if (recordCompany) companies.add(recordCompany);

      const sourceUri = normalizeSpace(record.sourceUri).toLowerCase();
      if (sourceUri) sourceUris.add(sourceUri);

      const contentCreatedAt = safeIso(record.contentCreatedAt);
      if (contentCreatedAt) {
        contentCreatedAtFrom = minDate(contentCreatedAtFrom, contentCreatedAt);
        contentCreatedAtTo = maxDate(contentCreatedAtTo, contentCreatedAt);
      }

      const indexedAt = safeIso(record.createdAt);
      if (indexedAt) {
        indexedAtFrom = minDate(indexedAtFrom, indexedAt);
        indexedAtTo = maxDate(indexedAtTo, indexedAt);
      }

      const publishDate =
        normalizeSpace(record.date) || (contentCreatedAt ? contentCreatedAt.slice(0, 10) : "");
      if (publishDate) {
        publishDates.add(publishDate);
      } else {
        missingDateFields += 1;
      }
    }

    if (!sourceUris.size && !publishDates.size && !contentCreatedAtFrom && !indexedAtFrom) {
      return null;
    }

    const sortedPublishDates = [...publishDates].sort((a, b) => a.localeCompare(b));
    return {
      author: resolvedAuthor,
      records: sourceUris.size,
      uniqueSources: sourceUris.size,
      companies: [...companies].sort((a, b) => a.localeCompare(b)),
      publishDateFrom: sortedPublishDates[0] || "",
      publishDateTo: sortedPublishDates[sortedPublishDates.length - 1] || "",
      contentCreatedAtFrom,
      contentCreatedAtTo,
      indexedAtFrom,
      indexedAtTo,
      uniquePublishDates: publishDates.size,
      missingDateFields,
    };
  });

  return rows.filter((row): row is IngestionReport["authors"][number] => Boolean(row));
}

function parseMonitorRunSummary(run: JsonObject, persisted: { id: string; runKey: string }): ParsedMonitorRun {
  const processedAuthors = (Array.isArray(run?.processedAuthors) ? run.processedAuthors : []) as Array<{
    author?: string;
    company?: string;
    handle?: string;
    fetchedPosts?: number;
    newPostsDetected?: number;
    processedPosts?: Array<{
      sourceUri?: string;
      statusId?: string;
      ingestedToRag?: boolean;
      ragSkippedReason?: string;
      asana?: { created?: boolean };
    }>;
    error?: string;
  }>;

  const fetchedPosts = sum(processedAuthors.map((author) => toNumber(author.fetchedPosts)));
  const newPostsDetected = sum(processedAuthors.map((author) => toNumber(author.newPostsDetected)));
  const processedPosts = sum(
    processedAuthors.map((author) => (Array.isArray(author.processedPosts) ? author.processedPosts.length : 0))
  );
  const alreadyInRagSkipped = sum(
    processedAuthors.map((author) =>
      Array.isArray(author.processedPosts)
        ? author.processedPosts.filter((post) => post?.ragSkippedReason === "already-in-rag").length
        : 0
    )
  );
  const netNewPosts = Math.max(0, processedPosts - alreadyInRagSkipped);
  const ingestedToRag = sum(
    processedAuthors.map((author) =>
      Array.isArray(author.processedPosts)
        ? author.processedPosts.filter((post) => post?.ingestedToRag).length
        : 0
    )
  );
  const asanaCreated = sum(
    processedAuthors.map((author) =>
      Array.isArray(author.processedPosts)
        ? author.processedPosts.filter((post) => Boolean(post?.asana?.created)).length
        : 0
    )
  );
  const processedAuthorRows = processedAuthors
    .map((author) => {
      const processedPostsForAuthor = Array.isArray(author.processedPosts) ? author.processedPosts : [];
      const alreadyInRagSkippedForAuthor = processedPostsForAuthor.filter(
        (post) => post?.ragSkippedReason === "already-in-rag"
      ).length;
      const ingestedToRagForAuthor = processedPostsForAuthor.filter((post) => Boolean(post?.ingestedToRag)).length;
      const asanaCreatedForAuthor = processedPostsForAuthor.filter((post) => Boolean(post?.asana?.created)).length;
      const processedCount = processedPostsForAuthor.length;
      const netNewForAuthor = Math.max(0, processedCount - alreadyInRagSkippedForAuthor);
      const authorName = normalizeSpace(author.author);
      const handle = normalizeSpace(author.handle);
      const company = normalizeSpace(author.company);
      const error = normalizeSpace(author.error);

      return {
        author: authorName,
        company,
        handle,
        fetchedPosts: toNumber(author.fetchedPosts),
        newPostsDetected: toNumber(author.newPostsDetected),
        netNewPosts: netNewForAuthor,
        alreadyInRagSkipped: alreadyInRagSkippedForAuthor,
        ingestedToRag: ingestedToRagForAuthor,
        asanaCreated: asanaCreatedForAuthor,
        error,
      };
    })
    .filter((author) => {
      return Boolean(
        author.author ||
          author.company ||
          author.handle ||
          author.fetchedPosts ||
          author.newPostsDetected ||
          author.netNewPosts ||
          author.alreadyInRagSkipped ||
          author.ingestedToRag ||
          author.asanaCreated ||
          author.error
      );
    });
  const authorsWithErrors = processedAuthors.filter((author) => Boolean(author.error)).length;
  const authorErrors: MonitorAuthorError[] = processedAuthors
    .filter((author) => Boolean(author.error))
    .map((author) => ({
      author: normalizeSpace(author.author),
      handle: normalizeSpace(author.handle),
      error: normalizeSpace(author.error),
    }));

  const startedAt = safeIso(run?.startedAt);
  const finishedAt = safeIso(run?.finishedAt);
  const durationMs =
    startedAt && finishedAt ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) : null;

  const ingestedByAuthor = processedAuthors
    .map((author) => {
      const authorName = normalizeSpace(author.author);
      const company = normalizeSpace(author.company);
      if (!authorName) return null;

      const ingestedPosts = (author.processedPosts || []).filter((post) => Boolean(post?.ingestedToRag));
      if (!ingestedPosts.length) return null;

      const sourceUris = new Set<string>();
      const publishDates = new Set<string>();
      let contentCreatedAtFrom = "";
      let contentCreatedAtTo = "";

      for (const post of ingestedPosts) {
        const sourceUri = normalizeSpace(post?.sourceUri);
        if (sourceUri) sourceUris.add(sourceUri.toLowerCase());

        const createdAtIso = statusIdToIso(normalizeSpace(post?.statusId));
        if (!createdAtIso) continue;

        const publishDate = createdAtIso.slice(0, 10);
        if (publishDate) publishDates.add(publishDate);
        contentCreatedAtFrom = minDate(contentCreatedAtFrom, createdAtIso);
        contentCreatedAtTo = maxDate(contentCreatedAtTo, createdAtIso);
      }

      return {
        author: authorName,
        companies: new Set(company ? [company] : []),
        sourceUris,
        publishDates,
        contentCreatedAtFrom,
        contentCreatedAtTo,
        indexedAtFrom: startedAt || finishedAt || "",
        indexedAtTo: finishedAt || startedAt || "",
      };
    })
    .filter((value): value is AuthorIngestionDelta => Boolean(value));

  return {
    startedAt,
    finishedAt,
    durationMs,
    skipped: Boolean(run?.skipped),
    skipReason: normalizeSpace(run?.skipReason),
    dryRun: Boolean(run?.dryRun),
    backfill: Boolean(run?.backfill),
    ingestToRag: Boolean(run?.ingestToRag),
    batchSizeRequested: toNumber(run?.batchSizeRequested),
    processedAuthorCount: toNumber(run?.processedAuthorCount),
    authorsWithErrors,
    fetchedPosts,
    newPostsDetected,
    processedPosts,
    netNewPosts,
    alreadyInRagSkipped,
    ingestedToRag,
    asanaCreated,
    statePath: typeof run?.statePath === "string" ? run.statePath : "",
    runId: persisted.id,
    runKey: typeof run?.runKey === "string" ? run.runKey : persisted.runKey,
    runPath: `db://monitor_runs/${persisted.id}`,
    authorErrors,
    processedAuthors: processedAuthorRows,
    ingestedByAuthor,
  };
}

async function loadMonitorRunsFromDb(): Promise<MonitorRunsLoadResult> {
  const persistedRuns = await listRecentMonitorRunsFromDb<JsonObject>(MONITOR_RUNS_FETCH_LIMIT);
  if (!persistedRuns.length) {
    return {
      report: undefined,
      authorDeltas: new Map<string, AuthorIngestionDelta>(),
    };
  }

  const parsedRuns: ParsedMonitorRun[] = persistedRuns.map((record) => {
    try {
      return parseMonitorRunSummary((record.summary || {}) as JsonObject, {
        id: record.id,
        runKey: record.runKey,
      });
    } catch (error) {
      return {
        startedAt: "",
        finishedAt: "",
        durationMs: null,
        skipped: false,
        skipReason: "",
        dryRun: false,
        backfill: false,
        ingestToRag: false,
        batchSizeRequested: 0,
        processedAuthorCount: 0,
        authorsWithErrors: 1,
        fetchedPosts: 0,
        newPostsDetected: 0,
        processedPosts: 0,
        netNewPosts: 0,
        alreadyInRagSkipped: 0,
        ingestedToRag: 0,
        asanaCreated: 0,
        statePath: "",
        runId: record.id,
        runKey: record.runKey,
        runPath: `db://monitor_runs/${record.id}`,
        error: error instanceof Error ? error.message : String(error),
        authorErrors: [],
        processedAuthors: [],
        ingestedByAuthor: [],
      };
    }
  });

  const orderedRuns = parsedRuns.sort((a, b) => compareIsoDesc(a.startedAt, b.startedAt));
  const authorDeltas = new Map<string, AuthorIngestionDelta>();
  for (const run of orderedRuns) {
    for (const delta of run.ingestedByAuthor || []) {
      const key = normalizeSpace(delta.author).toLowerCase();
      if (!key) continue;

      if (!authorDeltas.has(key)) {
        authorDeltas.set(key, {
          author: delta.author,
          companies: new Set<string>(),
          sourceUris: new Set<string>(),
          publishDates: new Set<string>(),
          contentCreatedAtFrom: "",
          contentCreatedAtTo: "",
          indexedAtFrom: "",
          indexedAtTo: "",
        });
      }

      const target = authorDeltas.get(key)!;
      for (const company of delta.companies) target.companies.add(company);
      for (const sourceUri of delta.sourceUris) target.sourceUris.add(sourceUri);
      for (const publishDate of delta.publishDates) target.publishDates.add(publishDate);
      target.contentCreatedAtFrom = minDate(target.contentCreatedAtFrom, delta.contentCreatedAtFrom);
      target.contentCreatedAtTo = maxDate(target.contentCreatedAtTo, delta.contentCreatedAtTo);
      target.indexedAtFrom = minDate(target.indexedAtFrom, delta.indexedAtFrom);
      target.indexedAtTo = maxDate(target.indexedAtTo, delta.indexedAtTo);
    }
  }

  const runs = orderedRuns.map(({ ingestedByAuthor: _ingestedByAuthor, ...run }) => run);
  return {
    report: {
      generatedAt: new Date().toISOString(),
      prefix: MONITOR_RUNS_PREFIX,
      totals: {
        runs: runs.length,
        dryRuns: runs.filter((run) => run.dryRun).length,
        runsWithErrors: runs.filter((run) => run.authorsWithErrors > 0 || run.error).length,
        authorsProcessed: sum(runs.map((run) => run.processedAuthorCount)),
        fetchedPosts: sum(runs.map((run) => run.fetchedPosts)),
        newPostsDetected: sum(runs.map((run) => run.newPostsDetected)),
        processedPosts: sum(runs.map((run) => run.processedPosts)),
        netNewPosts: sum(runs.map((run) => toNumber(run.netNewPosts))),
        alreadyInRagSkipped: sum(runs.map((run) => toNumber(run.alreadyInRagSkipped))),
        ingestedToRag: sum(runs.map((run) => run.ingestedToRag)),
        asanaCreated: sum(runs.map((run) => run.asanaCreated)),
      },
      runs,
    },
    authorDeltas,
  };
}

function emptyReport(): IngestionReport {
  return {
    generatedAt: new Date().toISOString(),
    prefix: "investors/",
    totals: {
      authors: 0,
      records: 0,
      uniqueSources: 0,
      fetchErrors: 0,
    },
    authors: [],
  };
}

function emptyRepliesReport(): AuthorRepliesReport {
  return {
    generatedAt: new Date().toISOString(),
    author: SOOFI_AUTHOR,
    prefix: SOOFI_PREFIX,
    totals: {
      scannedRecords: 0,
      replyRecords: 0,
      uniqueReplyTargets: 0,
      fetchErrors: 0,
    },
    dailyActivity: [],
    activityEvents: [],
    replyActivityEvents: [],
    replies: [],
  };
}

function normalizeRepliesReport(rawReport: unknown): AuthorRepliesReport {
  const report =
    rawReport && typeof rawReport === "object" && !Array.isArray(rawReport)
      ? (rawReport as Partial<AuthorRepliesReport> & {
          totals?: Partial<AuthorRepliesReport["totals"]> & { replyStyleRecords?: unknown };
        })
      : {};

  const isLegacyRepliesReport = report.totals?.replyStyleRecords !== undefined;

  return {
    generatedAt: normalizeSpace(report.generatedAt) || new Date().toISOString(),
    author: normalizeSpace(report.author) || SOOFI_AUTHOR,
    prefix: normalizeSpace(report.prefix) || SOOFI_PREFIX,
    totals: {
      scannedRecords: toNumber(report.totals?.scannedRecords),
      replyRecords: toNumber(report.totals?.replyRecords ?? report.totals?.replyStyleRecords),
      uniqueReplyTargets: toNumber(report.totals?.uniqueReplyTargets),
      fetchErrors: toNumber(report.totals?.fetchErrors),
    },
    dailyActivity: Array.isArray(report.dailyActivity)
      ? report.dailyActivity.map((row) => {
          const rawPosts = toNumber((row as { posts?: unknown }).posts);
          const rawReplies = toNumber((row as { replies?: unknown }).replies);
          return {
            date: normalizeSpace((row as { date?: unknown }).date),
            posts: isLegacyRepliesReport ? Math.max(0, rawPosts - rawReplies) : rawPosts,
            replies: rawReplies,
          };
        })
      : [],
    activityEvents: Array.isArray((report as { activityEvents?: unknown[] }).activityEvents)
      ? ((report as { activityEvents: unknown[] }).activityEvents || [])
          .map((row) => ({
            activityAt: normalizeSpace((row as { activityAt?: unknown }).activityAt),
            isReply: Boolean((row as { isReply?: unknown }).isReply),
          }))
          .filter((row) => Boolean(row.activityAt))
      : [],
    replyActivityEvents: Array.isArray((report as { replyActivityEvents?: unknown[] }).replyActivityEvents)
      ? ((report as { replyActivityEvents: unknown[] }).replyActivityEvents || [])
          .map((row) => ({
            handle: normalizeSpace((row as { handle?: unknown }).handle).toLowerCase(),
            activityAt: normalizeSpace((row as { activityAt?: unknown }).activityAt),
          }))
          .filter((row) => Boolean(row.handle) && Boolean(row.activityAt))
      : [],
    replies: Array.isArray(report.replies)
      ? report.replies.map((row) => ({
          handle: normalizeSpace((row as { handle?: unknown }).handle).toLowerCase(),
          knownAuthor: normalizeSpace((row as { knownAuthor?: unknown }).knownAuthor),
          replyRecords: toNumber((row as { replyRecords?: unknown }).replyRecords),
          firstReplyDate: normalizeSpace((row as { firstReplyDate?: unknown }).firstReplyDate),
          lastReplyDate: normalizeSpace((row as { lastReplyDate?: unknown }).lastReplyDate),
          sourceExamples: Array.isArray((row as { sourceExamples?: unknown[] }).sourceExamples)
            ? (row as { sourceExamples: unknown[] }).sourceExamples.map((value) => normalizeSpace(value)).filter(Boolean)
            : [],
        }))
      : [],
  };
}

function emptyMonitorRunsReport(): MonitorRunsReport {
  return {
    generatedAt: new Date().toISOString(),
    prefix: MONITOR_RUNS_PREFIX,
    totals: {
      runs: 0,
      dryRuns: 0,
      runsWithErrors: 0,
      authorsProcessed: 0,
      fetchedPosts: 0,
      newPostsDetected: 0,
      processedPosts: 0,
      netNewPosts: 0,
      alreadyInRagSkipped: 0,
      ingestedToRag: 0,
      asanaCreated: 0,
    },
    runs: [],
  };
}

export async function ReportingDashboardData({
  initialTab = "authors",
}: {
  initialTab?: ReportRouteTab;
}) {
  const managedWatchAuthorsPromise = loadManagedWatchAuthors();
  const reportPromise = loadJson<DashboardProps["report"]>("data/reports/ingestion-report.json").catch(
    () => fallbackReport as DashboardProps["report"]
  );

  const repliesReportPromise = (async (): Promise<DashboardProps["repliesReport"]> => {
    const managedWatchAuthors = await managedWatchAuthorsPromise;
    const reportFromDb = await loadSoofiRepliesReportFromDb(managedWatchAuthors);
    if (reportFromDb) return reportFromDb;

    const fallbackFromBlobs = await loadSoofiRepliesReportFromBlobs(managedWatchAuthors);
    if (fallbackFromBlobs) return fallbackFromBlobs;

    try {
      const report = await loadJson<NonNullable<DashboardProps["repliesReport"]>>(
        "data/reports/soofi-replies-report.json"
      );
      return normalizeRepliesReport(report);
    } catch {
      return emptyRepliesReport();
    }
  })();

  let report = emptyReport();
  let repliesReport = emptyRepliesReport();
  let monitorRunsReport = emptyMonitorRunsReport();
  const managedWatchAuthors = await managedWatchAuthorsPromise;

  if (initialTab === "authors") {
    const [baseReport, monitorRunsLoad, ragConsumptionRows] = await Promise.all([
      reportPromise,
      loadMonitorRunsFromDb(),
      loadAuthorRagConsumptionSummaryFromDb().catch(() => []),
    ]);
    const liveReportWithDeltas = mergeIngestionReportWithDeltas(baseReport, monitorRunsLoad.authorDeltas);
    const liveReport = mergeIngestionReportWithConsumptionRows(liveReportWithDeltas, ragConsumptionRows);
    const baseReportWithConsumption = mergeIngestionReportWithConsumptionRows(
      baseReport,
      ragConsumptionRows
    );
    const baseReportAuthors = new Set(
      baseReportWithConsumption.authors.map((row) => normalizeAuthor(row.author))
    );
    const managedAuthorsMissingFromBase = managedWatchAuthors.filter(
      (row) => !baseReportAuthors.has(normalizeAuthor(row.author))
    );
    const managedAuthorRows = await loadAuthorRowsFromBlobs(managedAuthorsMissingFromBase);
    const mergedReport = mergeIngestionReportWithRows(liveReport, managedAuthorRows);
    const centroidMetrics = await loadCentroidSimilarityByAuthor(
      mergedReport.authors.map((row) => row.author)
    );
    report = applyAuthorSimilarityToReport(mergedReport, centroidMetrics.centroidSimilarityByAuthor);
  } else if (initialTab === "replies") {
    repliesReport = (await repliesReportPromise) || emptyRepliesReport();
  } else {
    const monitorRunsLoad = await loadMonitorRunsFromDb();
    monitorRunsReport = monitorRunsLoad.report || emptyMonitorRunsReport();
  }

  return (
    <ReportingDashboard
      report={report}
      repliesReport={repliesReport}
      monitorRunsReport={monitorRunsReport}
      initialManagedWatchAuthors={managedWatchAuthors}
      initialTab={initialTab}
    />
  );
}
