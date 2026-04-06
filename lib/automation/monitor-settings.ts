import {
  AUTOMATION_SETTINGS_KEY,
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";

const DB_SETTINGS_PATH = `db://automation_settings/${AUTOMATION_SETTINGS_KEY}`;

const MINUTES_MIN = 1;
const MINUTES_MAX = 24 * 60;
const BATCH_MIN = 1;
const BATCH_MAX = 20;
const POSTS_MIN = 1;
const POSTS_MAX = 100;
const TOP_K_MIN = 1;
const TOP_K_MAX = 20;
const ARTICLE_SIMILARITY_THRESHOLD_MIN = 0;
const ARTICLE_SIMILARITY_THRESHOLD_MAX = 1;
const RESPONSE_TONES_MIN = 3;
const RESPONSE_TONES_MAX = 5;
const RESPONSE_CONSTRAINTS_MAX = 8;

export const DEFAULT_RESPONSE_TONES = [
  "agree",
  "agree and clarify",
  "agree and provide practical example from Soofi's perspective",
  "disagree",
  "other",
];
export const DEFAULT_DRAFT_RESPONSE_PROMPT =
  "recommend soofi's articles that are most closely related to this post. in addition, draft a few responses to the post based on the content from the given article. use direct sentiment and verbiage from the soofi articles. in the responses, ask a thought provoking question.";
export const DEFAULT_RESPONSE_CONSTRAINTS = [
  "Maximum of 280 characters.",
  "Use short, simple sentences.",
  "Use word selection and vocabulary consistent with the matched article.",
  "Maintain a professional, non-confrontational tone.",
];
export const DRAFT_RESPONSE_PROMPT_SLOTS = 4;

export type MonitorAutomationSettings = {
  version: 1;
  updatedAt: string;
  paused: boolean;
  pollIntervalMinutes: number;
  defaultBatchSize: number;
  defaultMaxPostsPerAuthor: number;
  defaultTopK: number;
  asanaTaskSimilarityThreshold: number;
  articleSimilarityThreshold: number;
  modelId: string;
  responseTones: string[];
  responseConstraints: string[];
  draftResponsePrompts: string[];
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
  asanaTaskSimilarityThreshold: 0,
  articleSimilarityThreshold: 0.7,
  modelId: process.env.RAG_AUTOREPLY_MODEL || "openai/gpt-4.1-mini",
  responseTones: DEFAULT_RESPONSE_TONES,
  responseConstraints: DEFAULT_RESPONSE_CONSTRAINTS,
  draftResponsePrompts: [DEFAULT_DRAFT_RESPONSE_PROMPT, "", "", ""],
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

function clampFloat(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number.parseFloat(String(value ?? ""));
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return Math.round(parsed * 10_000) / 10_000;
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

function normalizeDraftResponsePrompts(value: unknown, fallback: string[]): string[] {
  const rawRows = Array.isArray(value)
    ? value.map((row) => String(row ?? ""))
    : typeof value === "string"
      ? [value]
      : [];

  const prompts = Array.from({ length: DRAFT_RESPONSE_PROMPT_SLOTS }, (_, index) => {
    const sourceValue = rawRows[index] ?? fallback[index] ?? "";
    return String(sourceValue).replace(/\r/g, "").trim().slice(0, 4000);
  });

  if (!prompts.some((prompt) => prompt)) {
    prompts[0] = fallback[0] || DEFAULT_DRAFT_RESPONSE_PROMPT;
  }

  return prompts;
}

function normalizeResponseConstraints(value: unknown, fallback: string[]): string[] {
  const rawRows = Array.isArray(value)
    ? value.map((row) => String(row ?? ""))
    : typeof value === "string"
      ? value.split(/\r?\n/)
      : [];

  const deduped: string[] = [];
  const seen = new Set<string>();

  for (const row of rawRows) {
    const cleaned = row.replace(/\r/g, "").replace(/\s+/g, " ").trim().slice(0, 240);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(cleaned);
    if (deduped.length >= RESPONSE_CONSTRAINTS_MAX) break;
  }

  if (deduped.length > 0) {
    return deduped.slice(0, RESPONSE_CONSTRAINTS_MAX);
  }

  return fallback.slice(0, RESPONSE_CONSTRAINTS_MAX);
}

function normalizeSettings(input: unknown, fallbackUpdatedAt: string): MonitorAutomationSettings {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const defaults = DEFAULT_MONITOR_SETTINGS;
  const draftResponsePrompts = normalizeDraftResponsePrompts(source.draftResponsePrompts, [
    cleanText(source.draftResponsePrompt, defaults.draftResponsePrompt),
    ...defaults.draftResponsePrompts.slice(1),
  ]);
  const primaryDraftResponsePrompt =
    draftResponsePrompts.find((prompt) => prompt.trim()) || defaults.draftResponsePrompt;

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
    asanaTaskSimilarityThreshold: clampFloat(
      source.asanaTaskSimilarityThreshold,
      defaults.asanaTaskSimilarityThreshold,
      ARTICLE_SIMILARITY_THRESHOLD_MIN,
      ARTICLE_SIMILARITY_THRESHOLD_MAX
    ),
    articleSimilarityThreshold: clampFloat(
      source.articleSimilarityThreshold,
      defaults.articleSimilarityThreshold,
      ARTICLE_SIMILARITY_THRESHOLD_MIN,
      ARTICLE_SIMILARITY_THRESHOLD_MAX
    ),
    modelId: cleanText(source.modelId, defaults.modelId).slice(0, 120),
    responseTones: normalizeResponseTones(source.responseTones, defaults.responseTones),
    responseConstraints: normalizeResponseConstraints(
      source.responseConstraints,
      defaults.responseConstraints
    ),
    draftResponsePrompts,
    draftResponsePrompt: primaryDraftResponsePrompt,
  };
}

function ensurePostgresConfigured(): void {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Automation settings are Postgres-backed. Set POSTGRES_URL_NON_POOLING, DATABASE_URL_UNPOOLED, POSTGRES_URL, or DATABASE_URL."
    );
  }
}

export function getDefaultMonitorSettings(): MonitorAutomationSettings {
  return { ...DEFAULT_MONITOR_SETTINGS };
}

export async function loadMonitorSettings(): Promise<MonitorAutomationSettings> {
  ensurePostgresConfigured();
  const nowIso = new Date().toISOString();
  const dbRaw = await loadAutomationSettingsFromDb<MonitorAutomationSettings>(AUTOMATION_SETTINGS_KEY);
  return normalizeSettings(dbRaw || {}, nowIso);
}

export async function saveMonitorSettings(
  patch: Partial<MonitorAutomationSettings>
): Promise<{ settings: MonitorAutomationSettings; pathname: string }> {
  ensurePostgresConfigured();
  const current = await loadMonitorSettings();
  const next = normalizeSettings({ ...current, ...patch, updatedAt: new Date().toISOString() }, new Date().toISOString());
  await saveAutomationSettingsToDb(AUTOMATION_SETTINGS_KEY, next);
  return { settings: next, pathname: DB_SETTINGS_PATH };
}
