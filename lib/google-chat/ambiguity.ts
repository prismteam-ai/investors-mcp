import { generateText } from "ai";
import { createPreferredGateway } from "@/lib/ai/gateway";

export type AmbiguousReplyInterpretation = {
  originalMessage: string;
  interpretedMessage: string;
  isAmbiguousShortReply: boolean;
  contextApplied: boolean;
  useAllFromLastQuestion: boolean;
};

const ambiguityGateway = createPreferredGateway();
const AMBIGUITY_MODEL =
  process.env.GOOGLE_CHAT_AMBIGUOUS_REPLY_MODEL || "openai/gpt-5.4-nano";
const AMBIGUITY_TIMEOUT_MS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_AMBIGUOUS_REPLY_TIMEOUT_MS || "1600"),
  10
);

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractJsonObject(raw: string): string {
  const text = normalizeWhitespace(raw);
  if (!text) return "";
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return "";
  return text.slice(start, end + 1);
}

function messageImpliesAllOptions(message: string): boolean {
  const normalized = normalizeWhitespace(message).toLowerCase();
  return /^(all|all of them|all three|all systems?|everything|any of them|all options?)$/.test(
    normalized
  );
}

function likelyAmbiguousShortReply(message: string): boolean {
  const normalized = normalizeWhitespace(message);
  if (!normalized) return false;
  if (normalized.startsWith("/")) return false;
  if (normalized.length > 80) return false;

  const lower = normalized.toLowerCase();
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(lower)) return false;
  if (/\b\d{4}-\d{2}-\d{2}\b/.test(lower)) return false;
  if (lower.includes(":")) return false;
  if (
    /^(hi|hello|hey|yo|good morning|good afternoon|good evening|thanks|thank you|what's up|how are you)$/.test(
      lower
    )
  ) {
    return false;
  }
  if (messageImpliesAllOptions(lower)) return true;
  if (
    /^(yes|y|yeah|yep|no|n|nope|ok|okay|sure|sounds good|go ahead|do it|both|either|same|that one|this one|works|fine|maybe|not sure|idk|i don't know)$/.test(
      lower
    )
  ) {
    return true;
  }

  const wordCount = lower.split(/\s+/).filter(Boolean).length;
  return wordCount > 0 && wordCount <= 3;
}

function buildFallbackInterpretedMessage(params: {
  message: string;
  lastQuestion: string;
  choicesHint?: string;
  useAllFromLastQuestion: boolean;
}): string {
  if (params.useAllFromLastQuestion) {
    if (normalizeWhitespace(params.choicesHint)) {
      return `For "${params.lastQuestion}", my answer is all available options: ${normalizeWhitespace(
        params.choicesHint
      )}.`;
    }
    return `For "${params.lastQuestion}", my answer is all available options.`;
  }
  return `For "${params.lastQuestion}", my answer is: ${params.message}`;
}

function sanitizeInterpretation(params: {
  raw: unknown;
  message: string;
  lastQuestion: string;
  choicesHint?: string;
  fallbackAmbiguous: boolean;
  fallbackAll: boolean;
}): AmbiguousReplyInterpretation {
  const source =
    params.raw && typeof params.raw === "object" && !Array.isArray(params.raw)
      ? (params.raw as Record<string, unknown>)
      : {};
  const interpretedMessageRaw = normalizeWhitespace(source.interpretedMessage);
  const isAmbiguousShortReply =
    source.isAmbiguousShortReply === true || params.fallbackAmbiguous;
  const useAllFromLastQuestion =
    source.useAllFromLastQuestion === true || params.fallbackAll;
  const contextApplied =
    source.contextApplied === true || (isAmbiguousShortReply && Boolean(params.lastQuestion));

  const interpretedMessage =
    interpretedMessageRaw ||
    (contextApplied
      ? buildFallbackInterpretedMessage({
          message: params.message,
          lastQuestion: params.lastQuestion,
          choicesHint: params.choicesHint,
          useAllFromLastQuestion,
        })
      : params.message);

  return {
    originalMessage: params.message,
    interpretedMessage,
    isAmbiguousShortReply,
    contextApplied,
    useAllFromLastQuestion,
  };
}

export async function inferAmbiguousReplyContext(params: {
  message: string;
  lastQuestion?: string;
  choicesHint?: string;
  modeHint?: string;
}): Promise<AmbiguousReplyInterpretation> {
  const message = normalizeWhitespace(params.message);
  const lastQuestion = normalizeWhitespace(params.lastQuestion);
  const choicesHint = normalizeWhitespace(params.choicesHint);
  const fallbackAmbiguous = likelyAmbiguousShortReply(message);
  const fallbackAll = messageImpliesAllOptions(message);

  if (!message || !lastQuestion) {
    return {
      originalMessage: message,
      interpretedMessage: message,
      isAmbiguousShortReply: false,
      contextApplied: false,
      useAllFromLastQuestion: false,
    };
  }

  if (!fallbackAmbiguous) {
    return {
      originalMessage: message,
      interpretedMessage: message,
      isAmbiguousShortReply: false,
      contextApplied: false,
      useAllFromLastQuestion: false,
    };
  }

  try {
    const prompt = [
      "Interpret a short user reply using the prior assistant question context.",
      "Return strict JSON only:",
      "{",
      '  "isAmbiguousShortReply": true,',
      '  "contextApplied": true,',
      '  "interpretedMessage": "standalone sentence",',
      '  "useAllFromLastQuestion": false',
      "}",
      "",
      "Rules:",
      "1) If the message is not context-dependent, set contextApplied=false and interpretedMessage to the original message.",
      "2) Do not invent facts beyond message + prior question.",
      "3) If user clearly means all options for prior question, set useAllFromLastQuestion=true.",
      "4) interpretedMessage should be concise and directly usable by downstream agents.",
      `Mode hint: ${normalizeWhitespace(params.modeHint) || "general"}`,
      `Prior assistant question: ${lastQuestion}`,
      `Available options hint: ${choicesHint || "(none)"}`,
      `User message: ${message}`,
    ].join("\n");

    const modelPromise = generateText({
      model: ambiguityGateway.languageModel(AMBIGUITY_MODEL),
      temperature: 0,
      maxOutputTokens: 180,
      prompt,
    });
    const timeoutMs =
      Number.isFinite(AMBIGUITY_TIMEOUT_MS) && AMBIGUITY_TIMEOUT_MS >= 400
        ? AMBIGUITY_TIMEOUT_MS
        : 1600;
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), timeoutMs);
    });
    const result = await Promise.race([modelPromise, timeoutPromise]);
    if (!result || typeof result !== "object" || !("text" in result)) {
      return sanitizeInterpretation({
        raw: null,
        message,
        lastQuestion,
        choicesHint,
        fallbackAmbiguous,
        fallbackAll,
      });
    }
    const json = extractJsonObject(String(result.text || ""));
    const parsed = json ? JSON.parse(json) : null;
    return sanitizeInterpretation({
      raw: parsed,
      message,
      lastQuestion,
      choicesHint,
      fallbackAmbiguous,
      fallbackAll,
    });
  } catch {
    return sanitizeInterpretation({
      raw: null,
      message,
      lastQuestion,
      choicesHint,
      fallbackAmbiguous,
      fallbackAll,
    });
  }
}
