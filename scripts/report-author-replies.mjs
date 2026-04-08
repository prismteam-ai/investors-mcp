#!/usr/bin/env node

/**
 * Report reply targets for an ingested author by scanning stored paragraph records.
 *
 * A record is considered a "reply-style" post if its content begins with one or more
 * @handles (allowing light leading punctuation such as ".@foo").
 *
 * Usage:
 *   BLOB_READ_WRITE_TOKEN=<token> node scripts/report-author-replies.mjs [options]
 *
 * Options:
 *   --author <name>         Author display name (default: "Soofi Safavi")
 *   --prefix <value>        Blob prefix override (default: investors/{normalizedAuthor}/)
 *   --limit <n>             Blob list page size (default: 1000)
 *   --max-blobs <n>         Stop after N blobs (default: unlimited)
 *   --concurrency <n>       Concurrent blob fetches (default: 20)
 *   --map-file <path>       Optional file containing author->handle mapping
 *                           (default: load active handles from Postgres)
 *   --json                  Print JSON output
 *   --output <path>         Write JSON output to file
 *   --help                  Show this help
 */

import { list } from "@vercel/blob";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import postgres from "postgres";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");

function normalizeAuthor(author) {
  return String(author || "").replace(/\s+/g, "").toLowerCase();
}

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    author: "Soofi Safavi",
    prefix: "",
    limit: 1000,
    maxBlobs: Number.POSITIVE_INFINITY,
    concurrency: 20,
    mapFile: "",
    json: false,
    output: "",
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--author":
        options.author = args[++i];
        break;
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
      case "--map-file":
        options.mapFile = args[++i];
        break;
      case "--json":
        options.json = true;
        break;
      case "--output":
        options.output = args[++i];
        break;
      case "--help":
        console.log(`
Report Author Replies

Usage:
  BLOB_READ_WRITE_TOKEN=<token> node scripts/report-author-replies.mjs [options]

Options:
  --author <name>         Author display name (default: "Soofi Safavi")
  --prefix <value>        Blob prefix override (default: investors/{normalizedAuthor}/)
  --limit <n>             Blob list page size (default: 1000)
  --max-blobs <n>         Stop after N blobs (default: unlimited)
  --concurrency <n>       Concurrent blob fetches (default: 20)
  --map-file <path>       Load author->handle mappings from a file instead of Postgres
  --json                  Print JSON output
  --output <path>         Write JSON output to file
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

  if (!options.prefix) {
    options.prefix = `investors/${normalizeAuthor(options.author)}/`;
  }

  return options;
}

function normalizeSpace(value) {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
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

function inferStructuredSegmentFromBlobPath(pathname, prefix) {
  const normalizedPathname = normalizeSpace(pathname);
  const normalizedPrefix = normalizeSpace(prefix);
  const relativePath =
    normalizedPrefix && normalizedPathname.startsWith(normalizedPrefix)
      ? normalizedPathname.slice(normalizedPrefix.length)
      : normalizedPathname;
  const fileName = relativePath.split("/").pop() || relativePath;
  const normalizedFileName = fileName.toLowerCase();

  if (
    normalizedFileName === "_schema-v2-ready.json" ||
    normalizedFileName === "_schema-v2-pending.json"
  ) {
    return "schema_marker";
  }
  if (/^post(?:-[^.]+)?\.json$/.test(normalizedFileName)) return "post_full";
  if (/^article-full(?:-[^.]+)?\.json$/.test(normalizedFileName)) return "article_full";
  if (/^article-paragraph(?:-[^.]+)?\.json$/.test(normalizedFileName)) {
    return "article_paragraph";
  }
  return "";
}

function looksLikeXStatusUrl(sourceUri, expectedHandle) {
  const normalizedSourceUri = normalizeSpace(sourceUri);
  if (!normalizedSourceUri) return false;

  const match = normalizedSourceUri.match(
    /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/]+)\/status\/\d+/i
  );
  if (!match) return false;
  if (!expectedHandle) return true;

  return match[1]?.toLowerCase() === expectedHandle.toLowerCase();
}

function isLikelyAuthoredXPostRecord(blob, record, prefix, selfHandle) {
  const inferredSegmentType = inferStructuredSegmentFromBlobPath(blob?.pathname || "", prefix);
  if (inferredSegmentType === "post_full" || inferredSegmentType === "article_full") return true;
  if (
    inferredSegmentType === "article_paragraph" ||
    inferredSegmentType === "schema_marker"
  ) {
    return false;
  }

  return looksLikeXStatusUrl(record?.sourceUri, selfHandle);
}

function parseAuthorHandleMap(filePath) {
  const absolutePath = filePath.startsWith("/")
    ? filePath
    : join(PROJECT_ROOT, filePath);

  const source = readFileSync(absolutePath, "utf8");

  if (absolutePath.endsWith(".json")) {
    const parsed = JSON.parse(source);
    const mapping = new Map();
    for (const [author, rawHandle] of Object.entries(parsed)) {
      const normalizedAuthor = normalizeSpace(author);
      const handle = normalizeSpace(String(rawHandle || "")).toLowerCase();
      if (normalizedAuthor && handle && !mapping.has(handle)) {
        mapping.set(handle, normalizedAuthor);
      }
    }
    return mapping;
  }

  const blockMatch = source.match(/const AUTHOR_X_HANDLES:[\s\S]*?=\s*{([\s\S]*?)};/);
  if (!blockMatch) return new Map();

  const mapping = new Map();
  const entryRegex = /"([^"]+)":\s*"([^"]+)"/g;
  let match;
  while ((match = entryRegex.exec(blockMatch[1])) !== null) {
    const author = normalizeSpace(match[1]);
    const handle = normalizeSpace(match[2]).toLowerCase();
    if (author && handle && !mapping.has(handle)) {
      mapping.set(handle, author);
    }
  }
  return mapping;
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

async function loadHandleMapFromDb() {
  const connectionString = getPostgresConnectionString();
  if (!connectionString) {
    return new Map();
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
        canonical_author as author,
        primary_handle as handle
      from managed_authors
      where is_active = true
        and primary_handle <> ''
    `;

    const mapping = new Map();
    for (const row of rows) {
      const author = normalizeSpace(row.author);
      const handle = normalizeSpace(row.handle).toLowerCase();
      if (author && handle && !mapping.has(handle)) {
        mapping.set(handle, author);
      }
    }
    return mapping;
  } finally {
    await sql.end({ timeout: 5 });
  }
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

