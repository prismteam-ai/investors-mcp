#!/usr/bin/env node

/**
 * Transform Tweets Script
 *
 * Transforms Twitter/X JSON exports into the scraping-output.json format
 * required by the bulk-upload-paragraphs.mjs script.
 *
 * Usage:
 *   node scripts/transform-tweets.mjs [options]
 *
 * Options:
 *   --output <path>       Output file (default: data/scraping/scraping-output.json)
 *   --dry-run             Preview without writing
 *   --include-retweets    Include retweets in output
 *   --verbose             Show detailed progress
 *   --help                Show this help message
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");

// Author mapping: filename -> author name
const AUTHOR_MAP = {
  "ali_yahya_posts.json": "Ali Yahya",
  "ali_yahya_replies.json": "Ali Yahya",
  "chris_dixon_posts.json": "Chris Dixon",
  "chris_dixon_replies.json": "Chris Dixon",
};

// Twitter handle mapping: filename -> handle
const HANDLE_MAP = {
  "ali_yahya_posts.json": "alive_eth",
  "ali_yahya_replies.json": "alive_eth",
  "chris_dixon_posts.json": "cdixon",
  "chris_dixon_replies.json": "cdixon",
};

// Company mapping: filename -> company name
const COMPANY_MAP = {
  "ali_yahya_posts.json": "a16z",
  "ali_yahya_replies.json": "a16z",
  "chris_dixon_posts.json": "a16z",
  "chris_dixon_replies.json": "a16z",
};

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    output: "data/scraping/scraping-output.json",
    dryRun: false,
    includeRetweets: false,
    verbose: false,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--output":
        options.output = args[++i];
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--include-retweets":
        options.includeRetweets = true;
        break;
      case "--verbose":
        options.verbose = true;
        break;
      case "--help":
        console.log(`
Transform Tweets Script

Transforms Twitter/X JSON exports into the scraping-output.json format
required by the bulk-upload-paragraphs.mjs script.

Usage:
  node scripts/transform-tweets.mjs [options]

Options:
  --output <path>       Output file (default: data/scraping/scraping-output.json)
  --dry-run             Preview without writing
  --include-retweets    Include retweets in output
  --verbose             Show detailed progress
  --help                Show this help message

Input files (expected in project root):
  - ali_yahya_posts.json
  - ali_yahya_replies.json
  - chris_dixon_posts.json
  - chris_dixon_replies.json
`);
        process.exit(0);
    }
  }

  return options;
}

// Truncate text to ~80 chars, ending at word boundary
function truncateToHeader(text, maxLength = 80) {
  // Clean up the text first (remove newlines, extra spaces)
  const cleaned = text.replace(/\n/g, " ").replace(/\s+/g, " ").trim();

  if (cleaned.length <= maxLength) {
    return cleaned;
  }

  // Find the last space before maxLength
  const truncated = cleaned.substring(0, maxLength);
  const lastSpace = truncated.lastIndexOf(" ");

  if (lastSpace > maxLength * 0.5) {
    return truncated.substring(0, lastSpace) + "...";
  }

  // If no good word boundary, just truncate
  return truncated + "...";
}

// Extract Twitter handle from URL
function extractHandle(url) {
  const match = url.match(/(?:twitter\.com|x\.com)\/([^\/]+)/);
  return match ? match[1] : null;
}

// Parse Twitter date to ISO format (YYYY-MM-DD)
function parseTwitterDate(dateStr) {
  if (!dateStr) return "";

  try {
    // Twitter date format: "Tue Dec 23 20:47:50 +0000 2025"
    const date = new Date(dateStr);

    if (isNaN(date.getTime())) {
      console.warn(`Warning: Invalid date: ${dateStr}`);
      return "";
    }

    // Return ISO date format (YYYY-MM-DD)
    return date.toISOString().split("T")[0];
  } catch (error) {
    console.warn(`Warning: Failed to parse date: ${dateStr}`, error.message);
    return "";
  }
}

// Transform a single tweet file
function transformTweetFile(filename, options) {
  const filePath = join(PROJECT_ROOT, filename);

  if (!existsSync(filePath)) {
    console.warn(`Warning: File not found: ${filename}`);
    return null;
  }

  const authorName = AUTHOR_MAP[filename];
  const handle = HANDLE_MAP[filename];
  const company = COMPANY_MAP[filename];

  if (!authorName) {
    console.warn(`Warning: No author mapping for: ${filename}`);
    return null;
  }

  if (!company) {
    console.warn(`Warning: No company mapping for: ${filename}`);
    return null;
  }

  console.log(`Processing ${filename}...`);

  const tweets = JSON.parse(readFileSync(filePath, "utf-8"));
  const posts = [];

  let stats = {
    total: tweets.length,
    filtered: 0,
    retweets: 0,
    tooShort: 0,
    processed: 0,
  };

  for (const tweet of tweets) {
    // Skip retweets unless --include-retweets is set
    if (tweet.isRetweet && !options.includeRetweets) {
      stats.retweets++;
      stats.filtered++;
      continue;
    }

    // Skip tweets with text shorter than 10 characters
    if (!tweet.text || tweet.text.length < 10) {
      stats.tooShort++;
      stats.filtered++;
      continue;
    }

    const post = {
      sourceUri: tweet.twitterUrl || tweet.url,
      header: truncateToHeader(tweet.text),
      authors: [authorName],
      date: parseTwitterDate(tweet.createdAt),
      paragraphs: [{ text: tweet.text }],
    };

    posts.push(post);
    stats.processed++;

    if (options.verbose) {
      console.log(`  + "${post.header}"`);
    }
  }

  console.log(
    `  Total: ${stats.total}, Processed: ${stats.processed}, ` +
      `Filtered: ${stats.filtered} (${stats.retweets} retweets, ${stats.tooShort} too short)`
  );

  return {
    sourceUri: `https://twitter.com/${handle}`,
    company,
    posts,
  };
}

function main() {
  const options = parseArgs();

  console.log("=== Transform Tweets to Article Format ===\n");
  console.log(`Output: ${options.output}`);
  console.log(`Mode: ${options.dryRun ? "DRY-RUN (no file write)" : "LIVE"}`);
  console.log(`Include retweets: ${options.includeRetweets}`);
  console.log("");

  const inputFiles = Object.keys(AUTHOR_MAP);
  const authors = [];

  for (const filename of inputFiles) {
    const authorData = transformTweetFile(filename, options);
    if (authorData && authorData.posts.length > 0) {
      authors.push(authorData);
    }
  }

  const output = { authors };

  // Calculate totals
  const totalPosts = authors.reduce((sum, a) => sum + a.posts.length, 0);

  console.log("\n=== Summary ===\n");
  console.log(`Authors: ${authors.length}`);
  console.log(`Total posts (tweets): ${totalPosts}`);

  for (const author of authors) {
    const authorName = author.posts[0]?.authors[0] || "Unknown";
    console.log(`  - ${authorName}: ${author.posts.length} posts`);
  }

  if (options.dryRun) {
    console.log("\n[DRY-RUN] Would write to:", options.output);
    console.log("\nSample output structure:");
    console.log(JSON.stringify(output, null, 2).substring(0, 1000) + "...");
  } else {
    const outputPath = join(PROJECT_ROOT, options.output);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, JSON.stringify(output, null, 2), "utf-8");
    console.log(`\nOutput written to: ${outputPath}`);
  }

  console.log("\nDone!");
}

main();
