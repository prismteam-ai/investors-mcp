/**
 * Parse a comma-separated author string into an array of individual author names.
 *
 * Handles various formats:
 * - Single author: "Ali Yahya" -> ["Ali Yahya"]
 * - Two authors: "Guy Wuollet and Ali Yahya" -> ["Guy Wuollet", "Ali Yahya"]
 * - Multiple authors with Oxford comma: "A, B, and C" -> ["A", "B", "C"]
 *
 * @example
 * parseAuthors("Ali Yahya") // ["Ali Yahya"]
 * parseAuthors("Guy Wuollet and Ali Yahya") // ["Guy Wuollet", "Ali Yahya"]
 * parseAuthors("A, B, C, and D") // ["A", "B", "C", "D"]
 */
export function parseAuthors(authorsStr: string): string[] {
  if (!authorsStr) {
    return [];
  }

  // Replace ", and " with a unique delimiter to handle Oxford comma
  const normalized = authorsStr.replace(/, and /g, "|||");

  // Split by " and " to separate authors in "A and B" format
  const parts = normalized.split(" and ");

  const authors: string[] = [];

  for (const part of parts) {
    // Each part may contain authors separated by ||| (from ", and " replacement)
    const subParts = part.split("|||");
    for (const subPart of subParts) {
      // Also split by remaining commas for lists like "A, B, C"
      const commaSplit = subPart.split(", ");
      for (const author of commaSplit) {
        const trimmed = author.trim();
        if (trimmed) {
          authors.push(trimmed);
        }
      }
    }
  }

  return authors;
}