function extractLeadingMentionHandles(content) {
  let text = normalizeSpace(content);
  if (!text) return [];

  // Allow light leading punctuation before the first handle (e.g., ".@user")
  text = text.replace(/^[\s"'([{<]+/, "");
  text = text.replace(/^([.]+)\s*/, "");

  const handles = [];
  while (true) {
    const match = text.match(/^@([A-Za-z0-9_]{1,15})\b/);
    if (!match) break;
    handles.push(match[1].toLowerCase());
    text = text.slice(match[0].length);
    text = text.replace(/^[\s,.:;!?/\\\-–—)\]]+/, "");
  }

  return Array.from(new Set(handles));
}

function printTable(rows, summary) {
  if (rows.length === 0) {
    console.log("No reply-style records found.");
    return;
  }

  const headers = ["Handle", "Known Author", "Replies", "First", "Last"];
  const tableRows = rows.map((row) => [
    `@${row.handle}`,
    row.knownAuthor || "-",
    String(row.replyRecords),
    row.firstReplyDate || "-",
    row.lastReplyDate || "-",
  ]);

  const widths = headers.map((header, i) => {
    let max = header.length;
    for (const row of tableRows) {
      if (row[i].length > max) max = row[i].length;
    }
    return max;
  });

  const line = widths.map((w) => "-".repeat(w)).join("  ");
  const render = (cols) => cols.map((v, i) => v.padEnd(widths[i])).join("  ");

  console.log(render(headers));
  console.log(line);
  for (const row of tableRows) {
    console.log(render(row));
  }
  console.log("");
  console.log(
    `Scanned ${summary.scannedRecords} records, detected ${summary.replyStyleRecords} reply-style records, ${summary.uniqueReplyTargets} unique targets.`
  );
}

