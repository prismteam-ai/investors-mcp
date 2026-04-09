import {
  addManagedWatchAuthor,
  loadManagedWatchAuthors,
  updateManagedWatchAuthor,
} from "@/lib/automation/watchlist";
import { isDashboardAdminAuthorized } from "@/lib/dashboard-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseOptionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return undefined;
  if (["1", "true", "yes", "y"].includes(normalized)) return true;
  if (["0", "false", "no", "n"].includes(normalized)) return false;
  return undefined;
}

function parseBodyToEntry(body: unknown): {
  id: string;
  originalHandle: string;
  author: string;
  handle: string;
  company: string;
  companyHandle: string;
  isActive?: boolean;
} {
  const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  return {
    id: normalizeWhitespace(source.id),
    originalHandle: normalizeWhitespace(source.originalHandle),
    author: normalizeWhitespace(source.author),
    handle: normalizeWhitespace(source.handle),
    company: normalizeWhitespace(source.company),
    companyHandle: normalizeWhitespace(source.companyHandle),
    isActive: parseOptionalBoolean(source.isActive),
  };
}

export async function GET(req: Request): Promise<Response> {
  if (!(await isDashboardAdminAuthorized(req))) {
    return jsonResponse(401, {
      error: "unauthorized",
      message: "Missing valid dashboard session or automation token.",
    });
  }

  try {
    const authors = await loadManagedWatchAuthors();
    return jsonResponse(200, {
      ok: true,
      authors,
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "watchlist-read-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function POST(req: Request): Promise<Response> {
  if (!(await isDashboardAdminAuthorized(req))) {
    return jsonResponse(401, {
      error: "unauthorized",
      message: "Missing valid dashboard session or automation token.",
    });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const entry = parseBodyToEntry(body);
    const result = await addManagedWatchAuthor(entry);

    return jsonResponse(200, {
      ok: true,
      added: result.added,
      authors: result.authors,
      watchlistPath: result.pathname,
    });
  } catch (error) {
    return jsonResponse(400, {
      error: "watchlist-write-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function PATCH(req: Request): Promise<Response> {
  if (!(await isDashboardAdminAuthorized(req))) {
    return jsonResponse(401, {
      error: "unauthorized",
      message: "Missing valid dashboard session or automation token.",
    });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const entry = parseBodyToEntry(body);
    const result = await updateManagedWatchAuthor(entry);

    return jsonResponse(200, {
      ok: true,
      updated: result.updated,
      authors: result.authors,
      watchlistPath: result.pathname,
    });
  } catch (error) {
    return jsonResponse(400, {
      error: "watchlist-update-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
