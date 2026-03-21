import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ComponentProps } from "react";
import { list } from "@vercel/blob";
import fallbackReport from "@/data/reports/ingestion-report.json";
import { loadManagedWatchAuthors } from "@/lib/automation/watchlist";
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
type ReadyState = "Ready" | "Pending";
type AuthorCentroidSimilarity = {
  score: number;
  raw: number;
};
type MonitorRunsLoadResult = {
  report?: MonitorRunsReport;
  authorDeltas: Map<string, AuthorIngestionDelta>;
};
export type ReportRouteTab = "authors" | "replies" | "polling";

const TWITTER_EPOCH_MS = BigInt("1288834974657");
const MONITOR_RUNS_PREFIX = "automation/x-monitor-runs/";
const MONITOR_RUNS_FETCH_LIMIT = 80;
const MONITOR_RUNS_LIST_PAGE_SIZE = 1000;
const SOOFI_AUTHOR = "Soofi Safavi";
const SOOFI_PREFIX = "investors/soofisafavi/";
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
  centroidStatusByAuthor: Map<string, ReadyState>;
  centroidSimilarityByAuthor: Map<string, AuthorCentroidSimilarity>;
}> {
  const centroidStatusByAuthor = new Map<string, ReadyState>();
  const similarityByAuthor = new Map<string, AuthorCentroidSimilarity>();
  const uniqueAuthors = Array.from(
    new Set(authors.map((author) => normalizeAuthor(author)).filter(Boolean))
  );
  if (!uniqueAuthors.length) {
    return {
      centroidStatusByAuthor,
      centroidSimilarityByAuthor: similarityByAuthor,
    };
  }

  const anchorAuthorNormalized = normalizeAuthor(anchorAuthor);
  if (!anchorAuthorNormalized) {
    return {
      centroidStatusByAuthor,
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
      centroidStatusByAuthor,
      centroidSimilarityByAuthor: similarityByAuthor,
    };
  }

  const embeddingById = new Map<string, number[]>();
  for (const row of vectors) {
    if (!Array.isArray(row.embedding) || !row.embedding.length) continue;
    embeddingById.set(row.id, row.embedding);
  }

  for (const authorNormalized of uniqueAuthors) {
    const candidateEmbedding = embeddingById.get(centroidVectorIdForAuthor(authorNormalized));
    if (!candidateEmbedding) {
      centroidStatusByAuthor.set(authorNormalized, "Pending");
      continue;
    }
    centroidStatusByAuthor.set(authorNormalized, "Ready");
  }

  const anchorEmbedding = embeddingById.get(centroidVectorIdForAuthor(anchorAuthorNormalized));
  if (!anchorEmbedding) {
    return {
      centroidStatusByAuthor,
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
    centroidStatusByAuthor,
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

async function loadSoofiRepliesReportFromBlobs(): Promise<AuthorRepliesReport | undefined> {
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

  let handleToAuthor = new Map<string, string>();
  try {
    const authorHandleMap = await loadJson<Record<string, string>>("data/config/author-x-handles.json");
    handleToAuthor = new Map<string, string>(
      Object.entries(authorHandleMap)
        .map(
          ([author, handle]) =>
            [normalizeSpace(handle).toLowerCase(), normalizeSpace(author)] as [string, string]
        )
        .filter(([handle, author]) => Boolean(handle && author))
    );
  } catch {
    // no-op: knownAuthor lookup is optional
  }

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

  let scannedRecords = 0;
  let replyStyleRecords = 0;
  let fetchErrors = 0;

  for (const item of fetched) {
    if (!item.ok) {
      fetchErrors += 1;
      continue;
    }

    scannedRecords += 1;
    const record = item.record || {};
    const handles = extractLeadingMentionHandles((record as { content?: string }).content);
    if (!handles.length) continue;
    replyStyleRecords += 1;

    const parsedDate =
      parseIsoOrDate((record as { contentCreatedAt?: string }).contentCreatedAt) ||
      parseIsoOrDate((record as { date?: string }).date) ||
      parseIsoOrDate((record as { createdAt?: string }).createdAt);

    for (const handle of handles) {
      if (!handle || handle === "ssafavi") continue;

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

  return {
    generatedAt: new Date().toISOString(),
    author: SOOFI_AUTHOR,
    prefix: SOOFI_PREFIX,
    totals: {
      scannedRecords,
      replyStyleRecords,
      uniqueReplyTargets: replies.length,
      fetchErrors,
    },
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

function applyAuthorStatusesToReport(
  report: IngestionReport,
  centroidStatusByAuthor: Map<string, ReadyState>,
  centroidSimilarityByAuthor: Map<string, AuthorCentroidSimilarity>
): IngestionReport {
  return {
    ...report,
    authors: report.authors.map((row) => ({
      ...row,
      centroidStatus: centroidStatusByAuthor.get(normalizeAuthor(row.author)) || "Pending",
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

async function loadMonitorRunsFromBlobs(): Promise<MonitorRunsLoadResult> {
  const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
  let cursor: string | undefined;

  while (true) {
    const response = await listBlobPage(MONITOR_RUNS_PREFIX, MONITOR_RUNS_LIST_PAGE_SIZE, cursor);

    if (!response) break;
    blobs.push(...response.blobs);
    if (!response.hasMore || !response.cursor) break;
    cursor = response.cursor;
  }

  if (!blobs.length) {
    return {
      report: undefined,
      authorDeltas: new Map<string, AuthorIngestionDelta>(),
    };
  }

  const recentBlobs = [...blobs]
    .sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime())
    .slice(0, MONITOR_RUNS_FETCH_LIMIT);

  const parsedRuns = await Promise.all(
    recentBlobs.map(async (blob) => {
      try {
        const response = await fetch(blob.url, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const run = await response.json();
        const processedAuthors: Array<{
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
        }> = Array.isArray(run?.processedAuthors) ? run.processedAuthors : [];

        const fetchedPosts = sum(processedAuthors.map((author) => toNumber(author.fetchedPosts)));
        const newPostsDetected = sum(
          processedAuthors.map((author) => toNumber(author.newPostsDetected))
        );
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
            const ingestedToRagForAuthor = processedPostsForAuthor.filter(
              (post) => Boolean(post?.ingestedToRag)
            ).length;
            const asanaCreatedForAuthor = processedPostsForAuthor.filter(
              (post) => Boolean(post?.asana?.created)
            ).length;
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
          startedAt && finishedAt
            ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt))
            : null;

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
          stateBlobPath: typeof run?.stateBlobPath === "string" ? run.stateBlobPath : "",
          runBlobPath: blob.pathname,
          authorErrors,
          processedAuthors: processedAuthorRows,
          ingestedByAuthor,
        };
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
          stateBlobPath: "",
          runBlobPath: blob.pathname,
          error: error instanceof Error ? error.message : String(error),
          authorErrors: [],
          processedAuthors: [],
          ingestedByAuthor: [],
        };
      }
    })
  );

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

function monitorRunIdentity(run: MonitorRunsReport["runs"][number], index: number): string {
  return run.runBlobPath || `${run.startedAt}|${run.stateBlobPath || ""}|${index}`;
}

function summarizeMonitorRuns(runs: MonitorRunsReport["runs"]): MonitorRunsReport {
  return {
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
  };
}

function mergeMonitorRunsReports(
  liveReport: MonitorRunsReport | undefined,
  staticReport: MonitorRunsReport | undefined
): MonitorRunsReport | undefined {
  if (!liveReport?.runs?.length) return staticReport;
  if (!staticReport?.runs?.length) return liveReport;

  const mergedById = new Map<string, MonitorRunsReport["runs"][number]>();
  for (const [index, run] of staticReport.runs.entries()) {
    mergedById.set(monitorRunIdentity(run, index), run);
  }
  for (const [index, run] of liveReport.runs.entries()) {
    mergedById.set(monitorRunIdentity(run, index), run);
  }

  const mergedRuns = Array.from(mergedById.values()).sort((a, b) => compareIsoDesc(a.startedAt, b.startedAt));
  return summarizeMonitorRuns(mergedRuns);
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
      replyStyleRecords: 0,
      uniqueReplyTargets: 0,
      fetchErrors: 0,
    },
    replies: [],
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
  const reportPromise = loadJson<DashboardProps["report"]>("data/reports/ingestion-report.json").catch(
    () => fallbackReport as DashboardProps["report"]
  );

  const repliesReportPromise = (async (): Promise<DashboardProps["repliesReport"]> => {
    try {
      return await loadJson<NonNullable<DashboardProps["repliesReport"]>>(
        "data/reports/soofi-replies-report.json"
      );
    } catch {
      const fallbackFromBlobs = await loadSoofiRepliesReportFromBlobs();
      if (fallbackFromBlobs) return fallbackFromBlobs;
      return {
        generatedAt: new Date().toISOString(),
        author: SOOFI_AUTHOR,
        prefix: SOOFI_PREFIX,
        totals: {
          scannedRecords: 0,
          replyStyleRecords: 0,
          uniqueReplyTargets: 0,
          fetchErrors: 0,
        },
        replies: [],
      };
    }
  })();

  let report = emptyReport();
  let repliesReport = emptyRepliesReport();
  let monitorRunsReport = emptyMonitorRunsReport();

  if (initialTab === "authors") {
    const [baseReport, monitorRunsLoad, managedWatchAuthors] = await Promise.all([
      reportPromise,
      loadMonitorRunsFromBlobs(),
      loadManagedWatchAuthors(),
    ]);
    const liveReport = mergeIngestionReportWithDeltas(baseReport, monitorRunsLoad.authorDeltas);
    const existingAuthors = new Set(liveReport.authors.map((row) => normalizeAuthor(row.author)));
    const missingManagedAuthors = managedWatchAuthors.filter(
      (row) => !existingAuthors.has(normalizeAuthor(row.author))
    );
    const managedAuthorRows = await loadAuthorRowsFromBlobs(missingManagedAuthors);
    const mergedReport = mergeIngestionReportWithRows(liveReport, managedAuthorRows);
    const centroidMetrics = await loadCentroidSimilarityByAuthor(
      mergedReport.authors.map((row) => row.author)
    );
    report = applyAuthorStatusesToReport(
      mergedReport,
      centroidMetrics.centroidStatusByAuthor,
      centroidMetrics.centroidSimilarityByAuthor
    );
  } else if (initialTab === "replies") {
    repliesReport = (await repliesReportPromise) || emptyRepliesReport();
  } else {
    const [monitorRunsLoad, staticMonitorRunsReport] = await Promise.all([
      loadMonitorRunsFromBlobs(),
      loadJson<NonNullable<DashboardProps["monitorRunsReport"]>>(
        "data/reports/x-monitor-runs-report.json"
      ).catch(() => undefined),
    ]);
    monitorRunsReport =
      mergeMonitorRunsReports(monitorRunsLoad.report, staticMonitorRunsReport) || emptyMonitorRunsReport();
  }

  return (
    <ReportingDashboard
      report={report}
      repliesReport={repliesReport}
      monitorRunsReport={monitorRunsReport}
      initialTab={initialTab}
    />
  );
}
