export type AgentSmallTalkParams = {
  hasState: boolean;
  lastQuestion?: string;
  introWithoutState: string[];
};

export const SHARED_AGENT_CHARACTERISTICS = [
  "Natural language works for normal conversation.",
  "If required details are missing, I ask targeted follow-up questions.",
  "You can always use /help for guidance and /reset to start over.",
];

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isLikelySmallTalkMessage(rawMessage: string): boolean {
  const message = normalizeWhitespace(rawMessage);
  if (!message) return false;
  if (message.startsWith("/")) return false;

  return (
    /\b(hi|hello|hey|yo|good morning|good afternoon|good evening|thanks|thank you|sup|what's up|how are you)\b/i.test(
      message
    ) && message.length <= 80
  );
}

export function buildAgentSmallTalkResponse(params: AgentSmallTalkParams): string {
  const { hasState, lastQuestion, introWithoutState } = params;
  if (hasState) {
    return [
      "Hi. We can keep going here.",
      normalizeWhitespace(lastQuestion)
        ? `Last question: ${normalizeWhitespace(lastQuestion)}`
        : "Share your next input when ready.",
    ].join("\n");
  }
  return introWithoutState.join("\n");
}

export function buildSharedAgentHelpCharacteristicsBlock(): string {
  return SHARED_AGENT_CHARACTERISTICS.map((line) => `- ${line}`).join("\n");
}
