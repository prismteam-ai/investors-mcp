#!/usr/bin/env node

import { del, list, put } from "@vercel/blob";

const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
const PREFIX = "investors/";
const CONCURRENCY = 20;

const CANONICAL_SEGMENTS = new Set([
  "post_full",
  "article_full",
  "article_paragraph",
]);

function usage() {
  console.log(`
Migrate legacy investor blobs to canonical schema metadata.

Usage:
  BLOB_READ_WRITE_TOKEN=<token> node scripts/migrate-legacy-investor-schema.mjs [options]

Options:
  --author <normalized>   Only process one normalized author key
  --dry-run               Do not write updates
  --report <path>         Write JSON report
  --help                  Show this help
`);
}

function parseArgs(argv) {
  const args = {
    author: "",
    dryRun: false,
    report: "",
    help: false,
  };

  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--author") {
      args.author = String(argv[i + 1] || "").trim().toLowerCase();
      i += 1;
      continue;
    }
    if (arg === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (arg === "--report") {
      args.report = String(argv[i + 1] || "").trim();
      i += 1;
      continue;
    }
    if (arg === "--help") {
      args.help = true;
      continue;
    }
  }
  return args;
}

function basename(pathname) {
  const parts = String(pathname || "").split("/");
  return parts[parts.length - 1] || "";
}

function authorFromPath(pathname) {
  const parts = String(pathname || "").split("/");
  return parts[1] || "";
}

function safeDateTs(value) {
  const ts = Date.parse(String(value || ""));
  return Number.isFinite(ts) ? ts : undefined;
}

function extractStatusId(sourceUri) {
  const text = String(sourceUri || "");
  const match = text.match(/\/status\/(\d+)/i);
  return match ? match[1] : "";
}

function inferKind(pathname, row) {
  const existing = String(row?.kind || row?.segmentType || "").toLowerCase();
  if (CANONICAL_SEGMENTS.has(existing)) return existing;

  const name = basename(pathname).toLowerCase();
  if (/^post(?:-[^.]+)?\.json$/.test(name)) return "post_full";
  if (/^article-full(?:-[^.]+)?\.json$/.test(name)) return "article_full";
  if (/^article-paragraph(?:-[^.]+)?\.json$/.test(name)) return "article_paragraph";
  if (/^article(?:-[^.]+)?\.json$/.test(name)) return "article_full";
  if (/^paragraph(?:-[^.]+)?\.json$/.test(name)) return "post_full";

  const contentType = String(row?.contentType || "").toLowerCase();
  if (contentType === "post") return "post_full";
  if (contentType === "article") return "article_full";

  return "";
}

function isCanonicalRow(row) {
  const kind = String(row?.kind || "").toLowerCase();
  const segmentType = String(row?.segmentType || "").toLowerCase();
  return CANONICAL_SEGMENTS.has(kind) && CANONICAL_SEGMENTS.has(segmentType);
}

function toCanonicalRow(row, pathname, nowIso) {
  const kind = inferKind(pathname, row);
  if (!kind) return null;

  const contentType =
    String(row?.contentType || "").trim() ||
    (kind === "post_full" ? "post" : "article");

  const segmentIndex = Number.isInteger(row?.segmentIndex)
    ? row.segmentIndex
    : 0;
  const segmentCount =
    Number.isInteger(row?.segmentCount) && row.segmentCount > 0
      ? row.segmentCount
      : 1;

  const sourceUri = String(row?.sourceUri || "").trim();
  const statusId = String(row?.statusId || "").trim() || extractStatusId(sourceUri);

  const indexedAt =
    String(row?.indexedAt || "").trim() ||
    String(row?.createdAt || "").trim() ||
    nowIso;
  const indexedAtTsFallback = safeDateTs(indexedAt);
  const createdAtTsFallback = Number(row?.createdAtTs || 0) || undefined;
  const indexedAtTs = Number.isFinite(Number(row?.indexedAtTs))
    ? Number(row.indexedAtTs)
    : (indexedAtTsFallback ?? createdAtTsFallback);

  return {
    ...row,
    contentType,
    kind,
    segmentType: kind,
    segmentIndex,
    segmentCount,
    statusId,
    indexedAt,
    indexedAtTs,
    ingestMode: String(row?.ingestMode || "").trim() || "legacy-migrated",
  };
}

