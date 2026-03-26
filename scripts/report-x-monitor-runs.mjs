#!/usr/bin/env node

/**
 * Summarize monitor-x automation runs from Postgres-backed run records.
 *
 * Usage:
 *   POSTGRES_URL_NON_POOLING=<url> node scripts/report-x-monitor-runs.mjs [options]
 *
 * Options:
 *   --max-runs <n>         Stop after N runs (default: 500)
 *   --max-blobs <n>        Alias for --max-runs
 *   --json                 Print JSON output
 *   --output <path>        Write JSON output to file
 *   --help                 Show this help
 */

import postgres from "postgres";
import { mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";

const RUNS_PREFIX = "db://monitor_runs";

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    maxRuns: 500,
    json: false,
    output: "",
  };

  for (let i = 0; i < args.length; i += 1) {
    switch (args[i]) {
      case "--max-runs":
      case "--max-blobs":
        options.maxRuns = Number.parseInt(args[++i], 10);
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
  POSTGRES_URL_NON_POOLING=<url> node scripts/report-x-monitor-runs.mjs [options]

Options:
  --max-runs <n>         Stop after N runs (default: 500)
  --max-blobs <n>        Alias for --max-runs
  --json                 Print JSON output
  --output <path>        Write JSON output to file
  --help                 Show this help
`);
        process.exit(0);
      default:
        if (args[i]?.startsWith("--")) {
          console.warn(`Warning: unknown option ${args[i]}`);
        }
        break;
    }
  }

  if (!Number.isFinite(options.maxRuns) || options.maxRuns < 1) {
    throw new Error("--max-runs must be >= 1");
  }

  return options;
}

function getPostgresConnectionString() {
  return (
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL ||
    ""
  ).trim();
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

function summarizeRun(summary, persisted) {
  const processedAuthors = Array.isArray(summary?.processedAuthors) ? summary.processedAuthors : [];

  const fetchedPosts = sum(processedAuthors.map((author) => toNumber(author?.fetchedPosts)));
  const newPostsDetected = sum(processedAuthors.map((author) => toNumber(author?.newPostsDetected)));
  const processedPosts = sum(
    processedAuthors.map((author) =>
      Array.isArray(author?.processedPosts) ? author.processedPosts.length : 0
    )
  );
  const alreadyInRagSkipped = sum(
    processedAuthors.map((author) =>
      Array.isArray(author?.processedPosts)
        ? author.processedPosts.filter((post) => post?.ragSkippedReason === "already-in-rag").length
        : 0
    )
  );
  const netNewPosts = Math.max(0, processedPosts - alreadyInRagSkipped);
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

  const startedAt = safeIso(summary?.startedAt || persisted.startedAt);
  const finishedAt = safeIso(summary?.finishedAt || persisted.finishedAt);
  const durationMs =
    startedAt && finishedAt
      ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt))
      : null;

  return {
    runId: persisted.id,
    runKey: typeof summary?.runKey === "string" ? summary.runKey : persisted.runKey,
    runPath: `${RUNS_PREFIX}/${persisted.id}`,
    startedAt,
    finishedAt,
    durationMs,
    skipped: Boolean(summary?.skipped),
    skipReason: typeof summary?.skipReason === "string" ? summary.skipReason : "",
    dryRun: Boolean(summary?.dryRun),
    backfill: Boolean(summary?.backfill),
    ingestToRag: Boolean(summary?.ingestToRag),
    batchSizeRequested: toNumber(summary?.batchSizeRequested),
    processedAuthorCount: toNumber(summary?.processedAuthorCount),
    authorsWithErrors,
    fetchedPosts,
    newPostsDetected,
    processedPosts,
    netNewPosts,
    alreadyInRagSkipped,
    ingestedToRag,
    asanaCreated,
    statePath: typeof summary?.statePath === "string" ? summary.statePath : "",
    authorErrors,
  };
}

async function main() {
  const options = parseArgs();
  const connectionString = getPostgresConnectionString();
  if (!connectionString) {
    console.error(
      "Error: set POSTGRES_URL_NON_POOLING, DATABASE_URL_UNPOOLED, POSTGRES_URL, or DATABASE_URL."
    );
    process.exit(1);
  }

  const sql = postgres(connectionString, {
    max: 1,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
  });

  try {
    const rows = await sql`
      select
        id::text as id,
        run_key as "runKey",
        started_at::text as "startedAt",
        finished_at::text as "finishedAt",
        summary
      from monitor_runs
      order by started_at desc
      limit ${Math.max(1, Math.min(options.maxRuns, 5000))}
    `;

    const runs = rows
      .map((row) => summarizeRun(row.summary || {}, row))
      .sort((a, b) => compareIsoDesc(a.startedAt, b.startedAt));

    const report = {
      generatedAt: new Date().toISOString(),
      prefix: RUNS_PREFIX,
      totals: {
        runs: runs.length,
        dryRuns: runs.filter((run) => run.dryRun).length,
        runsWithErrors: runs.filter((run) => run.authorsWithErrors > 0 || run.error).length,
        authorsProcessed: sum(runs.map((run) => run.processedAuthorCount)),
        fetchedPosts: sum(runs.map((run) => run.fetchedPosts)),
        newPostsDetected: sum(runs.map((run) => run.newPostsDetected)),
        processedPosts: sum(runs.map((run) => run.processedPosts)),
        netNewPosts: sum(runs.map((run) => run.netNewPosts)),
        alreadyInRagSkipped: sum(runs.map((run) => run.alreadyInRagSkipped)),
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
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
