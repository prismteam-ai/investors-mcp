import type { CheerioAPI } from "cheerio";
import type { Paragraph } from "../types";
import {
  PARAGRAPHS_TO_SKIP_A16ZCRYPTO,
  SKIP_PARAGRAPH_PATTERNS,
} from "./constants";

/**
 * Check if a paragraph should be skipped based on its content.
 *
 * @param text - The paragraph text to check
 * @returns True if the paragraph should be skipped
 */
function shouldSkipParagraph(text: string): boolean {
  return SKIP_PARAGRAPH_PATTERNS.some((pattern) => text === pattern);
}

/**
 * Extract paragraphs from an article page.
 *
 * Uses different selectors and filtering strategies based on the URL:
 * - a16z.com pages: Uses div.tombstone-enable selector, filters by content patterns
 * - a16zcrypto.com pages: Uses [data-target="content"] selector, skips last 4 paragraphs
 *
 * Also filters out paragraphs containing iframe tags.
 *
 * @param url - The article URL (used to determine extraction strategy)
 * @param $ - Cheerio instance loaded with the article HTML
 * @returns Array of extracted paragraphs
 */
export function extractParagraphs(url: string, $: CheerioAPI): Paragraph[] {
  const isA16zPage = url.startsWith("https://a16z.com/");

  // Different selectors for different page types
  // a16z.com pages use div.tombstone-enable
  // a16zcrypto.com uses [data-target="content"]
  const $contentDiv = isA16zPage
    ? $("div.tombstone-enable")
    : $('[data-target="content"]');

  const paragraphs: Paragraph[] = [];

  $contentDiv.find("p").each((_, element) => {
    const $el = $(element);

    // Skip paragraphs containing iframe tags
    if ($el.find("iframe").length > 0) {
      return;
    }

    const text = $el.text().trim();
    if (text && !shouldSkipParagraph(text)) {
      paragraphs.push({ text });
    }
  });

  // For a16z pages, we filter by content patterns above
  // For a16zcrypto, we skip the last 4 paragraphs (disclaimer)
  if (!isA16zPage && paragraphs.length > PARAGRAPHS_TO_SKIP_A16ZCRYPTO) {
    return paragraphs.slice(0, -PARAGRAPHS_TO_SKIP_A16ZCRYPTO);
  }

  return paragraphs;
}
