import { isDashboardAdminAuthorized } from "@/lib/dashboard-auth";
import { isPostgresConfigured } from "@/lib/db/postgres";
import {
  loadOnboardingRuntimeSettings,
  saveOnboardingRuntimeSettings,
  type OnboardingRuntimeSettings,
} from "@/lib/onboarding/runtimeSettings";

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

function parseBoolean(value: unknown, fallback: boolean): boolean {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return fallback;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function hasVercelOidcContext(): boolean {
  return Boolean(
    normalizeWhitespace(process.env.VERCEL_OIDC_TOKEN) ||
      normalizeWhitespace(process.env.VERCEL) ||
      normalizeWhitespace(process.env.VERCEL_ENV) ||
      normalizeWhitespace(process.env.VERCEL_URL)
  );
}

function summarizeOnboardingChatServiceAccountMode(): {
  configured: boolean;
  mode: "json" | "split" | "none";
} {
  const jsonRaw = normalizeWhitespace(process.env.ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_JSON);
  if (jsonRaw) return { configured: true, mode: "json" };

  const email = normalizeWhitespace(process.env.ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_EMAIL || "");
  const privateKey = normalizeWhitespace(
    process.env.ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_PRIVATE_KEY || ""
  );
  if (email && privateKey) return { configured: true, mode: "split" };
  return { configured: false, mode: "none" };
}

function summarizeWorkspaceServiceAccountMode(): {
  configured: boolean;
  mode: "json" | "split" | "none";
} {
  const jsonRaw = normalizeWhitespace(
    process.env.ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_JSON
  );
  if (jsonRaw) return { configured: true, mode: "json" };

  const email = normalizeWhitespace(
    process.env.ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_EMAIL || ""
  );
  const privateKey = normalizeWhitespace(
    process.env.ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_PRIVATE_KEY || ""
  );
  if (email && privateKey) return { configured: true, mode: "split" };
  return { configured: false, mode: "none" };
}

function summarizeEnvironment(runtimeSettings: OnboardingRuntimeSettings) {
  const production = process.env.NODE_ENV === "production";
  const webhookTokenConfigured = Boolean(
    normalizeWhitespace(process.env.ONBOARDING_GOOGLE_CHAT_WEBHOOK_TOKEN)
  );
  const webhookRequirementSatisfied = production ? webhookTokenConfigured : true;

  const onboardingChatServiceAccount = summarizeOnboardingChatServiceAccountMode();
  const workspaceServiceAccount = summarizeWorkspaceServiceAccountMode();
  const workspaceAdminSubjectConfigured = Boolean(
    normalizeWhitespace(
      process.env.ONBOARDING_GOOGLE_WORKSPACE_ADMIN_SUBJECT ||
        process.env.ONBOARDING_GOOGLE_WORKSPACE_ADMIN_EMAIL
    )
  );

  const aiGatewayApiKeyConfigured = Boolean(normalizeWhitespace(process.env.AI_GATEWAY_API_KEY));
  const aiGatewayOidcConfigured = hasVercelOidcContext();
  const aiGatewayAuthConfigured = aiGatewayApiKeyConfigured || aiGatewayOidcConfigured;

  const ragIngestEnabled = parseBoolean(process.env.ONBOARDING_BRAIN_DUMP_RAG_ENABLED, true);
  const blobWriteConfigured = Boolean(normalizeWhitespace(process.env.BLOB_READ_WRITE_TOKEN));
  const upstashVectorUrlConfigured = Boolean(
    normalizeWhitespace(process.env.UPSTASH_VECTOR_REST_URL)
  );
  const upstashVectorTokenConfigured = Boolean(
    normalizeWhitespace(process.env.UPSTASH_VECTOR_REST_TOKEN)
  );
  const upstashVectorConfigured = upstashVectorUrlConfigured && upstashVectorTokenConfigured;
  const ragIngestConfigured =
    ragIngestEnabled &&
    blobWriteConfigured &&
    upstashVectorConfigured &&
    aiGatewayAuthConfigured;

  const onboardingChatAppName = normalizeWhitespace(process.env.ONBOARDING_GOOGLE_CHAT_APP_NAME);
  const onboardingChatAppAvatarUrl = normalizeWhitespace(
    process.env.ONBOARDING_GOOGLE_CHAT_APP_AVATAR_URL
  );

  const blockingIssues: string[] = [];
  if (!webhookRequirementSatisfied) {
    blockingIssues.push(
      "ONBOARDING_GOOGLE_CHAT_WEBHOOK_TOKEN is required in production for the dedicated onboarding app."
    );
  }

  if (!runtimeSettings.dryRunOnly && runtimeSettings.adapters.googleWorkspace) {
    if (!workspaceServiceAccount.configured) {
      blockingIssues.push(
        "Google Workspace live provisioning requires ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_JSON (or split key vars)."
      );
    }
    if (!workspaceAdminSubjectConfigured) {
      blockingIssues.push(
        "Google Workspace live provisioning requires ONBOARDING_GOOGLE_WORKSPACE_ADMIN_SUBJECT (or ONBOARDING_GOOGLE_WORKSPACE_ADMIN_EMAIL)."
      );
    }
  }

  if (!runtimeSettings.dryRunOnly && runtimeSettings.adapters.asana) {
    if (!normalizeWhitespace(process.env.ONBOARDING_ASANA_WEBHOOK_URL)) {
      blockingIssues.push(
        "Asana live provisioning requires ONBOARDING_ASANA_WEBHOOK_URL."
      );
    }
  }

  if (!runtimeSettings.dryRunOnly && runtimeSettings.adapters.deel) {
    if (!normalizeWhitespace(process.env.ONBOARDING_DEEL_WEBHOOK_URL)) {
      blockingIssues.push(
        "Deel live provisioning requires ONBOARDING_DEEL_WEBHOOK_URL."
      );
    }
  }

  const warnings: string[] = [];
  if (!isPostgresConfigured()) {
    warnings.push("Postgres is not configured. Onboarding sessions and runtime settings will not persist.");
  }
  if (!onboardingChatServiceAccount.configured) {
    warnings.push(
      "ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_* is not configured. Keep this app isolated from Pitch by using onboarding-specific credentials."
    );
  }
  if (!onboardingChatAppName) {
    warnings.push(
      "ONBOARDING_GOOGLE_CHAT_APP_NAME is not set. Set it to the dedicated onboarding app display name."
    );
  }
  if (!onboardingChatAppAvatarUrl) {
    warnings.push(
      "ONBOARDING_GOOGLE_CHAT_APP_AVATAR_URL is not set. Track the dedicated onboarding app avatar URL for ops visibility."
    );
  }
  if (runtimeSettings.adapters.googleWorkspace && !workspaceServiceAccount.configured) {
    warnings.push(
      "Google Workspace adapter is enabled, but onboarding workspace credentials are missing."
    );
  }
  if (runtimeSettings.adapters.googleWorkspace && !workspaceAdminSubjectConfigured) {
    warnings.push(
      "Google Workspace adapter is enabled, but ONBOARDING_GOOGLE_WORKSPACE_ADMIN_SUBJECT is missing."
    );
  }
  if (ragIngestEnabled && !blobWriteConfigured) {
    warnings.push("BLOB_READ_WRITE_TOKEN is missing. Onboarding brain dumps cannot be persisted.");
  }
  if (ragIngestEnabled && !upstashVectorConfigured) {
    warnings.push(
      "UPSTASH_VECTOR_REST_URL and/or UPSTASH_VECTOR_REST_TOKEN are missing. Onboarding brain dumps cannot be indexed."
    );
  }
  if (ragIngestEnabled && !aiGatewayAuthConfigured) {
    warnings.push("AI Gateway authentication is missing. Embeddings for onboarding brain dumps cannot run.");
  }

  return {
    endpointPath: "/api/integrations/google-chat/onboarding",
    environment: process.env.NODE_ENV || "unknown",
    agentCoreReady: blockingIssues.length === 0,
    blockingIssues,
    warnings,
    webhookTokenConfigured,
    webhookTokenRequiredInProduction: true,
    webhookRequirementSatisfied,
    postgresConfigured: isPostgresConfigured(),
    sessionPersistenceEnabled: isPostgresConfigured(),
    googleChatServiceAccountConfigured: onboardingChatServiceAccount.configured,
    googleChatServiceAccountMode: onboardingChatServiceAccount.mode,
    workspaceServiceAccountConfigured: workspaceServiceAccount.configured,
    workspaceServiceAccountMode: workspaceServiceAccount.mode,
    workspaceAdminSubjectConfigured,
    dryRunOnly: runtimeSettings.dryRunOnly,
    adapters: {
      googleWorkspace: runtimeSettings.adapters.googleWorkspace,
      asana: runtimeSettings.adapters.asana,
      deel: runtimeSettings.adapters.deel,
    },
    ragIngestEnabled,
    ragIngestConfigured,
    blobWriteConfigured,
    upstashVectorConfigured,
    upstashVectorUrlConfigured,
    upstashVectorTokenConfigured,
    aiGatewayAuthConfigured,
    onboardingChatAppName,
    onboardingChatAppAvatarUrl,
    onboardingChatAppIdentityConfigured: Boolean(onboardingChatAppName && onboardingChatAppAvatarUrl),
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
    const runtimeSettings = await loadOnboardingRuntimeSettings();
    const env = summarizeEnvironment(runtimeSettings.settings);
    return jsonResponse(200, {
      ok: true,
      runtimeSettings: {
        ...runtimeSettings.settings,
        persisted: runtimeSettings.persisted,
        settingsPath: runtimeSettings.pathname,
      },
      requirements: {
        ...env,
        runtimeSettingsPersisted: runtimeSettings.persisted,
        runtimeSettingsPath: runtimeSettings.pathname,
      },
      commands: ["/help", "/status", "/approve <action-id|all>", "/reject <action-id|all> [reason]", "/reset"],
      supportedSystems: ["google_workspace", "asana", "deel"],
      notes: [
        "Google Workspace adapter supports live Admin SDK provisioning when dry-run is disabled and onboarding-specific credentials are configured.",
        "Asana and Deel adapters are webhook-backed for deterministic integration with your internal automation systems.",
        "Approval gates are required before execution.",
      ],
      setupInstructions: {
        oneTime: [
          {
            title: "Bootstrap platform Terraform foundation (first agent only)",
            details:
              "Run infra/terraform/platform-foundation to create a dedicated Terraform deployer service account, enable required project APIs, and standardize IAM conventions before provisioning agents.",
          },
          {
            title: "Remove temporary elevated runtime SA grants",
            details:
              "After Terraform deployer cutover, revoke bootstrap roles such as serviceUsageAdmin/serviceAccountAdmin from runtime service accounts (for example, media-reader bot identities).",
          },
          {
            title: "Review Workspace delegation guidance",
            details:
              "Use Google's official guidance for service account delegation and scope hygiene.",
            linkLabel: "Google Workspace Admin help",
            linkUrl: "https://support.google.com/a/answer/162106?hl=en",
          },
        ],
        perAgent: [
          {
            title: "Use shared LLM intent template in the agent route",
            details:
              "For every new chat agent route, resolve user intent with lib/google-chat/agentRouteTemplate.ts (resolveSharedAgentIntent) so free-form prompts are interpreted probabilistically and consistently across agents.",
          },
          {
            title: "Implement required-data question loop",
            details:
              "Define each agent's required fields and ask targeted follow-up questions for missing fields on every turn. Reuse lib/google-chat/requiredData.ts for consistent conversational prompts.",
          },
          {
            title: "Create a dedicated GCP project via IaC",
            details:
              "Run infra/terraform/agent-project-bootstrap to create a new project for each additional agent (Pitch, Onboarding, Recruiting, etc.) before provisioning that agent's resources. Set project_admin_members so human operators can immediately access the new project in Cloud Console.",
          },
          {
            title: "Provision agent-specific resources via Terraform",
            details:
              "For each new agent (Pitch, Onboarding, Recruiting, etc.), provision its dedicated service account and runtime configuration. You can store runtime values in environment variables now and move to Secret Manager later.",
          },
          {
            title: "Create a dedicated Google Chat app identity",
            details:
              "Configure app name, avatar, description, and interaction settings for this specific agent in Chat API configuration.",
            linkLabel: "Configure the Chat app",
            linkUrl: "https://developers.google.com/workspace/chat/configure-chat-api",
          },
          {
            title: "Set this agent's webhook endpoint and token",
            details:
              "Point the app webhook to /api/integrations/google-chat/onboarding and set ONBOARDING_GOOGLE_CHAT_WEBHOOK_TOKEN.",
          },
          {
            title: "Set onboarding app identity env vars",
            details:
              "Set ONBOARDING_GOOGLE_CHAT_APP_NAME and ONBOARDING_GOOGLE_CHAT_APP_AVATAR_URL so operations can verify which app is active.",
          },
          {
            title: "Configure onboarding credentials and integration webhooks",
            details:
              "Set ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_JSON, ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_JSON, ONBOARDING_GOOGLE_WORKSPACE_ADMIN_SUBJECT, ONBOARDING_ASANA_WEBHOOK_URL, and ONBOARDING_DEEL_WEBHOOK_URL.",
          },
          {
            title: "Grant Workspace domain-wide delegation for this agent",
            details:
              "If the agent uses a dedicated service account (recommended), add domain-wide delegation for that service account client ID and required Admin SDK scopes.",
            linkLabel: "Google Admin: Domain-wide Delegation",
            linkUrl: "https://admin.google.com/ac/owl/domainwidedelegation",
          },
        ],
      },
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "onboarding-agent-read-failed",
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

  let body: unknown = {};
  try {
    body = await req.json().catch(() => ({}));
  } catch {
    body = {};
  }

  const payload = asRecord(body);
  const adaptersPayload = asRecord(payload.adapters);

  try {
    const saved = await saveOnboardingRuntimeSettings({
      dryRunOnly:
        typeof payload.dryRunOnly === "boolean" ? payload.dryRunOnly : undefined,
      adapters: {
        googleWorkspace:
          typeof adaptersPayload.googleWorkspace === "boolean"
            ? adaptersPayload.googleWorkspace
            : undefined,
        asana: typeof adaptersPayload.asana === "boolean" ? adaptersPayload.asana : undefined,
        deel: typeof adaptersPayload.deel === "boolean" ? adaptersPayload.deel : undefined,
      },
    });

    const env = summarizeEnvironment(saved.settings);

    return jsonResponse(200, {
      ok: true,
      runtimeSettings: {
        ...saved.settings,
        persisted: saved.persisted,
        settingsPath: saved.pathname,
      },
      requirements: {
        ...env,
        runtimeSettingsPersisted: saved.persisted,
        runtimeSettingsPath: saved.pathname,
      },
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "onboarding-agent-runtime-settings-save-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
