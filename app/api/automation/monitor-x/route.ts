import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { load } from "cheerio";
import { generateText } from "ai";
import { createGateway } from "@ai-sdk/gateway";
import { list, put } from "@vercel/blob";
import fallbackAuthorHandles from "@/data/config/author-x-handles.json";
import fallbackIngestionReport from "@/data/reports/ingestion-report.json";
import { embedQuery } from "@/lib/ai/embeddings";
import { getBlobJson } from "@/lib/blob/getBlobJson";
import { deleteBlobJson, putBlobJson } from "@/lib/blob/putBlobJson";
import { normalizeAuthor } from "@/lib/investors/normalizeAuthor";
import { queryInvestorVector, upsertInvestorVector } from "@/lib/upstash/vectorIndex";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const gateway = createGateway();
const TWITTER_EPOCH_MS = BigInt("1288834974657");
const DEFAULT_TOP_K = 6;
const DEFAULT_BATCH_SIZE = 5;
const DEFAULT_MODEL = "openai/gpt-4.1-mini";
const STATE_PREFIX = "automation/x-monitor-state/";
const RUNS_PREFIX = "automation/x-monitor-runs/";

type AuthorHandleMap = Record<string, string>;

type IngestionReport = {
  authors: Array<{
    author: string;
    companies: string[];
  }>;
};

type WatchAuthor = {
  author: string;
  handle: string;
  company: string;
};

type MonitorState = {
  version: 1;
  updatedAt: string;
  cursor: number;
  lastSeenStatusIdByHandle: Record<string, string>;
};

type ParsedPost = {
  statusId: string;
  sourceUri: string;
  text: string;
  header: string;
  date: string;
  contentCreatedAt: string;
  canonicalSource: boolean;
};

type SoofiContextMatch = {
  score: number;
  sourceUri?: string;
  title?: string;
  contentSnippet: string;
};

type AsanaResult =
  | { created: true; gid: string; permalinkUrl: string }
  | { created: false; reason: string };

type ProcessedPost = {
  sourceUri: string;
  statusId: string;
  ingestedToRag: boolean;
  ragSkippedReason?: string;
  asana: AsanaResult;
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\r/g, "").replace(/\s+/g, " ").trim();
}

function truncateToHeader(text: string, maxLength = 80): string {
  const cleaned = normalizeWhitespace(text);
  if (cleaned.length <= maxLength) return cleaned;
  const truncated = cleaned.slice(0, maxLength);
  const lastSpace = truncated.lastIndexOf(" ");
  if (lastSpace > maxLength * 0.5) {
    return `${truncated.slice(0, lastSpace)}...`;
  }
  return `${truncated}...`;
}

function parseBoolean(value: string | null, defaultValue: boolean): boolean {
  if (!value) return defaultValue;
  const normalized = value.toLowerCase();
  if (["1", "true", "yes", "y"].includes(normalized)) return true;
  if (["0", "false", "no", "n"].includes(normalized)) return false;
  return defaultValue;
}

function parsePositiveInt(
  value: string | null,
  defaultValue: number,
  min = 1,
  max = 100
): number {
  if (!value) return defaultValue;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return defaultValue;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

function statusIdToIso(statusId: string): string {
  const timestampMs = (BigInt(statusId) >> BigInt(22)) + TWITTER_EPOCH_MS;
  return new Date(Number(timestampMs)).toISOString();
}

function extractStatusId(urlOrPath: string): string | null {
  const match = urlOrPath.match(/\/status\/(\d+)/);
  return match ? match[1] : null;
}

function handleFromText(handleText: string): string {
  return handleText.replace("@", "").replace(/\s+/g, "").trim().toLowerCase();
}

function statusIdFromHash(handle: string, text: string): string {
  const hash = createHash("sha256")
    .update(`${handle.toLowerCase()}\n${normalizeWhitespace(text)}`)
    .digest("hex")
    .slice(0, 16);
  return BigInt(`0x${hash}`).toString(10);
}

function markdownLinksToText(value: string): string {
  return value.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, (_whole, label) => {
    if (/^Image\s+\d+/i.test(label)) return "";
    return String(label || "");
  });
}

