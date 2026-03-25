import { head, list, put } from "@vercel/blob";
import {
  AUTOMATION_SETTINGS_KEY,
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";

export const MONITOR_SETTINGS_PREFIX = "automation/x-monitor-settings/";
const MONITOR_SETTINGS_CURRENT_PATH = `${MONITOR_SETTINGS_PREFIX}current.json`;
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
const DB_SETTINGS_PATH = `db://automation_settings/${AUTOMATION_SETTINGS_KEY}`;
const MONITOR_ADMIN_DUAL_WRITE_BLOB = /^(1|true|yes|on)$/i.test(
  String(process.env.MONITOR_ADMIN_DUAL_WRITE_BLOB || "")
);

const MINUTES_MIN = 1;
const MINUTES_MAX = 24 * 60;
const BATCH_MIN = 1;
const BATCH_MAX = 20;
const POSTS_MIN = 1;
const POSTS_MAX = 100;
const TOP_K_MIN = 1;
const TOP_K_MAX = 20;
const RESPONSE_TONES_MIN = 3;
const RESPONSE_TONES_MAX = 5;

export const DEFAULT_RESPONSE_TONES = [
  "agree",
  "agree and clarify",
  "agree and provide practical example from Soofi's perspective",
  "disagree",
  "other",
];
export const DEFAULT_DRAFT_RESPONSE_PROMPT =
  "recommend soofi's articles that are most closely related to this post. in addition, draft a few responses to the post based on the content from the given article. use direct sentiment and verbiage from the soofi articles. in the responses, ask a thought provoking question.";

export type MonitorAutomationSettings = {
  version: 1;
  updatedAt: string;
  paused: boolean;
  pollIntervalMinutes: number;
  defaultBatchSize: number;
  defaultMaxPostsPerAuthor: number;
  defaultTopK: number;
  modelId: string;
  responseTones: string[];
  draftResponsePrompt: string;
};

export const DEFAULT_MONITOR_SETTINGS: MonitorAutomationSettings = {
  version: 1,
  updatedAt: "",
  paused: false,
  pollIntervalMinutes: 2,
  defaultBatchSize: 5,
  defaultMaxPostsPerAuthor: 20,
  defaultTopK: 6,
  modelId: process.env.RAG_AUTOREPLY_MODEL || "openai/gpt-4.1-mini",
  responseTones: DEFAULT_RESPONSE_TONES,
  draftResponsePrompt: DEFAULT_DRAFT_RESPONSE_PROMPT,
};

function safeIso(value: unknown, fallback = ""): string {
  const ts = Date.parse(String(value || ""));
  if (Number.isNaN(ts)) return fallback;
  return new Date(ts).toISOString();
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

function cleanText(value: unknown, fallback: string): string {
  const text = String(value ?? "").replace(/\r/g, "").trim();
  return text || fallback;
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = String(value ?? "")
    .replace(/\s+/g, "")
    .toLowerCase();
  if (!text) return fallback;
  if (["1", "true", "yes", "y", "on"].includes(text)) return true;
  if (["0", "false", "no", "n", "off"].includes(text)) return false;
  return fallback;
}

function normalizeResponseTones(value: unknown, fallback: string[]): string[] {
  const rawRows = Array.isArray(value)
    ? value.map((row) => String(row ?? ""))
    : typeof value === "string"
      ? value.split(/\r?\n/)
      : [];

  const deduped: string[] = [];
  const seen = new Set<string>();

  for (const row of rawRows) {
    const cleaned = row.replace(/\r/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(cleaned);
    if (deduped.length >= RESPONSE_TONES_MAX) break;
  }

  if (deduped.length >= RESPONSE_TONES_MIN) {
    return deduped.slice(0, RESPONSE_TONES_MAX);
  }

  for (const fallbackTone of fallback) {
    const cleaned = fallbackTone.replace(/\r/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(cleaned);
    if (deduped.length >= RESPONSE_TONES_MIN) break;
  }

  return deduped.slice(0, RESPONSE_TONES_MAX);
}

function normalizeSettings(input: unknown, fallbackUpdatedAt: string): MonitorAutomationSettings {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const defaults = DEFAULT_MONITOR_SETTINGS;

  return {
    version: 1,
    updatedAt: safeIso(source.updatedAt, fallbackUpdatedAt),
    paused: normalizeBoolean(source.paused, defaults.paused),
    pollIntervalMinutes: clampInt(
      source.pollIntervalMinutes,
      defaults.pollIntervalMinutes,
      MINUTES_MIN,
      MINUTES_MAX
    ),
    defaultBatchSize: clampInt(source.defaultBatchSize, defaults.defaultBatchSize, BATCH_MIN, BATCH_MAX),
    defaultMaxPostsPerAuthor: clampInt(
      source.defaultMaxPostsPerAuthor,
      defaults.defaultMaxPostsPerAuthor,
      POSTS_MIN,
      POSTS_MAX
    ),
    defaultTopK: clampInt(source.defaultTopK, defaults.defaultTopK, TOP_K_MIN, TOP_K_MAX),
    modelId: cleanText(source.modelId, defaults.modelId).slice(0, 120),
    responseTones: normalizeResponseTones(source.responseTones, defaults.responseTones),
    draftResponsePrompt: cleanText(source.draftResponsePrompt, defaults.draftResponsePrompt).slice(
      0,
      4000
    ),
  };
}

export function getDefaultMonitorSettings(): MonitorAutomationSettings {
  return { ...DEFAULT_MONITOR_SETTINGS };
}

async function loadLatestSettingsBlob(): Promise<unknown | null> {
  const response = BLOB_TOKEN
    ? await list({ token: BLOB_TOKEN, prefix: MONITOR_SETTINGS_PREFIX, limit: 1000 })
    : await list({ prefix: MONITOR_SETTINGS_PREFIX, limit: 1000 });
  if (!response.blobs.length) return null;

  const latest = [...response.blobs].sort(
    (a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime()
  )[0];

  const result = await fetch(latest.url, { cache: "no-store" });
  if (!result.ok) return null;
  return await result.json();
}

async function loadSettingsBlobByPath(pathname: string): Promise<unknown | null> {
  let url = "";
  try {
    const metadata = BLOB_TOKEN ? await head(pathname, { token: BLOB_TOKEN }) : await head(pathname);
    url = metadata.url;
  } catch {
    try {
      const metadata = await head(pathname);
      url = metadata.url;
    } catch {
      return null;
    }
  }

  try {
    const result = await fetch(url, { cache: "no-store" });
    if (!result.ok) return null;
    return await result.json();
  } catch {
    return null;
  }
}

async function saveMonitorSettingsToBlob(value: MonitorAutomationSettings): Promise<string> {
  const pathname = `${MONITOR_SETTINGS_PREFIX}${Date.now()}.json`;
  const putOptions = {
    ...(BLOB_TOKEN ? { token: BLOB_TOKEN } : {}),
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  } as const;
  const blob = await put(pathname, JSON.stringify(value), putOptions);
  await put(MONITOR_SETTINGS_CURRENT_PATH, JSON.stringify(value), putOptions);

  return blob.pathname;
}

export async function loadMonitorSettings(): Promise<MonitorAutomationSettings> {
  const nowIso = new Date().toISOString();
  let dbRaw: MonitorAutomationSettings | null = null;
  if (isPostgresConfigured()) {
    try {
      dbRaw = await loadAutomationSettingsFromDb<MonitorAutomationSettings>(AUTOMATION_SETTINGS_KEY);
    } catch (error) {
      console.warn("Failed to load automation settings from Postgres; falling back to Blob.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (dbRaw) {
    return normalizeSettings(dbRaw, nowIso);
  }

  try {
    const raw =
      (await loadSettingsBlobByPath(MONITOR_SETTINGS_CURRENT_PATH)) ||
      (await loadLatestSettingsBlob());
    if (!raw) {
      return normalizeSettings({}, nowIso);
    }
    return normalizeSettings(raw, nowIso);
  } catch {
    return normalizeSettings({}, nowIso);
  }
}

export async function saveMonitorSettings(
  patch: Partial<MonitorAutomationSettings>
): Promise<{ settings: MonitorAutomationSettings; pathname: string }> {
  const current = await loadMonitorSettings();
  const next = normalizeSettings({ ...current, ...patch, updatedAt: new Date().toISOString() }, new Date().toISOString());

  if (isPostgresConfigured()) {
    try {
      await saveAutomationSettingsToDb(AUTOMATION_SETTINGS_KEY, next);
      const pathname = MONITOR_ADMIN_DUAL_WRITE_BLOB
        ? await saveMonitorSettingsToBlob(next)
        : DB_SETTINGS_PATH;
      return { settings: next, pathname };
    } catch (error) {
      console.warn("Failed to save automation settings to Postgres; falling back to Blob.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const pathname = await saveMonitorSettingsToBlob(next);
  return { settings: next, pathname };
}
