import { list, put } from '@vercel/blob';
import { Index } from '@upstash/vector';
import { embed } from 'ai';
import { createGateway } from '@ai-sdk/gateway';

const X_BEARER_TOKEN = process.env.X_BEARER_TOKEN || '';
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || '';
const UPSTASH_VECTOR_REST_URL = process.env.UPSTASH_VECTOR_REST_URL || '';
const UPSTASH_VECTOR_REST_TOKEN = process.env.UPSTASH_VECTOR_REST_TOKEN || '';
const AI_GATEWAY_API_KEY = process.env.AI_GATEWAY_API_KEY || '';

if (!X_BEARER_TOKEN || !BLOB_TOKEN || !UPSTASH_VECTOR_REST_URL || !UPSTASH_VECTOR_REST_TOKEN || !AI_GATEWAY_API_KEY) {
  throw new Error('Missing one or more required env vars (X_BEARER_TOKEN, BLOB_READ_WRITE_TOKEN, UPSTASH_VECTOR_REST_URL, UPSTASH_VECTOR_REST_TOKEN, AI_GATEWAY_API_KEY).');
}

const EMBEDDING_MODEL = 'openai/text-embedding-3-large';
const gateway = createGateway({ apiKey: AI_GATEWAY_API_KEY });
const vectorIndex = new Index({ url: UPSTASH_VECTOR_REST_URL, token: UPSTASH_VECTOR_REST_TOKEN });

