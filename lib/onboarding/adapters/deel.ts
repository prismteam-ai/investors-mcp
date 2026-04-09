import type { OnboardingCandidateProfile } from "@/lib/onboarding/onboardingAgent";

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildWebhookHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const webhookToken = normalizeWhitespace(process.env.ONBOARDING_DEEL_WEBHOOK_TOKEN);
  if (webhookToken) {
    headers.authorization = `Bearer ${webhookToken}`;
  }
  return headers;
}

async function callDeelWebhook(params: {
  profile: OnboardingCandidateProfile;
  requestedBy: string;
  requestedAt: string;
}): Promise<{ ref: string; message: string }> {
  const webhookUrl = normalizeWhitespace(process.env.ONBOARDING_DEEL_WEBHOOK_URL);
  if (!webhookUrl) {
    throw new Error(
      "ONBOARDING_DEEL_WEBHOOK_URL is not configured. Keep dry-run enabled or configure a Deel integration webhook."
    );
  }

  const response = await fetch(webhookUrl, {
    method: "POST",
    headers: buildWebhookHeaders(),
    body: JSON.stringify({
      system: "deel",
      profile: params.profile,
      requestedBy: params.requestedBy,
      requestedAt: params.requestedAt,
    }),
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => ({}))) as {
    ref?: unknown;
    message?: unknown;
    status?: unknown;
  };

  if (!response.ok) {
    const detail = normalizeWhitespace(payload.message || payload.status);
    throw new Error(
      detail || `Deel provisioning webhook failed with HTTP ${response.status}.`
    );
  }

  const ref = normalizeWhitespace(payload.ref) || `deel:webhook:${params.requestedAt}`;
  const message =
    normalizeWhitespace(payload.message) ||
    `Submitted Deel onboarding request for ${params.profile.fullName}.`;

  return { ref, message };
}

export async function executeDeelProvisioning(params: {
  profile: OnboardingCandidateProfile;
  dryRun: boolean;
  requestedBy: string;
  requestedAt: string;
}): Promise<{ ref: string; message: string }> {
  if (params.dryRun) {
    return {
      ref: `deel:dry-run:${params.profile.workEmail || params.profile.personalEmail}:${params.requestedAt.slice(0, 19)}`,
      message: `DRY-RUN: would start Deel onboarding for ${params.profile.fullName}.`,
    };
  }

  return callDeelWebhook({
    profile: params.profile,
    requestedBy: params.requestedBy,
    requestedAt: params.requestedAt,
  });
}
