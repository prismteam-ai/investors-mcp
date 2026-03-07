#!/usr/bin/env node

/**
 * Summarize monitor-x automation runs from blob logs.
 *
 * Usage:
 *   BLOB_READ_WRITE_TOKEN=<token> node scripts/report-x-monitor-runs.mjs [options]
 *
 * Options:
 *   --prefix <value>        Blob prefix (default: automation/x-monitor-runs/)
 *   --limit <n>             Blob list page size (default: 1000)
 *   --max-blobs <n>         Stop after N blobs (default: 500)
 *   --concurrency <n>       Concurrent blob fetches (default: 20)
 *   --json                  Print JSON output
 *   --output <path>         Write JSON output to file
 *   --help                  Show this help
 */

import { list } from "@vercel/blob";
import { mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    prefix: "automation/x-monitor-runs/",
    limit: 1000,
    maxBlobs: 500,
    concurrency: 20,
    json: false,
    output: "",
  };

  for (let i = 0; i < args.length; i += 1) {
    switch (args[i]) {
      case "--prefix":
        options.prefix = String(args[++i] || "").trim();
        break;
      case "--limit":
        options.limit = Number.parseInt(args[++i], 10);
        break;
      case "--max-blobs":
        options.maxBlobs = Number.parseInt(args[++i], 10);
        break;
      case "--concurrency":
        options.concurrency = Number.parseInt(args[++i], 10);
        break;
      case "--json":
        options.json = true;
        break;
      case "--output":
        options.output = String(args[++i] || "").trim();
        break;
      case "--help":
        console.log(`
Report X Monitor Runs

Usage:
  BLOB_READ_WRITE_TOKEN=<token> node scripts/report-x-monitor-runs.mjs [options]

Options:
  --prefix <value>        Blob prefix (default: automation/x-monitor-runs/)
  --limit <n>             Blob list page size (default: 1000)
  --max-blobs <n>         Stop after N blobs (default: 500)
  --concurrency <n>       Concurrent blob fetches (default: 20)
  --json                  Print JSON output
  --output <path>         Write JSON output to file
  --help                  Show this help
`);
        process.exit(0);
      default:
        if (args[i]?.startsWith("--")) {
          console.warn(`Warning: unknown option ${args[i]}`);
        }
        break;
    }
  }

  if (!Number.isFinite(options.limit) || options.limit < 1 || options.limit > 1000) {
    throw new Error("--limit must be between 1 and 1000");
  }
  if (!Number.isFinite(options.maxBlobs) || options.maxBlobs < 1) {
    throw new Error("--max-blobs must be >= 1");
  }
  if (!Number.isFinite(options.concurrency) || options.concurrency < 1 || options.concurrency > 200) {
    throw new Error("--concurrency must be between 1 and 200");
  }

  return options;
}

async function listAllBlobs({ prefix, limit, maxBlobs, token }) {
  const blobs = [];
  let cursor = undefined;

  while (true) {
    const response = await list({ prefix, limit, cursor, token });
    blobs.push(...response.blobs);
    if (!response.hasMore || blobs.length >= maxBlobs) break;
    cursor = response.cursor;
    if (!cursor) break;
  }

  return blobs.slice(0, maxBlobs);
}

async function mapWithConcurrency(values, concurrency, mapper) {
  const results = new Array(values.length);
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

function sum(values) {
  return values.reduce((acc, n) => acc + n, 0);
}

function toNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function safeIso(value) {
  const ts = Date.parse(String(value || ""));
  if (Number.isNaN(ts)) return "";
  return new Date(ts).toISOString();
}

function compareIsoDesc(a, b) {
  const aa = Date.parse(a || "");
  const bb = Date.parse(b || "");
  if (Number.isNaN(aa) && Number.isNaN(bb)) return 0;
  if (Number.isNaN(aa)) return 1;
  if (Number.isNaN(bb)) return -1;
  return bb - aa;
}

async function main() {
  const options = parseArgs();
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    console.error("Error: BLOB_READ_WRITE_TOKEN environment variable is required.");
    process.exit(1);
  }

  console.log(`Listing blobs with prefix "${options.prefix}"...`);
  const blobs = await listAllBlobs({
    prefix: options.prefix,
    limit: options.limit,
    maxBlobs: options.maxBlobs,
    token,
  });
  console.log(`Found ${blobs.length} blobs`);

  const entries = await mapWithConcurrency(blobs, options.concurrency, async (blob) => {
    try {
      const response = await fetch(blob.url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const run = await response.json();
      const processedAuthors = Array.isArray(run?.processedAuthors) ? run.processedAuthors : [];

      const fetchedPosts = sum(processedAuthors.map((author) => toNumber(author?.fetchedPosts)));
      const newPostsDetected = sum(processedAuthors.map((author) => toNumber(author?.newPostsDetected)));
      const processedPosts = sum(
        processedAuthors.map((author) =>
          Array.isArray(author?.processedPosts) ? author.processedPosts.length : 0
        )
      );
      const ingestedToRag = sum(
        processedAuthors.map((author) =>
          Array.isArray(author?.processedPosts)
            ? author.processedPosts.filter((post) => post?.ingestedToRag).length
            : 0
        )
      );
      const asanaCreated = sum(
        processedAuthors.map((author) =>
          Array.isArray(author?.processedPosts)
            ? author.processedPosts.filter((post) => post?.asana?.created).length
            : 0
        )
      );
      const authorsWithErrors = processedAuthors.filter((author) => author?.error).length;
      const authorErrors = processedAuthors
        .filter((author) => author?.error)
        .map((author) => ({
          author: typeof author?.author === "string" ? author.author : "",
          handle: typeof author?.handle === "string" ? author.handle : "",
          error: String(author?.error || ""),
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
        runBlobUrl: blob.url,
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
        runBlobUrl: blob.url,
        error: error instanceof Error ? error.message : String(error),
        authorErrors: [],
      };
    }
  });

  const runs = entries.sort((a, b) => compareIsoDesc(a.startedAt, b.startedAt));

  const report = {
    generatedAt: new Date().toISOString(),
    prefix: options.prefix,
    totals: {
      runs: runs.length,
      dryRuns: runs.filter((run) => run.dryRun).length,
      runsWithErrors: runs.filter((run) => run.authorsWithErrors > 0 || run.error).length,
      authorsProcessed: sum(runs.map((run) => run.processedAuthorCount)),
      fetchedPosts: sum(runs.map((run) => run.fetchedPosts)),
      newPostsDetected: sum(runs.map((run) => run.newPostsDetected)),
      processedPosts: sum(runs.map((run) => run.processedPosts)),
      ingestedToRag: sum(runs.map((run) => run.ingestedToRag)),
      asanaCreated: sum(runs.map((run) => run.asanaCreated)),
    },
    runs,
  };

  if (options.output) {
    const outputPath = options.output.startsWith("/") ? options.output : join(process.cwd(), options.output);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`Wrote report to ${outputPath}`);
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `Runs: ${report.totals.runs}, New posts detected: ${report.totals.newPostsDetected}, ` +
        `Asana tasks created: ${report.totals.asanaCreated}, Error runs: ${report.totals.runsWithErrors}`
    );
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
