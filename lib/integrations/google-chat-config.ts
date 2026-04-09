import type { JsonObject } from "@/lib/db/monitor-admin";
import {
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";

export const GOOGLE_CHAT_AGENT_CONFIG_KEY = "google-chat-agent-config";

let inMemoryAssignedAgentEmail = String(process.env.GOOGLE_CHAT_AGENT_USER_EMAIL || "")
  .trim()
  .toLowerCase();

export type GoogleChatAgentConfig = {
  version: 1;
  key: string;
  updatedAt: string;
  assignedUserEmail: string;
};

export type GoogleChatAgentConfigLoadResult = {
  config: GoogleChatAgentConfig;
  persisted: boolean;
  source: "database" | "runtime" | "environment" | "none";
  envAssignedUserEmail: string;
  dbAssignedUserEmail: string;
};

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeEmail(value: unknown): string {
  return normalizeWhitespace(value).toLowerCase();
}

function defaultConfig(nowIso: string): GoogleChatAgentConfig {
  return {
    version: 1,
    key: GOOGLE_CHAT_AGENT_CONFIG_KEY,
    updatedAt: nowIso,
    assignedUserEmail: "",
  };
}

export function isValidAgentEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(email));
}

export async function loadGoogleChatAgentConfig(
  nowIso = new Date().toISOString()
): Promise<GoogleChatAgentConfigLoadResult> {
  const envAssignedUserEmail = normalizeEmail(process.env.GOOGLE_CHAT_AGENT_USER_EMAIL);
  const fallback = defaultConfig(nowIso);
  if (!isPostgresConfigured()) {
    const runtimeAssignedUserEmail =
      normalizeEmail(inMemoryAssignedAgentEmail) || envAssignedUserEmail || "";
    return {
      config: {
        ...fallback,
        assignedUserEmail: runtimeAssignedUserEmail,
      },
      persisted: false,
      source: runtimeAssignedUserEmail
        ? normalizeEmail(inMemoryAssignedAgentEmail)
          ? "runtime"
          : "environment"
        : "none",
      envAssignedUserEmail,
      dbAssignedUserEmail: "",
    };
  }

  const raw = await loadAutomationSettingsFromDb(GOOGLE_CHAT_AGENT_CONFIG_KEY);
  const source =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const dbAssignedUserEmail = normalizeEmail(source.assignedUserEmail);
  const assignedUserEmail =
    dbAssignedUserEmail ||
    normalizeEmail(inMemoryAssignedAgentEmail) ||
    envAssignedUserEmail ||
    "";

  return {
    config: {
      version: 1,
      key: GOOGLE_CHAT_AGENT_CONFIG_KEY,
      updatedAt: normalizeWhitespace(source.updatedAt) || nowIso,
      assignedUserEmail,
    },
    persisted: true,
    source: dbAssignedUserEmail
      ? "database"
      : normalizeEmail(inMemoryAssignedAgentEmail)
        ? "runtime"
        : envAssignedUserEmail
          ? "environment"
          : "none",
    envAssignedUserEmail,
    dbAssignedUserEmail,
  };
}

export async function saveGoogleChatAgentConfig(email: string): Promise<{
  config: GoogleChatAgentConfig;
  persisted: boolean;
  source: "database" | "runtime";
}> {
  const normalizedEmail = normalizeEmail(email);
  const nowIso = new Date().toISOString();
  inMemoryAssignedAgentEmail = normalizedEmail;

  const config: GoogleChatAgentConfig = {
    version: 1,
    key: GOOGLE_CHAT_AGENT_CONFIG_KEY,
    updatedAt: nowIso,
    assignedUserEmail: normalizedEmail,
  };

  if (!isPostgresConfigured()) {
    return { config, persisted: false, source: "runtime" };
  }

  await saveAutomationSettingsToDb(GOOGLE_CHAT_AGENT_CONFIG_KEY, config as unknown as JsonObject);
  return { config, persisted: true, source: "database" };
}
