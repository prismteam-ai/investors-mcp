#!/usr/bin/env node

/**
 * Restructure Soofi Safavi RAG records to segmented article/post schema:
 * - post -> post_full
 * - article -> article_full + article_paragraph (1..N)
 *
 * This script:
 * 1) Reads existing Soofi blobs from Vercel Blob
 * 2) Recreates records via MCP addInvestorParagraph with explicit segment metadata
 * 3) Deletes only legacy unsegmented records after successful recreation
 *
 * Usage:
 *   BLOB_READ_WRITE_TOKEN=... UPSTASH_VECTOR_REST_URL=... UPSTASH_VECTOR_REST_TOKEN=... MCP_WRITE_TOKEN=... \
 *   node scripts/restructure-soofi-content-segments.mjs --apply
 *
 * Options:
 *   --origin <url>    MCP server origin (default: https://investors-mcp.vercel.app)
 *   --prefix <value>  Blob prefix (default: investors/soofisafavi/)
 *   --force-article-resplit  Rebuild all article segments from article content
 *   --refresh-article-fulltext  Attempt full article fetch from X before segmentation
 *   --apply           Execute writes/deletes (default: dry-run)
 *   --report <path>   Write JSON report
 *   --help            Show help
 */

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { del, list } from "@vercel/blob";
import { Index } from "@upstash/vector";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");
const DEFAULT_X_WEB_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
const DEFAULT_X_API_ORIGIN = "https://api.x.com";
const DEFAULT_TWEET_RESULT_QUERY_ID = "Ljmm6K6R_hgJ7A1RJ2XSpw";
const DEFAULT_TWEET_RESULT_OPERATION = "TweetResultByRestId";
const DEFAULT_ARTICLE_ENTITY_QUERY_ID = "i1GUp3zg_bzMUQdEuT3XPg";
const DEFAULT_ARTICLE_ENTITY_OPERATION = "ArticleEntityResultByRestId";
const X_V2_TWEET_FIELDS = "article,created_at,entities,note_tweet,text";
const X_V2_TWEET_EXPANSIONS = "article.cover_media,article.media_entities";

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    origin: "https://investors-mcp.vercel.app",
    prefix: "investors/soofisafavi/",
    forceArticleResplit: false,
    refreshArticleFulltext: false,
    apply: false,
    report: "",
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--origin":
        options.origin = args[++i];
        break;
      case "--prefix":
        options.prefix = args[++i];
        break;
      case "--apply":
        options.apply = true;
        break;
      case "--force-article-resplit":
        options.forceArticleResplit = true;
        break;
      case "--refresh-article-fulltext":
        options.refreshArticleFulltext = true;
        break;
      case "--report":
        options.report = args[++i];
        break;
      case "--help":
        console.log(`
Restructure Soofi Content Segments

Usage:
  BLOB_READ_WRITE_TOKEN=... UPSTASH_VECTOR_REST_URL=... UPSTASH_VECTOR_REST_TOKEN=... MCP_WRITE_TOKEN=... \\
  node scripts/restructure-soofi-content-segments.mjs [options]

Options:
  --origin <url>    MCP server origin (default: https://investors-mcp.vercel.app)
  --prefix <value>  Blob prefix (default: investors/soofisafavi/)
  --force-article-resplit  Rebuild all article segments from article content
  --refresh-article-fulltext  Attempt full article fetch from X before segmentation
  --apply           Execute writes/deletes (default: dry-run)
  --report <path>   Write JSON report
  --help            Show help
`);
        process.exit(0);
      default:
        if (args[i].startsWith("--")) {
          console.warn(`Warning: unknown option ${args[i]}`);
        }
        break;
    }
  }

  return options;
}

