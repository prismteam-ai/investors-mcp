import {
  getDefaultMonitorSettings,
  loadMonitorSettings,
  saveMonitorSettings,
  type MonitorAutomationSettings,
} from "@/lib/automation/monitor-settings";
import { isAutomationAuthorized } from "@/lib/automation/auth";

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

function asText(value: unknown): string | undefined {
  const text = String(value ?? "").replace(/\r/g, "").trim();
  return text.length > 0 ? text : undefined;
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

function asToneList(value: unknown): string[] | undefined {
  const rawRows = Array.isArray(value)
    ? value.map((row) => String(row ?? ""))
    : typeof value === "string"
      ? value.split(/\r?\n/)
      : [];

  if (!rawRows.length) return undefined;

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const row of rawRows) {
    const cleaned = String(row).replace(/\r/g, "").replace(/\s+/g, " ").trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(cleaned);
  }

  return deduped.length ? deduped : undefined;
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

  const defaultTopK = asInt(source.defaultTopK);
  if (defaultTopK !== undefined) patch.defaultTopK = defaultTopK;

  const modelId = asText(source.modelId);
  if (modelId !== undefined) patch.modelId = modelId;

  const draftSystemPrompt = asText(source.draftSystemPrompt);
  if (draftSystemPrompt !== undefined) patch.draftSystemPrompt = draftSystemPrompt;

  const draftPromptTemplate = asText(source.draftPromptTemplate);
  if (draftPromptTemplate !== undefined) patch.draftPromptTemplate = draftPromptTemplate;

  const responseTones = asToneList(source.responseTones);
  if (responseTones !== undefined) patch.responseTones = responseTones;

  return patch;
}

export async function GET(req: Request): Promise<Response> {
  if (!isAutomationAuthorized(req)) {
    return jsonResponse(401, {
      error: "unauthorized",
      message:
        "Missing or invalid automation token. Provide Authorization: Bearer <AUTOMATION_TRIGGER_TOKEN> or CRON_SECRET.",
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
  if (!isAutomationAuthorized(req)) {
    return jsonResponse(401, {
      error: "unauthorized",
      message:
        "Missing or invalid automation token. Provide Authorization: Bearer <AUTOMATION_TRIGGER_TOKEN> or CRON_SECRET.",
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
      settingsBlobPath: saved.pathname,
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "settings-write-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
