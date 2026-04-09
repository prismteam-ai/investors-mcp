import { isDashboardAdminAuthorized } from "@/lib/dashboard-auth";
import { isPostgresConfigured } from "@/lib/db/postgres";
import {
  isValidAgentEmail,
  loadGoogleChatAgentConfig,
  saveGoogleChatAgentConfig,
} from "@/lib/integrations/google-chat-config";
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
  const agentEmailEnv = normalizeWhitespace(process.env.GOOGLE_CHAT_AGENT_USER_EMAIL).toLowerCase();

  return {
    endpointPath: "/api/integrations/google-chat",
    webhookTokenConfigured,
    webhookTokenRequiredInProduction: true,
    agentEmailEnv,
    postgresConfigured: isPostgresConfigured(),
    summonRules: [
      "In Google Chat rooms, the bot responds when the configured agent email is tagged/mentioned.",
      "In 1:1 DM with the bot, messages are handled without mention.",
      "Commands `/help`, `/agent-email`, and `/reset` are always handled.",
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
    const [agentConfigResult, promptPolicyResult] = await Promise.all([
      loadGoogleChatAgentConfig(),
      loadPitchPromptPolicy(),
    ]);
    const environment = summarizeEnvironment();

    return jsonResponse(200, {
      ok: true,
      googleChat: {
        assignedUserEmail: agentConfigResult.config.assignedUserEmail,
        source: agentConfigResult.source,
        persisted: agentConfigResult.persisted,
        dbAssignedUserEmail: agentConfigResult.dbAssignedUserEmail,
        envAssignedUserEmail: environment.agentEmailEnv,
      },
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
          summary: revision.summary,
          feedbackExcerpt: revision.feedback.slice(0, 240),
          addedDirectives: revision.addedDirectives,
          removedDirectives: revision.removedDirectives,
          addedCount: revision.addedDirectives.length,
          removedCount: revision.removedDirectives.length,
        })),
      },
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
    const body = await req.json().catch(() => ({}));
    const assignedUserEmail = normalizeWhitespace(
      (body as { assignedUserEmail?: unknown })?.assignedUserEmail
    ).toLowerCase();
    if (!assignedUserEmail) {
      return jsonResponse(400, {
        error: "invalid-email",
        message: "assignedUserEmail is required.",
      });
    }
    if (!isValidAgentEmail(assignedUserEmail)) {
      return jsonResponse(400, {
        error: "invalid-email",
        message: "assignedUserEmail must be a valid email address.",
      });
    }

    const saved = await saveGoogleChatAgentConfig(assignedUserEmail);
    return jsonResponse(200, {
      ok: true,
      googleChat: {
        assignedUserEmail: saved.config.assignedUserEmail,
        persisted: saved.persisted,
        source: saved.source,
        updatedAt: saved.config.updatedAt,
      },
      message: saved.persisted
        ? "Saved global Google Chat agent email."
        : "Updated runtime Google Chat agent email. Persistence requires Postgres.",
    });
  } catch (error) {
    return jsonResponse(500, {
      error: "pitch-agent-write-failed",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