function normalizeSpace(value) {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeParagraphWhitespace(value) {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/\t/g, " ")
    .replace(/\u00a0/g, " ")
    .replace(/[ ]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeHandleValue(value) {
  return normalizeSpace(value).toLowerCase();
}

function inferContentType(record) {
  const explicit = normalizeHandleValue(record?.contentType);
  if (explicit === "article" || explicit === "post") return explicit;

  const sourceUri = normalizeSpace(record?.sourceUri).toLowerCase();
  if (sourceUri.includes("/i/article/")) return "article";
  if (sourceUri.includes("/status/")) return "post";
  return "";
}

function normalizeSegmentType(value) {
  const normalized = normalizeHandleValue(value);
  if (
    normalized === "post_full" ||
    normalized === "article_full" ||
    normalized === "article_paragraph"
  ) {
    return normalized;
  }
  return "";
}

function inferSegmentType(record) {
  const explicit = normalizeSegmentType(record?.segmentType);
  if (explicit) return explicit;

  const kind = normalizeHandleValue(record?.kind);
  if (kind === "post_full" || kind === "post") return "post_full";
  if (kind === "article_full") return "article_full";
  if (kind === "article_paragraph" || kind === "paragraph") return "article_paragraph";
  return "";
}

function splitArticleParagraphs(text, maxParagraphs = 200) {
  const normalized = String(text || "").replace(/\r/g, "\n").replace(/\u00a0/g, " ").trim();
  if (!normalized) return [];

  // Strict mode: only treat blank-line boundaries as paragraph breaks.
  const paragraphs = normalized
    .split(/\n\s*\n+/)
    .map((block) => normalizeParagraphWhitespace(block).replace(/\n+/g, " ").trim())
    .filter(Boolean);

  if (paragraphs.length > 1) return paragraphs.slice(0, maxParagraphs);

  const singleParagraph = normalizeParagraphWhitespace(normalized).replace(/\n+/g, " ").trim();
  return singleParagraph ? [singleParagraph] : [];
}

function hashText(value) {
  return createHash("sha256").update(String(value || "")).digest("hex").slice(0, 16);
}

function targetKey(target) {
  return [
    target.segmentType,
    target.segmentIndex || 0,
    target.segmentCount || 0,
    hashText(target.content),
    normalizeHandleValue(target.sourceUri),
  ].join("|");
}

function existingStructuredKey(row) {
  return [
    row.segmentType,
    row.segmentIndex || 0,
    row.segmentCount || 0,
    hashText(row.content),
    normalizeHandleValue(row.sourceUri),
  ].join("|");
}

function chooseCanonicalRecord(records) {
  return [...records].sort((a, b) => {
    const lenA = normalizeSpace(a.content).length;
    const lenB = normalizeSpace(b.content).length;
    if (lenB !== lenA) return lenB - lenA;
    const tsA = Date.parse(a.createdAt || "") || 0;
    const tsB = Date.parse(b.createdAt || "") || 0;
    return tsB - tsA;
  })[0];
}

function toIsoDate(value) {
  const raw = normalizeSpace(value);
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return "";
  return new Date(ts).toISOString().slice(0, 10);
}

function toIsoDateTime(value) {
  const raw = normalizeSpace(value);
  if (!raw) return "";
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return "";
  return new Date(ts).toISOString();
}

function extractStatusIdFromSourceUri(sourceUri) {
  const match = String(sourceUri || "").match(/\/status\/(\d+)/i);
  return match?.[1] || "";
}

function normalizeBearerToken(value) {
  const normalized = normalizeSpace(value || "");
  if (!normalized) return "";
  try {
    return normalizeSpace(decodeURIComponent(normalized));
  } catch {
    return normalized;
  }
}

function extractArticleRestIdFromText(value) {
  const text = String(value || "");
  const patterns = [
    /(?:https?:\/\/)?x\.com\/i\/article\/(\d{8,})/i,
    /(?:https?:\/\/)?twitter\.com\/i\/article\/(\d{8,})/i,
    /\/compose\/articles\/edit\/(\d{8,})/i,
    /\/article\/(\d{8,})/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1];
  }
  return "";
}

function extractArticleRestIdFromUnknown(value, seen = new Set(), parentKey = "") {
  if (!value || typeof value !== "object") return "";
  if (seen.has(value)) return "";
  seen.add(value);

  if (Array.isArray(value)) {
    for (const entry of value) {
      const nested = extractArticleRestIdFromUnknown(entry, seen, parentKey);
      if (nested) return nested;
    }
    return "";
  }

  const row = value;
  const keys = Object.keys(row);
  const inArticleContext =
    /article|articleentity|article_entity|i\/article/i.test(parentKey) ||
    keys.some((key) => /article|articleentity|article_entity|i\/article/i.test(key));

  if (inArticleContext) {
    const directCandidates = [
      row.rest_id,
      row.restId,
      row.article_id,
      row.articleId,
      row.id,
      row.id_str,
    ];
    for (const candidate of directCandidates) {
      const normalized = normalizeSpace(String(candidate || ""));
      if (/^\d{8,}$/.test(normalized)) return normalized;
    }
  }

  const urlCandidates = [
    row.url,
    row.link,
    row.canonical_url,
    row.permalink,
    row.short_url,
    row.source_uri,
  ];
  for (const candidate of urlCandidates) {
    const restId = extractArticleRestIdFromText(String(candidate || ""));
    if (restId) return restId;
  }

  for (const nested of Object.values(row)) {
    const fromText = extractArticleRestIdFromText(String(nested || ""));
    if (fromText) return fromText;
  }

  for (const [key, nested] of Object.entries(row)) {
    const found = extractArticleRestIdFromUnknown(nested, seen, key);
    if (found) return found;
  }

  return "";
}

function isLikelyNarrativeText(value) {
  const normalized = normalizeParagraphWhitespace(value || "");
  if (!normalized) return false;
  if (normalized.length < 30) return false;
  if (/^https?:\/\//i.test(normalized)) return false;
  if (/^x\.com\//i.test(normalized)) return false;
  if (/^\w+:\/\//.test(normalized)) return false;
  return normalized.split(/\s+/).length >= 6;
}

function dedupeNarrativeFragments(values, limit = 12) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    const normalized = normalizeParagraphWhitespace(value || "");
    if (!isLikelyNarrativeText(normalized)) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
    if (out.length >= limit) break;
  }
  return out;
}

function collectBodyStrings(value, parentKey = "", out = []) {
  if (typeof value === "string") {
    const normalized = normalizeSpace(value);
    if (!normalized) return out;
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

function toArticleEnrichmentFromUnknown(value) {
  const candidates = [];
  const seen = new Set();

  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const entry of node) walk(entry);
      return;
    }

    const row = node;
    const keys = Object.keys(row);
    if (
      keys.some((key) =>
        /(article|title|headline|plain_text|full_text|preview_text|summary|description|content|body|paragraph|rich)/i.test(
          key
        )
      )
    ) {
      candidates.push(row);
    }
    for (const nested of Object.values(row)) walk(nested);
  };

  walk(value);

  let best = null;
  let bestLength = 0;
  for (const candidate of candidates) {
    const title = normalizeSpace(
      candidate.title || candidate.headline || candidate.name || candidate.display_title || ""
    );

    let body = normalizeParagraphWhitespace(
      candidate.plain_text ||
        candidate.plainText ||
        candidate.body ||
        candidate.text ||
        candidate.content ||
        candidate.full_text ||
        candidate.preview_text ||
        candidate.summary ||
        candidate.description ||
        candidate.excerpt ||
        candidate.markdown ||
        ""
    );
    if (!body) {
      body = dedupeNarrativeFragments(collectBodyStrings(candidate)).join("\n\n");
    }

    const text = normalizeParagraphWhitespace(title && body ? `${title}\n\n${body}` : title || body);
    if (!text) continue;
    if (/this page is not supported/i.test(text)) continue;
    if (/don['’]t miss what['’]s happening/i.test(text)) continue;
    if (text.length <= bestLength) continue;
    bestLength = text.length;
    best = {
      header: title || text.slice(0, 120),
      text,
    };
  }

  if (!best) return null;
  if (best.text.length < 80) return null;
  return best;
}

function shouldAttemptFullArticleFetch(currentText, articleRestId) {
  if (!articleRestId) return false;
  const normalized = normalizeParagraphWhitespace(currentText || "");
  if (!normalized) return true;
  if (normalized.length < 1400) return true;
  if (/[.…]\s*$/.test(normalized)) return true;
  if (/(?:https?:\/\/)?x\.com\/i\/article\/\d+/i.test(normalized)) return true;
  return false;
}

function extractAssignedJsonPayload(html, marker) {
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return "";
  let index = markerIndex + marker.length;
  while (index < html.length && /\s/.test(html[index])) index += 1;

  const opening = html[index];
  if (opening !== "{" && opening !== "[") return "";
  const closing = opening === "{" ? "}" : "]";

  let depth = 0;
  let inString = false;
  let quote = "";
  let escaping = false;
  for (let i = index; i < html.length; i += 1) {
    const char = html[i];
    if (inString) {
      if (escaping) {
        escaping = false;
        continue;
      }
      if (char === "\\") {
        escaping = true;
        continue;
      }
      if (char === quote) {
        inString = false;
        quote = "";
      }
      continue;
    }

    if (char === `"` || char === `'`) {
      inString = true;
      quote = char;
      continue;
    }
    if (char === opening) depth += 1;
    if (char === closing) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(index, i + 1);
      }
    }
  }
  return "";
}

