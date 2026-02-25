import { put, del } from "@vercel/blob";

/**
 * The result of uploading a JSON document to Vercel Blob storage.
 */
export interface PutBlobJsonResult {
    /** The unique pathname of the blob (use as blobKey / vector id) */
    pathname: string;
    /** The public URL to access the blob */
    url: string;
    /** The download URL for the blob */
    downloadUrl: string;
}

/**
 * Upload a JSON document to Vercel Blob storage.
 *
 * Uses `addRandomSuffix: true` to ensure unique pathnames and avoid overwrites.
 * Blobs are treated as immutable per Vercel best practices.
 *
 * @param basePath - The base pathname for the blob (e.g., "investors/paulgraham/paragraph")
 * @param data - The JSON-serializable data to store
 * @returns The blob pathname, URL, and download URL
 * @throws Error if the upload fails
 *
 * @example
 * const result = await putBlobJson("investors/paulgraham/paragraph", {
 *   title: "How to Get Startup Ideas",
 *   content: "The way to get startup ideas is...",
 *   author: "Paul Graham",
 * });
 * console.log(result.pathname); // "investors/paulgraham/paragraph-abc123.json"
 */
export async function putBlobJson<T>(
    basePath: string,
    data: T
): Promise<PutBlobJsonResult> {
    const pathname = basePath.endsWith(".json") ? basePath : `${basePath}.json`;

    const jsonContent = JSON.stringify(data);

    const blob = await put(pathname, jsonContent, {
        access: "public",
        addRandomSuffix: true,
        contentType: "application/json",
    });

    return {
        pathname: blob.pathname,
        url: blob.url,
        downloadUrl: blob.downloadUrl,
    };
}

/**
 * Delete a blob from Vercel Blob storage.
 *
 * @param urlOrPathname - The URL or pathname of the blob to delete
 */
export async function deleteBlobJson(urlOrPathname: string): Promise<void> {
    await del(urlOrPathname);
}

