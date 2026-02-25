#!/usr/bin/env node

/**
 * Deduplicate investor RAG records by (authorKey + sourceUri).
 *
 * Keeps one record per duplicate group (newest / richest) and removes the rest
 * from both Upstash Vector and Vercel Blob.
 *
 * Default mode is DRY-RUN. Use --apply to perform deletions.
 *
 * Usage:
 *   BLOB_READ_WRITE_TOKEN=<token> UPSTASH_VECTOR_REST_URL=<url> UPSTASH_VECTOR_REST_TOKEN=<token> \
 *   node scripts/dedupe-rag-records.mjs [options]
 *
 * Options:
 *   --prefix <value>      Blob prefix to scan (default: investors/)
 *   --author <key>        Limit to a normalized author key (e.g. chrisdixon)
 *   --limit <n>           Blob list page size 1-1000 (default: 1000)
 *   --concurrency <n>     Blob fetch concurrency (default: 20)
 *   --chunk-size <n>      Delete chunk size (default: 100)
 *   --apply               Execute deletions (default: dry-run)
 *   --report <path>       Write detailed JSON report
 *   --help                Show this help
 */

import { del, list } from "@vercel/blob";
import { Index } from "@upstash/vector";
import { writeFileSync, mkdirSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    prefix: "investors/",
    author: "",
    limit: 1000,
    concurrency: 20,
    chunkSize: 100,
    apply: false,
    report: "",
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--prefix":
        options.prefix = args[++i];
        break;
      case "--author":
        options.author = args[++i].toLowerCase();
        break;
      case "--limit":
        options.limit = Number.parseInt(args[++i], 10);
        break;
      case "--concurrency":
        options.concurrency = Number.parseInt(args[++i], 10);
        break;
      case "--chunk-size":
        options.chunkSize = Number.parseInt(args[++i], 10);
        break;
      case "--apply":
        options.apply = true;
        break;
      case "--report":
        options.report = args[++i];
        break;
      case "--help":
        console.log(`
Deduplicate RAG Records

Usage:
  BLOB_READ_WRITE_TOKEN=<token> UPSTASH_VECTOR_REST_URL=<url> UPSTASH_VECTOR_REST_TOKEN=<token> \\
  node scripts/dedupe-rag-records.mjs [options]

Options:
  --prefix <value>      Blob prefix to scan (default: investors/)
  --author <key>        Limit to a normalized author key (e.g. chrisdixon)
  --limit <n>           Blob list page size 1-1000 (default: 1000)
  --concurrency <n>     Blob fetch concurrency (default: 20)
  --chunk-size <n>      Delete chunk size (default: 100)
  --apply               Execute deletions (default: dry-run)
  --report <path>       Write detailed JSON report
  --help                Show this help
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
  if (!Number.isFinite(options.concurrency) || options.concurrency < 1 || options.concurrency > 200) {
    throw new Error("--concurrency must be between 1 and 200");
  }
  if (!Number.isFinite(options.chunkSize) || options.chunkSize < 1 || options.chunkSize > 500) {
    throw new Error("--chunk-size must be between 1 and 500");
  }

  return options;
}

function normalizeSpace(value) {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSourceUri(value) {
  const raw = normalizeSpace(value);
  if (!raw) return "";
  return raw.toLowerCase();
}

function authorKeyFromPath(pathname) {
  const parts = String(pathname || "").split("/");
  return parts.length >= 2 ? parts[1].toLowerCase() : "unknown";
}

function parseTs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value) {
    const ts = Date.parse(value);
    if (Number.isFinite(ts)) return ts;
  }
  return 0;
}

function contentLength(record) {
  const content = normalizeSpace(record?.content);
  if (content) return content.length;
  const paragraph = normalizeSpace(record?.paragraphs?.[0]?.text);
  return paragraph.length;
}

function chunkArray(values, size) {
  const chunks = [];
  for (let i = 0; i < values.length; i += size) {
    chunks.push(values.slice(i, i + size));
  }
  return chunks;
}

async function mapWithConcurrency(values, concurrency, mapper) {
  const output = new Array(values.length);
  let index = 0;

  async function worker() {
    while (true) {
      const current = index;
      index += 1;
      if (current >= values.length) break;
      output[current] = await mapper(values[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, values.length) }, () => worker());
  await Promise.all(workers);
  return output;
}

async function listAllBlobs({ prefix, limit, token }) {
  const blobs = [];
  let cursor = undefined;

  while (true) {
    const result = await list({ prefix, limit, cursor, token });
    blobs.push(...result.blobs);
    if (!result.hasMore || !result.cursor) break;
    cursor = result.cursor;
  }

  return blobs;
}

async function deleteVectorIds(index, ids, chunkSize) {
  const failures = [];
  const chunks = chunkArray(ids, chunkSize);

  for (const chunk of chunks) {
    try {
      await index.delete(chunk);
      continue;
    } catch {
      // fallback to per-id delete for partial progress
    }

    for (const id of chunk) {
      try {
        await index.delete(id);
      } catch (error) {
        failures.push({
          id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return failures;
}

async function deleteBlobIds(ids, chunkSize) {
  const failures = [];
  const chunks = chunkArray(ids, chunkSize);

  for (const chunk of chunks) {
    try {
      await del(chunk);
      continue;
    } catch {
      // fallback to per-id delete for partial progress
    }

    for (const id of chunk) {
      try {
        await del(id);
      } catch (error) {
        failures.push({
          id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return failures;
}

async function main() {
  const options = parseArgs();

  const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
  const vectorUrl = process.env.UPSTASH_VECTOR_REST_URL;
  const vectorToken = process.env.UPSTASH_VECTOR_REST_TOKEN;

  if (!blobToken) {
    throw new Error("BLOB_READ_WRITE_TOKEN is required");
  }
  if (!vectorUrl || !vectorToken) {
    throw new Error("UPSTASH_VECTOR_REST_URL and UPSTASH_VECTOR_REST_TOKEN are required");
  }

  console.log(`Scanning blobs under prefix "${options.prefix}"...`);
  const blobs = await listAllBlobs({
    prefix: options.prefix,
    limit: options.limit,
    token: blobToken,
  });
  console.log(`Found ${blobs.length} blobs`);

  const fetched = await mapWithConcurrency(blobs, options.concurrency, async (blob) => {
    try {
      const response = await fetch(blob.url);
      if (!response.ok) {
        return { blob, error: `HTTP ${response.status}` };
      }
      const record = await response.json();
      const sourceUri = normalizeSourceUri(record?.sourceUri);
      if (!sourceUri) {
        return { blob, skip: "missing sourceUri" };
      }

      const authorKey = authorKeyFromPath(blob.pathname);
      if (options.author && authorKey !== options.author) {
        return { blob, skip: "author filtered out" };
      }

      const createdAtTs =
        parseTs(record?.createdAtTs) ||
        parseTs(record?.createdAt) ||
        parseTs(record?.contentCreatedAtTs) ||
        parseTs(record?.contentCreatedAt) ||
        parseTs(blob.uploadedAt?.toISOString?.());

      return {
        blob,
        key: `${authorKey}|${sourceUri}`,
        authorKey,
        sourceUri,
        createdAtTs,
        textLength: contentLength(record),
      };
    } catch (error) {
      return {
        blob,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  const groups = new Map();
  let skipped = 0;
  let fetchErrors = 0;

  for (const entry of fetched) {
    if (entry?.error) {
      fetchErrors += 1;
      continue;
    }
    if (entry?.skip) {
      skipped += 1;
      continue;
    }
    if (!entry?.key) continue;
    if (!groups.has(entry.key)) groups.set(entry.key, []);
    groups.get(entry.key).push(entry);
  }

  const duplicateGroups = [];
  const keepEntries = [];
  const deleteEntries = [];

  for (const [key, entries] of groups.entries()) {
    if (entries.length === 1) {
      keepEntries.push(entries[0]);
      continue;
    }

    entries.sort((a, b) => {
      if (b.createdAtTs !== a.createdAtTs) return b.createdAtTs - a.createdAtTs;
      if (b.textLength !== a.textLength) return b.textLength - a.textLength;
      return b.blob.uploadedAt.getTime() - a.blob.uploadedAt.getTime();
    });

    const keep = entries[0];
    const remove = entries.slice(1);
    keepEntries.push(keep);
    deleteEntries.push(...remove);

    duplicateGroups.push({
      key,
      authorKey: keep.authorKey,
      sourceUri: keep.sourceUri,
      total: entries.length,
      keep: keep.blob.pathname,
      remove: remove.map((entry) => entry.blob.pathname),
    });
  }

  const summary = {
    mode: options.apply ? "APPLY" : "DRY_RUN",
    prefix: options.prefix,
    authorFilter: options.author || null,
    scannedBlobs: blobs.length,
    eligibleRecords: Array.from(groups.values()).reduce((sum, arr) => sum + arr.length, 0),
    uniqueSourceKeys: groups.size,
    duplicateGroups: duplicateGroups.length,
    recordsToDelete: deleteEntries.length,
    recordsToKeep: keepEntries.length,
    skipped,
    fetchErrors,
  };

  console.log("=== Deduplication Summary ===");
  for (const [key, value] of Object.entries(summary)) {
    console.log(`${key}: ${value}`);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    summary,
    duplicateGroups,
    deletePathnames: deleteEntries.map((entry) => entry.blob.pathname),
  };

  if (options.report) {
    const reportPath = options.report.startsWith("/")
      ? options.report
      : join(PROJECT_ROOT, options.report);
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2), "utf-8");
    console.log(`Wrote report: ${reportPath}`);
  }

  if (!options.apply) {
    console.log("Dry-run complete. Re-run with --apply to delete duplicates.");
    return;
  }

  if (deleteEntries.length === 0) {
    console.log("No duplicates to delete.");
    return;
  }

  console.log(`Deleting ${deleteEntries.length} duplicate vectors...`);
  const index = new Index({ url: vectorUrl, token: vectorToken });
  const idsToDelete = deleteEntries.map((entry) => entry.blob.pathname);
  const vectorFailures = await deleteVectorIds(index, idsToDelete, options.chunkSize);
  const vectorFailedSet = new Set(vectorFailures.map((item) => item.id));

  const blobDeleteIds = idsToDelete.filter((id) => !vectorFailedSet.has(id));
  console.log(
    `Vector delete done. Success: ${blobDeleteIds.length}, Failed: ${vectorFailures.length}`
  );

  if (blobDeleteIds.length > 0) {
    console.log(`Deleting ${blobDeleteIds.length} duplicate blobs...`);
  }
  const blobFailures = await deleteBlobIds(blobDeleteIds, options.chunkSize);

  const applySummary = {
    vectorsAttempted: idsToDelete.length,
    vectorsFailed: vectorFailures.length,
    blobsAttempted: blobDeleteIds.length,
    blobsFailed: blobFailures.length,
  };

  console.log("=== Apply Summary ===");
  for (const [key, value] of Object.entries(applySummary)) {
    console.log(`${key}: ${value}`);
  }

  if (vectorFailures.length > 0 || blobFailures.length > 0) {
    console.log("Some deletions failed; inspect report for details.");
  }

  if (options.report) {
    const reportPath = options.report.startsWith("/")
      ? options.report
      : join(PROJECT_ROOT, options.report);
    mkdirSync(dirname(reportPath), { recursive: true });

    const finalReport = {
      ...report,
      applySummary,
      vectorFailures,
      blobFailures,
    };
    writeFileSync(reportPath, JSON.stringify(finalReport, null, 2), "utf-8");
    console.log(`Updated report: ${reportPath}`);
  }
}

main().catch((error) => {
  console.error("Fatal error:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
