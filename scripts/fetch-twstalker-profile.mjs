#!/usr/bin/env node

/**
 * Fetch TwStalker Profile Script
 *
 * Scrapes a public TwStalker profile and exports posts into scraping-output format
 * compatible with scripts/bulk-upload-paragraphs.mjs.
 *
 * Usage:
 *   node scripts/fetch-twstalker-profile.mjs [options]
 *
 * Options:
 *   --handle <x-handle>      X handle to scrape (default: ssafavi)
 *   --author <name>          Author display name (default: Soofi Safavi)
 *   --company <name>         Company label (default: elephant-xyz)
 *   --origin <url>           TwStalker origin (default: https://twstalker.com)
 *   --max-pages <n>          Max paginated API pages to fetch after initial page (default: 25)
 *   --output <path>          Output file (default: data/scraping/scraping-output-soofi.json)
 *   --include-retweets       Include retweets from paginated API responses
 *   --x-bearer-token <token> X API bearer token for authenticated enrichment (default: env X_BEARER_TOKEN)
 *   --x-api-origin <url>     X API origin (default: https://api.x.com)
 *   --x-batch-size <n>       X API batch size for tweet lookup (1-100, default: 100)
 *   --syndication-origin <u> Syndication origin for fallback enrichment (default: https://cdn.syndication.twimg.com)
 *   --syndication-token <v>  Syndication token query value (default: 1)
 *   --no-enrich-articles     Do not enrich x.com/i/article stubs
 *   --verbose                Show detailed progress
 *   --help                   Show this help message
 */

import { writeFileSync, mkdirSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { load } from "cheerio";
import { execFileSync } from "child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");
const TWITTER_EPOCH_MS = 1288834974657n;

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    handle: "ssafavi",
    author: "Soofi Safavi",
    company: "elephant-xyz",
    origin: "https://twstalker.com",
    maxPages: 25,
    output: "data/scraping/scraping-output-soofi.json",
    includeRetweets: false,
    xBearerToken: process.env.X_BEARER_TOKEN || "",
    xApiOrigin: "https://api.x.com",
    xBatchSize: 100,
    syndicationOrigin: "https://cdn.syndication.twimg.com",
    syndicationToken: "1",
    enrichArticles: true,
    verbose: false,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--handle":
        options.handle = args[++i];
        break;
      case "--author":
        options.author = args[++i];
        break;
      case "--company":
        options.company = args[++i];
        break;
      case "--origin":
        options.origin = args[++i];
        break;
      case "--max-pages":
        options.maxPages = Number.parseInt(args[++i], 10);
        break;
      case "--output":
        options.output = args[++i];
        break;
      case "--include-retweets":
        options.includeRetweets = true;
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
      case "--syndication-origin":
        options.syndicationOrigin = args[++i];
        break;
      case "--syndication-token":
        options.syndicationToken = args[++i];
        break;
      case "--no-enrich-articles":
        options.enrichArticles = false;
        break;
      case "--verbose":
        options.verbose = true;
        break;
      case "--help":
        console.log(`
Fetch TwStalker Profile Script

Usage:
  node scripts/fetch-twstalker-profile.mjs [options]

Options:
  --handle <x-handle>      X handle to scrape (default: ssafavi)
  --author <name>          Author display name (default: Soofi Safavi)
  --company <name>         Company label (default: elephant-xyz)
  --origin <url>           TwStalker origin (default: https://twstalker.com)
  --max-pages <n>          Max paginated API pages to fetch after initial page (default: 25)
  --output <path>          Output file (default: data/scraping/scraping-output-soofi.json)
  --include-retweets       Include retweets from paginated API responses
  --x-bearer-token <token> X API bearer token for authenticated enrichment (default: env X_BEARER_TOKEN)
  --x-api-origin <url>     X API origin (default: https://api.x.com)
  --x-batch-size <n>       X API batch size for tweet lookup (1-100, default: 100)
  --syndication-origin <u> Syndication origin for fallback enrichment (default: https://cdn.syndication.twimg.com)
  --syndication-token <v>  Syndication token query value (default: 1)
  --no-enrich-articles     Do not enrich x.com/i/article stubs
  --verbose                Show detailed progress
  --help                   Show this help message
`);
        process.exit(0);
      default:
        if (args[i].startsWith("--")) {
          console.warn(`Warning: unknown option ${args[i]}`);
        }
        break;
    }
  }

  if (!Number.isFinite(options.maxPages) || options.maxPages < 0) {
    throw new Error("--max-pages must be a non-negative integer");
  }
  if (!Number.isFinite(options.xBatchSize) || options.xBatchSize < 1 || options.xBatchSize > 100) {
    throw new Error("--x-batch-size must be between 1 and 100");
  }

  return options;
}

