#!/usr/bin/env node

/**
 * Bulk Upload Script for Investor Paragraphs
 *
 * Reads scraping-output JSON and uploads all paragraphs to the MCP server
 * using the addInvestorParagraph tool.
 *
 * Usage:
 *   MCP_WRITE_TOKEN=<token> node scripts/bulk-upload-paragraphs.mjs [options]
 *
 * Options:
 *   --input <path>       Input scraping output file (default: data/scraping/scraping-output.json)
 *   --origin <url>       Server URL (default: http://localhost:3000)
 *   --dry-run            Don't actually upload, just show what would be uploaded
 *   --concurrency <n>    Number of concurrent uploads (default: 5)
 *   --delay <ms>         Delay between batches in ms (default: 100)
 *   --start-from <n>     Start from paragraph index N (0-based, for resuming)
 *   --limit <n>          Only upload N paragraphs (for testing)
 *   --verbose            Show detailed progress
 *
 * Environment:
 *   MCP_WRITE_TOKEN      Required. Bearer token for write operations.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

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

function splitArticleParagraphs(text, maxParagraphs = 200) {
  const normalized = String(text || "").replace(/\r/g, "\n").replace(/\u00a0/g, " ").trim();
  if (!normalized) return [];

  // Strict mode: split only on blank-line boundaries.
  const paragraphs = normalized
    .split(/\n\s*\n+/)
    .map((block) => normalizeParagraphWhitespace(block).replace(/\n+/g, " ").trim())
    .filter(Boolean);

  if (paragraphs.length > 1) return paragraphs.slice(0, maxParagraphs);

  const singleParagraph = normalizeParagraphWhitespace(normalized).replace(/\n+/g, " ").trim();
  return singleParagraph ? [singleParagraph] : [];
}

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    input: "data/scraping/scraping-output.json",
    origin: "http://localhost:3000",
    dryRun: false,
    concurrency: 5,
    delay: 100,
    startFrom: 0,
    limit: Infinity,
    verbose: false,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--input":
        options.input = args[++i];
        break;
      case "--origin":
        options.origin = args[++i];
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--concurrency":
        options.concurrency = parseInt(args[++i], 10);
        break;
      case "--delay":
        options.delay = parseInt(args[++i], 10);
        break;
      case "--start-from":
        options.startFrom = parseInt(args[++i], 10);
        break;
      case "--limit":
        options.limit = parseInt(args[++i], 10);
        break;
      case "--verbose":
        options.verbose = true;
        break;
      case "--help":
        console.log(`
Bulk Upload Script for Investor Paragraphs

Usage:
  MCP_WRITE_TOKEN=<token> node scripts/bulk-upload-paragraphs.mjs [options]

Options:
  --input <path>       Input scraping output file (default: data/scraping/scraping-output.json)
  --origin <url>       Server URL (default: http://localhost:3000)
  --dry-run            Don't actually upload, just show what would be uploaded
  --concurrency <n>    Number of concurrent uploads (default: 5)
  --delay <ms>         Delay between batches in ms (default: 100)
  --start-from <n>     Start from paragraph index N (0-based, for resuming)
  --limit <n>          Only upload N paragraphs (for testing)
  --verbose            Show detailed progress
  --help               Show this help message

Environment:
  MCP_WRITE_TOKEN      Required. Bearer token for write operations.
`);
        process.exit(0);
    }
  }

  return options;
}

// Load and flatten paragraphs from scraping output JSON
function loadParagraphs(inputPath) {
  const dataPath = inputPath.startsWith("/")
    ? inputPath
    : join(__dirname, "..", inputPath);
  const data = JSON.parse(readFileSync(dataPath, "utf-8"));

  const paragraphs = [];

  for (const authorData of data.authors) {
    // Extract company from author data
    const company = authorData.company;

    for (const post of authorData.posts) {
      // Use the first author from the post as the primary author
      const primaryAuthor = post.authors?.[0] || "Unknown";

      // Extract date from post (in ISO format YYYY-MM-DD)
      const date = post.date;
      // Extract content creation datetime from post when available
      const contentCreatedAt = post.contentCreatedAt;

      const sourceBlocks = (post.paragraphs || [])
        .map((paragraph) => normalizeParagraphWhitespace(String(paragraph?.text || "")))
        .filter(Boolean);
      const fullSourceText = normalizeParagraphWhitespace(sourceBlocks.join("\n\n"));

      if (fullSourceText.length < 10) {
        continue;
      }

      const normalizedContentType = String(post.contentType || "").toLowerCase() === "article"
        ? "article"
        : "post";

      if (normalizedContentType === "article") {
        const fullArticleContent = fullSourceText;
        const articleParagraphs = splitArticleParagraphs(fullArticleContent);
        const normalizedParagraphs = articleParagraphs.length
          ? articleParagraphs
          : [fullArticleContent];
        const segmentCount = normalizedParagraphs.length;

        paragraphs.push({
          content: fullArticleContent,
          author: primaryAuthor,
          company: company,
          contentType: "article",
          segmentType: "article_full",
          segmentCount,
          date: date,
          contentCreatedAt: contentCreatedAt,
          title: post.header,
          authors: post.authors,
          sourceUri: post.sourceUri || authorData.sourceUri,
        });

        for (let index = 0; index < normalizedParagraphs.length; index++) {
          paragraphs.push({
            content: normalizedParagraphs[index],
            author: primaryAuthor,
            company: company,
            contentType: "article",
            segmentType: "article_paragraph",
            segmentIndex: index + 1,
            segmentCount,
            date: date,
            contentCreatedAt: contentCreatedAt,
            title: post.header,
            authors: post.authors,
            sourceUri: post.sourceUri || authorData.sourceUri,
          });
        }
        continue;
      }

      // Post content keeps one full record (entire post text, not first block only).
      paragraphs.push({
        content: fullSourceText,
        author: primaryAuthor,
        company: company,
        contentType: "post",
        segmentType: "post_full",
        segmentIndex: 1,
        segmentCount: 1,
        date: date,
        contentCreatedAt: contentCreatedAt,
        title: post.header,
        authors: post.authors,
        sourceUri: post.sourceUri || authorData.sourceUri,
      });
    }
  }

  return paragraphs;
}

// Sleep helper
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Process paragraphs in batches with concurrency control
async function processBatches(client, paragraphs, options) {
  const results = {
    success: 0,
    failed: 0,
    skipped: 0,
    errors: [],
  };

  const total = paragraphs.length;
  let processed = 0;

  // Process in batches
  for (let i = 0; i < paragraphs.length; i += options.concurrency) {
    const batch = paragraphs.slice(i, i + options.concurrency);

    const batchPromises = batch.map(async (paragraph, batchIndex) => {
      const globalIndex = i + batchIndex + options.startFrom;

      if (options.dryRun) {
        if (options.verbose) {
          console.log(
            `[DRY-RUN] Would upload paragraph ${globalIndex}: "${paragraph.title}" by ${paragraph.author}`
          );
        }
        results.skipped++;
        return;
      }

      try {
        const response = await client.callTool({
          name: "addInvestorParagraph",
          arguments: {
            content: paragraph.content,
            author: paragraph.author,
            company: paragraph.company,
            contentType: paragraph.contentType,
            segmentType: paragraph.segmentType,
            segmentIndex: paragraph.segmentIndex,
            segmentCount: paragraph.segmentCount,
            date: paragraph.date,
            contentCreatedAt: paragraph.contentCreatedAt,
            title: paragraph.title,
            authors: paragraph.authors,
            sourceUri: paragraph.sourceUri,
          },
        });

        // Parse response to check for success
        const responseText = response.content?.[0]?.text || "";
        const responseData = JSON.parse(responseText);

        if (responseData.success) {
          results.success++;
          if (options.verbose) {
            console.log(
              `[${globalIndex}/${total + options.startFrom}] ✓ Uploaded: "${paragraph.title}" by ${paragraph.author}`
            );
          }
        } else if (responseData.error) {
          results.failed++;
          results.errors.push({
            index: globalIndex,
            title: paragraph.title,
            author: paragraph.author,
            error: responseData.error || responseData.message,
          });
          console.error(
            `[${globalIndex}] ✗ Failed: ${responseData.error || responseData.message}`
          );
        }
      } catch (error) {
        results.failed++;
        results.errors.push({
          index: globalIndex,
          title: paragraph.title,
          author: paragraph.author,
          error: error.message,
        });
        console.error(`[${globalIndex}] ✗ Error: ${error.message}`);
      }
    });

    await Promise.all(batchPromises);

    processed += batch.length;

    // Progress update (every 10 batches or at the end)
    if (!options.verbose && (processed % (options.concurrency * 10) === 0 || processed === total)) {
      const successRate = results.success > 0
        ? ((results.success / (results.success + results.failed)) * 100).toFixed(1)
        : "N/A";
      console.log(
        `Progress: ${processed}/${total} paragraphs (${results.success} success, ${results.failed} failed, ${successRate}% success rate)`
      );
    }

    // Delay between batches to avoid rate limiting
    if (i + options.concurrency < paragraphs.length && options.delay > 0) {
      await sleep(options.delay);
    }
  }

  return results;
}

async function main() {
  const options = parseArgs();

  // Check for write token
  const writeToken = process.env.MCP_WRITE_TOKEN;
  if (!writeToken && !options.dryRun) {
    console.error("Error: MCP_WRITE_TOKEN environment variable is required.");
    console.error("Set it with: export MCP_WRITE_TOKEN=<your-token>");
    console.error("Or use --dry-run to test without uploading.");
    process.exit(1);
  }

  console.log("=== Bulk Upload Paragraphs ===\n");
  console.log(`Input file: ${options.input}`);
  console.log(`Origin: ${options.origin}`);
  console.log(`Mode: ${options.dryRun ? "DRY-RUN (no actual uploads)" : "LIVE"}`);
  console.log(`Concurrency: ${options.concurrency}`);
  console.log(`Delay between batches: ${options.delay}ms`);

  // Load paragraphs
  console.log(`\nLoading paragraphs from ${options.input}...`);
  const allParagraphs = loadParagraphs(options.input);
  console.log(`Found ${allParagraphs.length} paragraphs total.`);

  // Apply start-from and limit
  const paragraphsToProcess = allParagraphs.slice(
    options.startFrom,
    options.startFrom + options.limit
  );
  console.log(`Processing paragraphs ${options.startFrom} to ${options.startFrom + paragraphsToProcess.length - 1}`);
  console.log(`Paragraphs to upload: ${paragraphsToProcess.length}\n`);

  if (paragraphsToProcess.length === 0) {
    console.log("No paragraphs to process. Exiting.");
    process.exit(0);
  }

  // Create MCP client
  let client;
  if (!options.dryRun) {
    console.log("Connecting to MCP server...");

    const transportOptions = {
      requestInit: {
        headers: {
          Authorization: `Bearer ${writeToken}`,
        },
      },
    };

    const transport = new StreamableHTTPClientTransport(
      new URL(`${options.origin}/mcp`),
      transportOptions
    );

    client = new Client(
      {
        name: "bulk-upload-client",
        version: "1.0.0",
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    await client.connect(transport);
    console.log("Connected!\n");
  } else {
    console.log("Dry-run mode - skipping MCP connection\n");
  }

  // Start uploading
  const startTime = Date.now();
  console.log("Starting upload...\n");

  const results = await processBatches(client, paragraphsToProcess, options);

  const elapsedSeconds = ((Date.now() - startTime) / 1000).toFixed(1);

  // Summary
  console.log("\n=== Upload Complete ===\n");
  console.log(`Total processed: ${paragraphsToProcess.length}`);
  console.log(`Successful: ${results.success}`);
  console.log(`Failed: ${results.failed}`);
  if (options.dryRun) {
    console.log(`Skipped (dry-run): ${results.skipped}`);
  }
  console.log(`Time elapsed: ${elapsedSeconds}s`);

  if (results.success > 0) {
    const rate = (results.success / parseFloat(elapsedSeconds)).toFixed(2);
    console.log(`Upload rate: ${rate} paragraphs/second`);
  }

  // Report errors if any
  if (results.errors.length > 0) {
    console.log(`\n=== Errors (${results.errors.length}) ===\n`);
    for (const err of results.errors.slice(0, 10)) {
      console.log(`  [${err.index}] "${err.title}" by ${err.author}: ${err.error}`);
    }
    if (results.errors.length > 10) {
      console.log(`  ... and ${results.errors.length - 10} more errors`);
    }

    // Suggest resume command if there were failures
    if (results.failed > 0 && !options.dryRun) {
      const resumeIndex = options.startFrom + results.success;
      console.log(`\nTo resume from failed point, run:`);
      console.log(
        `  MCP_WRITE_TOKEN=$MCP_WRITE_TOKEN node scripts/bulk-upload-paragraphs.mjs --input ${options.input} --start-from ${resumeIndex}`
      );
    }
  }

  // Cleanup
  if (client) {
    client.close();
  }

  process.exit(results.failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
