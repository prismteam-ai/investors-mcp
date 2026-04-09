import { generateText } from "ai";
import { createPreferredGateway } from "@/lib/ai/gateway";
import {
  type JsonObject,
  loadAutomationSettingsFromDb,
  saveAutomationSettingsToDb,
} from "@/lib/db/monitor-admin";
import { isPostgresConfigured } from "@/lib/db/postgres";
import {
  runAgentCapabilityPitchBuilder,
  type AgentCapabilityPitchBuilderInput,
  type PitchBuilderState,
} from "@/lib/mcp/agentCapabilityPitchBuilder";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SESSION_KEY_PREFIX = "google-chat-pitch-session";
const CHAT_RESPONSE_TIMEOUT_MS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_RESPONSE_TIMEOUT_MS || "8000"),
  10
);
const CHAT_INTENT_TIMEOUT_MS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_INTENT_TIMEOUT_MS || "1800"),
  10
);
const CHAT_INTENT_MODEL =
  process.env.GOOGLE_CHAT_INTENT_MODEL ||
  process.env.AGENT_CAPABILITY_PITCH_MODEL ||
  "openai/gpt-5.4-nano";
const intentGateway = createPreferredGateway();

type GoogleChatUser = {
  email?: string;
  displayName?: string;
  type?: string;
  name?: string;
};

type PitchReviewerIdentity = {
  id?: string;
  email?: string;
  displayName?: string;
  source?: "google_chat";
};

