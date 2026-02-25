import { head } from "@vercel/blob";

/**
 * Fetch JSON content from Vercel Blob storage using the blob key/URL.
 *
 * @param blobKey - The blob key or full URL to fetch
 * @returns The parsed JSON content from the blob
 * @throws Error if the blob cannot be fetched or parsed
 */
export async function getBlobJson<T = unknown>(blobKey: string): Promise<T> {
  // If blobKey is already a full URL, use it directly
  // Otherwise, we need to get the blob info first to get the download URL
  let downloadUrl: string;

  if (blobKey.startsWith("http://") || blobKey.startsWith("https://")) {
    downloadUrl = blobKey;
  } else {
    // Get blob metadata which includes the download URL
    const blobInfo = await head(blobKey);
    downloadUrl = blobInfo.url;
  }

  // Fetch the actual content
  const response = await fetch(downloadUrl);

  if (!response.ok) {
    throw new Error(
      `Failed to fetch blob content: ${response.status} ${response.statusText}`
    );
  }

  const json = await response.json();
  return json as T;
}

/**
 * Fetch multiple blobs in parallel with bounded concurrency.
 *
 * @param blobKeys - Array of blob keys/URLs to fetch
 * @param concurrency - Maximum number of concurrent fetches (default: 5)
 * @returns Array of results in the same order as input keys
 */
export async function getBlobJsonBatch<T = unknown>(
  blobKeys: string[],
  concurrency = 5
): Promise<Array<{ key: string; data: T | null; error?: string }>> {
  const results: Array<{ key: string; data: T | null; error?: string }> = [];

  // Process in batches to avoid overwhelming the server
  for (let i = 0; i < blobKeys.length; i += concurrency) {
    const batch = blobKeys.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(async (key) => {
        try {
          const data = await getBlobJson<T>(key);
          return { key, data };
        } catch (error) {
          return {
            key,
            data: null,
            error: error instanceof Error ? error.message : "Unknown error",
          };
        }
      })
    );
    results.push(...batchResults);
  }

  return results;
}

