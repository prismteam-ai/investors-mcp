#!/usr/bin/env node

/**
 * Generate ingestion coverage report from Vercel Blob records.
 *
 * Reports per author:
 * - total records
 * - unique source URIs
 * - company set
 * - publication date range
 * - contentCreatedAt datetime range
 * - indexedAt (createdAt) datetime range
 *
 * Usage:
 *   BLOB_READ_WRITE_TOKEN=<token> node scripts/report-rag-ingestion.mjs [options]
 *
 * Options:
 *   --prefix <value>        Blob prefix (default: investors/)
 *   --limit <n>             Blob list page size (default: 1000)
 *   --max-blobs <n>         Stop after N blobs (default: unlimited)
 *   --concurrency <n>       Concurrent blob fetches (default: 20)
 *   --json                  Print JSON instead of table
 *   --include-date-list     Include full publication date list per author in JSON
 *   --output <path>         Write JSON report to file
 *   --help                  Show this help
 */

import { list } from "@vercel/blob";
import { writeFileSync, mkdirSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    prefix: "investors/",
    limit: 1000,
    maxBlobs: Number.POSITIVE_INFINITY,
    concurrency: 20,
    json: false,
    includeDateList: false,
    output: "",
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--prefix":
        options.prefix = args[++i];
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
      case "--include-date-list":
        options.includeDateList = true;
        break;
      case "--output":
        options.output = args[++i];
        break;
      case "--help":
        console.log(`
Generate RAG Ingestion Report

Usage:
  BLOB_READ_WRITE_TOKEN=<token> node scripts/report-rag-ingestion.mjs [options]

Options:
  --prefix <value>        Blob prefix (default: investors/)
  --limit <n>             Blob list page size (default: 1000)
  --max-blobs <n>         Stop after N blobs (default: unlimited)
  --concurrency <n>       Concurrent blob fetches (default: 20)
  --json                  Print JSON instead of table
  --include-date-list     Include full publication date list per author in JSON
  --output <path>         Write JSON report to file
  --help                  Show this help
`);
        process.exit(0);
      default:
        if (args[i].startsWith("--")) {
          console.warn(`Warning: unknown option ${args[i]}`);
        }
        break;
    }
  }

  if (!Number.isFinite(options.limit) || options.limit < 1 || options.limit > 1000) {
    throw new Error("--limit must be between 1 and 1000");
  }
  if (!Number.isFinite(options.maxBlobs) || options.maxBlobs < 1) {
    options.maxBlobs = Number.POSITIVE_INFINITY;
  }
  if (!Number.isFinite(options.concurrency) || options.concurrency < 1 || options.concurrency > 200) {
    throw new Error("--concurrency must be between 1 and 200");
  }

  return options;
}

function normalizeSpace(value) {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractAuthorFromPath(pathname) {
  const parts = String(pathname || "").split("/");
  // expected: investors/{authorNormalized}/paragraph-*.json
  return parts.length >= 2 ? parts[1] : "unknown";
}

function parseIsoOrDate(value) {
  const raw = normalizeSpace(value);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const iso = `${raw}T00:00:00.000Z`;
    const ts = Date.parse(iso);
    return Number.isNaN(ts) ? null : { raw, iso, ts };
  }
  const ts = Date.parse(raw);
  if (Number.isNaN(ts)) return null;
  return { raw, iso: new Date(ts).toISOString(), ts };
}

function updateRange(range, parsed) {
  if (!parsed) return;
  if (!range.min || parsed.ts < range.min.ts) {
    range.min = parsed;
  }
  if (!range.max || parsed.ts > range.max.ts) {
    range.max = parsed;
  }
}

function createAuthorStat(author) {
  return {
    author,
    records: 0,
    uniqueSources: new Set(),
    companies: new Set(),
    publishDateSet: new Set(),
    publishDateRange: { min: null, max: null },
    contentCreatedAtRange: { min: null, max: null },
    indexedAtRange: { min: null, max: null },
    missingDateFields: 0,
  };
}

