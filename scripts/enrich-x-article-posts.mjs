#!/usr/bin/env node

/**
 * Enrich X article-link stub posts in scraping output with title/body text.
 *
 * Strategy:
 * 1) Try authenticated X API v2 (`/2/tweets`) in batches when X_BEARER_TOKEN is set.
 * 2) Fallback to syndication endpoint (`cdn.syndication.twimg.com/tweet-result`).
 *
 * Usage:
 *   node scripts/enrich-x-article-posts.mjs [options]
 *
 * Options:
 *   --input <path>            Input scraping output file (default: data/scraping/scraping-output-soofi.json)
 *   --output <path>           Output file path (default: same as input)
 *   --x-bearer-token <token>  X API bearer token (default: env X_BEARER_TOKEN)
 *   --x-api-origin <url>      X API origin (default: https://api.x.com)
 *   --x-batch-size <n>        X API batch size 1-100 (default: 100)
 *   --origin <url>            Syndication origin (default: https://cdn.syndication.twimg.com)
 *   --token <value>           Syndication token query value (default: 1)
 *   --dry-run                 Do not write output
 *   --verbose                 Print per-post details
 *   --help                    Show this help
 */

import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    input: "data/scraping/scraping-output-soofi.json",
    output: "",
    xBearerToken: process.env.X_BEARER_TOKEN || "",
    xApiOrigin: "https://api.x.com",
    xBatchSize: 100,
    origin: "https://cdn.syndication.twimg.com",
    token: "1",
    dryRun: false,
    verbose: false,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--input":
        options.input = args[++i];
        break;
      case "--output":
        options.output = args[++i];
        break;
      case "--x-bearer-token":
        options.xBearerToken = args[++i];
        break;
      case "--x-api-origin":
        options.xApiOrigin = args[++i];
        break;
      case "--x-batch-size":
        options.xBatchSize = Number.parseInt(args[++i], 10);
        break;
      case "--origin":
        options.origin = args[++i];
        break;
      case "--token":
        options.token = args[++i];
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--verbose":
        options.verbose = true;
        break;
      case "--help":
        console.log(`
Enrich X Article Posts

Usage:
  node scripts/enrich-x-article-posts.mjs [options]

Options:
  --input <path>            Input scraping output file (default: data/scraping/scraping-output-soofi.json)
  --output <path>           Output file path (default: same as input)
  --x-bearer-token <token>  X API bearer token (default: env X_BEARER_TOKEN)
  --x-api-origin <url>      X API origin (default: https://api.x.com)
  --x-batch-size <n>        X API batch size 1-100 (default: 100)
  --origin <url>            Syndication origin (default: https://cdn.syndication.twimg.com)
  --token <value>           Syndication token query value (default: 1)
  --dry-run                 Do not write output
  --verbose                 Print per-post details
  --help                    Show this help
`);
        process.exit(0);
      default:
        if (args[i].startsWith("--")) {
          console.warn(`Warning: unknown option ${args[i]}`);
        }
        break;
    }
  }

  if (!options.output) {
    options.output = options.input;
  }

  if (!Number.isFinite(options.xBatchSize) || options.xBatchSize < 1 || options.xBatchSize > 100) {
    throw new Error("--x-batch-size must be between 1 and 100");
  }

  return options;
}

function resolvePath(pathValue) {
  if (pathValue.startsWith("/")) {
    return pathValue;
  }
  return join(PROJECT_ROOT, pathValue);
}

