import { list, put } from "@vercel/blob";

export const MONITOR_SETTINGS_PREFIX = "automation/x-monitor-settings/";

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

const DEFAULT_SYSTEM_PROMPT =
  "You draft concise, high-signal responses for Soofi Safavi on X. Match his tone: direct, thesis-driven, and practical. Avoid hype and avoid claims not supported by provided context.";

const DEFAULT_PROMPT_TEMPLATE = [
  "Target author: {{targetAuthor}} (@{{targetHandle}})",
  "Target post URL: {{targetPostUrl}}",
  "",
  "Target post text:",
  "{{targetPostText}}",
  "",
  "Relevant Soofi context from RAG:",
  "{{contextBlock}}",
  "",
  "Task:",
  "1) Infer the main theme in the target post.",
  "2) Draft one reply in Soofi's voice (max 700 chars).",
  "3) Keep it useful and specific. No hashtags. No emojis.",
  "4) Return only the drafted reply text.",
].join("\n");

export const DEFAULT_RESPONSE_TONES = [
  "agree",
  "agree and clarify",
  "agree and provide practical example from Soofi's perspective",
  "disagree",
  "other",
];

export type MonitorAutomationSettings = {
  version: 1;
  updatedAt: string;
  pollIntervalMinutes: number;
  defaultBatchSize: number;
  defaultMaxPostsPerAuthor: number;
  defaultTopK: number;
  modelId: string;
  draftSystemPrompt: string;
  draftPromptTemplate: string;
  responseTones: string[];
};

export const DEFAULT_MONITOR_SETTINGS: MonitorAutomationSettings = {
  version: 1,
  updatedAt: "",
  pollIntervalMinutes: 2,
  defaultBatchSize: 5,
  defaultMaxPostsPerAuthor: 20,
  defaultTopK: 6,
  modelId: process.env.RAG_AUTOREPLY_MODEL || "openai/gpt-4.1-mini",
  draftSystemPrompt: DEFAULT_SYSTEM_PROMPT,
  draftPromptTemplate: DEFAULT_PROMPT_TEMPLATE,
  responseTones: DEFAULT_RESPONSE_TONES,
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
    draftSystemPrompt: cleanText(source.draftSystemPrompt, defaults.draftSystemPrompt).slice(0, 4000),
    draftPromptTemplate: cleanText(source.draftPromptTemplate, defaults.draftPromptTemplate).slice(0, 20000),
    responseTones: normalizeResponseTones(source.responseTones, defaults.responseTones),
  };
}

export function getDefaultMonitorSettings(): MonitorAutomationSettings {
  return { ...DEFAULT_MONITOR_SETTINGS };
}

async function loadLatestSettingsBlob(): Promise<unknown | null> {
  const response = await list({ prefix: MONITOR_SETTINGS_PREFIX, limit: 1000 });
  if (!response.blobs.length) return null;

  const latest = [...response.blobs].sort(
    (a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime()
  )[0];

  const result = await fetch(latest.url, { cache: "no-store" });
  if (!result.ok) return null;
  return await result.json();
}

export async function loadMonitorSettings(): Promise<MonitorAutomationSettings> {
  const nowIso = new Date().toISOString();
  try {
    const raw = await loadLatestSettingsBlob();
    if (!raw) {
      return normalizeSettings({}, nowIso);
    }
    return normalizeSettings(raw, nowIso);
  } catch {
    return normalizeSettings({}, nowIso);
  }
}

export function renderMonitorPromptTemplate(
  template: string,
  values: Record<string, string>
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_whole, key) => {
    const value = values[key];
    return typeof value === "string" ? value : "";
  });
}

export async function saveMonitorSettings(
  patch: Partial<MonitorAutomationSettings>
): Promise<{ settings: MonitorAutomationSettings; pathname: string }> {
  const current = await loadMonitorSettings();
  const next = normalizeSettings({ ...current, ...patch, updatedAt: new Date().toISOString() }, new Date().toISOString());

  const pathname = `${MONITOR_SETTINGS_PREFIX}${Date.now()}.json`;
  const blob = await put(pathname, JSON.stringify(next), {
    access: "public",
    addRandomSuffix: false,
    contentType: "application/json",
  });

  return { settings: next, pathname: blob.pathname };
}
