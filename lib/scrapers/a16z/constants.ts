/**
 * Constants for the a16z scraper.
 */

/**
 * Author page URLs to scrape.
 */
export const A16Z_AUTHOR_URLS = [
  "https://a16z.com/author/ali-yahya/",
  "https://a16z.com/author/chris-dixon/",
  "https://a16z.com/author/arianna-simpson/"
];

/**
 * URL prefixes for a16zcrypto.com article pages.
 */
export const A16ZCRYPTO_URL_PREFIXES = [
  "https://a16zcrypto.com/posts/article/",
  "https://a16zcrypto.com/posts/announcement/",
];

/**
 * URL prefix for a16z.com announcement pages.
 */
export const A16Z_ANNOUNCEMENT_PREFIX = "https://a16z.com/announcement/";

/**
 * Regex to match https://a16z.com/<single_path>/ URLs.
 * Excludes nested paths like /podcast/something/.
 */
export const A16Z_SINGLE_PATH_REGEX = /^https:\/\/a16z\.com\/[^/]+\/$/;

/**
 * Number of paragraphs to skip at the end of a16zcrypto articles (disclaimer).
 */
export const PARAGRAPHS_TO_SKIP_A16ZCRYPTO = 4;

/**
 * Paragraph content patterns to skip (e.g., separators, empty content).
 */
export const SKIP_PARAGRAPH_PATTERNS = ["***", "\u00a0"]; // \u00a0 is &nbsp;
