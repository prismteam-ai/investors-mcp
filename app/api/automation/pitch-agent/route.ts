import { isDashboardAdminAuthorized } from "@/lib/dashboard-auth";
import { isPostgresConfigured } from "@/lib/db/postgres";
import {
  getPitchFieldQuestionCatalog,
  loadPitchFieldPolicy,
} from "@/lib/mcp/pitchFieldPolicy";
import { loadPitchPromptPolicy } from "@/lib/mcp/pitchPromptPolicy";
import {
  getDefaultPitchRuntimeSettings,
  loadPitchRuntimeSettings,
  PITCH_RUNTIME_MODEL_OPTIONS,
  savePitchRuntimeSettings,
} from "@/lib/mcp/pitchRuntimeSettings";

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

function asString(value: unknown): string | undefined {
  const text = normalizeWhitespace(value);
  return text || undefined;
}

function hasVercelOidcContext(): boolean {
  return Boolean(
    normalizeWhitespace(process.env.VERCEL_OIDC_TOKEN) ||
      normalizeWhitespace(process.env.VERCEL) ||
      normalizeWhitespace(process.env.VERCEL_ENV) ||
      normalizeWhitespace(process.env.VERCEL_URL)
  );
}

function summarizeServiceAccountMode(): {
  configured: boolean;
  mode: "json" | "split" | "none";
} {
  const jsonRaw = normalizeWhitespace(process.env.GOOGLE_CHAT_SERVICE_ACCOUNT_JSON);
  if (jsonRaw) return { configured: true, mode: "json" };

  const email = normalizeWhitespace(
    process.env.GOOGLE_CHAT_SERVICE_ACCOUNT_EMAIL ||
      process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ||
      ""
  );
  const privateKey = normalizeWhitespace(
    process.env.GOOGLE_CHAT_SERVICE_ACCOUNT_PRIVATE_KEY ||
      process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY ||
      ""
  );
  if (email && privateKey) return { configured: true, mode: "split" };
  return { configured: false, mode: "none" };
}