function getAuthToken(req: Request): string {
  const authHeader = req.headers.get("authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return (req.headers.get("x-automation-token") || "").trim();
}

function isAuthorized(req: Request): boolean {
  const expectedTokens = [process.env.AUTOMATION_TRIGGER_TOKEN, process.env.CRON_SECRET]
    .filter((value): value is string => !!value && value.trim().length > 0)
    .map((value) => value.trim());

  if (expectedTokens.length === 0) {
    return process.env.NODE_ENV !== "production";
  }

  const provided = getAuthToken(req);
  if (!provided) return false;
  return expectedTokens.some((token) => token === provided);
}

async function readJsonFile<T>(relativePath: string): Promise<T> {
  const absolutePath = join(process.cwd(), relativePath);
  const raw = await readFile(absolutePath, "utf-8");
  return JSON.parse(raw) as T;
}

async function loadJsonWithFallback<T>(relativePath: string, fallback: T): Promise<T> {
  try {
    return await readJsonFile<T>(relativePath);
  } catch {
    return fallback;
  }
}

async function loadWatchlist(): Promise<WatchAuthor[]> {
  const [ingestionReport, authorHandleMap] = await Promise.all([
    loadJsonWithFallback<IngestionReport>(
      "data/reports/ingestion-report.json",
      fallbackIngestionReport as IngestionReport
    ),
    loadJsonWithFallback<AuthorHandleMap>(
      "data/config/author-x-handles.json",
      fallbackAuthorHandles as AuthorHandleMap
    ),
  ]);

  const selectedAuthors =
    process.env.AUTOMATION_WATCH_AUTHORS?.split(",")
      .map((value) => value.trim())
      .filter(Boolean) ?? [];

  const selectedSet = new Set(selectedAuthors.map((value) => value.toLowerCase()));

  const byHandle = new Map<string, WatchAuthor>();
  for (const row of ingestionReport.authors || []) {
    if (/test|temporal|deploy/i.test(row.author)) continue;
    if (selectedSet.size > 0 && !selectedSet.has(row.author.toLowerCase())) continue;

    const handle = authorHandleMap[row.author];
    if (!handle) continue;

    const normalizedHandle = handle.toLowerCase();
    if (byHandle.has(normalizedHandle)) continue;

    byHandle.set(normalizedHandle, {
      author: row.author,
      handle,
      company: row.companies?.[0] || "",
    });
  }

  return [...byHandle.values()].sort((a, b) => a.author.localeCompare(b.author));
}

async function loadLatestBlobJsonByPrefix<T>(prefix: string): Promise<T | null> {
  const result = await list({ prefix, limit: 1000 });
  if (!result.blobs.length) return null;

  const latest = [...result.blobs].sort(
    (a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime()
  )[0];

  const response = await fetch(latest.url);
  if (!response.ok) return null;
  return (await response.json()) as T;
}

async function saveBlobJson(prefix: string, value: unknown): Promise<string> {
  const pathname = `${prefix}${Date.now()}.json`;
  const blob = await put(pathname, JSON.stringify(value), {
    access: "public",
    addRandomSuffix: false,
    contentType: "application/json",
  });
  return blob.pathname;
}

async function loadState(): Promise<MonitorState> {
  const saved = await loadLatestBlobJsonByPrefix<MonitorState>(STATE_PREFIX);
  if (saved && saved.version === 1) {
    return saved;
  }

  return {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    cursor: 0,
    lastSeenStatusIdByHandle: {},
  };
}

async function fetchLatestPostsForAuthor(
  watch: WatchAuthor,
  maxPosts: number
): Promise<ParsedPost[]> {
  const expectedHandle = watch.handle.toLowerCase();
  const origin = process.env.X_MONITOR_TWSTALKER_ORIGIN || "https://twstalker.com";
  const url = `${origin.replace(/\/$/, "")}/${encodeURIComponent(watch.handle)}`;

  const parseTwStalkerHtml = (html: string): ParsedPost[] => {
    const $ = load(html);
    const posts: ParsedPost[] = [];
    $("#tweets-tabs > .activity-posts").each((_, element) => {
      const wrapper = $(element);
      const authorHandleText = wrapper.find(".user-text3 h4 span").first().text();
      const parsedHandle = handleFromText(authorHandleText);
      if (!parsedHandle || parsedHandle !== expectedHandle) return;

      const statusHref =
        wrapper.find(".user-text3 span a[href*='/status/']").first().attr("href") || "";
      const statusId = extractStatusId(statusHref);
      if (!statusId) return;

      const text = normalizeWhitespace(wrapper.find(".activity-descp > p").first().text());
      if (text.length < 10) return;

      const contentCreatedAt = statusIdToIso(statusId);
      const date = contentCreatedAt.slice(0, 10);
      posts.push({
        statusId,
        sourceUri: `https://x.com/${expectedHandle}/status/${statusId}`,
        text,
        header: truncateToHeader(text),
        date,
        contentCreatedAt,
        canonicalSource: true,
      });
    });
    return posts;
  };

  const parseJinaMarkdownFallback = (markdown: string): ParsedPost[] => {
    const lines = markdown.split(/\r?\n/);
    const statusHeaderPattern = new RegExp(
      String.raw`^\[####\s+.+@${expectedHandle}\]`,
      "i"
    );

    const dedupeStatusIds = new Set<string>();
    const posts: ParsedPost[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      if (!statusHeaderPattern.test(line)) {
        continue;
      }

      const statusId = extractStatusId(line);
      if (!statusId || dedupeStatusIds.has(statusId)) continue;

      let text = "";
      for (let j = i + 1; j < lines.length; j += 1) {
        const candidateLine = lines[j].trim();
        if (!candidateLine) continue;
        if (/^\[####\s/i.test(candidateLine)) break;
        if (/^\[View Details\]/i.test(candidateLine)) break;
        if (/^\[!\[Image\s+\d+/i.test(candidateLine)) continue;
        if (/^\[[0-9]+\]\(http/i.test(candidateLine)) continue;
        if (/^(Title:|URL Source:|Markdown Content:)/i.test(candidateLine)) continue;

        const candidateText = normalizeWhitespace(markdownLinksToText(candidateLine));
        if (candidateText.length < 10) continue;
        text = candidateText;
        break;
      }
      if (!text) continue;

      dedupeStatusIds.add(statusId);
      const contentCreatedAt = new Date(Date.now() - posts.length * 1000).toISOString();
      posts.push({
        statusId,
        sourceUri: `https://x.com/${expectedHandle}/status/${statusId}`,
        text,
        header: truncateToHeader(text),
        date: contentCreatedAt.slice(0, 10),
        contentCreatedAt,
        canonicalSource: true,
      });

      if (posts.length >= maxPosts) break;
    }

    return posts;
  };

  try {
    const response = await fetch(url, {
      headers: {
        "user-agent":
          "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
        accept: "text/html,application/xhtml+xml",
      },
      cache: "no-store",
    });

    if (response.ok) {
      const html = await response.text();
      const parsed = parseTwStalkerHtml(html);
      if (parsed.length > 0) {
        const deduped = new Map<string, ParsedPost>();
        for (const post of parsed) {
          if (!deduped.has(post.sourceUri)) deduped.set(post.sourceUri, post);
        }
        return [...deduped.values()].slice(0, maxPosts);
      }
    } else if (![403, 429].includes(response.status)) {
      throw new Error(`Failed to fetch TwStalker page for @${watch.handle}: HTTP ${response.status}`);
    }
  } catch {
    // fall through to markdown fallback
  }

  const fallbackUrl = `https://r.jina.ai/http://twstalker.com/${encodeURIComponent(watch.handle)}`;
  const fallbackResponse = await fetch(fallbackUrl, {
    headers: {
      "user-agent":
        "Mozilla/5.0 (compatible; InvestorsMCPAutomation/1.0; +https://investors-mcp.vercel.app)",
      accept: "text/plain,text/markdown,*/*",
    },
    cache: "no-store",
  });

  if (!fallbackResponse.ok) {
    throw new Error(
      `Failed to fetch TwStalker fallback for @${watch.handle}: HTTP ${fallbackResponse.status}`
    );
  }

  const fallbackMarkdown = await fallbackResponse.text();
  const fallbackPosts = parseJinaMarkdownFallback(fallbackMarkdown);
  if (fallbackPosts.length > 0) {
    return fallbackPosts.slice(0, maxPosts);
  }

  throw new Error(`Failed to parse posts for @${watch.handle} from primary and fallback sources`);
}

async function loadAuthorSourceUriSet(authorNormalized: string): Promise<Set<string>> {
  const prefix = `investors/${authorNormalized}/`;
  const blobs: Awaited<ReturnType<typeof list>>["blobs"] = [];
  let cursor: string | undefined = undefined;

  while (true) {
    const page: Awaited<ReturnType<typeof list>> = await list({ prefix, limit: 1000, cursor });
    blobs.push(...page.blobs);
    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }

  const sourceUris = new Set<string>();
  for (const blob of blobs) {
    try {
      const record = await getBlobJson<{ sourceUri?: string }>(blob.pathname);
      const sourceUri = normalizeWhitespace(record?.sourceUri || "").toLowerCase();
      if (sourceUri) sourceUris.add(sourceUri);
    } catch {
      // ignore malformed records
    }
  }

  return sourceUris;
}

async function ingestPostIntoRag(post: ParsedPost, watch: WatchAuthor): Promise<void> {
  const authorNormalized = normalizeAuthor(watch.author);
  const indexedAt = new Date().toISOString();
  const indexedAtTs = Date.parse(indexedAt);
  const dateTs = Date.parse(`${post.date}T00:00:00.000Z`);
  const contentCreatedAtTs = Date.parse(post.contentCreatedAt);

  const textToEmbed = `${post.header}\n\n${post.text}`;
  const embedding = await embedQuery(textToEmbed);

  const blobContent = {
    content: post.text,
    author: watch.author,
    company: watch.company || undefined,
    date: post.date,
    dateTs,
    contentCreatedAt: post.contentCreatedAt,
    contentCreatedAtTs,
    title: post.header,
    authors: [watch.author],
    sourceUri: post.sourceUri,
    createdAt: indexedAt,
    createdAtTs: indexedAtTs,
  };

  const blobPath = `investors/${authorNormalized}/paragraph`;
  const blob = await putBlobJson(blobPath, blobContent);

  try {
    await upsertInvestorVector({
      id: blob.pathname,
      embedding,
      metadata: {
        blobKey: blob.pathname,
        authorNormalized,
        company: watch.company || undefined,
        date: post.date,
        dateTs,
        contentCreatedAt: post.contentCreatedAt,
        contentCreatedAtTs,
        title: post.header,
        sourceUri: post.sourceUri,
        createdAt: indexedAt,
        createdAtTs: indexedAtTs,
        kind: "paragraph",
      },
    });
  } catch (error) {
    await deleteBlobJson(blob.url).catch(() => undefined);
    throw error;
  }
}

async function getSoofiContextMatches(
  postText: string,
  topK: number
): Promise<SoofiContextMatch[]> {
  const embedding = await embedQuery(postText);
  const vectorResults = await queryInvestorVector({
    embedding,
    authorNormalized: "soofisafavi",
    topK,
  });

  const matches: SoofiContextMatch[] = [];
  for (const result of vectorResults) {
    try {
      const blob = await getBlobJson<{ content?: string; sourceUri?: string; title?: string }>(
        result.metadata.blobKey
      );
      const content = normalizeWhitespace(blob?.content || "");
      matches.push({
        score: result.score,
        sourceUri: blob?.sourceUri,
        title: blob?.title,
        contentSnippet: content.slice(0, 300),
      });
    } catch {
      matches.push({
        score: result.score,
        sourceUri: result.metadata.sourceUri as string | undefined,
        title: result.metadata.title as string | undefined,
        contentSnippet: "",
      });
    }
  }

  return matches;
}

async function draftSoofiResponse(
  watch: WatchAuthor,
  post: ParsedPost,
  contextMatches: SoofiContextMatch[]
): Promise<string> {
  const modelId = process.env.RAG_AUTOREPLY_MODEL || DEFAULT_MODEL;
  const contextBlock = contextMatches
    .map((match, index) => {
      return [
        `Match ${index + 1} (score ${match.score.toFixed(4)}):`,
        match.title ? `Title: ${match.title}` : "Title: (none)",
        match.sourceUri ? `Source: ${match.sourceUri}` : "Source: (none)",
        `Snippet: ${match.contentSnippet || "(none)"}`,
      ].join("\n");
    })
    .join("\n\n");

  try {
    const result = await generateText({
      model: gateway.languageModel(modelId),
      temperature: 0.35,
      maxOutputTokens: 260,
      system:
        "You draft concise, high-signal responses for Soofi Safavi on X. Match his tone: direct, thesis-driven, and practical. Avoid hype and avoid claims not supported by provided context.",
      prompt: [
        `Target author: ${watch.author} (@${watch.handle})`,
        `Target post URL: ${post.sourceUri}`,
        "",
        "Target post text:",
        post.text,
        "",
        "Relevant Soofi context from RAG:",
        contextBlock || "(no context found)",
        "",
        "Task:",
        "1) Infer the main theme in the target post.",
        "2) Draft one reply in Soofi's voice (max 700 chars).",
        "3) Keep it useful and specific. No hashtags. No emojis.",
        "4) Return only the drafted reply text.",
      ].join("\n"),
    });

    return normalizeWhitespace(result.text);
  } catch (error) {
    const fallback =
      "Strong point. The key unlock is not just faster rails; it is verifiable, interoperable state " +
      "that makes new workflows possible. As that layer matures, adoption compounds.";

    console.error("Draft generation failed:", error);
    return fallback;
  }
}

function buildAsanaTaskNotes(params: {
  watch: WatchAuthor;
  post: ParsedPost;
  contextMatches: SoofiContextMatch[];
  draft: string;
}): string {
  const { watch, post, contextMatches, draft } = params;

  const lines = [
    "Automation: X post response drafting",
    "",
    `Author: ${watch.author} (@${watch.handle})`,
    `Source URI: ${post.sourceUri}`,
    `Posted At: ${post.contentCreatedAt}`,
    "",
    "Original Post:",
    post.text,
    "",
    "Draft Response:",
    draft,
    "",
    "Soofi RAG Context Matches:",
  ];

  if (contextMatches.length === 0) {
    lines.push("- (none)");
  } else {
    for (const match of contextMatches) {
      lines.push(
        `- score=${match.score.toFixed(4)} | ${match.title || "(untitled)"} | ${
          match.sourceUri || "(no source)"
        }`
      );
      if (match.contentSnippet) {
        lines.push(`  snippet: ${match.contentSnippet}`);
      }
    }
  }

  return lines.join("\n");
}

async function createAsanaTask(params: {
  watch: WatchAuthor;
  post: ParsedPost;
  draft: string;
  contextMatches: SoofiContextMatch[];
  dryRun: boolean;
}): Promise<AsanaResult> {
  if (params.dryRun) {
    return { created: false, reason: "dry-run" };
  }

  const accessToken = process.env.ASANA_ACCESS_TOKEN;
  const projectGid = process.env.ASANA_PROJECT_GID;
  if (!accessToken || !projectGid) {
    return { created: false, reason: "missing-asana-config" };
  }

  const taskName = `Draft response: ${params.watch.author} - ${params.post.header}`;
  const notes = buildAsanaTaskNotes(params);

  const payload: Record<string, unknown> = {
    name: taskName,
    notes,
    projects: [projectGid],
  };

  if (process.env.ASANA_ASSIGNEE_GID) {
    payload.assignee = process.env.ASANA_ASSIGNEE_GID;
  }
  if (process.env.ASANA_WORKSPACE_GID) {
    payload.workspace = process.env.ASANA_WORKSPACE_GID;
  }

  const response = await fetch("https://app.asana.com/api/1.0/tasks?opt_fields=gid,permalink_url", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ data: payload }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Asana task create failed: HTTP ${response.status} ${body.slice(0, 500)}`);
  }

  const json = (await response.json()) as {
    data?: {
      gid?: string;
      permalink_url?: string;
    };
  };

  const gid = json.data?.gid;
  if (!gid) {
    throw new Error("Asana task create returned no gid");
  }

  if (process.env.ASANA_SECTION_GID) {
    const sectionResponse = await fetch(
      `https://app.asana.com/api/1.0/sections/${process.env.ASANA_SECTION_GID}/addTask`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ data: { task: gid } }),
      }
    );

    if (!sectionResponse.ok) {
      const sectionBody = await sectionResponse.text();
      throw new Error(
        `Asana addTaskToSection failed: HTTP ${sectionResponse.status} ${sectionBody.slice(0, 500)}`
      );
    }
  }

  return {
    created: true,
    gid,
    permalinkUrl: json.data?.permalink_url || "",
  };
}

async function handleMonitor(req: Request): Promise<Response> {
  if (!isAuthorized(req)) {
    return jsonResponse(401, {
      error: "unauthorized",
      message:
        "Missing or invalid automation token. Provide Authorization: Bearer <AUTOMATION_TRIGGER_TOKEN> or CRON_SECRET.",
    });
  }

  const startedAt = new Date().toISOString();
  const url = new URL(req.url);

  const dryRun = parseBoolean(url.searchParams.get("dryRun"), false);
  const backfill = parseBoolean(url.searchParams.get("backfill"), false);
  const ingestToRag = parseBoolean(url.searchParams.get("ingestToRag"), true);
  const batchSize = parsePositiveInt(url.searchParams.get("batchSize"), DEFAULT_BATCH_SIZE, 1, 20);
  const maxPostsPerAuthor = parsePositiveInt(
    url.searchParams.get("maxPostsPerAuthor"),
    20,
    1,
    100
  );
  const topK = parsePositiveInt(url.searchParams.get("topK"), DEFAULT_TOP_K, 1, 20);
  const authorFilter = normalizeWhitespace(url.searchParams.get("author") || "").toLowerCase();

  const watchlist = await loadWatchlist();
  if (watchlist.length === 0) {
    return jsonResponse(200, {
      ok: true,
      message: "No authors in watchlist.",
      startedAt,
      dryRun,
    });
  }

  const state = await loadState();

  const filtered = authorFilter
    ? watchlist.filter(
        (watch) =>
          watch.author.toLowerCase() === authorFilter || watch.handle.toLowerCase() === authorFilter
      )
    : watchlist;

  if (filtered.length === 0) {
    return jsonResponse(404, {
      error: "author-not-found",
      message: `No watched author matched '${authorFilter}'.`,
    });
  }

  const batch: WatchAuthor[] = [];
  if (authorFilter) {
    batch.push(...filtered);
  } else {
    const cursor = state.cursor % filtered.length;
    for (let i = 0; i < Math.min(batchSize, filtered.length); i += 1) {
      batch.push(filtered[(cursor + i) % filtered.length]);
    }
  }

  const existingSourceUriCache = new Map<string, Set<string>>();
  const processedAuthors: Array<{
    author: string;
    handle: string;
    fetchedPosts: number;
    newPostsDetected: number;
    skippedAsBootstrap: boolean;
    processedPosts: ProcessedPost[];
    error?: string;
  }> = [];

  for (const watch of batch) {
    const handleKey = watch.handle.toLowerCase();
    const authorNormalized = normalizeAuthor(watch.author);

    try {
      const fetchedPosts = await fetchLatestPostsForAuthor(watch, maxPostsPerAuthor);
      const latestStatus = fetchedPosts[0]?.statusId;
      const lastSeen = state.lastSeenStatusIdByHandle[handleKey] || "";

      if (!latestStatus) {
        processedAuthors.push({
          author: watch.author,
          handle: watch.handle,
          fetchedPosts: 0,
          newPostsDetected: 0,
          skippedAsBootstrap: false,
          processedPosts: [],
        });
        continue;
      }

      if (!state.lastSeenStatusIdByHandle[handleKey] && !backfill) {
        state.lastSeenStatusIdByHandle[handleKey] = latestStatus;
        processedAuthors.push({
          author: watch.author,
          handle: watch.handle,
          fetchedPosts: fetchedPosts.length,
          newPostsDetected: 0,
          skippedAsBootstrap: true,
          processedPosts: [],
        });
        continue;
      }

      const newPostsNewestFirst = (() => {
        if (!lastSeen) return [...fetchedPosts];
        const previousIndex = fetchedPosts.findIndex((post) => post.statusId === lastSeen);
        if (previousIndex === -1) return [...fetchedPosts];
        return fetchedPosts.slice(0, previousIndex);
      })();
      const newPosts = [...newPostsNewestFirst].reverse();

      const existingUris =
        existingSourceUriCache.get(authorNormalized) ||
        (await loadAuthorSourceUriSet(authorNormalized));
      existingSourceUriCache.set(authorNormalized, existingUris);

      const processedPosts: ProcessedPost[] = [];
      for (const post of newPosts) {
        if (post.canonicalSource) {
          const sourceKey = post.sourceUri.toLowerCase();
          if (existingUris.has(sourceKey)) {
            processedPosts.push({
              sourceUri: post.sourceUri,
              statusId: post.statusId,
              ingestedToRag: false,
              ragSkippedReason: "already-in-rag",
              asana: { created: false, reason: "already-in-rag" },
            });
            continue;
          }
        }

        if (!dryRun && ingestToRag && post.canonicalSource) {
          const sourceKey = post.sourceUri.toLowerCase();
          await ingestPostIntoRag(post, watch);
          existingUris.add(sourceKey);
        }

        const contextMatches = await getSoofiContextMatches(post.text, topK);
        const draft = await draftSoofiResponse(watch, post, contextMatches);
        const asana = await createAsanaTask({
          watch,
          post,
          draft,
          contextMatches,
          dryRun,
        });

        processedPosts.push({
          sourceUri: post.sourceUri,
          statusId: post.statusId,
          ingestedToRag: !dryRun && ingestToRag && post.canonicalSource,
          asana,
          ragSkippedReason: dryRun
            ? "dry-run"
            : !post.canonicalSource
              ? "non-canonical-source"
              : undefined,
        });
      }

      state.lastSeenStatusIdByHandle[handleKey] = latestStatus;
      processedAuthors.push({
        author: watch.author,
        handle: watch.handle,
        fetchedPosts: fetchedPosts.length,
        newPostsDetected: newPosts.length,
        skippedAsBootstrap: false,
        processedPosts,
      });
    } catch (error) {
      processedAuthors.push({
        author: watch.author,
        handle: watch.handle,
        fetchedPosts: 0,
        newPostsDetected: 0,
        skippedAsBootstrap: false,
        processedPosts: [],
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!authorFilter) {
    state.cursor = (state.cursor + batch.length) % filtered.length;
  }
  state.updatedAt = new Date().toISOString();

  const stateBlobPath = dryRun ? "" : await saveBlobJson(STATE_PREFIX, state);

  const runSummary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    dryRun,
    backfill,
    ingestToRag,
    batchSizeRequested: batchSize,
    maxPostsPerAuthor,
    topK,
    processedAuthorCount: processedAuthors.length,
    processedAuthors,
    stateBlobPath,
  };

  const runBlobPath = dryRun ? "" : await saveBlobJson(RUNS_PREFIX, runSummary);

  return jsonResponse(200, {
    ok: true,
    ...runSummary,
    runBlobPath,
  });
}

export async function GET(req: Request): Promise<Response> {
  try {
    return await handleMonitor(req);
  } catch (error) {
    return jsonResponse(500, {
      error: "monitor-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function POST(req: Request): Promise<Response> {
  return GET(req);
}
