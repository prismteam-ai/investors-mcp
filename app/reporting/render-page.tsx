import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ComponentProps } from "react";
import { list } from "@vercel/blob";
import fallbackReport from "@/data/reports/ingestion-report.json";
import { ReportingDashboard } from "./reporting-dashboard";

type DashboardProps = ComponentProps<typeof ReportingDashboard>;
type MonitorRunsReport = NonNullable<DashboardProps["monitorRunsReport"]>;
type AuthorRepliesReport = NonNullable<DashboardProps["repliesReport"]>;
type MonitorAuthorError = {
  author: string;
  handle: string;
  error: string;
};
export type ReportRouteTab = "authors" | "replies" | "polling";

const MONITOR_RUNS_PREFIX = "automation/x-monitor-runs/";
const MONITOR_RUNS_FETCH_LIMIT = 250;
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

function normalizeSpace(value: unknown): string {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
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

async function loadMonitorRunsReportFromBlobs(): Promise<MonitorRunsReport | undefined> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) return undefined;

  const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
  let cursor: string | undefined;

  while (blobs.length < MONITOR_RUNS_FETCH_LIMIT) {
    const response = await list({
      token,
      prefix: MONITOR_RUNS_PREFIX,
      limit: 100,
      cursor,
    });
    blobs.push(...response.blobs);
    if (!response.hasMore || !response.cursor) break;
    cursor = response.cursor;
  }

  if (!blobs.length) return undefined;

  const runs = await Promise.all(
    blobs.slice(0, MONITOR_RUNS_FETCH_LIMIT).map(async (blob) => {
      try {
        const response = await fetch(blob.url, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const run = await response.json();
        const processedAuthors: Array<{
          author?: string;
          handle?: string;
          fetchedPosts?: number;
          newPostsDetected?: number;
          processedPosts?: Array<{ ingestedToRag?: boolean; asana?: { created?: boolean } }>;
          error?: string;
        }> = Array.isArray(run?.processedAuthors) ? run.processedAuthors : [];

        const fetchedPosts = sum(processedAuthors.map((author) => toNumber(author.fetchedPosts)));
        const newPostsDetected = sum(
          processedAuthors.map((author) => toNumber(author.newPostsDetected))
        );
        const processedPosts = sum(
          processedAuthors.map((author) => (Array.isArray(author.processedPosts) ? author.processedPosts.length : 0))
        );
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

        return {
          startedAt,
          finishedAt,
          durationMs,
          dryRun: Boolean(run?.dryRun),
          backfill: Boolean(run?.backfill),
          ingestToRag: Boolean(run?.ingestToRag),
          batchSizeRequested: toNumber(run?.batchSizeRequested),
          processedAuthorCount: toNumber(run?.processedAuthorCount),
          authorsWithErrors,
          fetchedPosts,
          newPostsDetected,
          processedPosts,
          ingestedToRag,
          asanaCreated,
          stateBlobPath: typeof run?.stateBlobPath === "string" ? run.stateBlobPath : "",
          runBlobPath: blob.pathname,
          authorErrors,
        };
      } catch (error) {
        return {
          startedAt: "",
          finishedAt: "",
          durationMs: null,
          dryRun: false,
          backfill: false,
          ingestToRag: false,
          batchSizeRequested: 0,
          processedAuthorCount: 0,
          authorsWithErrors: 1,
          fetchedPosts: 0,
          newPostsDetected: 0,
          processedPosts: 0,
          ingestedToRag: 0,
          asanaCreated: 0,
          stateBlobPath: "",
          runBlobPath: blob.pathname,
          error: error instanceof Error ? error.message : String(error),
          authorErrors: [],
        };
      }
    })
  );

  const orderedRuns = runs.sort((a, b) => compareIsoDesc(a.startedAt, b.startedAt));
  return {
    generatedAt: new Date().toISOString(),
    prefix: MONITOR_RUNS_PREFIX,
    totals: {
      runs: orderedRuns.length,
      dryRuns: orderedRuns.filter((run) => run.dryRun).length,
      runsWithErrors: orderedRuns.filter((run) => run.authorsWithErrors > 0 || run.error).length,
      authorsProcessed: sum(orderedRuns.map((run) => run.processedAuthorCount)),
      fetchedPosts: sum(orderedRuns.map((run) => run.fetchedPosts)),
      newPostsDetected: sum(orderedRuns.map((run) => run.newPostsDetected)),
      processedPosts: sum(orderedRuns.map((run) => run.processedPosts)),
      ingestedToRag: sum(orderedRuns.map((run) => run.ingestedToRag)),
      asanaCreated: sum(orderedRuns.map((run) => run.asanaCreated)),
    },
    runs: orderedRuns,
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

  const monitorRunsReportPromise = (async (): Promise<DashboardProps["monitorRunsReport"]> => {
    try {
      return await loadJson<NonNullable<DashboardProps["monitorRunsReport"]>>(
        "data/reports/x-monitor-runs-report.json"
      );
    } catch {
      return await loadMonitorRunsReportFromBlobs();
    }
  })();

  const [report, repliesReport, monitorRunsReport] = await Promise.all([
    reportPromise,
    repliesReportPromise,
    monitorRunsReportPromise,
  ]);

  return (
    <ReportingDashboard
      report={report}
      repliesReport={repliesReport}
      monitorRunsReport={monitorRunsReport}
      initialTab={initialTab}
    />
  );
}
