/**
 * Types and interfaces for web scrapers.
 */

/**
 * A single paragraph extracted from an article.
 */
export interface Paragraph {
  text: string;
}

/**
 * A scraped post/article with its metadata and content.
 */
export interface ScrapedPost {
  /** The URL of the article */
  sourceUri: string;
  /** The article title/header */
  header: string;
  /** List of author names */
  authors: string[];
  /** Publication date of the article */
  date: string;
  /** Extracted paragraphs from the article content */
  paragraphs: Paragraph[];
}

/**
 * Data scraped from an author's page, containing all their posts.
 */
export interface AuthorPageData {
  /** The URL of the author's page */
  sourceUri: string;
  /** The company/organization this author belongs to */
  company: string;
  /** List of posts by this author */
  posts: ScrapedPost[];
}

/**
 * The complete output of a scraping operation across multiple authors.
 */
export interface ScrapedData {
  /** Data for each author that was scraped */
  authors: AuthorPageData[];
}

/**
 * Basic article info extracted from an author's listing page.
 */
export interface ArticleInfo {
  /** The article URL */
  url: string;
  /** The article title */
  header: string;
  /** List of author names */
  authors: string[];
}
