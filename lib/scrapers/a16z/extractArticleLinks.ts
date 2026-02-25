import type { CheerioAPI } from "cheerio";
import type { ArticleInfo } from "../types";
import { parseAuthors } from "../parseAuthors";
import {
  A16ZCRYPTO_URL_PREFIXES,
  A16Z_ANNOUNCEMENT_PREFIX,
  A16Z_SINGLE_PATH_REGEX,
} from "./constants";

/**
 * Check if a URL matches the allowed article URL patterns.
 *
 * Matches:
 * - a16zcrypto.com/posts/article/*
 * - a16zcrypto.com/posts/announcement/*
 * - a16z.com/announcement/*
 * - a16z.com/<single_path>/ (no nested paths)
 *
 * @param url - The URL to check
 * @returns True if the URL matches an allowed pattern
 */
function isAllowedArticleUrl(url: string | undefined): boolean {
  if (!url) return false;

  const matchesA16zCrypto = A16ZCRYPTO_URL_PREFIXES.some((prefix) =>
    url.startsWith(prefix)
  );
  const matchesA16zAnnouncement = url.startsWith(A16Z_ANNOUNCEMENT_PREFIX);
  const matchesA16zSinglePath = A16Z_SINGLE_PATH_REGEX.test(url);

  return matchesA16zCrypto || matchesA16zAnnouncement || matchesA16zSinglePath;
}

/**
 * Extract article links from an author's page.
 *
 * Parses the posts list on an a16z author page and extracts
 * article information for each matching article.
 *
 * @param $ - Cheerio instance loaded with the author page HTML
 * @returns Array of article info objects
 */
export function extractArticleLinks($: CheerioAPI): ArticleInfo[] {
  const articles: ArticleInfo[] = [];

  $("ul.posts-list li").each((_, element) => {
    const $el = $(element);
    const $link = $el.find("h6 a");
    const url = $link.attr("href");
    const header = $link.find("span").text().trim() || $link.text().trim();
    const authorsStr = $el.find(".author").text().trim();
    const authors = parseAuthors(authorsStr);

    if (url && isAllowedArticleUrl(url)) {
      articles.push({ url, header, authors });
    }
  });

  return articles;
}
