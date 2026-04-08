#!/usr/bin/env node

import { list, put } from "@vercel/blob";
import { writeFile } from "node:fs/promises";

const DEFAULT_AUTHOR = "soofisafavi";
const DEFAULT_HOURS = 25;
const X_V2_TWEET_FIELDS =
  "author_id,conversation_id,created_at,in_reply_to_user_id,referenced_tweets,text";
const X_V2_TWEET_EXPANSIONS = "author_id,referenced_tweets.id,referenced_tweets.id.author_id";

function parseArgs(argv) {
  const args = {
    author: DEFAULT_AUTHOR,
    hours: DEFAULT_HOURS,
    report: "",
    dryRun: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = String(argv[i] || "");
    if (arg === "--author") {
      args.author = String(argv[i + 1] || "").trim().toLowerCase() || DEFAULT_AUTHOR;
      i += 1;
      continue;
    }
    if (arg === "--hours") {
      const parsed = Number.parseInt(String(argv[i + 1] || ""), 10);
      if (Number.isFinite(parsed) && parsed > 0) args.hours = parsed;
      i += 1;
      continue;
    }
    if (arg === "--report") {
      args.report = String(argv[i + 1] || "").trim();
      i += 1;
      continue;
    }
    if (arg === "--dry-run") {
      args.dryRun = true;
      continue;
    }
  }
  return args;
}