function normalizeWhitespace(value) {
  return value
    .replace(/\r/g, "")
    .replace(/\t/g, " ")
    .replace(/[ \f\v]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function truncateToHeader(text, maxLength = 80) {
  const cleaned = normalizeWhitespace(String(text || "").replace(/\n/g, " "));
  if (cleaned.length <= maxLength) return cleaned;
  const truncated = cleaned.slice(0, maxLength);
  const lastSpace = truncated.lastIndexOf(" ");
  if (lastSpace > maxLength * 0.5) {
    return `${truncated.slice(0, lastSpace)}...`;
  }
  return `${truncated}...`;
}

function isArticleStubText(text) {
  if (!text) return false;
  const normalized = text.trim().toLowerCase();
  if (!normalized.startsWith("x.com/i/article/")) {
    return false;
  }
  return normalized.length <= 120;
}

function extractStatusId(sourceUri) {
  if (!sourceUri) return "";
  const match = sourceUri.match(/\/status\/(\d+)/);
  return match ? match[1] : "";
}

function chunkArray(values, size) {
  const chunks = [];
  for (let i = 0; i < values.length; i += size) {
    chunks.push(values.slice(i, i + size));
  }
  return chunks;
}

function isLikelyUrl(text) {
  return /^https?:\/\//i.test(text) || /^x\.com\/i\/article\//i.test(text);
}

function pickFirstString(values) {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const normalized = normalizeWhitespace(value);
    if (normalized) return normalized;
  }
  return "";
}

function collectBodyStrings(value, parentKey = "", out = []) {
  if (typeof value === "string") {
    const normalized = normalizeWhitespace(value);
    if (!normalized || isLikelyUrl(normalized)) {
      return out;
    }

    if (
      normalized.length >= 30 ||
      /^(text|body|content|summary|description|excerpt|paragraph)$/i.test(parentKey)
    ) {
      out.push(normalized);
    }
    return out;
  }

  if (!value || typeof value !== "object") {
    return out;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      collectBodyStrings(entry, parentKey, out);
    }
    return out;
  }

  for (const [key, nested] of Object.entries(value)) {
    if (/^(id|url|uri|media|cover|image|video|photo|entity|entities)$/i.test(key)) {
      continue;
    }
    collectBodyStrings(nested, key, out);
  }

  return out;
}

function buildTextFromXApiTweet(tweet) {
  const article = tweet?.article && typeof tweet.article === "object" ? tweet.article : null;

  const articleTitle = article
    ? pickFirstString([
        article.title,
        article.headline,
        article.name,
      ])
    : "";

  let body = article
    ? pickFirstString([
        article.body,
        article.text,
        article.content,
        article.full_text,
        article.preview_text,
        article.summary,
        article.description,
        article.excerpt,
      ])
    : "";

  if (article && !body) {
    const fragments = collectBodyStrings(article);
    const deduped = [];
    const seen = new Set();
    for (const fragment of fragments) {
      if (seen.has(fragment.toLowerCase())) continue;
      seen.add(fragment.toLowerCase());
      if (articleTitle && fragment.toLowerCase() === articleTitle.toLowerCase()) continue;
      deduped.push(fragment);
      if (deduped.length >= 8) break;
    }
    body = deduped.join("\n\n");
  }

  const noteTweetText = normalizeWhitespace(String(tweet?.note_tweet?.text || ""));
  const shortText = normalizeWhitespace(String(tweet?.text || ""));
  const fallbackTweetText = noteTweetText || shortText;

  if (!body && fallbackTweetText && !isArticleStubText(fallbackTweetText)) {
    body = fallbackTweetText;
  }

  const content = articleTitle && body ? `${articleTitle}\n\n${body}` : articleTitle || body;
  const normalizedContent = normalizeWhitespace(content);
  if (!normalizedContent || isArticleStubText(normalizedContent)) {
    return null;
  }

  return {
    header: articleTitle || truncateToHeader(normalizedContent),
    text: normalizedContent,
  };
}