async function main() {
  const options = parseArgs();
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) {
    console.error("Error: BLOB_READ_WRITE_TOKEN environment variable is required.");
    process.exit(1);
  }

  const handleToAuthor = options.mapFile
    ? parseAuthorHandleMap(options.mapFile)
    : await loadHandleMapFromDb();
  const selfHandle = (AUTHOR_SELF_HANDLE_BY_NAME[options.author] || "").toLowerCase();

  console.log(`Listing blobs with prefix "${options.prefix}"...`);
  const blobs = await listAllBlobs({
    prefix: options.prefix,
    limit: options.limit,
    maxBlobs: options.maxBlobs,
    token,
  });
  console.log(`Found ${blobs.length} blobs`);

  const fetched = await mapWithConcurrency(blobs, options.concurrency, async (blob) => {
    try {
      const response = await fetch(blob.url);
      if (!response.ok) {
        return { ok: false, error: `HTTP ${response.status}`, blob };
      }
      const record = await response.json();
      return { ok: true, blob, record };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown fetch error";
      return { ok: false, error: message, blob };
    }
  });

  const targets = new Map();
  const dailyActivity = new Map();
  let scannedRecords = 0;
  let replyStyleRecords = 0;
  let fetchErrors = 0;

  for (const item of fetched) {
    if (!item?.ok) {
      fetchErrors += 1;
      continue;
    }

    const record = item.record || {};
    if (!isLikelyAuthoredXPostRecord(item.blob, record, options.prefix, selfHandle)) {
      continue;
    }

    scannedRecords += 1;
    const handles = extractLeadingMentionHandles(record.content);

    const parsedDate =
      parseIsoOrDate(record.contentCreatedAt) ||
      parseIsoOrDate(record.date) ||
      parseIsoOrDate(record.createdAt);
    const activityDate = parsedDate?.iso.slice(0, 10) || "";

    if (activityDate && !dailyActivity.has(activityDate)) {
      dailyActivity.set(activityDate, {
        date: activityDate,
        posts: 0,
        replies: 0,
      });
    }

    if (handles.length === 0) {
      if (activityDate) {
        dailyActivity.get(activityDate).posts += 1;
      }
      continue;
    }

    replyStyleRecords += 1;
    if (activityDate) {
      dailyActivity.get(activityDate).replies += 1;
    }

    for (const handle of handles) {
      if (!handle) continue;
      if (selfHandle && handle === selfHandle) continue;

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

      const entry = targets.get(handle);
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

      if (
        typeof record.sourceUri === "string" &&
        record.sourceUri.length > 0 &&
        !entry.sourceExamples.includes(record.sourceUri)
      ) {
        entry.sourceExamples.push(record.sourceUri);
      }
    }
  }

  const rows = Array.from(targets.values())
    .sort((a, b) => {
      if (b.replyRecords !== a.replyRecords) return b.replyRecords - a.replyRecords;
      return a.handle.localeCompare(b.handle);
    })
    .map(({ firstTs, lastTs, ...rest }) => rest);
  const dailyActivityRows = Array.from(dailyActivity.values()).sort((a, b) => b.date.localeCompare(a.date));

  const output = {
    generatedAt: new Date().toISOString(),
    author: options.author,
    prefix: options.prefix,
    totals: {
      scannedRecords,
      replyStyleRecords,
      uniqueReplyTargets: rows.length,
      fetchErrors,
    },
    dailyActivity: dailyActivityRows,
    replies: rows,
  };

  if (options.output) {
    const outputPath = options.output.startsWith("/")
      ? options.output
      : join(PROJECT_ROOT, options.output);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(output, null, 2));
    console.log(`Wrote report to ${outputPath}`);
  }

  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    printTable(rows, output.totals);
  }
}

const AUTHOR_SELF_HANDLE_BY_NAME = {
  "Soofi Safavi": "ssafavi",
};

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Fatal: ${message}`);
  process.exit(1);
});
