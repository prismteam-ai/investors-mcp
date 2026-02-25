import type { CheerioAPI } from "cheerio";
import {
  A16ZCRYPTO_URL_PREFIXES,
  A16Z_ANNOUNCEMENT_PREFIX,
} from "./constants";

/**
 * Parse date string in format "09.16.22" to ISO format.
 *
 * @param dateStr - Date string in format "MM.DD.YY"
 * @returns Date string in ISO format (YYYY-MM-DD)
 */
function parseA16zCryptoDate(dateStr: string): string {
  const parts = dateStr.split(".");
  if (parts.length !== 3) {
    return dateStr; // Return as-is if format is unexpected
  }

  const [month, day, year] = parts;
  const fullYear = `20${year}`; // Assumes 20xx century
  return `${fullYear}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/**
 * Parse date string in format "Posted November 30, 2021" to ISO format.
 *
 * @param dateStr - Date string in format "Posted Month DD, YYYY"
 * @returns Date string in ISO format (YYYY-MM-DD)
 */
function parseA16zDate(dateStr: string): string {
  // Remove "Posted" prefix and trim whitespace
  const cleaned = dateStr.replace(/^\s*Posted\s+/i, "").trim();

  // Parse the date
  const date = new Date(cleaned + " UTC");
  if (isNaN(date.getTime())) {
    return dateStr; // Return as-is if parsing fails
  }

  // Format as ISO date (YYYY-MM-DD)
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Extract publication date from an article page.
 *
 * Uses different selectors based on the URL:
 * - a16zcrypto.com pages: Looks for time element within #wrapper
 * - a16z.com/announcement/*: Looks for date div within #wrapper
 * - a16z.com/<single_path>/: Looks for date div within #single-blog-post
 *
 * @param url - The article URL (used to determine extraction strategy)
 * @param $ - Cheerio instance loaded with the article HTML
 * @returns The publication date string in ISO format (YYYY-MM-DD), or empty string if not found
 */
export function extractDate(url: string, $: CheerioAPI): string {
  const isA16zCrypto = A16ZCRYPTO_URL_PREFIXES.some((prefix) =>
    url.startsWith(prefix)
  );
  const isA16zAnnouncement = url.startsWith(A16Z_ANNOUNCEMENT_PREFIX);

  let dateText = "";

  if (isA16zCrypto) {
    // For a16zcrypto.com: time element within #wrapper
    // XPath: //*[@id="wrapper"]/div/div[2]/section/div/div[2]/time
    const $time = $("#wrapper time");
    dateText = $time.text().trim();
    if (dateText) {
      return parseA16zCryptoDate(dateText);
    }
  } else if (isA16zAnnouncement) {
    // For a16z.com/announcement/*: div within #wrapper
    // XPath: //*[@id="wrapper"]/div/div[2]/div/div/div[1]/div
    // Look for direct text nodes containing "Posted" without nested content
    $("#wrapper div").each((_, element) => {
      const $el = $(element);
      // Get only the direct text of this element, not children
      const ownText = $el
        .clone()
        .children()
        .remove()
        .end()
        .text()
        .trim();
      if (
        ownText.startsWith("Posted") &&
        ownText.includes(",") &&
        ownText.split("\n")[0].length < 100
      ) {
        // Take only the first line (date line)
        dateText = ownText.split("\n")[0].trim();
        return false; // Break the loop
      }
    });
    if (dateText) {
      return parseA16zDate(dateText);
    }
  } else {
    // For a16z.com/<single_path>/: div within #single-blog-post
    // XPath: //*[@id="single-blog-post"]/div/div/div[2]/div[1]/div
    // Look for direct text nodes containing "Posted"
    $("#single-blog-post div").each((_, element) => {
      const $el = $(element);
      // Get only the direct text of this element, not children
      const ownText = $el
        .clone()
        .children()
        .remove()
        .end()
        .text()
        .trim();
      if (
        ownText.startsWith("Posted") &&
        ownText.includes(",") &&
        ownText.split("\n")[0].length < 100
      ) {
        // Take only the first line (date line)
        dateText = ownText.split("\n")[0].trim();
        return false; // Break the loop
      }
    });
    if (dateText) {
      return parseA16zDate(dateText);
    }
  }

  return ""; // Return empty string if date not found
}