async function fetchTweetsByIdsFromXApi({
  xApiOrigin,
  xBearerToken,
  statusIds,
  xBatchSize,
  verbose,
}) {
  const tweetsById = new Map();
  const errorsById = new Map();
  const batches = chunkArray(statusIds, xBatchSize);
  const baseUrl = xApiOrigin.replace(/\/$/, "");

  for (const [index, ids] of batches.entries()) {
    const url = new URL(`${baseUrl}/2/tweets`);
    url.searchParams.set("ids", ids.join(","));
    url.searchParams.set("tweet.fields", "article,created_at,note_tweet,text");

    if (verbose) {
      console.log(
        `- X API batch ${index + 1}/${batches.length}: ${ids.length} ids`
      );
    }

    const response = await fetch(url, {
      headers: {
        authorization: `Bearer ${xBearerToken}`,
        accept: "application/json",
        "user-agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      },
    });

    if (!response.ok) {
      let bodyText = "";
      try {
        bodyText = await response.text();
      } catch {
        bodyText = "";
      }
      const message = `X API ${response.status}${bodyText ? `: ${bodyText.slice(0, 240)}` : ""}`;
      throw new Error(message);
    }

    const payload = await response.json();

    if (Array.isArray(payload?.data)) {
      for (const tweet of payload.data) {
        const id = String(tweet?.id || "");
        if (id) tweetsById.set(id, tweet);
      }
    }

    if (Array.isArray(payload?.errors)) {
      for (const error of payload.errors) {
        const id = String(error?.value || error?.resource_id || "");
        if (!id) continue;
        const detail = normalizeWhitespace(
          String(error?.detail || error?.title || error?.type || "Unknown X API error")
        );
        errorsById.set(id, detail || "Unknown X API error");
      }
    }
  }

  return { tweetsById, errorsById };
}

async function fetchSyndicatedTweet({ origin, tweetId, token }) {
  const url = new URL(`${origin.replace(/\/$/, "")}/tweet-result`);
  url.searchParams.set("lang", "en");
  url.searchParams.set("id", tweetId);
  url.searchParams.set("token", token);

  const response = await fetch(url, {
    headers: {
      "user-agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      accept: "application/json,text/plain,*/*",
    },
  });

  if (!response.ok) {
    return null;
  }

  const text = await response.text();
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function buildSyndicationText(article) {
  const title = normalizeWhitespace(String(article?.title || ""));
  const previewText = normalizeWhitespace(String(article?.preview_text || ""));
  const body = previewText || pickFirstString([article?.text, article?.description]);
  const content = title && body ? `${title}\n\n${body}` : title || body;
  const normalized = normalizeWhitespace(content);
  if (!normalized) return null;
  return {
    header: title || truncateToHeader(normalized),
    text: normalized,
  };
}

function collectStubEntries(authors) {
  const entries = [];
  let scanned = 0;
  let missingStatusId = 0;

  for (const author of authors) {
    if (!Array.isArray(author?.posts)) continue;

    for (const post of author.posts) {
      scanned += 1;
      const firstParagraph = post?.paragraphs?.[0];
      const originalText = typeof firstParagraph?.text === "string" ? firstParagraph.text : "";
      if (!isArticleStubText(originalText)) {
        continue;
      }

      const statusId = extractStatusId(post?.sourceUri || "");
      if (!statusId) {
        missingStatusId += 1;
      }

      entries.push({
        post,
        sourceUri: String(post?.sourceUri || ""),
        statusId,
      });
    }
  }

  return { entries, scanned, missingStatusId };
}

async function main() {
  const options = parseArgs();
  const inputPath = resolvePath(options.input);
  const outputPath = resolvePath(options.output);

  const payload = JSON.parse(readFileSync(inputPath, "utf-8"));
  const authors = Array.isArray(payload?.authors) ? payload.authors : [];
  const { entries, scanned, missingStatusId } = collectStubEntries(authors);

  const withStatus = entries.filter((entry) => entry.statusId);
  const uniqueStatusIds = [...new Set(withStatus.map((entry) => entry.statusId))];

  let xApiAttemptedIds = 0;
  let xApiMatchedIds = 0;
  let xApiEnrichedPosts = 0;
  let xApiErrors = 0;
  let xApiSkipped = 0;
  let xApiFailure = "";

  let syndicationAttempted = 0;
  let syndicationEnriched = 0;
  let syndicationTombstones = 0;
  let unresolved = missingStatusId;

  const resolvedStatusIds = new Set();
  const unresolvedEntries = [];

  if (options.xBearerToken && uniqueStatusIds.length > 0) {
    xApiAttemptedIds = uniqueStatusIds.length;

    try {
      const { tweetsById, errorsById } = await fetchTweetsByIdsFromXApi({
        xApiOrigin: options.xApiOrigin,
        xBearerToken: options.xBearerToken,
        statusIds: uniqueStatusIds,
        xBatchSize: options.xBatchSize,
        verbose: options.verbose,
      });

      for (const statusId of uniqueStatusIds) {
        const tweet = tweetsById.get(statusId);
        if (!tweet) {
          if (errorsById.has(statusId)) {
            xApiErrors += 1;
            if (options.verbose) {
              console.log(`- X API unresolved ${statusId}: ${errorsById.get(statusId)}`);
            }
          }
          continue;
        }

        const built = buildTextFromXApiTweet(tweet);
        if (!built) {
          xApiSkipped += 1;
          continue;
        }

        const matchedEntries = withStatus.filter((entry) => entry.statusId === statusId);
        for (const entry of matchedEntries) {
          entry.post.header = built.header;
          entry.post.paragraphs = [{ text: built.text }];
          xApiEnrichedPosts += 1;
        }

        xApiMatchedIds += 1;
        resolvedStatusIds.add(statusId);

        if (options.verbose) {
          console.log(`- X API enriched ${statusId}: "${built.header}"`);
        }
      }
    } catch (error) {
      xApiFailure = error instanceof Error ? error.message : String(error);
      console.warn(`Warning: X API enrichment failed, falling back to syndication: ${xApiFailure}`);
    }
  }

  const syndicationCache = new Map();

  for (const entry of withStatus) {
    if (resolvedStatusIds.has(entry.statusId)) {
      continue;
    }
    unresolvedEntries.push(entry);
  }

  for (const entry of unresolvedEntries) {
    syndicationAttempted += 1;

    if (!syndicationCache.has(entry.statusId)) {
      const tweet = await fetchSyndicatedTweet({
        origin: options.origin,
        tweetId: entry.statusId,
        token: options.token,
      });
      syndicationCache.set(entry.statusId, tweet);
    }

    const tweet = syndicationCache.get(entry.statusId);
    if (!tweet) {
      unresolved += 1;
      if (options.verbose) {
        console.log(`- Unresolved (no JSON): status ${entry.statusId}`);
      }
      continue;
    }

    if (tweet.__typename === "TweetTombstone") {
      syndicationTombstones += 1;
      if (options.verbose) {
        console.log(`- Tombstone: status ${entry.statusId}`);
      }
      continue;
    }

    const built = buildSyndicationText(tweet.article);
    if (!built) {
      unresolved += 1;
      if (options.verbose) {
        console.log(
          `- Unresolved (missing article title/body): status ${entry.statusId}`
        );
      }
      continue;
    }

    entry.post.header = built.header;
    entry.post.paragraphs = [{ text: built.text }];
    syndicationEnriched += 1;

    if (options.verbose) {
      console.log(`- Syndication enriched ${entry.statusId}: "${built.header}"`);
    }
  }

  if (!options.dryRun) {
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(payload, null, 2), "utf-8");
  }

  console.log("=== X Article Enrichment Summary ===");
  console.log(`Input: ${inputPath}`);
  console.log(`Output: ${outputPath}`);
  console.log(`Scanned posts: ${scanned}`);
  console.log(`Stub posts: ${entries.length}`);
  console.log(`Stub posts missing status id: ${missingStatusId}`);
  console.log(
    `X API: ${options.xBearerToken ? "enabled" : "disabled"}`
  );
  console.log(`X API status IDs attempted: ${xApiAttemptedIds}`);
  console.log(`X API status IDs resolved: ${xApiMatchedIds}`);
  console.log(`X API posts enriched: ${xApiEnrichedPosts}`);
  console.log(`X API unresolved errors: ${xApiErrors}`);
  console.log(`X API parsed but no usable text: ${xApiSkipped}`);
  if (xApiFailure) {
    console.log(`X API failure: ${xApiFailure}`);
  }
  console.log(`Syndication attempted: ${syndicationAttempted}`);
  console.log(`Syndication enriched: ${syndicationEnriched}`);
  console.log(`Syndication tombstones: ${syndicationTombstones}`);
  console.log(`Total unresolved: ${unresolved}`);
  console.log(`Mode: ${options.dryRun ? "DRY-RUN" : "WRITE"}`);
}

main().catch((error) => {
  console.error("Fatal error:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