function summarizeEnvironment() {
  const webhookTokenConfigured = Boolean(
    normalizeWhitespace(
      process.env.PITCH_GOOGLE_CHAT_WEBHOOK_TOKEN || process.env.GOOGLE_CHAT_WEBHOOK_TOKEN
    )
  );
  const serviceAccount = summarizeServiceAccountMode();
  const blobWriteConfigured = Boolean(normalizeWhitespace(process.env.BLOB_READ_WRITE_TOKEN));
  const upstashVectorUrlConfigured = Boolean(
    normalizeWhitespace(process.env.UPSTASH_VECTOR_REST_URL)
  );
  const upstashVectorTokenConfigured = Boolean(
    normalizeWhitespace(process.env.UPSTASH_VECTOR_REST_TOKEN)
  );
  const upstashVectorConfigured = upstashVectorUrlConfigured && upstashVectorTokenConfigured;
  const brainDumpRagIngestEnabled =
    !["0", "false", "off", "no"].includes(
      normalizeWhitespace(process.env.GOOGLE_CHAT_BRAIN_DUMP_RAG_ENABLED || "true").toLowerCase()
    );
  const aiGatewayApiKeyConfigured = Boolean(normalizeWhitespace(process.env.AI_GATEWAY_API_KEY));
  const aiGatewayOidcConfigured = hasVercelOidcContext();
  const aiGatewayAuthConfigured = aiGatewayApiKeyConfigured || aiGatewayOidcConfigured;
  const aiGatewayAuthMode = aiGatewayOidcConfigured
    ? "oidc"
    : aiGatewayApiKeyConfigured
      ? "api_key"
      : "none";
  const production = process.env.NODE_ENV === "production";
  const webhookRequirementSatisfied = production ? webhookTokenConfigured : true;
  const blockingIssues: string[] = [];
  if (!webhookRequirementSatisfied) {
    blockingIssues.push(
      "PITCH_GOOGLE_CHAT_WEBHOOK_TOKEN (or GOOGLE_CHAT_WEBHOOK_TOKEN) is required in production."
    );
  }
  if (!aiGatewayAuthConfigured) {
    blockingIssues.push(
      "No AI Gateway authentication detected. Configure AI_GATEWAY_API_KEY or run in Vercel OIDC context."
    );
  }
  const warnings: string[] = [];
  if (!isPostgresConfigured()) {
    warnings.push(
      "Postgres is not configured. Sessions and policy revisions will not persist."
    );
  }
  if (!serviceAccount.configured) {
    warnings.push(
      "Google Chat service-account credentials are missing. Attachment text extraction and thinking indicator updates via Chat API are disabled."
    );
  }
  if (brainDumpRagIngestEnabled && !blobWriteConfigured) {
    warnings.push(
      "BLOB_READ_WRITE_TOKEN is missing. Pitch brain dumps cannot be persisted to RAG."
    );
  }
  if (brainDumpRagIngestEnabled && !upstashVectorConfigured) {
    warnings.push(
      "UPSTASH_VECTOR_REST_URL and/or UPSTASH_VECTOR_REST_TOKEN are missing. Pitch brain dumps cannot be indexed in vector RAG."
    );
  }
  if (brainDumpRagIngestEnabled && !aiGatewayAuthConfigured) {
    warnings.push(
      "AI Gateway authentication is required to embed pitch brain dumps for RAG."
    );
  }
  const brainDumpRagIngestConfigured =
    brainDumpRagIngestEnabled &&
    blobWriteConfigured &&
    upstashVectorConfigured &&
    aiGatewayAuthConfigured;

  return {
    endpointPath: "/api/integrations/google-chat",
    environment: process.env.NODE_ENV || "unknown",
    agentCoreReady: blockingIssues.length === 0,
    blockingIssues,
    warnings,
    webhookTokenConfigured,
    webhookTokenRequiredInProduction: true,
    webhookRequirementSatisfied,
    aiGatewayAuthConfigured,
    aiGatewayAuthMode,
    aiGatewayApiKeyConfigured,
    aiGatewayOidcConfigured,
    postgresConfigured: isPostgresConfigured(),
    sessionPersistenceEnabled: isPostgresConfigured(),
    promptPolicyPersistenceEnabled: isPostgresConfigured(),
    fieldPolicyPersistenceEnabled: isPostgresConfigured(),
    googleChatServiceAccountConfigured: serviceAccount.configured,
    googleChatServiceAccountMode: serviceAccount.mode,
    attachmentBrainDumpEnabled: serviceAccount.configured,
    docxAttachmentEnabled: serviceAccount.configured,
    thinkingIndicatorEnabled: serviceAccount.configured,
    driveFileAttachmentReadEnabled: false,
    brainDumpRagIngestEnabled,
    brainDumpRagIngestConfigured,
    blobWriteConfigured,
    upstashVectorConfigured,
    upstashVectorUrlConfigured,
    upstashVectorTokenConfigured,
    supportedAttachmentFormats: [
      ".txt",
      ".md",
      ".markdown",
      ".docx",
      ".json",
      ".csv",
      ".tsv",
      ".log",
      ".yaml",
      ".yml",
      ".xml",
    ],
    summonRules: [
      "In Google Chat rooms, the bot responds when the Chat app is directly mentioned.",
      "In 1:1 DM with the bot, messages are handled without mention.",
      "Natural language intent routing is enabled (commands are optional).",
      "Slash commands like `/help`, `/capability`, `/pitch`, `/feedback`, `/finalize`, and `/reset` are supported.",
      "Greetings/chit-chat do not automatically start a pitch session.",
      "Text file attachments can be used as brain dumps when app credentials allow media download.",
      "Replies are posted back into the same thread when a thread context is provided by Chat.",
    ],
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
    const promptPolicyResult = await loadPitchPromptPolicy();
    const fieldPolicyResult = await loadPitchFieldPolicy();
    const runtimeModel = await loadPitchRuntimeSettings();
    const environment = summarizeEnvironment();
    const fallbackQuestions = getPitchFieldQuestionCatalog(fieldPolicyResult.policy);

    return jsonResponse(200, {
      ok: true,
      requirements: {
        endpointPath: environment.endpointPath,
        environment: environment.environment,
        agentCoreReady: environment.agentCoreReady,
        blockingIssues: environment.blockingIssues,
        warnings: environment.warnings,
        webhookTokenConfigured: environment.webhookTokenConfigured,
        webhookTokenRequiredInProduction: environment.webhookTokenRequiredInProduction,
        webhookRequirementSatisfied: environment.webhookRequirementSatisfied,
        aiGatewayAuthConfigured: environment.aiGatewayAuthConfigured,
        aiGatewayAuthMode: environment.aiGatewayAuthMode,
        aiGatewayApiKeyConfigured: environment.aiGatewayApiKeyConfigured,
        aiGatewayOidcConfigured: environment.aiGatewayOidcConfigured,
        postgresConfigured: environment.postgresConfigured,
        sessionPersistenceEnabled: environment.sessionPersistenceEnabled,
        promptPolicyPersistenceEnabled: environment.promptPolicyPersistenceEnabled,
        fieldPolicyPersistenceEnabled: environment.fieldPolicyPersistenceEnabled,
        googleChatServiceAccountConfigured: environment.googleChatServiceAccountConfigured,
        googleChatServiceAccountMode: environment.googleChatServiceAccountMode,
        attachmentBrainDumpEnabled: environment.attachmentBrainDumpEnabled,
        docxAttachmentEnabled: environment.docxAttachmentEnabled,
        thinkingIndicatorEnabled: environment.thinkingIndicatorEnabled,
        driveFileAttachmentReadEnabled: environment.driveFileAttachmentReadEnabled,
        brainDumpRagIngestEnabled: environment.brainDumpRagIngestEnabled,
        brainDumpRagIngestConfigured: environment.brainDumpRagIngestConfigured,
        blobWriteConfigured: environment.blobWriteConfigured,
        upstashVectorConfigured: environment.upstashVectorConfigured,
        upstashVectorUrlConfigured: environment.upstashVectorUrlConfigured,
        upstashVectorTokenConfigured: environment.upstashVectorTokenConfigured,
        supportedAttachmentFormats: environment.supportedAttachmentFormats,
        currentRuntimeModelId: runtimeModel.settings.modelId,
        runtimeModelPersisted: runtimeModel.persisted,
        runtimeModelOptions: [...PITCH_RUNTIME_MODEL_OPTIONS],
        summonRules: environment.summonRules,
      },
      runtimeModel: {
        modelId: runtimeModel.settings.modelId,
        persisted: runtimeModel.persisted,
        settingsPath: runtimeModel.pathname,
        options: [...PITCH_RUNTIME_MODEL_OPTIONS],
      },
      promptPolicy: {
        currentRevision: promptPolicyResult.policy.currentRevision,
        updatedAt: promptPolicyResult.policy.updatedAt,
        activeDirectives: promptPolicyResult.policy.activeDirectives,
        activeDirectiveCount: promptPolicyResult.policy.activeDirectives.length,
        persisted: promptPolicyResult.persisted,
        revisions: promptPolicyResult.policy.revisions.map((revision) => ({
          revision: revision.revision,
          createdAt: revision.createdAt,
          reviewer: revision.reviewer
            ? {
                id: revision.reviewer.id,
                email: revision.reviewer.email || "",
                displayName: revision.reviewer.displayName || "",
                source: revision.reviewer.source,
              }
            : null,
          summary: revision.summary,
          feedbackExcerpt: revision.feedback.slice(0, 240),
          addedDirectives: revision.addedDirectives,
          removedDirectives: revision.removedDirectives,
          addedCount: revision.addedDirectives.length,
          removedCount: revision.removedDirectives.length,
        })),
      },
      fieldPolicy: {
        currentRevision: fieldPolicyResult.policy.currentRevision,
        updatedAt: fieldPolicyResult.policy.updatedAt,
        activePitchFieldCount: fallbackQuestions.pitchBuilder.length,
        activeCapabilityFieldCount: fallbackQuestions.capabilityCard.length,
        persisted: fieldPolicyResult.persisted,
        revisions: fieldPolicyResult.policy.revisions.map((revision) => ({
          revision: revision.revision,
          createdAt: revision.createdAt,
          reviewer: revision.reviewer
            ? {
                id: revision.reviewer.id,
                email: revision.reviewer.email || "",
                displayName: revision.reviewer.displayName || "",
                source: revision.reviewer.source,
              }
            : null,
          summary: revision.summary,
          feedbackExcerpt: revision.feedback.slice(0, 240),
          addedFieldKeys: revision.addedFieldKeys,
          updatedFieldKeys: revision.updatedFieldKeys,
          removedFieldKeys: revision.removedFieldKeys,
          addedCount: revision.addedFieldKeys.length,
          updatedCount: revision.updatedFieldKeys.length,
          removedCount: revision.removedFieldKeys.length,
        })),
      },
      fallbackQuestions,
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "pitch-agent-read-failed",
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
    const body = (await req.json().catch(() => ({}))) as {
      modelId?: unknown;
      resetToDefault?: unknown;
    };
    const resetToDefault = Boolean(body.resetToDefault);
    const requestedModelId = asString(body.modelId);
    const modelId = resetToDefault
      ? getDefaultPitchRuntimeSettings().modelId
      : (requestedModelId || "");
    if (!modelId) {
      return jsonResponse(400, {
        error: "invalid-model-id",
        message: "Provide a non-empty modelId or resetToDefault=true.",
      });
    }

    const saved = await savePitchRuntimeSettings({ modelId });
    return jsonResponse(200, {
      ok: true,
      runtimeModel: {
        modelId: saved.settings.modelId,
        persisted: saved.persisted,
        settingsPath: saved.pathname,
        options: [...PITCH_RUNTIME_MODEL_OPTIONS],
      },
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "pitch-agent-write-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