type GoogleChatEvent = {
  type?: string;
  token?: string;
  user?: GoogleChatUser;
  message?: {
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
    message?: {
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
  };
  appCommandPayload?: {
    message?: {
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
  };
  addedToSpacePayload?: Record<string, unknown>;
  removedFromSpacePayload?: Record<string, unknown>;
  space?: {
    name?: string;
    displayName?: string;
    singleUserBotDm?: boolean;
    type?: string;
    spaceType?: string;
  };
  thread?: { name?: string };
};

type GoogleChatPitchSession = {
  version: 1;
  sessionKey: string;
  updatedAt: string;
  createdAt: string;
  spaceName: string;
  threadName: string;
  lastActorEmail: string;
  turnCount: number;
  state: PitchBuilderState | null;
  lastQuestion: string;
  lastSummary: string;
  lastPromptPolicyRevision: number;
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

function toSessionKey(spaceName: string, threadName: string): string {
  const normalizeKeyPart = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 90) || "unknown";

  return `${SESSION_KEY_PREFIX}:${normalizeKeyPart(spaceName)}:${normalizeKeyPart(threadName)}`.slice(0, 220);
}

function responseJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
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

function googleChatTextResponse(
  text: string,
  options?: {
    threadName?: string;
    workspaceAddon?: boolean;
  }
): Response {
  if (options?.workspaceAddon) {
    return responseJson(200, {
      hostAppDataAction: {
        chatDataAction: {
          createMessageAction: {
            message: {
              text,
            },
          },
        },
      },
    });
  }
  const body: Record<string, unknown> = { text };
  if (options?.threadName) body.thread = { name: options.threadName };
  return responseJson(200, body);
}

function truncateText(text: string, maxLength = 12000): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3)}...`;
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  let timer: NodeJS.Timeout | null = null;
  try {
    const value = await Promise.race([
      promise.then((resolved) => ({ type: "resolved" as const, resolved })),
      new Promise<{ type: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ type: "timeout" }), timeoutMs);
      }),
    ]);
    if (value.type === "timeout") return { timedOut: true };
    return { timedOut: false, value: value.resolved };
  } finally {
    if (timer) clearTimeout(timer);
  }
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
  const expected = normalizeWhitespace(process.env.GOOGLE_CHAT_WEBHOOK_TOKEN);
  if (!expected) {
    if (process.env.NODE_ENV === "production") {
      return "GOOGLE_CHAT_WEBHOOK_TOKEN is not configured.";
    }
    return null;
  }
  const provided = getWebhookTokenFromRequest(req, payload, rootToken);
  if (!provided || provided !== expected) {
    return "Unauthorized Google Chat webhook request.";
  }
  return null;
}

async function loadSession(sessionKey: string): Promise<GoogleChatPitchSession | null> {
  if (!isPostgresConfigured()) return null;
  const raw = await loadAutomationSettingsFromDb(sessionKey);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const state = (source.state && typeof source.state === "object" && !Array.isArray(source.state)
    ? source.state
    : null) as PitchBuilderState | null;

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
    lastPromptPolicyRevision: Number.parseInt(String(source.lastPromptPolicyRevision || "0"), 10) || 0,
  };
}

async function saveSession(session: GoogleChatPitchSession): Promise<void> {
  if (!isPostgresConfigured()) return;
  await saveAutomationSettingsToDb(session.sessionKey, session as unknown as JsonObject);
}

async function clearSession(sessionKey: string): Promise<void> {
  if (!isPostgresConfigured()) return;
  await saveAutomationSettingsToDb(sessionKey, {
    version: 1,
    sessionKey,
    updatedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    spaceName: "",
    threadName: "",
    lastActorEmail: "",
    turnCount: 0,
    state: null,
    lastQuestion: "",
    lastSummary: "",
    lastPromptPolicyRevision: 0,
    cleared: true,
  } as unknown as JsonObject);
}

type ChatCommand =
  | { kind: "help" }
  | { kind: "reset" }
  | { kind: "feedback"; feedback: string }
  | { kind: "finalize"; feedback: string }
  | { kind: "message"; text: string };

function parseSlashCommand(input: string): ChatCommand {
  const text = normalizeWhitespace(input);
  if (!text) return { kind: "help" };

  if (/^\/help\b/i.test(text)) return { kind: "help" };

  if (/^\/reset\b/i.test(text)) return { kind: "reset" };

  const feedbackMatch = text.match(/^\/feedback\s+([\s\S]+)$/i);
  if (feedbackMatch) {
    return { kind: "feedback", feedback: normalizeWhitespace(feedbackMatch[1]) };
  }

  const finalizeMatch = text.match(/^\/finalize(?:\s+([\s\S]+))?$/i);
  if (finalizeMatch) {
    return { kind: "finalize", feedback: normalizeWhitespace(finalizeMatch[1] || "") };
  }

  return { kind: "message", text };
}

function normalizeModelJsonText(value: string): string {
  const text = normalizeWhitespace(value);
  if (!text) return "";
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return text.slice(firstBrace, lastBrace + 1);
  }
  return text;
}

function fallbackIntentHeuristic(params: {
  text: string;
  hasState: boolean;
}): ChatCommand {
  const text = normalizeWhitespace(params.text);
  const normalized = text.toLowerCase();
  if (!normalized) return { kind: "help" };

  if (
    /\b(help|what can you do|how do i use|usage|commands?)\b/i.test(normalized)
  ) {
    return { kind: "help" };
  }

  if (
    /\b(reset|start over|clear (this )?(session|thread)|new session|wipe (the )?state|forget (this|it))\b/i
      .test(normalized)
  ) {
    return { kind: "reset" };
  }

  if (
    /\b(finalize|finalise|generate (the )?(full )?(pitch|3[- ]?pager|three[- ]?pager)|produce (the )?(full )?(pitch|3[- ]?pager|three[- ]?pager)|create (the )?(full )?(pitch|3[- ]?pager|three[- ]?pager))\b/i
      .test(normalized)
  ) {
    return { kind: "finalize", feedback: "" };
  }

  if (
    params.hasState &&
    /\b(feedback|revise|revision|edit|update|change|improve|rewrite|adjust)\b/i.test(normalized)
  ) {
    return { kind: "feedback", feedback: text };
  }

  return { kind: "message", text };
}

async function classifyIntentWithLlm(params: {
  text: string;
  hasState: boolean;
  hasLastQuestion: boolean;
}): Promise<ChatCommand | null> {
  const trimmed = normalizeWhitespace(params.text);
  if (!trimmed || trimmed.startsWith("/")) return null;

  const system = [
    "You classify user intent for a Google Chat pitch assistant.",
    "Return strict JSON only with shape: {\"intent\":\"help|reset|feedback|finalize|message\",\"feedback\":\"optional\"}.",
    "Choose feedback when the user asks for edits/revisions to the pitch.",
    "Choose finalize when the user asks for full 3-pager generation or completion.",
    "Choose reset when user asks to clear/start over.",
    "Choose help when user asks usage/how-to.",
    "Otherwise choose message.",
    "Never include markdown.",
  ].join("\n");

  const prompt = [
    `hasState: ${params.hasState ? "yes" : "no"}`,
    `hasLastQuestion: ${params.hasLastQuestion ? "yes" : "no"}`,
    "User message:",
    trimmed,
  ].join("\n");

  try {
    const timed = await withTimeout(
      generateText({
        model: intentGateway.languageModel(CHAT_INTENT_MODEL),
        temperature: 0,
        maxOutputTokens: 120,
        system,
        prompt,
      }),
      Number.isFinite(CHAT_INTENT_TIMEOUT_MS) && CHAT_INTENT_TIMEOUT_MS >= 300
        ? CHAT_INTENT_TIMEOUT_MS
        : 1800
    );
    if (timed.timedOut) return null;

    const payload = JSON.parse(normalizeModelJsonText(timed.value.text || "")) as {
      intent?: unknown;
      feedback?: unknown;
    };
    const intent = normalizeWhitespace(payload.intent).toLowerCase();
    const feedback = normalizeWhitespace(payload.feedback);
    if (intent === "help") return { kind: "help" };
    if (intent === "reset") return { kind: "reset" };
    if (intent === "finalize") return { kind: "finalize", feedback };
    if (intent === "feedback") return { kind: "feedback", feedback: feedback || trimmed };
    if (intent === "message") return { kind: "message", text: trimmed };
    return null;
  } catch {
    return null;
  }
}

async function resolveCommandIntent(params: {
  text: string;
  hasState: boolean;
  hasLastQuestion: boolean;
}): Promise<ChatCommand> {
  const slash = parseSlashCommand(params.text);
  const normalized = normalizeWhitespace(params.text);
  if (!normalized || normalized.startsWith("/")) return slash;

  const llmIntent = await classifyIntentWithLlm(params);
  if (llmIntent) return llmIntent;
  return fallbackIntentHeuristic({
    text: params.text,
    hasState: params.hasState,
  });
}

function buildHelpText(persistenceEnabled: boolean): string {
  return [
    "Pitch Builder is connected.",
    persistenceEnabled
      ? "Session persistence: enabled"
      : "Session persistence: disabled (configure Postgres to keep thread history).",
    "",
    "Natural language works (commands are optional):",
    "- Send plain text to continue the guided pitch conversation.",
    "- Say things like 'finalize this now' or 'apply this feedback: ...'.",
    "- Say 'reset and start over' to clear this thread's pitch session.",
    "",
    "Slash commands (optional shortcuts):",
    "- `/feedback <changes>` to apply reviewer feedback and return an updated pitch.",
    "- `/finalize` to generate the full 3-pager from current state.",
    "- `/finalize <feedback>` to include reviewer feedback while finalizing.",
    "- `/reset` to clear this thread's pitch session.",
  ].join("\n");
}

function buildChatResponseText(params: {
  senderEmail: string;
  result: Awaited<ReturnType<typeof runAgentCapabilityPitchBuilder>>;
  persistenceEnabled: boolean;
}): string {
  const { senderEmail, result, persistenceEnabled } = params;
  const lines: string[] = [];
  lines.push(`Sender: ${senderEmail || "(unknown)"}`);
  lines.push(`Session persistence: ${persistenceEnabled ? "enabled" : "disabled"}`);
  lines.push(`Mode: ${result.mode} | Phase: ${result.phase} | Readiness: ${result.readinessScore}%`);
  lines.push("");
  lines.push(`Summary: ${result.summaryBack}`);

  if (result.pressureTest) {
    lines.push("");
    lines.push(`Pressure Test: ${result.pressureTest}`);
  }

  if (result.promptPolicyUpdate) {
    lines.push("");
    lines.push(
      `Prompt Policy Update: revision ${result.promptPolicy.currentRevision} (${result.promptPolicyUpdate.applied ? "applied" : "no-change"})`
    );
    if (result.promptPolicyUpdate.summary) {
      lines.push(`Policy Summary: ${result.promptPolicyUpdate.summary}`);
    }
  }

  if (result.finalPitch) {
    lines.push("");
    lines.push("Updated Pitch:");
    lines.push(result.finalPitch.threePagerMarkdown);
  } else if (result.nextQuestion) {
    lines.push("");
    lines.push(`Next Question: ${result.nextQuestion}`);
  }

  return truncateText(lines.join("\n"), 12000);
}

function selectSenderEmail(payload: GoogleChatEvent): string {
  return (
    normalizeEmail(payload.user?.email) ||
    normalizeEmail(payload.message?.sender?.email) ||
    ""
  );
}

function selectSenderIdentity(payload: GoogleChatEvent): PitchReviewerIdentity {
  const email = selectSenderEmail(payload);
  const displayName =
    normalizeWhitespace(payload.user?.displayName) ||
    normalizeWhitespace(payload.message?.sender?.displayName) ||
    "";
  const id =
    normalizeWhitespace(payload.user?.name) ||
    normalizeWhitespace(payload.message?.sender?.name) ||
    email ||
    displayName ||
    "";

  return {
    id: id || undefined,
    email: email || undefined,
    displayName: displayName || undefined,
    source: "google_chat",
  };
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
  threadName: string;
} {
  const { payload, isWorkspaceAddon, eventType, senderEmail } = params;
  const rawSpaceName = normalizeWhitespace(payload.space?.name);
  const rawThreadName =
    normalizeWhitespace(payload.message?.thread?.name) ||
    normalizeWhitespace(payload.thread?.name);

  const shouldUseDirectSession =
    isDirectMessageSpace(payload) || (isWorkspaceAddon && eventType === "MESSAGE" && !rawSpaceName);
  if (shouldUseDirectSession) {
    const normalizedSender = normalizeEmail(senderEmail) || "unknown";
    const key = `dm:${normalizedSender}`;
    return {
      spaceName: key,
      threadName: key,
    };
  }

  const spaceName = rawSpaceName || "spaces/unknown";
  const threadName = rawThreadName || spaceName;
  return { spaceName, threadName };
}

function isSummoned(params: {
  payload: GoogleChatEvent;
  messageText: string;
  eventType: string;
  isWorkspaceAddon: boolean;
  commandKind:
    | "help"
    | "reset"
    | "feedback"
    | "finalize"
    | "message";
}): boolean {
  const { payload, eventType, isWorkspaceAddon, commandKind } = params;

  if (isDirectMessageSpace(payload)) return true;
  if (isWorkspaceAddon && eventType === "MESSAGE" && !payload.space) return true;
  if (commandKind === "help" || commandKind === "reset") return true;
  if (eventType === "APP_COMMAND" || eventType === "CARD_CLICKED") return true;
  const annotations = Array.isArray(payload.message?.annotations)
    ? payload.message?.annotations || []
    : [];
  for (const annotation of annotations) {
    const annotationType = normalizeWhitespace(annotation?.type).toUpperCase();
    const mentionType = normalizeWhitespace(annotation?.userMention?.type).toUpperCase();
    const mentionedUserType = normalizeWhitespace(annotation?.userMention?.user?.type).toUpperCase();
    const mentionedEmail = normalizeEmail(annotation?.userMention?.user?.email);
    const mentionedDisplayName = normalizeWhitespace(annotation?.userMention?.user?.displayName).toLowerCase();
    const mentionedName = normalizeWhitespace(annotation?.userMention?.user?.name).toLowerCase();
    if (
      annotationType === "USER_MENTION" &&
      (mentionType === "MENTION" || !mentionType) &&
      mentionedUserType === "BOT"
    ) {
      return true;
    }
    if (mentionedEmail || mentionedDisplayName || mentionedName) {
      continue;
    }
  }

  return false;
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

  const senderEmail = selectSenderEmail(payload);
  const senderIdentity = selectSenderIdentity(payload);
  const eventType = inferEventType(payload);
  const { spaceName, threadName } = resolveSessionIdentity({
    payload,
    isWorkspaceAddon,
    eventType,
    senderEmail,
  });
  const sessionKey = toSessionKey(spaceName, threadName);
  const persistenceEnabled = isPostgresConfigured();

  if (eventType === "ADDED_TO_SPACE") {
    return googleChatTextResponse(
      buildHelpText(persistenceEnabled),
      {
        threadName,
        workspaceAddon: isWorkspaceAddon,
      }
    );
  }

  const rawMessage =
    normalizeWhitespace(payload.message?.argumentText) ||
    normalizeWhitespace(payload.message?.text);
  const messageText = stripGoogleChatMentions(rawMessage);
  const initialCommand = parseSlashCommand(messageText);
  if (
    !isSummoned({
      payload,
      messageText,
      eventType,
      isWorkspaceAddon,
      commandKind: initialCommand.kind,
    })
  ) {
    return responseJson(200, {});
  }

  const existingSession = (await loadSession(sessionKey)) || null;
  const command = await resolveCommandIntent({
    text: messageText,
    hasState: Boolean(existingSession?.state),
    hasLastQuestion: Boolean(existingSession?.lastQuestion),
  });

  if (command.kind === "help") {
    return googleChatTextResponse(
      buildHelpText(persistenceEnabled),
      {
        threadName,
        workspaceAddon: isWorkspaceAddon,
      }
    );
  }

  if (command.kind === "reset") {
    await clearSession(sessionKey);
    return googleChatTextResponse(
      "Session reset for this thread.\nSend a new brain dump to start again.",
      {
        threadName,
        workspaceAddon: isWorkspaceAddon,
      }
    );
  }

  const callInput: AgentCapabilityPitchBuilderInput = {
    state: existingSession?.state || undefined,
  };

  if (command.kind === "feedback") {
    callInput.action = "finalize";
    callInput.reviewerFeedback = command.feedback;
    callInput.reviewerIdentity = senderIdentity;
  } else if (command.kind === "finalize") {
    callInput.action = "finalize";
    if (command.feedback) {
      callInput.reviewerFeedback = command.feedback;
      callInput.reviewerIdentity = senderIdentity;
    }
  } else {
    const hasState = Boolean(existingSession?.state);
    callInput.action = hasState ? "continue" : "start";
    if (hasState) {
      callInput.userResponse = command.text;
    } else {
      callInput.brainDump = command.text;
    }
  }

  try {
    const timed = await withTimeout(
      runAgentCapabilityPitchBuilder(callInput),
      Number.isFinite(CHAT_RESPONSE_TIMEOUT_MS) && CHAT_RESPONSE_TIMEOUT_MS > 1000
        ? CHAT_RESPONSE_TIMEOUT_MS
        : 8000
    );

    if (timed.timedOut) {
      return googleChatTextResponse(
        [
          "I received your message, but processing exceeded Chat's response window.",
          "Please retry with a shorter input to continue the guided flow.",
          "You can also send `/help` to confirm connectivity.",
        ].join("\n"),
        {
          threadName,
          workspaceAddon: isWorkspaceAddon,
        }
      );
    }

    const result = timed.value;

    const nowIso = new Date().toISOString();
    const nextSession: GoogleChatPitchSession = {
      version: 1,
      sessionKey,
      updatedAt: nowIso,
      createdAt: existingSession?.createdAt || nowIso,
      spaceName,
      threadName,
      lastActorEmail: senderEmail,
      turnCount: (existingSession?.turnCount || 0) + 1,
      state: result.state,
      lastQuestion: result.nextQuestion || "",
      lastSummary: result.summaryBack || "",
      lastPromptPolicyRevision: result.promptPolicy.currentRevision,
    };
    await saveSession(nextSession);

    const text = buildChatResponseText({
      senderEmail,
      result,
      persistenceEnabled,
    });
    return googleChatTextResponse(text, {
      threadName,
      workspaceAddon: isWorkspaceAddon,
    });
  } catch (error) {
    return googleChatTextResponse(
      `Pitch builder failed: ${error instanceof Error ? error.message : String(error)}`,
      {
        threadName,
        workspaceAddon: isWorkspaceAddon,
      }
    );
  }
}
