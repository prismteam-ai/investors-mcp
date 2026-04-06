import {
  getDefaultMonitorSettings,
  loadMonitorSettings,
  saveMonitorSettings,
  type MonitorAutomationSettings,
} from "@/lib/automation/monitor-settings";
import { isDashboardAdminAuthorized } from "@/lib/dashboard-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function asInt(value: unknown): number | undefined {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function asFloat(value: unknown): number | undefined {
  const parsed = Number.parseFloat(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = String(value ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (!text) return undefined;
  if (["1", "true", "yes", "y", "on"].includes(text)) return true;
  if (["0", "false", "no", "n", "off"].includes(text)) return false;
  return undefined;
}

function asString(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  return text ? text : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((row) => String(row ?? ""));
}

function toSettingsPatch(body: unknown): Partial<MonitorAutomationSettings> {
  const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  const patch: Partial<MonitorAutomationSettings> = {};

  const paused = asBoolean(source.paused);
  if (paused !== undefined) patch.paused = paused;

  const pollIntervalMinutes = asInt(source.pollIntervalMinutes);
  if (pollIntervalMinutes !== undefined) patch.pollIntervalMinutes = pollIntervalMinutes;

  const defaultBatchSize = asInt(source.defaultBatchSize);
  if (defaultBatchSize !== undefined) patch.defaultBatchSize = defaultBatchSize;

  const defaultMaxPostsPerAuthor = asInt(source.defaultMaxPostsPerAuthor);
  if (defaultMaxPostsPerAuthor !== undefined) {
    patch.defaultMaxPostsPerAuthor = defaultMaxPostsPerAuthor;
  }

  const asanaTaskSimilarityThreshold = asFloat(source.asanaTaskSimilarityThreshold);
  if (asanaTaskSimilarityThreshold !== undefined) {
    patch.asanaTaskSimilarityThreshold = asanaTaskSimilarityThreshold;
  }

  const articleSimilarityThreshold = asFloat(source.articleSimilarityThreshold);
  if (articleSimilarityThreshold !== undefined) {
    patch.articleSimilarityThreshold = articleSimilarityThreshold;
  }

  const modelId = asString(source.modelId);
  if (modelId !== undefined) {
    patch.modelId = modelId;
  }

  const responseConstraints = asStringArray(source.responseConstraints);
  if (responseConstraints !== undefined) {
    patch.responseConstraints = responseConstraints;
  }

  const draftResponsePrompts = asStringArray(source.draftResponsePrompts);
  if (draftResponsePrompts !== undefined) {
    patch.draftResponsePrompts = draftResponsePrompts;
  }

  const draftResponsePrompt = asString(source.draftResponsePrompt);
  if (draftResponsePrompt !== undefined) {
    patch.draftResponsePrompt = draftResponsePrompt;
  }

  return patch;
}

export async function GET(req: Request): Promise<Response> {
  if (!(await isDashboardAdminAuthorized(req))) {
    return jsonResponse(401, {
      error: "unauthorized",
      message: "Missing valid dashboard session or automation token.",
    });
  }

  try {
    const settings = await loadMonitorSettings();
    return jsonResponse(200, {
      ok: true,
      settings,
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "settings-read-failed",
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
    const resetToDefaults = Boolean((body as { resetToDefaults?: boolean })?.resetToDefaults);

    const patch = resetToDefaults ? getDefaultMonitorSettings() : toSettingsPatch(body);
    const saved = await saveMonitorSettings(patch);

    return jsonResponse(200, {
      ok: true,
      settings: saved.settings,
      settingsPath: saved.pathname,
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "settings-write-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
