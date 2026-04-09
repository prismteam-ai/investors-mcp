import { randomBytes } from "node:crypto";
import {
  getGoogleServiceAccountAccessToken,
  resolveGoogleServiceAccountCredentials,
} from "@/lib/google/serviceAccountJwt";
import type { OnboardingCandidateProfile } from "@/lib/onboarding/onboardingAgent";

const GOOGLE_DIRECTORY_SCOPE = "https://www.googleapis.com/auth/admin.directory.user";

type GoogleDirectoryUser = {
  id?: unknown;
  primaryEmail?: unknown;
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

function parseBoolean(value: unknown, fallback: boolean): boolean {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return fallback;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

function splitName(fullName: string): { givenName: string; familyName: string } {
  const parts = normalizeWhitespace(fullName).split(" ").filter(Boolean);
  if (!parts.length) return { givenName: "New", familyName: "Hire" };
  if (parts.length === 1) return { givenName: parts[0], familyName: "Hire" };
  return {
    givenName: parts[0],
    familyName: parts.slice(1).join(" "),
  };
}

function slugFromName(fullName: string): string {
  const normalized = normalizeWhitespace(fullName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/\.+/g, ".")
    .replace(/^\.+|\.+$/g, "");
  return normalized || `new.hire.${Date.now()}`;
}

function resolvePrimaryEmail(profile: OnboardingCandidateProfile): string {
  const explicitWorkEmail = normalizeEmail(profile.workEmail);
  if (explicitWorkEmail) return explicitWorkEmail;

  const domain = normalizeWhitespace(process.env.ONBOARDING_GOOGLE_WORKSPACE_DOMAIN).toLowerCase();
  if (!domain) {
    throw new Error(
      "Candidate work email is missing and ONBOARDING_GOOGLE_WORKSPACE_DOMAIN is not configured."
    );
  }

  const localPart = slugFromName(profile.fullName);
  return `${localPart}@${domain}`;
}

function generateTemporaryPassword(length = 20): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^*";
  const bytes = randomBytes(length);
  let password = "";
  for (let index = 0; index < length; index += 1) {
    password += alphabet[bytes[index] % alphabet.length];
  }
  return password;
}

function extractErrorMessage(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const source = payload as { error?: unknown };
  if (!source.error || typeof source.error !== "object") return "";
  const errorRecord = source.error as { message?: unknown };
  return normalizeWhitespace(errorRecord.message);
}

async function getExistingWorkspaceUser(params: {
  accessToken: string;
  primaryEmail: string;
}): Promise<{ id: string; primaryEmail: string } | null> {
  const response = await fetch(
    `https://admin.googleapis.com/admin/directory/v1/users/${encodeURIComponent(params.primaryEmail)}`,
    {
      method: "GET",
      headers: {
        authorization: `Bearer ${params.accessToken}`,
        accept: "application/json",
      },
      cache: "no-store",
    }
  );

  if (response.status === 404) return null;

  const payload = (await response.json().catch(() => ({}))) as GoogleDirectoryUser;

  if (!response.ok) {
    const message = extractErrorMessage(payload) || `Google Directory lookup failed with HTTP ${response.status}.`;
    throw new Error(message);
  }

  const id = normalizeWhitespace(payload.id);
  const primaryEmail = normalizeEmail(payload.primaryEmail) || normalizeEmail(params.primaryEmail);
  if (!id && !primaryEmail) return null;

  return {
    id: id || primaryEmail,
    primaryEmail,
  };
}

async function createWorkspaceUser(params: {
  accessToken: string;
  profile: OnboardingCandidateProfile;
  primaryEmail: string;
}): Promise<{ id: string; primaryEmail: string }> {
  const name = splitName(params.profile.fullName);
  const changePasswordAtNextLogin = parseBoolean(
    process.env.ONBOARDING_GOOGLE_WORKSPACE_FORCE_PASSWORD_CHANGE,
    true
  );
  const suspended = parseBoolean(process.env.ONBOARDING_GOOGLE_WORKSPACE_SUSPENDED, false);
  const orgUnitPath = normalizeWhitespace(process.env.ONBOARDING_GOOGLE_WORKSPACE_ORG_UNIT_PATH);

  const response = await fetch("https://admin.googleapis.com/admin/directory/v1/users", {
    method: "POST",
    headers: {
      authorization: `Bearer ${params.accessToken}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      primaryEmail: params.primaryEmail,
      name: {
        givenName: name.givenName,
        familyName: name.familyName,
      },
      password: generateTemporaryPassword(),
      changePasswordAtNextLogin,
      suspended,
      orgUnitPath: orgUnitPath || undefined,
      recoveryEmail: normalizeEmail(params.profile.personalEmail) || undefined,
    }),
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => ({}))) as GoogleDirectoryUser;

  if (!response.ok) {
    const message = extractErrorMessage(payload) || `Google Directory create user failed with HTTP ${response.status}.`;
    throw new Error(message);
  }

  const id = normalizeWhitespace(payload.id) || normalizeEmail(payload.primaryEmail);
  const primaryEmail = normalizeEmail(payload.primaryEmail) || normalizeEmail(params.primaryEmail);
  if (!id || !primaryEmail) {
    throw new Error("Google Directory user create response did not include id/email.");
  }

  return { id, primaryEmail };
}

function resolveAdminSubjectEmail(): string {
  return normalizeEmail(
    process.env.ONBOARDING_GOOGLE_WORKSPACE_ADMIN_SUBJECT ||
      process.env.ONBOARDING_GOOGLE_WORKSPACE_ADMIN_EMAIL
  );
}

export async function executeGoogleWorkspaceProvisioning(params: {
  profile: OnboardingCandidateProfile;
  dryRun: boolean;
  requestedAt: string;
}): Promise<{ ref: string; message: string }> {
  const primaryEmail = resolvePrimaryEmail(params.profile);

  if (params.dryRun) {
    return {
      ref: `google_workspace:dry-run:${primaryEmail}:${params.requestedAt.slice(0, 19)}`,
      message: `DRY-RUN: would create Google Workspace account for ${params.profile.fullName} (${primaryEmail}).`,
    };
  }

  const adminSubject = resolveAdminSubjectEmail();
  if (!adminSubject) {
    throw new Error(
      "ONBOARDING_GOOGLE_WORKSPACE_ADMIN_SUBJECT (or ONBOARDING_GOOGLE_WORKSPACE_ADMIN_EMAIL) is required for Google Workspace live provisioning."
    );
  }

  const credentials = resolveGoogleServiceAccountCredentials({
    jsonEnvNames: [
      "ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_JSON",
      "ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_JSON",
    ],
    emailEnvNames: [
      "ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_EMAIL",
      "ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_EMAIL",
    ],
    privateKeyEnvNames: [
      "ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_PRIVATE_KEY",
      "ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_PRIVATE_KEY",
    ],
  });

  if (!credentials) {
    throw new Error(
      "Google Workspace service-account credentials are missing. Configure ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_JSON (or split email/private key vars)."
    );
  }

  const accessToken = await getGoogleServiceAccountAccessToken({
    credentials,
    scope: GOOGLE_DIRECTORY_SCOPE,
    subject: adminSubject,
  });
  if (!accessToken) {
    throw new Error("Failed to acquire Google Workspace access token for Admin SDK Directory API.");
  }

  const existing = await getExistingWorkspaceUser({
    accessToken,
    primaryEmail,
  });
  if (existing) {
    return {
      ref: `google_workspace:user:${existing.id}`,
      message: `Google Workspace account already exists for ${params.profile.fullName} (${existing.primaryEmail}).`,
    };
  }

  const created = await createWorkspaceUser({
    accessToken,
    profile: params.profile,
    primaryEmail,
  });

  return {
    ref: `google_workspace:user:${created.id}`,
    message: `Created Google Workspace account for ${params.profile.fullName} (${created.primaryEmail}).`,
  };
}
