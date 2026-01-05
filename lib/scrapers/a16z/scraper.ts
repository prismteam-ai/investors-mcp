import * as cheerio from "cheerio";
import type { ScrapedPost, AuthorPageData, ScrapedData } from "../types";
import { extractArticleLinks } from "./extractArticleLinks";
import { extractParagraphs } from "./extractParagraphs";
import { A16Z_AUTHOR_URLS } from "./constants";

/**
 * Fetch HTML content from a URL.
 *
 * @param url - The URL to fetch
 * @returns The HTML content as a string
 * @throws Error if the fetch fails
 */
async function fetchHtml(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status}`);
  }
  return response.text();
}

/**
 * Scrape a single article page.
 *
 * @param url - The article URL
 * @param header - The article title
 * @param authors - List of author names
 * @returns The scraped post data
 */
async function scrapeArticle(
  url: string,
  header: string,
  authors: string[]
): Promise<ScrapedPost> {
  const html = await fetchHtml(url);
  const $ = cheerio.load(html);
  const paragraphs = extractParagraphs(url, $);

  return {
    sourceUri: url,
    header,
    authors,
    paragraphs,
  };
}

/**
 * Scrape all articles from an author's page.
 *
 * @param authorUrl - The URL of the author's page
 * @returns The author page data with all scraped posts
 */
async function scrapeAuthorPage(authorUrl: string): Promise<AuthorPageData> {
  const html = await fetchHtml(authorUrl);
  const $ = cheerio.load(html);
  const articleLinks = extractArticleLinks($);

  const posts: ScrapedPost[] = [];

  for (const article of articleLinks) {
    try {
      const post = await scrapeArticle(
        article.url,
        article.header,
        article.authors
      );
      posts.push(post);
    } catch (error) {
      console.error(`Error scraping ${article.url}:`, error);
    }
  }

  return {
    sourceUri: authorUrl,
    posts,
  };
}

/**
 * Scrape all a16z author pages and their articles.
 *
 * This is the main entry point for the a16z scraper.
 * It scrapes all configured author pages and returns the complete data.
 *
 * @param authorUrls - Optional array of author URLs to scrape (defaults to A16Z_AUTHOR_URLS)
 * @returns The complete scraped data for all authors
 *
 * @example
 * const data = await scrapeA16z();
 * console.log(`Scraped ${data.authors.length} authors`);
 */
export async function scrapeA16z(
  authorUrls: string[] = A16Z_AUTHOR_URLS
): Promise<ScrapedData> {
  const authors: AuthorPageData[] = [];

  for (const authorUrl of authorUrls) {
    const authorData = await scrapeAuthorPage(authorUrl);
    authors.push(authorData);
  }

  return { authors };
}

/**
 * Scrape a single a16z author page.
 *
 * @param authorUrl - The URL of the author's page to scrape
 * @returns The author page data with all scraped posts
 *
 * @example
 * const authorData = await scrapeA16zAuthor("https://a16z.com/author/ali-yahya/");
 * console.log(`Scraped ${authorData.posts.length} posts`);
 */
export async function scrapeA16zAuthor(
  authorUrl: string
): Promise<AuthorPageData> {
  return scrapeAuthorPage(authorUrl);
}
