/**
 * Normalize an author name for consistent filtering and storage.
 * Removes all whitespace and converts to lowercase.
 *
 * @example
 * normalizeAuthor("Paul Graham") // "paulgraham"
 * normalizeAuthor("Marc Andreessen") // "marcandreessen"
 * normalizeAuthor("  Naval  Ravikant  ") // "navalravikant"
 */
export function normalizeAuthor(author: string): string {
  return author.replace(/\s+/g, "").toLowerCase();
}