function parseMainBundleUrlFromArticleHtml(html) {
  const match = String(html || "").match(
    /https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/main\.[a-f0-9]+a?\.js/i
  );
  return normalizeSpace(match?.[0] || "");
}

function parseTwitterArticlesBundleHashFromArticleHtml(html) {
  const match = String(html || "").match(/"bundle\.TwitterArticles":"([a-f0-9]{7,8})"/i);
  return normalizeSpace(match?.[1] || "");
}

function createXFetchState() {
  const envWebBearer = normalizeBearerToken(process.env.X_WEB_BEARER_TOKEN || "");
  const envApiBearer = normalizeBearerToken(process.env.X_BEARER_TOKEN || "");
  const defaultWebBearer = normalizeBearerToken(DEFAULT_X_WEB_BEARER);
  const xApiOrigin = normalizeSpace(process.env.X_MONITOR_X_API_ORIGIN || DEFAULT_X_API_ORIGIN).replace(
    /\/$/,
    ""
  );

  return {
    xApiOrigin,
    xApiBearer: envApiBearer,
    webBearerCandidates: Array.from(
      new Set([envWebBearer, envApiBearer, defaultWebBearer].filter(Boolean))
    ),
    xAuthToken: normalizeSpace(process.env.X_AUTH_TOKEN || ""),
    xCsrfToken: normalizeSpace(process.env.X_CT0 || process.env.X_CSRF_TOKEN || ""),
    tweetQueryId:
      normalizeSpace(process.env.X_WEB_TWEET_RESULT_QUERY_ID || "") || DEFAULT_TWEET_RESULT_QUERY_ID,
    articleEntityQueryId:
      normalizeSpace(process.env.X_WEB_ARTICLE_ENTITY_QUERY_ID || "") || DEFAULT_ARTICLE_ENTITY_QUERY_ID,
    tweetOperation:
      normalizeSpace(process.env.X_WEB_TWEET_RESULT_OPERATION || "") || DEFAULT_TWEET_RESULT_OPERATION,
    articleEntityOperation:
      normalizeSpace(process.env.X_WEB_ARTICLE_ENTITY_OPERATION || "") ||
      DEFAULT_ARTICLE_ENTITY_OPERATION,
    discoveredMainBundleUrl: "",
    discoveredTwitterArticlesHash: "",
    guestTokenByBearer: new Map(),
  };
}