function normalizeWhitespace(value) {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toLower(value) {
  return normalizeWhitespace(value).toLowerCase();
}

function normalizeBearerToken(value) {
  const raw = normalizeWhitespace(value);
  if (!raw) return "";
  if (raw.startsWith("Bearer ")) return raw.slice("Bearer ".length).trim();
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function extractStatusId(sourceUri) {
  const match = String(sourceUri || "").match(/\/status\/(\d{8,25})/i);
  return match ? match[1] : "";
}

function parseRecordTs(record) {
  const contentCreatedAt = Date.parse(String(record?.contentCreatedAt || ""));
  if (Number.isFinite(contentCreatedAt)) return contentCreatedAt;

  const date = normalizeWhitespace(record?.date);
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const ts = Date.parse(`${date}T00:00:00.000Z`);
    if (Number.isFinite(ts)) return ts;
  }

  const createdAt = Date.parse(String(record?.createdAt || ""));
  if (Number.isFinite(createdAt)) return createdAt;
  return Number.NaN;
}

function inferContentType(record) {
  const contentType = toLower(record?.contentType);
  if (contentType === "post" || contentType === "article") return contentType;
  const segmentType = toLower(record?.segmentType || record?.kind);
  if (segmentType === "post_full") return "post";
  if (segmentType === "article_full" || segmentType === "article_paragraph") return "article";
  return "";
}

function inferSegmentType(record) {
  const segmentType = toLower(record?.segmentType || record?.kind);
  if (segmentType) return segmentType;
  const contentType = inferContentType(record);
  if (contentType === "post") return "post_full";
  if (contentType === "article") return "article_full";
  return "";
}

function asObject(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  return {};
}

function buildInteractionFromTweet(tweet, usersById, allTweetsById) {
  const row = asObject(tweet);
  const referencedTweets = Array.isArray(row.referenced_tweets) ? row.referenced_tweets : [];
  const referencedStatusIds = [];
  let repliedToStatusId = "";
  let quotedStatusId = "";
  let repostedStatusId = "";
  let fallbackStatusId = "";

  for (const entry of referencedTweets) {
    const ref = asObject(entry);
    const statusId = normalizeWhitespace(ref.id);
    if (!statusId) continue;
    if (!referencedStatusIds.includes(statusId)) referencedStatusIds.push(statusId);
    const refType = toLower(ref.type);
    if (!repliedToStatusId && refType === "replied_to") repliedToStatusId = statusId;
    else if (!quotedStatusId && refType === "quoted") quotedStatusId = statusId;
    else if (!repostedStatusId && refType === "retweeted") repostedStatusId = statusId;
    else if (!fallbackStatusId && refType) fallbackStatusId = statusId;
  }

  const interactionType = repliedToStatusId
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

  const inReplyToUserId = normalizeWhitespace(row.in_reply_to_user_id);
  const conversationId = normalizeWhitespace(row.conversation_id);
  let parentAuthorHandle = "";
  if (parentStatusId) {
    const parentTweet = allTweetsById.get(parentStatusId);
    const parentAuthorId = normalizeWhitespace(asObject(parentTweet).author_id);
    if (parentAuthorId && usersById.has(parentAuthorId)) {
      parentAuthorHandle = toLower(asObject(usersById.get(parentAuthorId)).username);
    }
  }
  if (!parentAuthorHandle && inReplyToUserId && usersById.has(inReplyToUserId)) {
    parentAuthorHandle = toLower(asObject(usersById.get(inReplyToUserId)).username);
  }

  return {
    interactionType: interactionType || "unknown",
    interactionParentStatusId: parentStatusId || undefined,
    interactionParentAuthorHandle: parentAuthorHandle || undefined,
    interactionConversationId: conversationId || undefined,
    interactionInReplyToUserId: inReplyToUserId || undefined,
    interactionReferencedStatusIds: referencedStatusIds.length ? referencedStatusIds : undefined,
    interactionDetectionMethod: "x_api_metadata",
  };
}

async function listBlobs(prefix, token) {
  const blobs = [];
  let cursor = undefined;
  while (true) {
    const page = await list({ token, prefix, limit: 1000, cursor });
    blobs.push(...page.blobs);
    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }
  return blobs;
}

async function fetchBlobJson(url, token) {
  const response = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function fetchTweetsByIds(ids, bearerToken, baseUrl) {
  const tweetsById = new Map();
  const allTweetsById = new Map();
  const usersById = new Map();

  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const query = new URLSearchParams({
      ids: chunk.join(","),
      "tweet.fields": X_V2_TWEET_FIELDS,
      expansions: X_V2_TWEET_EXPANSIONS,
      "user.fields": "id,name,username",
    });
    const response = await fetch(`${baseUrl}/2/tweets?${query.toString()}`, {
      headers: {
        authorization: `Bearer ${bearerToken}`,
        accept: "application/json",
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      },
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`X API HTTP ${response.status}`);
    }
    const json = await response.json();
    if (Number.isFinite(json?.status) && Number(json.status) >= 400) {
      throw new Error(`X API ${json.status}: ${normalizeWhitespace(json.detail || json.title)}`);
    }

    for (const row of Array.isArray(json?.data) ? json.data : []) {
      const id = normalizeWhitespace(asObject(row).id);
      if (!id) continue;
      tweetsById.set(id, row);
      allTweetsById.set(id, row);
    }
    for (const row of Array.isArray(json?.includes?.tweets) ? json.includes.tweets : []) {
      const id = normalizeWhitespace(asObject(row).id);
      if (!id) continue;
      if (!allTweetsById.has(id)) allTweetsById.set(id, row);
    }
    for (const row of Array.isArray(json?.includes?.users) ? json.includes.users : []) {
      const id = normalizeWhitespace(asObject(row).id);
      if (!id) continue;
      usersById.set(id, {
        id,
        username: toLower(asObject(row).username),
        name: normalizeWhitespace(asObject(row).name),
      });
    }
  }

  return { tweetsById, allTweetsById, usersById };
}

function diffCount(record, patch) {
  let count = 0;
  for (const [key, next] of Object.entries(patch)) {
    const prev = record?.[key];
    const left = JSON.stringify(prev === undefined ? null : prev);
    const right = JSON.stringify(next === undefined ? null : next);
    if (left !== right) count += 1;
  }
  return count;
}

async function main() {
  const args = parseArgs(process.argv);
  const blobToken = normalizeWhitespace(process.env.BLOB_READ_WRITE_TOKEN);
  const bearerToken = normalizeBearerToken(process.env.X_BEARER_TOKEN);
  const baseUrl = normalizeWhitespace(process.env.X_MONITOR_X_API_ORIGIN || "https://api.x.com").replace(
    /\/$/,
    ""
  );

  if (!blobToken) {
    throw new Error("BLOB_READ_WRITE_TOKEN is required.");
  }
  if (!bearerToken) {
    throw new Error("X_BEARER_TOKEN is required.");
  }

  const startedAt = new Date().toISOString();
  const cutoffTs = Date.now() - args.hours * 60 * 60 * 1000;
  const prefix = `investors/${args.author}/`;
  const blobs = await listBlobs(prefix, blobToken);

  const candidates = [];
  const skipped = {
    nonJson: 0,
    nonPost: 0,
    noTimestamp: 0,
    olderThanWindow: 0,
    noStatusId: 0,
    fetchError: 0,
  };

  for (const blob of blobs) {
    if (!String(blob.pathname || "").endsWith(".json")) {
      skipped.nonJson += 1;
      continue;
    }
    let record = null;
    try {
      record = await fetchBlobJson(blob.url, blobToken);
    } catch {
      skipped.fetchError += 1;
      continue;
    }

    const contentType = inferContentType(record);
    const segmentType = inferSegmentType(record);
    const isSupportedSegment =
      (contentType === "post" && segmentType === "post_full") ||
      (contentType === "article" && segmentType === "article_full");
    if (!isSupportedSegment) {
      skipped.nonPost += 1;
      continue;
    }

    const ts = parseRecordTs(record);
    if (!Number.isFinite(ts)) {
      skipped.noTimestamp += 1;
      continue;
    }
    if (ts < cutoffTs) {
      skipped.olderThanWindow += 1;
      continue;
    }

    const statusId = extractStatusId(record?.sourceUri);
    if (!statusId) {
      skipped.noStatusId += 1;
      continue;
    }

    candidates.push({
      pathname: blob.pathname,
      record,
      statusId,
      sourceUri: normalizeWhitespace(record?.sourceUri),
      ts,
    });
  }

  const uniqueIds = Array.from(new Set(candidates.map((row) => row.statusId)));
  const fetched = await fetchTweetsByIds(uniqueIds, bearerToken, baseUrl);

  let updated = 0;
  let unchanged = 0;
  let missingFromX = 0;
  let writeErrors = 0;
  const changedRows = [];

  for (const row of candidates) {
    const tweet = fetched.tweetsById.get(row.statusId);
    if (!tweet) {
      missingFromX += 1;
      continue;
    }

    const patch = buildInteractionFromTweet(tweet, fetched.usersById, fetched.allTweetsById);
    const delta = diffCount(row.record, patch);
    if (delta === 0) {
      unchanged += 1;
      continue;
    }

    const nextRecord = { ...row.record, ...patch };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete nextRecord[key];
    }

    if (!args.dryRun) {
      try {
        await put(row.pathname, JSON.stringify(nextRecord), {
          token: blobToken,
          access: "public",
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: "application/json",
        });
      } catch {
        writeErrors += 1;
        continue;
      }
    }

    updated += 1;
    changedRows.push({
      pathname: row.pathname,
      sourceUri: row.sourceUri,
      statusId: row.statusId,
      interactionType: patch.interactionType,
      parentStatusId: patch.interactionParentStatusId || "",
      parentAuthorHandle: patch.interactionParentAuthorHandle || "",
    });
  }

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    dryRun: args.dryRun,
    author: args.author,
    windowHours: args.hours,
    cutoffIso: new Date(cutoffTs).toISOString(),
    totals: {
      listedBlobs: blobs.length,
      candidatePosts: candidates.length,
      uniqueStatusIds: uniqueIds.length,
      updated,
      unchanged,
      missingFromX,
      writeErrors,
    },
    skipped,
    changedRows: changedRows.slice(0, 500),
  };

  const reportPath =
    args.report ||
    `data/reports/backfill-${args.author}-reply-metadata-last${args.hours}h-${Date.now()}.json`;
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(`report: ${reportPath}`);
  console.log(
    JSON.stringify(
      {
        author: args.author,
        hours: args.hours,
        dryRun: args.dryRun,
        candidatePosts: candidates.length,
        updated,
        unchanged,
        missingFromX,
        writeErrors,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
