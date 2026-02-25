#!/usr/bin/env node

/**
 * Normalize Authors Script
 *
 * Processes data/scraping/scraping-output.json and replaces the authors array in each post
 * with the single canonical author for that author section.
 *
 * - First author object:  ["Ali Yahya"]
 * - Second author object: ["Chris Dixon"]
 * - Third author object:  ["Arianna Simpson"]
 *
 * Usage:
 *   node scripts/normalize-authors.mjs [--dry-run]
 */

import { readFileSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const dryRun = process.argv.includes("--dry-run");

const dataPath = join(__dirname, "..", "data", "scraping", "scraping-output.json");
const data = JSON.parse(readFileSync(dataPath, "utf-8"));

// Canonical author names for each section (by index)
const canonicalAuthors = [
  "Ali Yahya",
  "Chris Dixon",
  "Arianna Simpson",
];

console.log("=== Normalize Authors ===\n");
console.log(`Mode: ${dryRun ? "DRY-RUN" : "LIVE"}\n`);

let totalPosts = 0;
let modifiedPosts = 0;

data.authors.forEach((authorSection, index) => {
  const canonicalAuthor = canonicalAuthors[index];

  if (!canonicalAuthor) {
    console.warn(`Warning: No canonical author defined for index ${index}`);
    return;
  }

  console.log(`Processing section ${index + 1}: ${canonicalAuthor}`);
  console.log(`  Source: ${authorSection.sourceUri}`);
  console.log(`  Posts: ${authorSection.posts.length}`);

  for (const post of authorSection.posts) {
    totalPosts++;

    const originalAuthors = post.authors;
    const newAuthors = [canonicalAuthor];

    const needsChange =
      originalAuthors.length !== 1 ||
      originalAuthors[0] !== canonicalAuthor;

    if (needsChange) {
      modifiedPosts++;

      if (dryRun) {
        console.log(
          `    [DRY-RUN] "${post.header}": ${JSON.stringify(originalAuthors)} → ${JSON.stringify(newAuthors)}`
        );
      } else {
        post.authors = newAuthors;
      }
    }
  }

  console.log("");
});

console.log("=== Summary ===\n");
console.log(`Total posts: ${totalPosts}`);
console.log(`Posts to modify: ${modifiedPosts}`);

if (!dryRun && modifiedPosts > 0) {
  writeFileSync(dataPath, JSON.stringify(data, null, 2), "utf-8");
  console.log(`\n✓ File updated: ${dataPath}`);
} else if (dryRun) {
  console.log("\nDry-run complete. No changes written.");
} else {
  console.log("\nNo changes needed.");
}