async function fetchTweetFromXApiByStatusId(statusId, state) {
  if (!statusId || !state.xApiBearer || !state.xApiOrigin) return null;
  try {
    const query = new URLSearchParams({
      ids: statusId,
      "tweet.fields": X_V2_TWEET_FIELDS,
      expansions: X_V2_TWEET_EXPANSIONS,
    });
    const response = await fetch(`${state.xApiOrigin}/2/tweets?${query.toString()}`, {
      headers: {
        authorization: `Bearer ${state.xApiBearer}`,
        accept: "application/json",
        "user-agent": "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0)",
      },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const json = await response.json();
    if (typeof json?.status === "number" && json.status >= 400) return null;
    const rows = Array.isArray(json?.data) ? json.data : [];
    if (!rows.length) return null;
    return rows[0];
  } catch {
    return null;
  }
}

async function ensureDiscoveryFromArticlePage(articleRestId, state) {
  if (!articleRestId) return;
  try {
    const articleUrl = `https://x.com/i/article/${encodeURIComponent(articleRestId)}`;
    const articleResponse = await fetch(articleUrl, {
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "user-agent": "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0)",
      },
      cache: "no-store",
    });
    if (!articleResponse.ok) return;
    const html = await articleResponse.text();

    if (!state.discoveredMainBundleUrl) {
      state.discoveredMainBundleUrl = parseMainBundleUrlFromArticleHtml(html);
    }
    if (!state.discoveredTwitterArticlesHash) {
      state.discoveredTwitterArticlesHash = parseTwitterArticlesBundleHashFromArticleHtml(html);
    }

    if (state.discoveredMainBundleUrl) {
      const mainResponse = await fetch(state.discoveredMainBundleUrl, {
        headers: {
          accept: "*/*",
          "user-agent": "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0)",
        },
        cache: "no-store",
      });
      if (mainResponse.ok) {
        const mainBundle = await mainResponse.text();
        if (!state.webBearerCandidates.length) {
          const bearerMatch = mainBundle.match(/AAAA[A-Za-z0-9%_\-=]{60,}/);
          const discoveredBearer = normalizeBearerToken(bearerMatch?.[0] || "");
          if (discoveredBearer) state.webBearerCandidates.push(discoveredBearer);
        }
        const tweetQueryMatch = mainBundle.match(
          /queryId:"([^"]+)",operationName:"TweetResultByRestId"/
        );
        if (tweetQueryMatch?.[1]) {
          state.tweetQueryId = normalizeSpace(tweetQueryMatch[1]);
        }
      }
    }

    if (state.discoveredTwitterArticlesHash) {
      const bundleUrl = `https://abs.twimg.com/responsive-web/client-web/bundle.TwitterArticles.${state.discoveredTwitterArticlesHash}a.js`;
      const bundleResponse = await fetch(bundleUrl, {
        headers: {
          accept: "*/*",
          "user-agent": "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0)",
        },
        cache: "no-store",
      });
      if (bundleResponse.ok) {
        const bundle = await bundleResponse.text();
        const articleQueryMatch = bundle.match(
          /queryId:"([^"]+)",operationName:"ArticleEntityResultByRestId"/
        );
        if (articleQueryMatch?.[1]) {
          state.articleEntityQueryId = normalizeSpace(articleQueryMatch[1]);
        }
      }
    }
  } catch {
    // ignore discovery failures
  }
}

async function getXWebGuestToken(bearerToken, state) {
  const normalized = normalizeBearerToken(bearerToken);
  if (!normalized) return "";
  if (state.guestTokenByBearer.has(normalized)) {
    return state.guestTokenByBearer.get(normalized) || "";
  }

  try {
    const response = await fetch("https://api.x.com/1.1/guest/activate.json", {
      method: "POST",
      headers: {
        authorization: `Bearer ${normalized}`,
        accept: "application/json",
        "user-agent": "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0)",
      },
      cache: "no-store",
    });
    if (!response.ok) {
      state.guestTokenByBearer.set(normalized, "");
      return "";
    }
    const json = await response.json();
    const guestToken = normalizeSpace(String(json?.guest_token || ""));
    state.guestTokenByBearer.set(normalized, guestToken);
    return guestToken;
  } catch {
    state.guestTokenByBearer.set(normalized, "");
    return "";
  }
}