async function getJson(url, token) {
  const response = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

async function putJson(pathname, data, token) {
  await put(pathname, JSON.stringify(data), {
    token,
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

async function mapWithConcurrency(items, concurrency, handler) {
  const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (true) {
      const item = items.pop();
      if (!item) return;
      await handler(item);
    }
  });
  await Promise.all(workers);
}

async function upsertSchemaMarker(author, ready, counts, dryRun) {
  const markerPath = `investors/${author}/_schema-v2-${ready ? "ready" : "pending"}.json`;
  const oppositePath = `investors/${author}/_schema-v2-${ready ? "pending" : "ready"}.json`;
  const payload = {
    version: 2,
    author,
    ready,
    updatedAt: new Date().toISOString(),
    ...counts,
  };
  if (!dryRun) {
    try {
      await del(oppositePath, { token: BLOB_TOKEN });
    } catch {
      // ignore missing opposite marker
    }
    await putJson(markerPath, payload, BLOB_TOKEN);
  }
  return { markerPath, ...payload };
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    usage();
    process.exit(0);
  }
  if (!BLOB_TOKEN) {
    throw new Error("BLOB_READ_WRITE_TOKEN is required.");
  }

  const startedAt = new Date().toISOString();
  let cursor = undefined;
  const blobs = [];

  while (true) {
    const page = await list({
      token: BLOB_TOKEN,
      prefix: PREFIX,
      limit: 1000,
      cursor,
    });
    for (const blob of page.blobs) {
      const author = authorFromPath(blob.pathname);
      if (!author) continue;
      if (args.author && author !== args.author) continue;
      if (basename(blob.pathname).startsWith("_schema-v2")) continue;
      blobs.push(blob);
    }
    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }

  const byAuthor = new Map();
  const nowIso = new Date().toISOString();
  const failures = [];

  await mapWithConcurrency([...blobs], CONCURRENCY, async (blob) => {
    const author = authorFromPath(blob.pathname);
    if (!byAuthor.has(author)) {
      byAuthor.set(author, {
        scanned: 0,
        alreadyCanonical: 0,
        converted: 0,
        unresolved: 0,
      });
    }
    const stats = byAuthor.get(author);
    stats.scanned += 1;

    try {
      const row = await getJson(blob.url, BLOB_TOKEN);
      if (isCanonicalRow(row)) {
        stats.alreadyCanonical += 1;
        return;
      }

      const next = toCanonicalRow(row, blob.pathname, nowIso);
      if (!next) {
        stats.unresolved += 1;
        return;
      }

      if (!args.dryRun) {
        await putJson(blob.pathname, next, BLOB_TOKEN);
      }
      stats.converted += 1;
    } catch (error) {
      stats.unresolved += 1;
      failures.push({
        pathname: blob.pathname,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const markers = [];
  for (const [author, stats] of [...byAuthor.entries()].sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    const ready = stats.unresolved === 0;
    const marker = await upsertSchemaMarker(author, ready, stats, args.dryRun);
    markers.push(marker);
  }

  const totals = [...byAuthor.values()].reduce(
    (acc, row) => {
      acc.scanned += row.scanned;
      acc.alreadyCanonical += row.alreadyCanonical;
      acc.converted += row.converted;
      acc.unresolved += row.unresolved;
      return acc;
    },
    { scanned: 0, alreadyCanonical: 0, converted: 0, unresolved: 0 }
  );

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    dryRun: args.dryRun,
    authorFilter: args.author || null,
    totals,
    authors: [...byAuthor.entries()].map(([author, stats]) => ({
      author,
      ...stats,
      ready: stats.unresolved === 0,
    })),
    markers,
    failures,
  };

  if (args.report) {
    await import("node:fs/promises").then((fs) =>
      fs.writeFile(args.report, JSON.stringify(report, null, 2), "utf8")
    );
  }

  console.log("=== Legacy Schema Migration Summary ===");
  console.log(`mode: ${args.dryRun ? "DRY_RUN" : "APPLY"}`);
  console.log(`authorFilter: ${args.author || "(all)"}`);
  console.log(`scanned: ${totals.scanned}`);
  console.log(`alreadyCanonical: ${totals.alreadyCanonical}`);
  console.log(`converted: ${totals.converted}`);
  console.log(`unresolved: ${totals.unresolved}`);
  console.log(`authors: ${byAuthor.size}`);
  if (args.report) {
    console.log(`report: ${args.report}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
