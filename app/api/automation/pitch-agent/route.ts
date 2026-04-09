import { isDashboardAdminAuthorized } from "@/lib/dashboard-auth";
import { isPostgresConfigured } from "@/lib/db/postgres";
import {
  getPitchFieldQuestionCatalog,
  loadPitchFieldPolicy,
} from "@/lib/mcp/pitchFieldPolicy";
import { loadPitchPromptPolicy } from "@/lib/mcp/pitchPromptPolicy";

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

function summarizeEnvironment() {
  const webhookTokenConfigured = Boolean(
    normalizeWhitespace(process.env.GOOGLE_CHAT_WEBHOOK_TOKEN)
  );

  return {
    endpointPath: "/api/integrations/google-chat",
    webhookTokenConfigured,
    webhookTokenRequiredInProduction: true,
    postgresConfigured: isPostgresConfigured(),
    summonRules: [
      "In Google Chat rooms, the bot responds when the Chat app is directly mentioned.",
      "In 1:1 DM with the bot, messages are handled without mention.",
      "Natural language intent routing is enabled (commands are optional).",
      "Slash commands like `/help`, `/feedback`, `/finalize`, and `/reset` are still supported.",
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
    const environment = summarizeEnvironment();
    const fallbackQuestions = getPitchFieldQuestionCatalog(fieldPolicyResult.policy);

    return jsonResponse(200, {
      ok: true,
      requirements: {
        endpointPath: environment.endpointPath,
        webhookTokenConfigured: environment.webhookTokenConfigured,
        webhookTokenRequiredInProduction: environment.webhookTokenRequiredInProduction,
        postgresConfigured: environment.postgresConfigured,
        summonRules: environment.summonRules,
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
  void req;
  return jsonResponse(405, {
    error: "method-not-allowed",
    message: "Agent email configuration has been removed. Google Chat app identity is used directly.",
  });
}