async function fetchTweetResultByStatusId(statusId, state) {
  if (!statusId || !state.tweetQueryId) return null;

  for (const bearerToken of state.webBearerCandidates) {
    const guestToken = await getXWebGuestToken(bearerToken, state);
    if (!guestToken && !(state.xAuthToken && state.xCsrfToken)) continue;

    try {
      const url = new URL(
        `https://x.com/i/api/graphql/${state.tweetQueryId}/${state.tweetOperation}`
      );
      url.searchParams.set(
        "variables",
        JSON.stringify({
          tweetId: statusId,
          withCommunity: false,
          includePromotedContent: false,
          withVoice: false,
        })
      );
      url.searchParams.set(
        "features",
        JSON.stringify({
          longform_notetweets_consumption_enabled: true,
          longform_notetweets_inline_media_enabled: true,
          responsive_web_twitter_article_tweet_consumption_enabled: true,
          responsive_web_graphql_timeline_navigation_enabled: true,
          view_counts_everywhere_api_enabled: true,
          responsive_web_enhance_cards_enabled: false,
        })
      );
      url.searchParams.set(
        "fieldToggles",
        JSON.stringify({
          withArticleRichContentState: true,
          withArticlePlainText: true,
          withArticleSummaryText: true,
          withArticleVoiceOver: false,
        })
      );

      const headers = {
        authorization: `Bearer ${bearerToken}`,
        accept: "application/json",
        "x-twitter-active-user": "yes",
        "x-twitter-client-language": "en",
        "user-agent": "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0)",
      };
      if (guestToken) headers["x-guest-token"] = guestToken;
      if (state.xAuthToken && state.xCsrfToken) {
        headers.cookie = `auth_token=${state.xAuthToken}; ct0=${state.xCsrfToken}`;
        headers["x-csrf-token"] = state.xCsrfToken;
      }

      const response = await fetch(url, {
        headers,
        cache: "no-store",
      });
      if (!response.ok) continue;
      const json = await response.json();
      return json;
    } catch {
      // try next bearer
    }
  }
  return null;
}

async function fetchArticleEntityByRestId(articleRestId, state) {
  if (!articleRestId || !state.articleEntityQueryId) return null;

  const features = {
    profile_label_improvements_pcf_label_in_post_enabled: true,
    responsive_web_profile_redirect_enabled: false,
    rweb_tipjar_consumption_enabled: true,
    verified_phone_label_enabled: false,
    responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
    responsive_web_graphql_timeline_navigation_enabled: true,
  };
  const fieldToggles = {
    withPayments: false,
    withAuxiliaryUserLabels: false,
  };
  const variableCandidates = [
    { rest_id: articleRestId },
    { restId: articleRestId },
    { articleId: articleRestId },
    { id: articleRestId },
    { articleRestId },
  ];

  for (const bearerToken of state.webBearerCandidates) {
    const guestToken = await getXWebGuestToken(bearerToken, state);
    if (!guestToken && !(state.xAuthToken && state.xCsrfToken)) continue;

    for (const variables of variableCandidates) {
      try {
        const url = new URL(
          `https://x.com/i/api/graphql/${state.articleEntityQueryId}/${state.articleEntityOperation}`
        );
        url.searchParams.set("variables", JSON.stringify(variables));
        url.searchParams.set("features", JSON.stringify(features));
        url.searchParams.set("fieldToggles", JSON.stringify(fieldToggles));

        const headers = {
          authorization: `Bearer ${bearerToken}`,
          accept: "application/json",
          "x-twitter-active-user": "yes",
          "x-twitter-client-language": "en",
          "user-agent": "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0)",
        };
        if (guestToken) headers["x-guest-token"] = guestToken;
        if (state.xAuthToken && state.xCsrfToken) {
          headers.cookie = `auth_token=${state.xAuthToken}; ct0=${state.xCsrfToken}`;
          headers["x-csrf-token"] = state.xCsrfToken;
        }

        const response = await fetch(url, {
          headers,
          cache: "no-store",
        });
        if (!response.ok) continue;
        const json = await response.json();
        return json;
      } catch {
        // try next variables
      }
    }
  }
  return null;
}

