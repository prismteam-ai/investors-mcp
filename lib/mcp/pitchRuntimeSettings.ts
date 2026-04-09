import {
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";

const PITCH_RUNTIME_SETTINGS_KEY = "agent-capability-pitch-runtime-settings";
const DEFAULT_PITCH_RUNTIME_MODEL = "openai/gpt-5.4-mini";
const DB_SETTINGS_PATH = `db://automation_settings/${PITCH_RUNTIME_SETTINGS_KEY}`;

export const PITCH_RUNTIME_MODEL_OPTIONS = [
  "openai/gpt-5.4",
  "openai/gpt-5.4-mini",
  "openai/gpt-5.4-nano",
  "openai/gpt-5",
  "openai/gpt-5-mini",
  "openai/gpt-5-nano",
  "openai/gpt-4.1",
  "openai/gpt-4.1-mini",
  "openai/gpt-4o",
  "openai/gpt-4o-mini",
  "openai/o3",
  "openai/o4-mini",
] as const;

export type PitchRuntimeSettings = {
  version: 1;
  key: string;
  updatedAt: string;
  modelId: string;
};

function normalizeText(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveDefaultModelId(): string {
  const envModel = normalizeText(process.env.AGENT_CAPABILITY_PITCH_MODEL);
  return envModel || DEFAULT_PITCH_RUNTIME_MODEL;
}

function normalizeSettings(value: unknown, nowIso = new Date().toISOString()): PitchRuntimeSettings {
  const source =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const modelId = normalizeText(source.modelId).slice(0, 120) || resolveDefaultModelId();
  return {
    version: 1,
    key: PITCH_RUNTIME_SETTINGS_KEY,
    updatedAt: normalizeText(source.updatedAt) || nowIso,
    modelId,
  };
}

export function getDefaultPitchRuntimeSettings(
  nowIso = new Date().toISOString()
): PitchRuntimeSettings {
  return {
    version: 1,
    key: PITCH_RUNTIME_SETTINGS_KEY,
    updatedAt: nowIso,
    modelId: resolveDefaultModelId(),
  };
}

export async function loadPitchRuntimeSettings(
  nowIso = new Date().toISOString()
): Promise<{ settings: PitchRuntimeSettings; persisted: boolean; pathname: string }> {
  if (!isPostgresConfigured()) {
    return {
      settings: getDefaultPitchRuntimeSettings(nowIso),
      persisted: false,
      pathname: `env://AGENT_CAPABILITY_PITCH_MODEL`,
    };
  }
  const raw = await loadAutomationSettingsFromDb(PITCH_RUNTIME_SETTINGS_KEY);
  return {
    settings: normalizeSettings(raw, nowIso),
    persisted: true,
    pathname: DB_SETTINGS_PATH,
  };
}

export async function savePitchRuntimeSettings(params: {
  modelId: string;
}): Promise<{ settings: PitchRuntimeSettings; persisted: boolean; pathname: string }> {
  const normalized = normalizeSettings(
    { modelId: params.modelId, updatedAt: new Date().toISOString() },
    new Date().toISOString()
  );
  if (!isPostgresConfigured()) {
    return {
      settings: normalized,
      persisted: false,
      pathname: `env://AGENT_CAPABILITY_PITCH_MODEL`,
    };
  }
  await saveAutomationSettingsToDb(PITCH_RUNTIME_SETTINGS_KEY, normalized);
  return {
    settings: normalized,
    persisted: true,
    pathname: DB_SETTINGS_PATH,
  };
}
