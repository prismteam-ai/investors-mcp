import authorXHandles from "@/data/config/author-x-handles.json";

function normalizeAuthorValue(author: string): string {
  return String(author || "").replace(/\s+/g, "").toLowerCase();
}

const authorAliasMap = new Map<string, string[]>();

for (const [authorName, rawHandle] of Object.entries(authorXHandles)) {
  const normalizedAuthor = normalizeAuthorValue(authorName);
  const normalizedHandle = normalizeAuthorValue(rawHandle);
  const group = Array.from(
    new Set([normalizedAuthor, normalizedHandle].filter(Boolean))
  );

  for (const key of group) {
    const existing = authorAliasMap.get(key) || [];
    authorAliasMap.set(key, Array.from(new Set([...existing, ...group])));
  }
}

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
  return normalizeAuthorValue(author);
}

/**
 * Resolve alternate normalized keys for a given author.
 * This lets reads match either the normalized display name or a stored X handle key.
 *
 * @example
 * resolveAuthorAliases("Soofi Safavi") // ["soofisafavi", "ssafavi"]
 * resolveAuthorAliases("ssafavi") // ["soofisafavi", "ssafavi"]
 */
export function resolveAuthorAliases(author: string): string[] {
  const normalized = normalizeAuthorValue(author);
  if (!normalized) return [];
  return authorAliasMap.get(normalized) || [normalized];
}

/**
 * Return the preferred normalized author key for display/reporting.
 * For mapped authors this prefers the normalized display name over the X handle.
 */
export function canonicalizeAuthor(author: string): string {
  const aliases = resolveAuthorAliases(author);
  return aliases[0] || normalizeAuthorValue(author);
}

