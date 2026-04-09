import {
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";
import type { OnboardingSystem } from "@/lib/onboarding/onboardingAgent";

const ONBOARDING_RUNTIME_SETTINGS_KEY = "agent-onboarding-runtime-settings";
const DB_SETTINGS_PATH = `db://automation_settings/${ONBOARDING_RUNTIME_SETTINGS_KEY}`;

export type OnboardingRuntimeAdapterSettings = {
  googleWorkspace: boolean;
  asana: boolean;
  deel: boolean;
};

export type OnboardingRuntimeSettings = {
  version: 1;
  key: string;
  updatedAt: string;
  dryRunOnly: boolean;
  adapters: OnboardingRuntimeAdapterSettings;
};

function normalizeText(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized) return fallback;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function defaultSettingsFromEnv(nowIso = new Date().toISOString()): OnboardingRuntimeSettings {
  return {
    version: 1,
    key: ONBOARDING_RUNTIME_SETTINGS_KEY,
    updatedAt: nowIso,
    dryRunOnly: parseBoolean(process.env.ONBOARDING_DRY_RUN_ONLY, true),
    adapters: {
      googleWorkspace: parseBoolean(process.env.ONBOARDING_GOOGLE_WORKSPACE_ENABLED, true),
      asana: parseBoolean(process.env.ONBOARDING_ASANA_ENABLED, true),
      deel: parseBoolean(process.env.ONBOARDING_DEEL_ENABLED, true),
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeSettings(
  value: unknown,
  nowIso = new Date().toISOString()
): OnboardingRuntimeSettings {
  const fallback = defaultSettingsFromEnv(nowIso);
  const source = asRecord(value);
  const adapters = asRecord(source.adapters);

  return {
    version: 1,
    key: ONBOARDING_RUNTIME_SETTINGS_KEY,
    updatedAt: normalizeText(source.updatedAt) || fallback.updatedAt,
    dryRunOnly:
      typeof source.dryRunOnly === "boolean"
        ? source.dryRunOnly
        : parseBoolean(source.dryRunOnly, fallback.dryRunOnly),
    adapters: {
      googleWorkspace:
        typeof adapters.googleWorkspace === "boolean"
          ? adapters.googleWorkspace
          : parseBoolean(adapters.googleWorkspace, fallback.adapters.googleWorkspace),
      asana:
        typeof adapters.asana === "boolean"
          ? adapters.asana
          : parseBoolean(adapters.asana, fallback.adapters.asana),
      deel:
        typeof adapters.deel === "boolean"
          ? adapters.deel
          : parseBoolean(adapters.deel, fallback.adapters.deel),
    },
  };
}

export function getDefaultOnboardingRuntimeSettings(
  nowIso = new Date().toISOString()
): OnboardingRuntimeSettings {
  return defaultSettingsFromEnv(nowIso);
}

export function listEnabledOnboardingSystems(
  settings: OnboardingRuntimeSettings
): OnboardingSystem[] {
  const systems: OnboardingSystem[] = [];
  if (settings.adapters.googleWorkspace) systems.push("google_workspace");
  if (settings.adapters.asana) systems.push("asana");
  if (settings.adapters.deel) systems.push("deel");
  return systems;
}

export async function loadOnboardingRuntimeSettings(
  nowIso = new Date().toISOString()
): Promise<{ settings: OnboardingRuntimeSettings; persisted: boolean; pathname: string }> {
  if (!isPostgresConfigured()) {
    return {
      settings: getDefaultOnboardingRuntimeSettings(nowIso),
      persisted: false,
      pathname: "env://ONBOARDING_RUNTIME_SETTINGS",
    };
  }

  const raw = await loadAutomationSettingsFromDb(ONBOARDING_RUNTIME_SETTINGS_KEY);
  return {
    settings: normalizeSettings(raw, nowIso),
    persisted: true,
    pathname: DB_SETTINGS_PATH,
  };
}

export async function saveOnboardingRuntimeSettings(params: {
  dryRunOnly?: boolean;
  adapters?: Partial<OnboardingRuntimeAdapterSettings>;
}): Promise<{ settings: OnboardingRuntimeSettings; persisted: boolean; pathname: string }> {
  const nowIso = new Date().toISOString();
  const base = isPostgresConfigured()
    ? (await loadOnboardingRuntimeSettings(nowIso)).settings
    : getDefaultOnboardingRuntimeSettings(nowIso);

  const merged: OnboardingRuntimeSettings = {
    ...base,
    updatedAt: nowIso,
    dryRunOnly:
      typeof params.dryRunOnly === "boolean" ? params.dryRunOnly : base.dryRunOnly,
    adapters: {
      googleWorkspace:
        typeof params.adapters?.googleWorkspace === "boolean"
          ? params.adapters.googleWorkspace
          : base.adapters.googleWorkspace,
      asana:
        typeof params.adapters?.asana === "boolean"
          ? params.adapters.asana
          : base.adapters.asana,
      deel:
        typeof params.adapters?.deel === "boolean"
          ? params.adapters.deel
          : base.adapters.deel,
    },
  };

  const normalized = normalizeSettings(merged, nowIso);

  if (!isPostgresConfigured()) {
    return {
      settings: normalized,
      persisted: false,
      pathname: "env://ONBOARDING_RUNTIME_SETTINGS",
    };
  }

  await saveAutomationSettingsToDb(ONBOARDING_RUNTIME_SETTINGS_KEY, normalized);
  return {
    settings: normalized,
    persisted: true,
    pathname: DB_SETTINGS_PATH,
  };
}