async function listAllBlobs({ prefix, limit, maxBlobs, token }) {
  const blobs = [];
  let cursor = undefined;

  while (true) {
    const response = await list({
      prefix,
      limit,
      cursor,
      token,
    });

    blobs.push(...response.blobs);
    if (!response.hasMore || blobs.length >= maxBlobs) {
      break;
    }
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

function toOutputRows(authorStats, includeDateList) {
  return Array.from(authorStats.values())
    .map((stat) => {
      const publishDatesSorted = Array.from(stat.publishDateSet).sort();
      const row = {
        author: stat.author,
        records: stat.records,
        uniqueSources: stat.uniqueSources.size,
        companies: Array.from(stat.companies).sort(),
        publishDateFrom: stat.publishDateRange.min?.raw || "",
        publishDateTo: stat.publishDateRange.max?.raw || "",
        contentCreatedAtFrom: stat.contentCreatedAtRange.min?.iso || "",
        contentCreatedAtTo: stat.contentCreatedAtRange.max?.iso || "",
        indexedAtFrom: stat.indexedAtRange.min?.iso || "",
        indexedAtTo: stat.indexedAtRange.max?.iso || "",
        uniquePublishDates: publishDatesSorted.length,
        missingDateFields: stat.missingDateFields,
      };

      if (includeDateList) {
        row.publishDates = publishDatesSorted;
      }

      return row;
    })
    .sort((a, b) => a.author.localeCompare(b.author));
}

function printTable(rows, totals) {
  if (rows.length === 0) {
    console.log("No records found.");
    return;
  }

  const headers = [
    "Author",
    "Records",
    "UniqueSrc",
    "PublishFrom",
    "PublishTo",
    "ContentFrom",
    "ContentTo",
  ];

  const tableRows = rows.map((row) => [
    row.author,
    String(row.records),
    String(row.uniqueSources),
    row.publishDateFrom || "-",
    row.publishDateTo || "-",
    row.contentCreatedAtFrom ? row.contentCreatedAtFrom.slice(0, 10) : "-",
    row.contentCreatedAtTo ? row.contentCreatedAtTo.slice(0, 10) : "-",
  ]);

  const widths = headers.map((header, i) => {
    let max = header.length;
    for (const row of tableRows) {
      if (row[i].length > max) max = row[i].length;
    }
    return max;
  });

  const render = (cols) => cols.map((c, i) => c.padEnd(widths[i], " ")).join("  ");

  console.log(render(headers));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  for (const row of tableRows) {
    console.log(render(row));
  }
  console.log("");
  console.log(
    `Authors: ${totals.authors} | Records: ${totals.records} | Unique sources: ${totals.uniqueSources}`
  );
}

async function main() {
  const options = parseArgs();

  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    throw new Error("BLOB_READ_WRITE_TOKEN is required");
  }

  console.log(`Listing blobs with prefix "${options.prefix}"...`);
  const blobs = await listAllBlobs({
    prefix: options.prefix,
    limit: options.limit,
    maxBlobs: options.maxBlobs,
    token,
  });
  console.log(`Found ${blobs.length} blobs`);

  const authorStats = new Map();
  let fetchErrors = 0;

  await mapWithConcurrency(blobs, options.concurrency, async (blob) => {
    try {
      const response = await fetch(blob.url);
      if (!response.ok) {
        fetchErrors += 1;
        return;
      }

      const record = await response.json();
      const authorRaw =
        normalizeSpace(record?.author) ||
        normalizeSpace(record?.authors?.[0]) ||
        extractAuthorFromPath(blob.pathname);
      const author = authorRaw || "unknown";

      const stat = authorStats.get(author) || createAuthorStat(author);
      authorStats.set(author, stat);
      stat.records += 1;

      const sourceUri = normalizeSpace(record?.sourceUri);
      if (sourceUri) {
        stat.uniqueSources.add(sourceUri);
      }

      const company = normalizeSpace(record?.company);
      if (company) {
        stat.companies.add(company);
      }

      const publishDate = parseIsoOrDate(record?.date);
      if (publishDate) {
        stat.publishDateSet.add(publishDate.raw);
      }
      updateRange(stat.publishDateRange, publishDate);

      const contentCreatedAt = parseIsoOrDate(record?.contentCreatedAt);
      const contentFallback = contentCreatedAt || publishDate;
      updateRange(stat.contentCreatedAtRange, contentFallback);

      const indexedAt = parseIsoOrDate(record?.createdAt) || parseIsoOrDate(blob.uploadedAt.toISOString());
      updateRange(stat.indexedAtRange, indexedAt);

      if (!publishDate && !contentCreatedAt) {
        stat.missingDateFields += 1;
      }
    } catch {
      fetchErrors += 1;
    }
  });

  const rows = toOutputRows(authorStats, options.includeDateList);
  const totals = {
    authors: rows.length,
    records: rows.reduce((sum, row) => sum + row.records, 0),
    uniqueSources: rows.reduce((sum, row) => sum + row.uniqueSources, 0),
    fetchErrors,
  };

  const report = {
    generatedAt: new Date().toISOString(),
    prefix: options.prefix,
    totals,
    authors: rows,
  };

  if (options.output) {
    const outputPath = options.output.startsWith("/")
      ? options.output
      : join(PROJECT_ROOT, options.output);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(report, null, 2), "utf-8");
    console.log(`Wrote report to ${outputPath}`);
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printTable(rows, totals);
    if (totals.fetchErrors > 0) {
      console.log(`Warning: ${totals.fetchErrors} blobs failed to fetch/parse`);
    }
  }
}

main().catch((error) => {
  console.error("Fatal error:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
