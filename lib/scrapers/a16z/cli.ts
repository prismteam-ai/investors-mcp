import { mkdir, writeFile } from "fs/promises";
import { dirname, resolve } from "path";
import { scrapeA16z } from "./scraper";

const DEFAULT_OUTPUT = "data/scraping/scraping-output.json";

/**
 * Parse command line arguments.
 *
 * @returns The parsed options
 */
function parseArgs(): { output: string } {
  const args = process.argv.slice(2);
  let output = DEFAULT_OUTPUT;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--output" || args[i] === "-o") {
      if (args[i + 1]) {
        output = args[i + 1];
        i++;
      }
    }
  }

  return { output };
}

/**
 * Main CLI entry point for the a16z scraper.
 */
async function main(): Promise<void> {
  const { output } = parseArgs();
  const outputPath = resolve(process.cwd(), output);

  console.log("Starting a16z article scraper...");

  const data = await scrapeA16z();

  const totalArticles = data.authors.reduce(
    (sum, a) => sum + a.posts.length,
    0
  );

  for (const author of data.authors) {
    console.log(`\n${author.sourceUri}: ${author.posts.length} articles`);
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(data, null, 2), "utf-8");

  console.log(
    `\nDone! Scraped ${totalArticles} articles from ${data.authors.length} authors.`
  );
  console.log(`Output saved to: ${outputPath}`);
}

main().catch((error) => {
  console.error("Scraper failed:", error);
  process.exit(1);
});
