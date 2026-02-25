/**
 * Web scrapers module.
 *
 * Contains scrapers for various investor content sources.
 */

// Types
export type {
  Paragraph,
  ScrapedPost,
  AuthorPageData,
  ScrapedData,
  ArticleInfo,
} from "./types";

// Utilities
export { parseAuthors } from "./parseAuthors";

// a16z scraper
export {
  scrapeA16z,
  scrapeA16zAuthor,
  A16Z_AUTHOR_URLS,
} from "./a16z";
