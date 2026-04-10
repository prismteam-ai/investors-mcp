import {
  type JsonObject,
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";
import {
  buildOnboardingHelpText,
  runOnboardingAgent,
  type OnboardingState,
} from "@/lib/onboarding/onboardingAgent";
import { executeOnboardingProvisioningAction } from "@/lib/onboarding/adapters";
import {
  listEnabledOnboardingSystems,
  loadOnboardingRuntimeSettings,
} from "@/lib/onboarding/runtimeSettings";
import { ingestBrainDumpIntoRag } from "@/lib/rag/ingestBrainDump";
import {
  buildAgentSmallTalkResponse,
  isLikelySmallTalkMessage,
} from "@/lib/google-chat/smalltalk";
import { CHAT_RESPONSE_EMOJIS } from "@/lib/google-chat/responseStyle";
import { resolveSharedAgentIntent } from "@/lib/google-chat/agentRouteTemplate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SESSION_KEY_PREFIX = "google-chat-onboarding-session";
const ONBOARDING_BRAIN_DUMP_RAG_ENABLED = (() => {
  const normalized = String(process.env.ONBOARDING_BRAIN_DUMP_RAG_ENABLED || "true")
    .trim()
    .toLowerCase();
  return !["0", "false", "off", "no"].includes(normalized);
})();

type GoogleChatUser = {
  email?: string;
  displayName?: string;
  type?: string;
  name?: string;
};

type GoogleChatEvent = {
  type?: string;
  token?: string;
  user?: GoogleChatUser;
  message?: {
    name?: string;
    text?: string;
    argumentText?: string;
    sender?: GoogleChatUser;
    thread?: { name?: string };
    annotations?: Array<{
      type?: string;
      userMention?: {
        type?: string;
        user?: GoogleChatUser;
      };
    }>;
  };
  messagePayload?: {
    message?: GoogleChatEvent["message"];
  };
  appCommandPayload?: {
    message?: GoogleChatEvent["message"];
  };
  addedToSpacePayload?: Record<string, unknown>;
  removedFromSpacePayload?: Record<string, unknown>;
  space?: {
    name?: string;
    singleUserBotDm?: boolean;
    type?: string;
    spaceType?: string;
  };
  thread?: { name?: string };
};

type OnboardingSession = {
  version: 1;
  sessionKey: string;
  updatedAt: string;
  createdAt: string;
  spaceName: string;
  threadName: string;
  lastActorEmail: string;
  turnCount: number;
  state: OnboardingState | null;
  lastQuestion: string;
  lastSummary: string;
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

function stripGoogleChatMentions(text: string): string {
  return text
    .replace(/<users\/[^>]+>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function responseJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function normalizeThreadResourceName(value: unknown): string {
  const threadName = normalizeWhitespace(value);
  if (!threadName) return "";
  return /^spaces\/[^/]+\/threads\/[^/]+$/i.test(threadName) ? threadName : "";
}

function toSessionKey(spaceName: string, threadName: string): string {
  const normalizeKeyPart = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 90) || "unknown";
  return `${SESSION_KEY_PREFIX}:${normalizeKeyPart(spaceName)}:${normalizeKeyPart(threadName)}`.slice(0, 220);
}

function parseGoogleChatRequest(raw: unknown): {
  payload: GoogleChatEvent;
  isWorkspaceAddon: boolean;
  rootToken: string;
} {
  const root = asRecord(raw) || {};
  const chatPayload = asRecord(root.chat);
  const payload = normalizeIncomingPayload((chatPayload || root) as GoogleChatEvent);
  return {
    payload,
    isWorkspaceAddon: Boolean(chatPayload),
    rootToken: normalizeWhitespace(root.token),
  };
}

function normalizeIncomingPayload(payload: GoogleChatEvent): GoogleChatEvent {
  if (payload.message) return payload;
  if (payload.messagePayload?.message) {
    return {
      ...payload,
      message: payload.messagePayload.message,
    };
  }
  if (payload.appCommandPayload?.message) {
    return {
      ...payload,
      message: payload.appCommandPayload.message,
    };
  }
  return payload;
}

function inferEventType(payload: GoogleChatEvent): string {
  const explicit = normalizeWhitespace(payload.type).toUpperCase();
  if (explicit) return explicit;
  if (payload.appCommandPayload) return "APP_COMMAND";
  if (payload.messagePayload) return "MESSAGE";
  if (payload.addedToSpacePayload) return "ADDED_TO_SPACE";
  if (payload.removedFromSpacePayload) return "REMOVED_FROM_SPACE";
  return "";
}

function googleChatTextResponse(
  text: string,
  options?: {
    replyThreadName?: string;
    workspaceAddon?: boolean;
  }
): Response {
  if (options?.workspaceAddon) {
    const message: Record<string, unknown> = { text };
    if (options.replyThreadName) {
      message.thread = { name: options.replyThreadName };
    }
    return responseJson(200, {
      hostAppDataAction: {
        chatDataAction: {
          createMessageAction: {
            message,
          },
        },
      },
    });
  }
  const body: Record<string, unknown> = { text };
  if (options?.replyThreadName) body.thread = { name: options.replyThreadName };
  return responseJson(200, body);
}

function getWebhookTokenFromRequest(
  req: Request,
  payload: GoogleChatEvent,
  rootToken = ""
): string {
  const url = new URL(req.url);
  const queryToken = normalizeWhitespace(url.searchParams.get("token"));
  const headerToken =
    normalizeWhitespace(req.headers.get("x-google-chat-webhook-token")) ||
    normalizeWhitespace(req.headers.get("x-chat-bridge-token"));
  const authHeader = normalizeWhitespace(req.headers.get("authorization"));
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const payloadToken = normalizeWhitespace(payload.token) || normalizeWhitespace(rootToken);
  return queryToken || headerToken || bearerToken || payloadToken;
}

function assertWebhookAuthorized(
  req: Request,
  payload: GoogleChatEvent,
  rootToken = ""
): string | null {
  const expected = normalizeWhitespace(process.env.ONBOARDING_GOOGLE_CHAT_WEBHOOK_TOKEN);
  if (!expected) {
    if (process.env.NODE_ENV === "production") {
      return "ONBOARDING_GOOGLE_CHAT_WEBHOOK_TOKEN is not configured for the onboarding Chat app.";
    }
    return null;
  }
  const provided = getWebhookTokenFromRequest(req, payload, rootToken);
  if (!provided || provided !== expected) {
    return "Unauthorized Google Chat webhook request.";
  }
  return null;
}

function selectSenderEmail(payload: GoogleChatEvent): string {
  return (
    normalizeEmail(payload.user?.email) ||
    normalizeEmail(payload.message?.sender?.email) ||
    ""
  );
}

function isDirectMessageSpace(payload: GoogleChatEvent): boolean {
  if (payload.space?.singleUserBotDm) return true;
  const directTypes = new Set(["DM", "DIRECT_MESSAGE"]);
  const spaceType = normalizeWhitespace(payload.space?.type).toUpperCase();
  const explicitSpaceType = normalizeWhitespace(payload.space?.spaceType).toUpperCase();
  if (spaceType && directTypes.has(spaceType)) return true;
  if (explicitSpaceType && directTypes.has(explicitSpaceType)) return true;
  return false;
}

function resolveSessionIdentity(params: {
  payload: GoogleChatEvent;
  isWorkspaceAddon: boolean;
  eventType: string;
  senderEmail: string;
}): {
  spaceName: string;
  sessionThreadName: string;
  replyThreadName?: string;
} {
  const { payload, isWorkspaceAddon, eventType, senderEmail } = params;
  const rawSpaceName = normalizeWhitespace(payload.space?.name);
  const rawThreadName =
    normalizeThreadResourceName(payload.message?.thread?.name) ||
    normalizeThreadResourceName(payload.thread?.name);
  const shouldUseDirectSession =
    isDirectMessageSpace(payload) || (isWorkspaceAddon && eventType === "MESSAGE" && !rawSpaceName);

  if (shouldUseDirectSession) {
    const normalizedSender = normalizeEmail(senderEmail) || "unknown";
    const key = `dm:${normalizedSender}`;
    return {
      spaceName: key,
      sessionThreadName: key,
      replyThreadName: rawThreadName || undefined,
    };
  }

  const spaceName = rawSpaceName || "spaces/unknown";
  const sessionThreadName = rawThreadName || `space:${spaceName}`;
  return {
    spaceName,
    sessionThreadName,
    replyThreadName: rawThreadName || undefined,
  };
}

function isSummoned(payload: GoogleChatEvent): boolean {
  if (isDirectMessageSpace(payload)) return true;
  const annotations = Array.isArray(payload.message?.annotations)
    ? payload.message?.annotations || []
    : [];
  for (const annotation of annotations) {
    const annotationType = normalizeWhitespace(annotation?.type).toUpperCase();
    const mentionType = normalizeWhitespace(annotation?.userMention?.type).toUpperCase();
    const mentionedUserType = normalizeWhitespace(annotation?.userMention?.user?.type).toUpperCase();
    if (
      annotationType === "USER_MENTION" &&
      (mentionType === "MENTION" || !mentionType) &&
      mentionedUserType === "BOT"
    ) {
      return true;
    }
  }
  return false;
}

async function loadSession(sessionKey: string): Promise<OnboardingSession | null> {
  if (!isPostgresConfigured()) return null;
  const raw = await loadAutomationSettingsFromDb(sessionKey);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const state = (source.state && typeof source.state === "object" && !Array.isArray(source.state)
    ? source.state
    : null) as OnboardingState | null;

  return {
    version: 1,
    sessionKey,
    updatedAt: normalizeWhitespace(source.updatedAt),
    createdAt: normalizeWhitespace(source.createdAt),
    spaceName: normalizeWhitespace(source.spaceName),
    threadName: normalizeWhitespace(source.threadName),
    lastActorEmail: normalizeEmail(source.lastActorEmail),
    turnCount: Number.parseInt(String(source.turnCount || "0"), 10) || 0,
    state,
    lastQuestion: normalizeWhitespace(source.lastQuestion),
    lastSummary: normalizeWhitespace(source.lastSummary),
  };
}

async function saveSession(session: OnboardingSession): Promise<void> {
  if (!isPostgresConfigured()) return;
  await saveAutomationSettingsToDb(session.sessionKey, session as unknown as JsonObject);
}

function buildChatResponseText(params: {
  summary: string;
  nextQuestion: string;
  dryRunOnly: boolean;
  state: OnboardingState;
  actions: OnboardingState["actions"];
}): string {
  const emoji = CHAT_RESPONSE_EMOJIS;
  const { summary, nextQuestion, actions, dryRunOnly, state } = params;
  const lines: string[] = [];
  const hasCapturedProfileData = Boolean(
    state.profile.fullName ||
      state.profile.personalEmail ||
      state.profile.workEmail ||
      state.profile.role ||
      state.profile.startDate ||
      state.profile.managerEmail ||
      state.profile.location
  );
  const hasOperationalState = actions.length > 0 || state.requestedSystems.length > 0;
  const isCollectingRequiredDetails = !hasOperationalState;

  if (isCollectingRequiredDetails) {
    return `${emoji.next} ${nextQuestion}`;
  }

  lines.push(`${emoji.mode} Mode: ${dryRunOnly ? "dry-run" : "live"}`);
  if (hasCapturedProfileData || hasOperationalState) {
    lines.push(`${emoji.summary} Summary: ${summary}`);
  }
  const pending = actions.filter((row) => row.status === "pending_approval");
  const completed = actions.filter((row) => row.status === "completed").slice(-3);
  if (pending.length) {
    lines.push("");
    lines.push(`${emoji.pending} Pending approvals:`);
    for (const row of pending) {
      lines.push(`- ${row.id} | ${row.system} | requested by ${row.requestedBy}`);
    }
  }
  if (completed.length) {
    lines.push("");
    lines.push(`${emoji.completed} Recently completed:`);
    for (const row of completed) {
      lines.push(`- ${row.system}: ${row.resultMessage || "completed"} (${row.resultRef || "n/a"})`);
    }
  }
  lines.push("");
  lines.push(`${emoji.next} ${nextQuestion}`);
  return lines.join("\n");
}

async function resolveOnboardingMessageIntent(params: {
  messageText: string;
  hasState: boolean;
  hasLastQuestion: boolean;
  lastQuestion: string;
}): Promise<{ kind: "smalltalk" } | { kind: "message"; message: string }> {
  const messageText = normalizeWhitespace(params.messageText);
  if (!messageText) return { kind: "message", message: "" };
  if (messageText.startsWith("/")) {
    return { kind: "message", message: messageText };
  }

  const inferred = await resolveSharedAgentIntent({
    agentName: "Onboarding Agent",
    modeHint: "onboarding",
    message: messageText,
    allowedIntents: ["help", "reset", "status", "smalltalk", "message"],
    defaultIntent: "message",
    context: {
      hasState: params.hasState,
      hasLastQuestion: params.hasLastQuestion,
      lastQuestion: params.lastQuestion,
      hasAttachmentText: false,
    },
    choicesHint: "google_workspace, asana, deel",
    intentGuidance: [
      "Choose help when user asks what the onboarding agent can do.",
      "Choose reset when user asks to restart/clear onboarding session state.",
      "Choose status when user asks for progress or current onboarding status.",
      "Choose smalltalk for greetings/chit-chat with no onboarding task intent.",
      "Choose message for onboarding requests, candidate details, approvals, or general onboarding updates.",
    ],
  });

  const isLowConfidenceMetaIntent =
    inferred.confidence === "low" &&
    (inferred.intent === "help" ||
      inferred.intent === "reset" ||
      inferred.intent === "status" ||
      inferred.intent === "smalltalk");
  if (isLowConfidenceMetaIntent) {
    return { kind: "message", message: inferred.transformedMessage || messageText };
  }

  if (inferred.intent === "smalltalk") {
    return { kind: "smalltalk" };
  }
  if (inferred.intent === "help") {
    return { kind: "message", message: "/help" };
  }
  if (inferred.intent === "reset") {
    return { kind: "message", message: "/reset" };
  }
  if (inferred.intent === "status") {
    return { kind: "message", message: "/status" };
  }
  return { kind: "message", message: inferred.transformedMessage || messageText };
}

export async function POST(req: Request): Promise<Response> {
  let rawPayload: unknown = {};
  try {
    rawPayload = await req.json().catch(() => ({}));
  } catch {
    rawPayload = {};
  }
  const { payload, isWorkspaceAddon, rootToken } = parseGoogleChatRequest(rawPayload);

  const authError = assertWebhookAuthorized(req, payload, rootToken);
  if (authError) {
    return responseJson(401, { error: "unauthorized", message: authError });
  }

  const eventType = inferEventType(payload);
  const senderEmail = selectSenderEmail(payload);
  const { spaceName, sessionThreadName, replyThreadName } = resolveSessionIdentity({
    payload,
    isWorkspaceAddon,
    eventType,
    senderEmail,
  });
  const rawMessage =
    normalizeWhitespace(payload.message?.argumentText) ||
    normalizeWhitespace(payload.message?.text);
  const messageText = stripGoogleChatMentions(rawMessage);

  if (eventType === "ADDED_TO_SPACE") {
    return googleChatTextResponse(buildOnboardingHelpText(), {
      replyThreadName,
      workspaceAddon: isWorkspaceAddon,
    });
  }

  if (!isSummoned(payload)) {
    return responseJson(200, {});
  }

  const sessionKey = toSessionKey(spaceName, sessionThreadName);
  const existingSession = (await loadSession(sessionKey)) || null;
  const resolvedIntent = await resolveOnboardingMessageIntent({
    messageText,
    hasState: Boolean(existingSession?.state),
    hasLastQuestion: Boolean(existingSession?.lastQuestion),
    lastQuestion: existingSession?.lastQuestion || "",
  });

  const effectiveMessageText =
    resolvedIntent.kind === "message" ? resolvedIntent.message : messageText;

  if (resolvedIntent.kind === "smalltalk" || isLikelySmallTalkMessage(effectiveMessageText)) {
    return googleChatTextResponse(
      buildAgentSmallTalkResponse({
        hasState: Boolean(existingSession?.state),
        lastQuestion: existingSession?.lastQuestion,
        introWithoutState: [
          "Hi. I can help draft and execute onboarding actions with approvals.",
          "Share candidate details and requested systems (Google Workspace, Asana, Deel), or run /help.",
        ],
      }),
      {
        replyThreadName,
        workspaceAddon: isWorkspaceAddon,
      }
    );
  }

  const nowIso = new Date().toISOString();
  const runtimeSettings = await loadOnboardingRuntimeSettings(nowIso);
  const enabledSystems = listEnabledOnboardingSystems(runtimeSettings.settings);

  const result = await runOnboardingAgent({
    state: existingSession?.state || undefined,
    message: effectiveMessageText,
    actor: {
      id: normalizeWhitespace(payload.user?.name) || undefined,
      email: senderEmail || undefined,
      displayName: normalizeWhitespace(payload.user?.displayName) || undefined,
    },
    now: nowIso,
    dryRunOnly: runtimeSettings.settings.dryRunOnly,
    enabledSystems,
    executeAction: async ({ action, profile, at }) => {
      return executeOnboardingProvisioningAction({
        action,
        profile,
        runtime: runtimeSettings.settings,
        requestedAt: at,
      });
    },
  });

  const nextSession: OnboardingSession = {
    version: 1,
    sessionKey,
    updatedAt: nowIso,
    createdAt: existingSession?.createdAt || nowIso,
    spaceName,
    threadName: sessionThreadName,
    lastActorEmail: senderEmail,
    turnCount: (existingSession?.turnCount || 0) + 1,
    state: result.state,
    lastQuestion: result.nextQuestion,
    lastSummary: result.summary,
  };
  await saveSession(nextSession);

  let ragIngestNote = "";
  if (ONBOARDING_BRAIN_DUMP_RAG_ENABLED && !existingSession?.state && effectiveMessageText) {
    try {
      await ingestBrainDumpIntoRag({
        content: effectiveMessageText,
        brainDumpType: "onboarding_request",
        title: "Onboarding Request",
        submitter: {
          id: normalizeWhitespace(payload.user?.name) || undefined,
          email: senderEmail || undefined,
          displayName: normalizeWhitespace(payload.user?.displayName) || undefined,
          source: "google_chat",
        },
        sourceChannel: "google_chat_onboarding",
        sourceSpaceName: spaceName,
        sourceThreadName: sessionThreadName,
        sourceMessageName: normalizeWhitespace(payload.message?.name) || undefined,
        sourceSessionKey: sessionKey,
        submittedAt: nowIso,
      });
    } catch (error) {
      ragIngestNote = `\n\nRAG ingest note: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }
  }

  const text = buildChatResponseText({
    summary: result.summary,
    nextQuestion: result.nextQuestion,
    dryRunOnly: result.state.dryRunOnly,
    state: result.state,
    actions: result.state.actions,
  });

  return googleChatTextResponse(`${text}${ragIngestNote}`, {
    replyThreadName,
    workspaceAddon: isWorkspaceAddon,
  });
}
