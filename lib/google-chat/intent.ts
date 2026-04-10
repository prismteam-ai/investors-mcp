import { generateText } from "ai";
import { createPreferredGateway } from "@/lib/ai/gateway";

export type AgentIntentInference = {
  intent: string;
  transformedMessage: string;
  confidence: "high" | "medium" | "low";
};

const intentGateway = createPreferredGateway();
const SHARED_INTENT_MODEL =
  process.env.GOOGLE_CHAT_SHARED_INTENT_MODEL ||
  process.env.GOOGLE_CHAT_INTENT_MODEL ||
  "openai/gpt-5.4-nano";
const SHARED_INTENT_TIMEOUT_MS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_SHARED_INTENT_TIMEOUT_MS || "1800"),
  10
);

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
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

export async function inferAgentIntent(params: {
  agentName: string;
  message: string;
  allowedIntents: string[];
  defaultIntent: string;
  context?: {
    hasState?: boolean;
    hasLastQuestion?: boolean;
    hasAttachmentText?: boolean;
    lastQuestion?: string;
    hasPendingPitchContext?: boolean;
    hasReviewedComments?: boolean;
  };
  intentGuidance?: string[];
}): Promise<AgentIntentInference> {
  const message = normalizeWhitespace(params.message);
  const allowedIntents = Array.from(
    new Set(params.allowedIntents.map((value) => normalizeWhitespace(value).toLowerCase()).filter(Boolean))
  );
  const defaultIntent = normalizeWhitespace(params.defaultIntent).toLowerCase();
  if (!message || !allowedIntents.length || !allowedIntents.includes(defaultIntent)) {
    return {
      intent: defaultIntent || "message",
      transformedMessage: message,
      confidence: "low",
    };
  }

  const context = params.context || {};
  const guidance = Array.isArray(params.intentGuidance) ? params.intentGuidance : [];
  const prompt = [
    `Classify the user message intent for ${normalizeWhitespace(params.agentName) || "an agent"}.`,
    `Allowed intents: ${allowedIntents.join(", ")}`,
    "Return strict JSON only:",
    '{ "intent": "one_of_allowed", "transformedMessage": "string", "confidence": "high|medium|low" }',
    "",
    "Rules:",
    "1) intent must be one of allowed intents.",
    "2) transformedMessage should preserve user meaning and can normalize concise shorthand.",
    "3) For uncertain cases, choose the default intent.",
    "",
    `Default intent: ${defaultIntent}`,
    `hasState: ${context.hasState ? "yes" : "no"}`,
    `hasLastQuestion: ${context.hasLastQuestion ? "yes" : "no"}`,
    `hasAttachmentText: ${context.hasAttachmentText ? "yes" : "no"}`,
    `hasPendingPitchContext: ${context.hasPendingPitchContext ? "yes" : "no"}`,
    `hasReviewedComments: ${context.hasReviewedComments ? "yes" : "no"}`,
    `lastQuestion: ${normalizeWhitespace(context.lastQuestion) || "(none)"}`,
    ...(guidance.length ? ["Intent guidance:", ...guidance] : []),
    "",
    `User message: ${message}`,
  ].join("\n");

  try {
    const modelPromise = generateText({
      model: intentGateway.languageModel(SHARED_INTENT_MODEL),
      temperature: 0,
      maxOutputTokens: 180,
      prompt,
    });
    const timeoutMs =
      Number.isFinite(SHARED_INTENT_TIMEOUT_MS) && SHARED_INTENT_TIMEOUT_MS >= 300
        ? SHARED_INTENT_TIMEOUT_MS
        : 1800;
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), timeoutMs);
    });
    const result = await Promise.race([modelPromise, timeoutPromise]);
    if (!result || typeof result !== "object" || !("text" in result)) {
      return { intent: defaultIntent, transformedMessage: message, confidence: "low" };
    }
    const raw = JSON.parse(normalizeModelJsonText(String(result.text || ""))) as {
      intent?: unknown;
      transformedMessage?: unknown;
      confidence?: unknown;
    };
    const intent = normalizeWhitespace(raw.intent).toLowerCase();
    const transformedMessage = normalizeWhitespace(raw.transformedMessage) || message;
    const confidenceRaw = normalizeWhitespace(raw.confidence).toLowerCase();
    const confidence: "high" | "medium" | "low" =
      confidenceRaw === "high" || confidenceRaw === "medium" ? confidenceRaw : "low";
    if (!allowedIntents.includes(intent)) {
      return { intent: defaultIntent, transformedMessage: message, confidence: "low" };
    }
    return {
      intent,
      transformedMessage,
      confidence,
    };
  } catch {
    return { intent: defaultIntent, transformedMessage: message, confidence: "low" };
  }
}
