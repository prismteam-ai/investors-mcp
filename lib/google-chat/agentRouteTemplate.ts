import { inferAmbiguousReplyContext } from "@/lib/google-chat/ambiguity";
import { inferAgentIntent } from "@/lib/google-chat/intent";

export type SharedRouteIntentResolution = {
  intent: string;
  transformedMessage: string;
  confidence: "high" | "medium" | "low";
  ambiguityApplied: boolean;
  useAllFromLastQuestion: boolean;
};

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export async function resolveSharedAgentIntent(params: {
  agentName: string;
  message: string;
  modeHint: string;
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
  choicesHint?: string;
  intentGuidance?: string[];
}): Promise<SharedRouteIntentResolution> {
  const rawMessage = normalizeWhitespace(params.message);
  const context = params.context || {};
  if (!rawMessage) {
    return {
      intent: normalizeWhitespace(params.defaultIntent).toLowerCase() || "message",
      transformedMessage: "",
      confidence: "low",
      ambiguityApplied: false,
      useAllFromLastQuestion: false,
    };
  }

  const shouldTryAmbiguity =
    Boolean(context.hasState) &&
    Boolean(context.hasLastQuestion) &&
    Boolean(normalizeWhitespace(context.lastQuestion)) &&
    !Boolean(context.hasAttachmentText);

  const ambiguous = shouldTryAmbiguity
    ? await inferAmbiguousReplyContext({
        message: rawMessage,
        lastQuestion: context.lastQuestion,
        choicesHint: params.choicesHint,
        modeHint: params.modeHint,
      })
    : {
        originalMessage: rawMessage,
        interpretedMessage: rawMessage,
        isAmbiguousShortReply: false,
        contextApplied: false,
        useAllFromLastQuestion: false,
      };

  const messageForIntent = ambiguous.contextApplied
    ? normalizeWhitespace(ambiguous.interpretedMessage)
    : rawMessage;

  const inferred = await inferAgentIntent({
    agentName: params.agentName,
    message: messageForIntent,
    allowedIntents: params.allowedIntents,
    defaultIntent: params.defaultIntent,
    context,
    intentGuidance: params.intentGuidance,
  });

  return {
    intent: normalizeWhitespace(inferred.intent).toLowerCase(),
    transformedMessage: normalizeWhitespace(inferred.transformedMessage) || messageForIntent,
    confidence: inferred.confidence,
    ambiguityApplied: ambiguous.contextApplied,
    useAllFromLastQuestion: ambiguous.useAllFromLastQuestion,
  };
}
