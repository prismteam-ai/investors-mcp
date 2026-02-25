/**
 * a16z scraper module.
 *
 * Scrapes articles from a16z author pages.
 *
 * @example
 * import { scrapeA16z, scrapeA16zAuthor, A16Z_AUTHOR_URLS } from "@/lib/scrapers/a16z";
 *
 * // Scrape all configured authors
 * const data = await scrapeA16z();
 *
 * // Scrape a specific author
 * const authorData = await scrapeA16zAuthor("https://a16z.com/author/ali-yahya/");
 */

export { scrapeA16z, scrapeA16zAuthor } from "./scraper";
export { extractArticleLinks } from "./extractArticleLinks";
export { extractParagraphs } from "./extractParagraphs";
export { extractDate } from "./extractDate";
export { A16Z_AUTHOR_URLS, A16ZCRYPTO_URL_PREFIXES } from "./constants";
