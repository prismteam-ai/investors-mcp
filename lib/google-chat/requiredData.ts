function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildRequiredDataQuestion(params: {
  missingFields: string[];
  subjectLabel?: string;
  onboardingIntro?: string;
}): string {
  const missing = Array.from(
    new Set(
      (params.missingFields || [])
        .map((value) => normalizeWhitespace(value))
        .filter(Boolean)
    )
  );
  if (!missing.length) return "";

  const subject = normalizeWhitespace(params.subjectLabel) || "candidate";
  const intro =
    normalizeWhitespace(params.onboardingIntro) ||
    "Great, I can help with onboarding.";

  if (
    missing.length === 3 &&
    missing.includes("full name") &&
    missing.includes("candidate email") &&
    missing.includes("start date")
  ) {
    return `${intro} Please share the ${subject}'s full name, email, and start date.`;
  }

  if (missing.length === 1) {
    return `Please share the ${subject}'s ${missing[0]}.`;
  }

  if (missing.length === 2) {
    return `Please share the remaining required details: ${missing[0]} and ${missing[1]}.`;
  }

  return `Please share the remaining required details: ${missing.join(", ")}.`;
}