async function fetchArticleFromPublicInitialState(articleRestId) {
  if (!articleRestId) return null;
  try {
    const articleUrl = `https://x.com/i/article/${encodeURIComponent(articleRestId)}`;
    const response = await fetch(articleUrl, {
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "user-agent": "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0)",
      },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const html = await response.text();
    const statePayload = extractAssignedJsonPayload(html, "window.__INITIAL_STATE__=");
    if (!statePayload) return null;
    const state = JSON.parse(statePayload);
    return toArticleEnrichmentFromUnknown(state);
  } catch {
    return null;
  }
}

async function fetchFullArticleTextForSource(params, state) {
  const { sourceUri, currentContent, currentTitle } = params;
  const statusId = extractStatusIdFromSourceUri(sourceUri);
  let articleRestId =
    extractArticleRestIdFromText(sourceUri) ||
    extractArticleRestIdFromText(currentContent) ||
    extractArticleRestIdFromText(currentTitle);
  let best = null;
  let lastError = "";

  if (articleRestId) {
    await ensureDiscoveryFromArticlePage(articleRestId, state);
  }

  if (statusId) {
    const apiTweet = await fetchTweetFromXApiByStatusId(statusId, state);
    if (apiTweet) {
      const fromApi = toArticleEnrichmentFromUnknown(apiTweet);
      if (fromApi) best = fromApi;
      const restFromApi = extractArticleRestIdFromUnknown(apiTweet);
      if (restFromApi) {
        articleRestId = restFromApi;
      }
    }

    const tweetPayload = await fetchTweetResultByStatusId(statusId, state);
    if (tweetPayload) {
      const fromTweet = toArticleEnrichmentFromUnknown(tweetPayload);
      if (fromTweet) best = fromTweet;
      const restFromTweet = extractArticleRestIdFromUnknown(tweetPayload);
      if (restFromTweet) {
        articleRestId = restFromTweet;
      }
    }
  }

  if (shouldAttemptFullArticleFetch(best?.text || currentContent, articleRestId)) {
    if (articleRestId) {
      await ensureDiscoveryFromArticlePage(articleRestId, state);
      const entityPayload = await fetchArticleEntityByRestId(articleRestId, state);
      const fromEntity = entityPayload ? toArticleEnrichmentFromUnknown(entityPayload) : null;
      if (fromEntity && (!best || fromEntity.text.length > best.text.length + 40)) {
        best = fromEntity;
      }
    }

    if ((!best || best.text.length < 1200) && articleRestId) {
      const fromInitialState = await fetchArticleFromPublicInitialState(articleRestId);
      if (fromInitialState && (!best || fromInitialState.text.length > best.text.length + 40)) {
        best = fromInitialState;
      }
    }
  }

  if (!best) {
    lastError = "full article fetch unavailable (guest/tombstone or missing article id)";
  }

  return {
    articleRestId,
    statusId,
    content: normalizeParagraphWhitespace(best?.text || currentContent),
    title: normalizeSpace(best?.header || currentTitle),
    enriched: Boolean(best && best.text.length > normalizeParagraphWhitespace(currentContent).length + 40),
    error: lastError,
  };
}

async function listAllBlobs(prefix, token) {
  const blobs = [];
  let cursor = undefined;
  while (true) {
    const response = await list({ prefix, cursor, limit: 1000, token });
    blobs.push(...response.blobs);
    if (!response.hasMore || !response.cursor) break;
    cursor = response.cursor;
  }
  return blobs;
}

async function deleteVectorIds(index, ids) {
  const failures = [];
  const chunkSize = 100;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    try {
      await index.delete(chunk);
      continue;
    } catch {
      // fallback per id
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

async function deleteBlobIds(ids, token) {
  const failures = [];
  const chunkSize = 100;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    try {
      await del(chunk, { token });
      continue;
    } catch {
      // fallback per id
    }
    for (const id of chunk) {
      try {
        await del(id, { token });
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

function isLegacyRecord(row, inferredContentType) {
  if (inferredContentType === "article") {
    return row.segmentType !== "article_full" && row.segmentType !== "article_paragraph";
  }
  if (inferredContentType === "post") {
    return row.segmentType !== "post_full";
  }
  return true;
}

async function main() {
  const options = parseArgs();
  const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
  const vectorUrl = process.env.UPSTASH_VECTOR_REST_URL;
  const vectorToken = process.env.UPSTASH_VECTOR_REST_TOKEN;
  const mcpWriteToken = process.env.MCP_WRITE_TOKEN;

  if (!blobToken) throw new Error("BLOB_READ_WRITE_TOKEN is required");
  if (!vectorUrl || !vectorToken) {
    throw new Error("UPSTASH_VECTOR_REST_URL and UPSTASH_VECTOR_REST_TOKEN are required");
  }
  if (!mcpWriteToken) throw new Error("MCP_WRITE_TOKEN is required");

  const blobs = await listAllBlobs(options.prefix, blobToken);
  console.log(`Found ${blobs.length} blobs under ${options.prefix}`);

  const rows = [];
  for (const blob of blobs) {
    try {
      const response = await fetch(blob.url, { cache: "no-store" });
      if (!response.ok) continue;
      const record = await response.json();
      const sourceUri = normalizeSpace(record?.sourceUri);
      const sourceKey = sourceUri.toLowerCase();
      if (!sourceUri) continue;

      const inferredContentType = inferContentType(record);
      rows.push({
        pathname: blob.pathname,
        sourceUri,
        sourceKey,
        author: normalizeSpace(record?.author) || "Soofi Safavi",
        company: normalizeSpace(record?.company),
        title: normalizeSpace(record?.title),
        content: normalizeParagraphWhitespace(record?.content),
        contentType: inferredContentType || "post",
        segmentType: inferSegmentType(record),
        segmentIndex:
          typeof record?.segmentIndex === "number" && Number.isFinite(record.segmentIndex)
            ? Math.max(1, Math.trunc(record.segmentIndex))
            : undefined,
        segmentCount:
          typeof record?.segmentCount === "number" && Number.isFinite(record.segmentCount)
            ? Math.max(1, Math.trunc(record.segmentCount))
            : undefined,
        date: toIsoDate(record?.date),
        contentCreatedAt: toIsoDateTime(record?.contentCreatedAt),
        createdAt: toIsoDateTime(record?.createdAt),
        authors: Array.isArray(record?.authors)
          ? record.authors.map((entry) => normalizeSpace(entry)).filter(Boolean)
          : [],
      });
    } catch {
      // ignore unreadable row
    }
  }

  const bySource = new Map();
  for (const row of rows) {
    if (!bySource.has(row.sourceKey)) bySource.set(row.sourceKey, []);
    bySource.get(row.sourceKey).push(row);
  }

  const transport = new StreamableHTTPClientTransport(new URL(`${options.origin}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${mcpWriteToken}`,
      },
    },
  });

  const client = new Client(
    { name: "soofi-segment-restructure", version: "1.0.0" },
    { capabilities: { tools: {}, prompts: {}, resources: {} } }
  );
  await client.connect(transport);

  const index = new Index({ url: vectorUrl, token: vectorToken });
  const xFetchState = createXFetchState();

  const report = {
    generatedAt: new Date().toISOString(),
    dryRun: !options.apply,
    origin: options.origin,
    prefix: options.prefix,
    totals: {
      sourceGroups: bySource.size,
      groupsNeedingMigration: 0,
      segmentsCreated: 0,
      legacyVectorsDeleted: 0,
      legacyBlobsDeleted: 0,
      groupsFailed: 0,
      groupsSkipped: 0,
      articleGroups: 0,
      articleGroupsEnriched: 0,
      articleGroupsWithFullFetchMiss: 0,
    },
    groups: [],
  };

  for (const [sourceKey, group] of bySource.entries()) {
    const canonical = chooseCanonicalRecord(group);
    const contentType = group.some((row) => row.contentType === "article") ? "article" : "post";
    if (contentType === "article") {
      report.totals.articleGroups += 1;
    }
    const forceArticleResplit =
      (options.forceArticleResplit || options.refreshArticleFulltext) && contentType === "article";
    let legacyRows = group.filter((row) => isLegacyRecord(row, contentType));
    let structuredRows = group.filter((row) => !isLegacyRecord(row, contentType));

    if (forceArticleResplit) {
      legacyRows = [...group];
      structuredRows = [];
    }

    const hasRequiredStructured =
      contentType === "article"
        ? structuredRows.some((row) => row.segmentType === "article_full") &&
          structuredRows.some((row) => row.segmentType === "article_paragraph")
        : structuredRows.some((row) => row.segmentType === "post_full");

    if (!forceArticleResplit && !legacyRows.length && hasRequiredStructured) {
      report.totals.groupsSkipped += 1;
      continue;
    }

    report.totals.groupsNeedingMigration += 1;

    const author = canonical.author || "Soofi Safavi";
    const authors =
      canonical.authors && canonical.authors.length
        ? canonical.authors
        : [author];
    const company = canonical.company || undefined;
    const date = canonical.date || undefined;
    const contentCreatedAt = canonical.contentCreatedAt || undefined;
    const title = canonical.title || undefined;
    const sourceUri = canonical.sourceUri;

    const targets = [];
    let fullFetch = null;
    if (contentType === "article") {
      const existingFull = structuredRows
        .filter((row) => row.segmentType === "article_full")
        .sort((a, b) => normalizeSpace(b.content).length - normalizeSpace(a.content).length)[0];
      let fullContent = normalizeParagraphWhitespace(existingFull?.content || canonical.content);
      let fullTitle = title;

      if (options.refreshArticleFulltext) {
        fullFetch = await fetchFullArticleTextForSource(
          {
            sourceUri,
            currentContent: fullContent,
            currentTitle: fullTitle,
          },
          xFetchState
        );
        fullContent = normalizeParagraphWhitespace(fullFetch.content || fullContent);
        if (normalizeSpace(fullFetch.title)) {
          fullTitle = normalizeSpace(fullFetch.title);
        }
        if (fullFetch.enriched) {
          report.totals.articleGroupsEnriched += 1;
        } else {
          report.totals.articleGroupsWithFullFetchMiss += 1;
        }
      }

      const existingParagraphs =
        options.refreshArticleFulltext || forceArticleResplit
          ? []
          : structuredRows
              .filter((row) => row.segmentType === "article_paragraph" && normalizeSpace(row.content))
              .sort((a, b) => {
                const iA = a.segmentIndex || 0;
                const iB = b.segmentIndex || 0;
                if (iA !== iB) return iA - iB;
                return (Date.parse(a.createdAt || "") || 0) - (Date.parse(b.createdAt || "") || 0);
              })
              .map((row) => normalizeParagraphWhitespace(row.content));

      const paragraphs = existingParagraphs.length ? existingParagraphs : splitArticleParagraphs(fullContent);
      const normalizedParagraphs = paragraphs.length ? paragraphs : [fullContent].filter(Boolean);
      const segmentCount = normalizedParagraphs.length || 1;

      targets.push({
        content: fullContent,
        contentType: "article",
        segmentType: "article_full",
        segmentCount,
      });
      for (let indexValue = 0; indexValue < normalizedParagraphs.length; indexValue += 1) {
        targets.push({
          content: normalizedParagraphs[indexValue],
          contentType: "article",
          segmentType: "article_paragraph",
          segmentIndex: indexValue + 1,
          segmentCount,
        });
      }

      if (fullFetch) {
        fullFetch.title = fullTitle;
      }
    } else {
      const existingPost = structuredRows.find((row) => row.segmentType === "post_full");
      const postContent = normalizeSpace(existingPost?.content || canonical.content);
      targets.push({
        content: postContent,
        contentType: "post",
        segmentType: "post_full",
        segmentIndex: 1,
        segmentCount: 1,
      });
    }
    const effectiveTitle =
      contentType === "article" && fullFetch && normalizeSpace(fullFetch.title)
        ? normalizeSpace(fullFetch.title)
        : title;

    const existingTargetKeys = new Set(structuredRows.map(existingStructuredKey));
    const missingTargets = targets.filter((target) => {
      return !existingTargetKeys.has(
        targetKey({
          ...target,
          sourceUri,
        })
      );
    });

    const groupReport = {
      sourceUri,
      contentType,
      legacyRows: legacyRows.length,
      structuredRows: structuredRows.length,
      missingTargets: missingTargets.length,
      fullFetch:
        contentType === "article" && options.refreshArticleFulltext
          ? {
              attempted: true,
              enriched: Boolean(fullFetch?.enriched),
              articleRestId: fullFetch?.articleRestId || "",
              statusId: fullFetch?.statusId || "",
              error: fullFetch?.error || "",
            }
          : undefined,
      created: [],
      deletedLegacy: [],
      failed: false,
      error: "",
    };

    let createFailed = false;
    for (const target of missingTargets) {
      if (!options.apply) {
        groupReport.created.push({
          dryRun: true,
          segmentType: target.segmentType,
          segmentIndex: target.segmentIndex,
          segmentCount: target.segmentCount,
          contentLength: target.content.length,
        });
        continue;
      }

      try {
        const addResult = await client.callTool({
          name: "addInvestorParagraph",
          arguments: {
            content: target.content,
            author,
            company,
            contentType: target.contentType,
            segmentType: target.segmentType,
            segmentIndex: target.segmentIndex,
            segmentCount: target.segmentCount,
            date,
            contentCreatedAt,
            title: effectiveTitle,
            authors,
            sourceUri,
          },
        });

        const payloadText = addResult?.content?.[0]?.text || "{}";
        const payload = JSON.parse(payloadText);
        if (!payload?.success) {
          throw new Error(payload?.error || payload?.message || "addInvestorParagraph failed");
        }

        groupReport.created.push({
          segmentType: target.segmentType,
          segmentIndex: target.segmentIndex,
          segmentCount: target.segmentCount,
          key: payload?.key,
        });
        report.totals.segmentsCreated += 1;
      } catch (error) {
        createFailed = true;
        groupReport.failed = true;
        groupReport.error = error instanceof Error ? error.message : String(error);
        break;
      }
    }

    if (!createFailed && legacyRows.length > 0) {
      const legacyPaths = legacyRows.map((row) => row.pathname);
      if (!options.apply) {
        groupReport.deletedLegacy = legacyPaths.map((pathname) => ({ pathname, dryRun: true }));
      } else {
        const vectorFailures = await deleteVectorIds(index, legacyPaths);
        const blobFailures = await deleteBlobIds(legacyPaths, blobToken);
        const failedSet = new Set([
          ...vectorFailures.map((entry) => entry.id),
          ...blobFailures.map((entry) => entry.id),
        ]);

        for (const pathname of legacyPaths) {
          if (failedSet.has(pathname)) continue;
          groupReport.deletedLegacy.push({ pathname });
          report.totals.legacyVectorsDeleted += 1;
          report.totals.legacyBlobsDeleted += 1;
        }
      }
    }

    if (groupReport.failed) {
      report.totals.groupsFailed += 1;
    }

    report.groups.push(groupReport);
    console.log(
      `${groupReport.failed ? "FAILED" : "OK"} ${sourceKey} | created=${groupReport.created.length} | legacyDeleted=${groupReport.deletedLegacy.length}`
    );
  }

  await client.close();
  await transport.close();

  if (options.report) {
    const reportPath = options.report.startsWith("/")
      ? options.report
      : join(PROJECT_ROOT, options.report);
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`Wrote report to ${reportPath}`);
  }

  console.log("Summary:", report.totals);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