function normalizeWhitespace(value) {
  return String(value ?? '').replace(/\r/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeParagraphWhitespace(value) {
  return String(value ?? '')
    .replace(/\r/g, '')
    .replace(/\t/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeAuthor(author) {
  return normalizeWhitespace(author).replace(/\s+/g, '').toLowerCase();
}

function truncateToHeader(text, maxLength = 80) {
  const cleaned = normalizeWhitespace(text);
  if (cleaned.length <= maxLength) return cleaned;
  const truncated = cleaned.slice(0, maxLength);
  const lastSpace = truncated.lastIndexOf(' ');
  if (lastSpace > maxLength * 0.5) return `${truncated.slice(0, lastSpace)}...`;
  return `${truncated}...`;
}

function statusIdToIso(statusId) {
  const TWITTER_EPOCH_MS = BigInt('1288834974657');
  const timestampMs = (BigInt(statusId) >> BigInt(22)) + TWITTER_EPOCH_MS;
  return new Date(Number(timestampMs)).toISOString();
}

function parseStatusLinksFromText(value) {
  const text = String(value || '');
  const pattern = /(?:https?:\/\/)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/gi;
  const out = [];
  const seen = new Set();
  for (const match of text.matchAll(pattern)) {
    const handle = normalizeWhitespace(String(match[1] || '')).toLowerCase();
    const statusId = normalizeWhitespace(String(match[2] || ''));
    if (!statusId || seen.has(statusId)) continue;
    seen.add(statusId);
    out.push({ statusId, handle });
  }
  return out;
}

function splitArticleParagraphs(text, maxParagraphs = 200) {
  const normalized = String(text || '').replace(/\r/g, '\n').replace(/\u00a0/g, ' ').trim();
  if (!normalized) return [];
  const paragraphs = normalized
    .split(/\n\s*\n+/)
    .map((block) => normalizeParagraphWhitespace(block).replace(/\n+/g, ' ').trim())
    .filter(Boolean);
  if (paragraphs.length > 1) return paragraphs.slice(0, maxParagraphs);
  const singleParagraph = normalizeParagraphWhitespace(normalized).replace(/\n+/g, ' ').trim();
  return singleParagraph ? [singleParagraph] : [];
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: {
      authorization: `Bearer ${X_BEARER_TOKEN}`,
      accept: 'application/json',
      'user-agent': 'Mozilla/5.0 (compatible; InvestorsMCPBackfill/1.0)',
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`HTTP ${res.status} ${url} :: ${body.slice(0, 240)}`);
  }
  return res.json();
}

async function fetchTweetsByIds(ids) {
  const tweetsById = new Map();
  const usersById = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const query = new URLSearchParams({
      ids: chunk.join(','),
      'tweet.fields': 'article,author_id,created_at,entities,note_tweet,referenced_tweets,text',
      expansions: 'author_id',
      'user.fields': 'id,name,username',
    });
    const json = await fetchJson(`https://api.x.com/2/tweets?${query.toString()}`);
    for (const row of json.data || []) tweetsById.set(String(row.id), row);
    for (const user of json.includes?.users || []) usersById.set(String(user.id), user);
  }
  return { tweetsById, usersById };
}

async function loadWatchByHandle() {
  try {
    const page = await list({ token: BLOB_TOKEN, prefix: 'automation/x-monitor-watchlist/current.json', limit: 1 });
    if (!page.blobs.length) return new Map();
    const res = await fetch(page.blobs[0].url, { cache: 'no-store' });
    const json = await res.json();
    const map = new Map();
    for (const row of json.authors || []) {
      const handle = normalizeWhitespace(row.handle).toLowerCase();
      const author = normalizeWhitespace(row.author);
      if (handle && author) map.set(handle, { author, handle, company: normalizeWhitespace(row.company) });
    }
    return map;
  } catch {
    return new Map();
  }
}

async function loadAuthorSourceUriSet(authorNormalized) {
  const prefix = `investors/${authorNormalized}/`;
  const sourceUris = new Set();
  let cursor;
  while (true) {
    const page = await list({ token: BLOB_TOKEN, prefix, limit: 1000, cursor });
    for (const blob of page.blobs) {
      try {
        const res = await fetch(blob.url, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = await res.json();
        const sourceUri = normalizeWhitespace(json?.sourceUri || '').toLowerCase();
        if (sourceUri) sourceUris.add(sourceUri);
      } catch {}
    }
    if (!page.hasMore || !page.cursor) break;
    cursor = page.cursor;
  }
  return sourceUris;
}

async function embedText(value) {
  const { embedding } = await embed({
    model: gateway.embeddingModel(EMBEDDING_MODEL),
    value,
  });
  return embedding;
}

async function putJson(pathname, data) {
  const blob = await put(pathname, JSON.stringify(data), {
    token: BLOB_TOKEN,
    access: 'public',
    addRandomSuffix: true,
    contentType: 'application/json',
  });
  return blob;
}

async function ingestSegment({ watch, post, contentType, segmentType, segmentIndex, segmentCount, content, title, references }) {
  const authorNormalized = normalizeAuthor(watch.author);
  const indexedAt = new Date().toISOString();
  const indexedAtTs = Date.parse(indexedAt);
  const dateTs = Date.parse(`${post.date}T00:00:00.000Z`);
  const contentCreatedAtTs = Date.parse(post.contentCreatedAt);
  const textToEmbed = title ? `${title}\n\n${content}` : content;
  const embedding = await embedText(textToEmbed);

  const blobPath =
    segmentType === 'article_full'
      ? `investors/${authorNormalized}/article-full.json`
      : segmentType === 'article_paragraph'
      ? `investors/${authorNormalized}/article-paragraph.json`
      : `investors/${authorNormalized}/post.json`;

  const referencedByAuthors = Array.from(new Set(references.map((r) => r.author).filter(Boolean)));
  const referencedByHandles = Array.from(new Set(references.map((r) => r.handle).filter(Boolean)));

  const blobContent = {
    content,
    author: watch.author,
    company: watch.company || undefined,
    date: post.date,
    dateTs,
    contentCreatedAt: post.contentCreatedAt,
    contentCreatedAtTs,
    title,
    authors: [watch.author],
    contentType,
    segmentType,
    segmentIndex,
    segmentCount,
    sourceUri: post.sourceUri,
    references,
    referencedByAuthors,
    referencedByHandles,
    ingestMode: 'referenced',
    createdAt: indexedAt,
    createdAtTs: indexedAtTs,
    kind: segmentType,
  };

  const blob = await putJson(blobPath, blobContent);

  await vectorIndex.upsert({
    id: blob.pathname,
    vector: embedding,
    metadata: {
      blobKey: blob.pathname,
      authorNormalized,
      company: watch.company || undefined,
      date: post.date,
      dateTs,
      contentCreatedAt: post.contentCreatedAt,
      contentCreatedAtTs,
      contentType,
      segmentType,
      segmentIndex,
      segmentCount,
      title,
      sourceUri: post.sourceUri,
      references,
      referencedByAuthors,
      referencedByHandles,
      ingestMode: 'referenced',
      createdAt: indexedAt,
      createdAtTs: indexedAtTs,
      kind: segmentType,
    },
  });
}

function buildTextFromTweet(tweet) {
  const rootText = normalizeParagraphWhitespace(String(tweet?.text || ''));
  const noteText = normalizeParagraphWhitespace(String(tweet?.note_tweet?.text || ''));
  const article = tweet?.article && typeof tweet.article === 'object' ? tweet.article : null;
  const articleTitle = normalizeWhitespace(String(article?.title || ''));
  const articleText = normalizeParagraphWhitespace(String(article?.text || article?.content || ''));

  const candidates = [
    { text: articleText, title: articleTitle, contentType: 'article' },
    { text: noteText, title: articleTitle || truncateToHeader(noteText), contentType: 'post' },
    { text: rootText, title: truncateToHeader(rootText), contentType: 'post' },
  ].filter((x) => x.text);

  if (!candidates.length) return null;
  candidates.sort((a, b) => b.text.length - a.text.length);
  const best = candidates[0];
  const isArticle = best.contentType === 'article' || best.text.includes('\n\n');
  return {
    text: best.text,
    header: best.title || truncateToHeader(best.text),
    contentType: isArticle ? 'article' : 'post',
  };
}

(async () => {
  const targetHandle = 'pmarca';
  const targetAuthor = 'Marc Andreessen';
  const query = new URLSearchParams({
    max_results: '30',
    exclude: 'retweets',
    'tweet.fields': 'id,author_id,created_at,entities,note_tweet,article,referenced_tweets,text',
    expansions: 'author_id',
    'user.fields': 'id,name,username',
  });

  const user = await fetchJson(`https://api.x.com/2/users/by/username/${targetHandle}?user.fields=id,name,username`);
  const userId = String(user?.data?.id || '');
  if (!userId) throw new Error('Unable to resolve pmarca user id');

  const timeline = await fetchJson(`https://api.x.com/2/users/${userId}/tweets?${query.toString()}`);
  const sourceTweets = Array.isArray(timeline.data) ? timeline.data : [];

  const byReferenced = new Map();
  for (const tweet of sourceTweets) {
    const sourceStatusId = normalizeWhitespace(String(tweet.id || ''));
    if (!sourceStatusId) continue;
    const sourceUri = `https://x.com/${targetHandle}/status/${sourceStatusId}`;

    const refs = [];
    for (const row of Array.isArray(tweet.referenced_tweets) ? tweet.referenced_tweets : []) {
      const id = normalizeWhitespace(String(row?.id || ''));
      if (id && id !== sourceStatusId) refs.push(id);
    }
    for (const row of parseStatusLinksFromText(`${tweet?.text || ''}`)) {
      if (row.statusId && row.statusId !== sourceStatusId) refs.push(row.statusId);
    }

    for (const refId of new Set(refs)) {
      const bucket = byReferenced.get(refId) || [];
      bucket.push({
        author: targetAuthor,
        handle: targetHandle,
        sourceUri,
        statusId: sourceStatusId,
      });
      byReferenced.set(refId, bucket);
    }
  }

  const referencedIds = Array.from(byReferenced.keys()).filter((id) => /^\d+$/.test(id));
  const { tweetsById, usersById } = await fetchTweetsByIds(referencedIds);
  const watchByHandle = await loadWatchByHandle();

  const sourceUriCacheByAuthor = new Map();
  const results = [];

  for (const refId of referencedIds) {
    const tweet = tweetsById.get(refId);
    if (!tweet) {
      results.push({ statusId: refId, skipped: 'missing-tweet' });
      continue;
    }

    const built = buildTextFromTweet(tweet);
    if (!built || built.text.length < 2) {
      results.push({ statusId: refId, skipped: 'empty-text' });
      continue;
    }

    const authorId = normalizeWhitespace(String(tweet.author_id || ''));
    const user = authorId ? usersById.get(authorId) : undefined;
    const handle = normalizeWhitespace(String(user?.username || '')).toLowerCase();
    const name = normalizeWhitespace(String(user?.name || ''));

    const mappedWatch = handle ? watchByHandle.get(handle) : undefined;
    const watch = mappedWatch || {
      author: name || handle || `x-user-${refId}`,
      handle,
      company: '',
    };
    const authorNormalized = normalizeAuthor(watch.author);

    let existingUris = sourceUriCacheByAuthor.get(authorNormalized);
    if (!existingUris) {
      existingUris = await loadAuthorSourceUriSet(authorNormalized);
      sourceUriCacheByAuthor.set(authorNormalized, existingUris);
    }

    const sourceUri = handle ? `https://x.com/${handle}/status/${refId}` : `https://x.com/i/status/${refId}`;
    if (existingUris.has(sourceUri.toLowerCase())) {
      results.push({ statusId: refId, sourceUri, author: watch.author, skipped: 'already-in-rag' });
      continue;
    }

    const contentCreatedAt = normalizeWhitespace(String(tweet.created_at || '')) || statusIdToIso(refId);
    const date = contentCreatedAt.slice(0, 10);
    const post = {
      statusId: refId,
      sourceUri,
      text: built.text,
      header: built.header,
      date,
      contentCreatedAt,
    };

    const references = byReferenced.get(refId) || [];

    if (built.contentType === 'article') {
      const paragraphs = splitArticleParagraphs(post.text);
      const rows = paragraphs.length ? paragraphs : [normalizeParagraphWhitespace(post.text)].filter(Boolean);
      const segmentCount = rows.length || 1;
      await ingestSegment({
        watch,
        post,
        contentType: 'article',
        segmentType: 'article_full',
        segmentCount,
        content: post.text,
        title: post.header,
        references,
      });
      for (let i = 0; i < rows.length; i += 1) {
        await ingestSegment({
          watch,
          post,
          contentType: 'article',
          segmentType: 'article_paragraph',
          segmentIndex: i + 1,
          segmentCount,
          content: rows[i],
          title: post.header,
          references,
        });
      }
      results.push({ statusId: refId, sourceUri, author: watch.author, ingested: true, contentType: 'article', segments: 1 + rows.length, references: references.length });
    } else {
      await ingestSegment({
        watch,
        post,
        contentType: 'post',
        segmentType: 'post_full',
        segmentIndex: 1,
        segmentCount: 1,
        content: normalizeParagraphWhitespace(post.text),
        title: post.header,
        references,
      });
      results.push({ statusId: refId, sourceUri, author: watch.author, ingested: true, contentType: 'post', segments: 1, references: references.length });
    }

    existingUris.add(sourceUri.toLowerCase());
  }

  const report = {
    startedAt: new Date().toISOString(),
    sourceHandle: targetHandle,
    sourceAuthor: targetAuthor,
    sourceTweetsFetched: sourceTweets.length,
    referencedStatusIds: referencedIds.length,
    ingestedCount: results.filter((r) => r.ingested).length,
    skippedAlreadyInRag: results.filter((r) => r.skipped === 'already-in-rag').length,
    skippedMissingTweet: results.filter((r) => r.skipped === 'missing-tweet').length,
    skippedEmptyText: results.filter((r) => r.skipped === 'empty-text').length,
    targetStatusIncluded: results.some((r) => r.statusId === '2030613459193242036'),
    targetStatusResult: results.find((r) => r.statusId === '2030613459193242036') || null,
    results,
  };

  const reportPath = `/tmp/backfill-pmarca-references-report-${Date.now()}.json`;
  await Bun.write(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    reportPath,
    sourceTweetsFetched: report.sourceTweetsFetched,
    referencedStatusIds: report.referencedStatusIds,
    ingestedCount: report.ingestedCount,
    skippedAlreadyInRag: report.skippedAlreadyInRag,
    targetStatusIncluded: report.targetStatusIncluded,
    targetStatusResult: report.targetStatusResult,
  }, null, 2));
})();