function normalizeWhitespace(value) {
  return value.replace(/\r/g, "").replace(/\t/g, " ").replace(/[ \f\v]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function truncateToHeader(text, maxLength = 80) {
  const cleaned = text.replace(/\n/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLength) return cleaned;

  const truncated = cleaned.slice(0, maxLength);
  const lastSpace = truncated.lastIndexOf(" ");
  if (lastSpace > maxLength * 0.5) {
    return `${truncated.slice(0, lastSpace)}...`;
  }
  return `${truncated}...`;
}

function handleFromText(handleText) {
  return handleText.replace("@", "").replace(/\s+/g, "").trim().toLowerCase();
}

function extractStatusId(urlOrPath) {
  const match = urlOrPath.match(/\/status\/(\d+)/);
  return match ? match[1] : null;
}

function snowflakeToIsoDateTime(statusId) {
  try {
    const timestampMs = (BigInt(statusId) >> 22n) + TWITTER_EPOCH_MS;
    return new Date(Number(timestampMs)).toISOString();
  } catch {
    return "";
  }
}

function parseTwitterCreatedAt(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString();
}

function htmlToText(value) {
  if (!value) return "";
  const $ = load(`<div>${value}</div>`);
  $("br").replaceWith("\n");
  return normalizeWhitespace($.text());
}

function toSourceUri(handle, statusId) {
  return `https://x.com/${handle}/status/${statusId}`;
}

function buildPost({ text, statusId, handle, author, contentCreatedAt, contentType = "post" }) {
  const normalizedText = normalizeWhitespace(text);
  if (!statusId || normalizedText.length < 10) {
    return null;
  }

  const createdAt = contentCreatedAt || snowflakeToIsoDateTime(statusId);
  const date = createdAt ? createdAt.slice(0, 10) : "";

  return {
    sourceUri: toSourceUri(handle, statusId),
    header: truncateToHeader(normalizedText),
    authors: [author],
    contentType,
    date,
    contentCreatedAt: createdAt || undefined,
    paragraphs: [{ text: normalizedText }],
  };
}

function parseInitialPagePosts(html, options) {
  const $ = load(html);
  const expectedHandle = options.handle.toLowerCase();

  const posts = [];
  $("#tweets-tabs > .activity-posts").each((_, element) => {
    const wrapper = $(element);
    const authorHandleText = wrapper.find(".user-text3 h4 span").first().text();
    const authorHandle = handleFromText(authorHandleText);

    if (!authorHandle || authorHandle !== expectedHandle) {
      return;
    }

    const statusHref = wrapper.find(".user-text3 span a[href*='/status/']").first().attr("href") || "";
    const statusId = extractStatusId(statusHref);
    const text = wrapper.find(".activity-descp > p").first().text();

    const post = buildPost({
      text,
      statusId,
      handle: expectedHandle,
      author: options.author,
      contentCreatedAt: statusId ? snowflakeToIsoDateTime(statusId) : "",
    });

    if (post) {
      posts.push(post);
    }
  });

  const loadMore = $(".add-nw-event").first();
  const cursor = loadMore.attr("data-cursor") || "";
  const queryId = loadMore.attr("data-query") || "";
  const page = Number.parseInt(loadMore.attr("data-ec") || "2", 10);

  return { posts, cursor, queryId, page: Number.isFinite(page) ? page : 2 };
}

function parseApiTweet(tweet, options) {
  const handle = String(tweet?.core?.screen_name || "").toLowerCase();
  if (handle !== options.handle.toLowerCase()) {
    return null;
  }

  if (tweet?.is_retweet && !options.includeRetweets) {
    return null;
  }

  const statusId = String(tweet?.conversation_id_str || "");
  const text = htmlToText(String(tweet?.full_text || ""));

  const contentCreatedAt =
    parseTwitterCreatedAt(String(tweet?.created_at || "")) || snowflakeToIsoDateTime(statusId);

  return buildPost({
    text,
    statusId,
    handle,
    author: options.author,
    contentCreatedAt,
    contentType: tweet?.article ? "article" : "post",
  });
}

function runCurl(args) {
  try {
    return execFileSync("curl", args, {
      encoding: "utf-8",
      maxBuffer: 50 * 1024 * 1024,
    });
  } catch (error) {
    const message = error?.stderr?.toString?.() || error.message || "curl failed";
    throw new Error(`curl failed: ${message}`);
  }
}

function fetchText(url) {
  return runCurl([
    "-sS",
    "-H",
    "user-agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "-H",
    "accept: text/html,application/xhtml+xml",
    url,
  ]);
}

function fetchApiPage({ origin, profilePath, page, cursor, queryId }) {
  const body = new URLSearchParams({
    page: String(page),
    cursor,
    data: queryId,
    action: "profile",
  }).toString();

  const payload = runCurl([
    "-sS",
    `${origin}/service/api`,
    "-X",
    "POST",
    "-H",
    "content-type: application/x-www-form-urlencoded; charset=UTF-8",
    "-H",
    "x-requested-with: XMLHttpRequest",
    "-H",
    `referer: ${origin}/${profilePath}`,
    "-H",
    "user-agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "--data",
    body,
  ]);

  let data;
  try {
    data = JSON.parse(payload);
  } catch {
    throw new Error("Unexpected API response body");
  }

  if (!data || typeof data !== "object") {
    throw new Error("Unexpected API response body");
  }

  return data;
}

function dedupeAndSortPosts(posts) {
  const byUri = new Map();

  for (const post of posts) {
    if (!post?.sourceUri) {
      continue;
    }
    const existing = byUri.get(post.sourceUri);

    if (!existing) {
      byUri.set(post.sourceUri, post);
      continue;
    }

    // Keep the richer record if one has missing contentCreatedAt.
    if (!existing.contentCreatedAt && post.contentCreatedAt) {
      byUri.set(post.sourceUri, post);
      continue;
    }

    if (!existing.contentType && post.contentType) {
      byUri.set(post.sourceUri, post);
    }
  }

  return Array.from(byUri.values()).sort((a, b) => {
    const aTime = a.contentCreatedAt ? Date.parse(a.contentCreatedAt) : 0;
    const bTime = b.contentCreatedAt ? Date.parse(b.contentCreatedAt) : 0;
    return bTime - aTime;
  });
}

function isArticleStubText(text) {
  const normalized = String(text || "").trim().toLowerCase();
  if (!normalized.startsWith("x.com/i/article/")) {
    return false;
  }
  return normalized.length <= 120;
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

function parseSyndicatedTweet(payload) {
  if (!payload) return null;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function fetchSyndicatedTweetByStatusId(statusId, options) {
  const url =
    `${options.syndicationOrigin.replace(/\/$/, "")}/tweet-result?` +
    `lang=en&id=${encodeURIComponent(statusId)}&token=${encodeURIComponent(options.syndicationToken)}`;
  const payload = runCurl([
    "-sS",
    "-H",
    "user-agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "-H",
    "accept: application/json,text/plain,*/*",
    url,
  ]);
  return parseSyndicatedTweet(payload);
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
    contentType: "article",
  };
}

function buildTextFromXApiTweet(tweet) {
  const article = tweet?.article && typeof tweet.article === "object" ? tweet.article : null;
  const articleTitle = article
    ? pickFirstString([article.title, article.headline, article.name])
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
      const key = fragment.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (articleTitle && key === articleTitle.toLowerCase()) continue;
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
    contentType: article ? "article" : "post",
  };
}

function fetchXApiTweetsByStatusIds(statusIds, options) {
  const tweetsById = new Map();
  const errorsById = new Map();
  const chunks = chunkArray(statusIds, options.xBatchSize);
  const baseUrl = options.xApiOrigin.replace(/\/$/, "");

  for (const [index, ids] of chunks.entries()) {
    if (options.verbose) {
      console.log(`X API batch ${index + 1}/${chunks.length}: ${ids.length} ids`);
    }

    const url = `${baseUrl}/2/tweets?${new URLSearchParams({
      ids: ids.join(","),
      "tweet.fields": "article,created_at,note_tweet,text",
    }).toString()}`;

    const payload = runCurl([
      "-sS",
      "-H",
      `authorization: Bearer ${options.xBearerToken}`,
      "-H",
      "accept: application/json",
      "-H",
      "user-agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      url,
    ]);

    let json;
    try {
      json = JSON.parse(payload);
    } catch {
      throw new Error("Unexpected X API response body");
    }

    if (
      json &&
      typeof json === "object" &&
      typeof json.status === "number" &&
      json.status >= 400
    ) {
      const detail = normalizeWhitespace(
        String(json.detail || json.title || "X API request failed")
      );
      throw new Error(`X API ${json.status}: ${detail}`);
    }

    if (Array.isArray(json?.data)) {
      for (const tweet of json.data) {
        const id = String(tweet?.id || "");
        if (id) tweetsById.set(id, tweet);
      }
    }

    if (Array.isArray(json?.errors)) {
      for (const error of json.errors) {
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

async function enrichArticleStubPosts(posts, options) {
  const stubEntries = [];
  let missingStatusId = 0;

  for (const post of posts) {
    const firstParagraph = post?.paragraphs?.[0];
    const text = firstParagraph?.text || "";
    if (!isArticleStubText(text)) {
      continue;
    }

    const statusId = extractStatusId(post?.sourceUri || "");
    if (!statusId) {
      missingStatusId += 1;
      continue;
    }

    stubEntries.push({ post, statusId });
  }

  const uniqueStatusIds = [...new Set(stubEntries.map((entry) => entry.statusId))];
  const resolvedStatusIds = new Set();

  let xApiAttemptedIds = 0;
  let xApiMatchedIds = 0;
  let xApiEnrichedPosts = 0;
  let xApiErrors = 0;
  let xApiSkipped = 0;
  let xApiFailure = "";

  if (options.xBearerToken && uniqueStatusIds.length > 0) {
    xApiAttemptedIds = uniqueStatusIds.length;

    try {
      const { tweetsById, errorsById } = fetchXApiTweetsByStatusIds(uniqueStatusIds, options);

      for (const statusId of uniqueStatusIds) {
        const tweet = tweetsById.get(statusId);
        if (!tweet) {
          if (errorsById.has(statusId)) {
            xApiErrors += 1;
            if (options.verbose) {
              console.log(`X API unresolved ${statusId}: ${errorsById.get(statusId)}`);
            }
          }
          continue;
        }

        const built = buildTextFromXApiTweet(tweet);
        if (!built) {
          xApiSkipped += 1;
          continue;
        }

        const matchedEntries = stubEntries.filter((entry) => entry.statusId === statusId);
        for (const entry of matchedEntries) {
          entry.post.header = built.header;
          entry.post.paragraphs = [{ text: built.text }];
          entry.post.contentType = built.contentType || "article";
          xApiEnrichedPosts += 1;
        }

        xApiMatchedIds += 1;
        resolvedStatusIds.add(statusId);

        if (options.verbose) {
          console.log(`X API enriched ${statusId}: "${built.header}"`);
        }
      }
    } catch (error) {
      xApiFailure = error instanceof Error ? error.message : String(error);
      console.warn(`Warning: X API enrichment failed, falling back to syndication: ${xApiFailure}`);
    }
  }

  let syndicationAttempted = 0;
  let syndicationEnriched = 0;
  let syndicationTombstones = 0;
  let unresolved = missingStatusId;
  const syndicationCache = new Map();

  for (const entry of stubEntries) {
    if (resolvedStatusIds.has(entry.statusId)) {
      continue;
    }

    syndicationAttempted += 1;

    if (!syndicationCache.has(entry.statusId)) {
      let tweet;
      try {
        tweet = fetchSyndicatedTweetByStatusId(entry.statusId, options);
      } catch {
        tweet = null;
      }
      syndicationCache.set(entry.statusId, tweet);
    }

    const tweet = syndicationCache.get(entry.statusId);
    if (!tweet) {
      unresolved += 1;
      continue;
    }

    if (tweet.__typename === "TweetTombstone") {
      syndicationTombstones += 1;
      continue;
    }

    const built = buildSyndicationText(tweet.article);
    if (!built) {
      unresolved += 1;
      continue;
    }

    entry.post.header = built.header;
    entry.post.paragraphs = [{ text: built.text }];
    entry.post.contentType = built.contentType || "article";
    syndicationEnriched += 1;

    if (options.verbose) {
      console.log(`Syndication enriched ${entry.statusId}: "${built.header}"`);
    }
  }

  return {
    attempted: stubEntries.length,
    enriched: xApiEnrichedPosts + syndicationEnriched,
    tombstones: syndicationTombstones,
    unresolved,
    xApiAttemptedIds,
    xApiMatchedIds,
    xApiEnrichedPosts,
    xApiErrors,
    xApiSkipped,
    xApiFailure,
    syndicationAttempted,
    syndicationEnriched,
  };
}

async function main() {
  const options = parseArgs();

  console.log("=== Fetch TwStalker Profile ===\n");
  console.log(`Handle: @${options.handle}`);
  console.log(`Author: ${options.author}`);
  console.log(`Company: ${options.company}`);
  console.log(`Origin: ${options.origin}`);
  console.log(`Max API pages: ${options.maxPages}`);
  console.log(`Output: ${options.output}`);
  console.log(`Include retweets: ${options.includeRetweets}`);
  console.log(`Enrich article stubs: ${options.enrichArticles}`);
  console.log(`X API enrichment: ${options.xBearerToken ? "enabled" : "disabled"}`);
  if (options.xBearerToken) {
    console.log(`X API origin: ${options.xApiOrigin}`);
    console.log(`X API batch size: ${options.xBatchSize}`);
  }
  console.log(`Syndication fallback origin: ${options.syndicationOrigin}`);
  console.log("");

  const profilePath = options.handle.toLowerCase();
  const html = fetchText(`${options.origin}/${profilePath}`);

  const initial = parseInitialPagePosts(html, options);
  const collectedPosts = [...initial.posts];

  if (options.verbose) {
    console.log(`Initial page posts: ${initial.posts.length}`);
    console.log(`Initial API cursor: ${initial.cursor ? "present" : "missing"}`);
  }

  let cursor = initial.cursor;
  let page = initial.page;

  for (let i = 0; i < options.maxPages && cursor; i++) {
    if (!initial.queryId) {
      break;
    }

    let payload;
    try {
      payload = fetchApiPage({
        origin: options.origin,
        profilePath,
        page,
        cursor,
        queryId: initial.queryId,
      });
    } catch (error) {
      console.warn(
        `Warning: stopping pagination at page ${page}: ${
          error instanceof Error ? error.message : "unknown error"
        }`
      );
      break;
    }

    if (payload.message) {
      if (options.verbose) {
        console.warn(
          `Warning: stopping pagination at page ${page}: ${String(payload.message)}`
        );
      }
      break;
    }

    const pagePosts = [];

    if (payload.pinTweet && typeof payload.pinTweet === "object") {
      for (const tweet of Object.values(payload.pinTweet)) {
        const post = parseApiTweet(tweet, options);
        if (post) {
          pagePosts.push(post);
        }
      }
    }

    if (payload.tweets && typeof payload.tweets === "object") {
      for (const tweet of Object.values(payload.tweets)) {
        const post = parseApiTweet(tweet, options);
        if (post) {
          pagePosts.push(post);
        }
      }
    }

    if (options.verbose) {
      console.log(
        `API page ${page}: ${pagePosts.length} matching posts (cursor ${payload.cursor ? "present" : "missing"})`
      );
    }

    collectedPosts.push(...pagePosts);

    cursor = typeof payload.cursor === "string" ? payload.cursor : "";
    page += 1;
  }

  const posts = dedupeAndSortPosts(collectedPosts);

  let enrichmentSummary = null;
  if (options.enrichArticles) {
    enrichmentSummary = await enrichArticleStubPosts(posts, options);
  }

  const output = {
    authors: [
      {
        sourceUri: `https://x.com/${options.handle.toLowerCase()}`,
        company: options.company,
        posts,
      },
    ],
  };

  const outputPath = options.output.startsWith("/")
    ? options.output
    : join(PROJECT_ROOT, options.output);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(output, null, 2), "utf-8");

  console.log("\n=== Summary ===\n");
  console.log(`Collected records (pre-dedupe): ${collectedPosts.length}`);
  console.log(`Unique posts written: ${posts.length}`);
  if (enrichmentSummary) {
    console.log(
      `Article stubs: attempted ${enrichmentSummary.attempted}, enriched ${enrichmentSummary.enriched}, tombstones ${enrichmentSummary.tombstones}, unresolved ${enrichmentSummary.unresolved}`
    );
    if (options.xBearerToken) {
      console.log(
        `X API: attempted IDs ${enrichmentSummary.xApiAttemptedIds}, resolved IDs ${enrichmentSummary.xApiMatchedIds}, posts enriched ${enrichmentSummary.xApiEnrichedPosts}, unresolved errors ${enrichmentSummary.xApiErrors}, no-text ${enrichmentSummary.xApiSkipped}`
      );
      if (enrichmentSummary.xApiFailure) {
        console.log(`X API failure: ${enrichmentSummary.xApiFailure}`);
      }
    }
    console.log(
      `Syndication: attempted ${enrichmentSummary.syndicationAttempted}, enriched ${enrichmentSummary.syndicationEnriched}`
    );
  }
  console.log(`Output file: ${outputPath}`);
  console.log("\nDone!");
}

main().catch((error) => {
  console.error("Fatal error:", error.message);
  process.exit(1);
});
