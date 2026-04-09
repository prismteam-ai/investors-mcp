import { createSign } from "node:crypto";

export type GoogleServiceAccountCredentials = {
  clientEmail: string;
  privateKey: string;
};

const accessTokenCache = new Map<string, { token: string; expiresAtMs: number }>();
const accessTokenInFlight = new Map<string, Promise<string | null>>();

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePrivateKey(value: string): string {
  return value.replace(/\\n/g, "\n").trim();
}

function toBase64Url(value: string): string {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function resolveGoogleServiceAccountCredentials(params?: {
  jsonEnvNames?: string[];
  emailEnvNames?: string[];
  privateKeyEnvNames?: string[];
}): GoogleServiceAccountCredentials | null {
  const jsonEnvNames = params?.jsonEnvNames || [];
  for (const envName of jsonEnvNames) {
    const raw = normalizeWhitespace(process.env[envName]);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as {
        client_email?: unknown;
        private_key?: unknown;
      };
      const clientEmail = normalizeWhitespace(parsed.client_email).toLowerCase();
      const privateKey = normalizePrivateKey(String(parsed.private_key || ""));
      if (clientEmail && privateKey) return { clientEmail, privateKey };
    } catch {
      // continue with split env vars
    }
  }

  const emailEnvNames = params?.emailEnvNames || [];
  const privateKeyEnvNames = params?.privateKeyEnvNames || [];
  const clientEmail = emailEnvNames
    .map((name) => normalizeWhitespace(process.env[name]).toLowerCase())
    .find(Boolean);
  const privateKey = privateKeyEnvNames
    .map((name) => normalizePrivateKey(String(process.env[name] || "")))
    .find(Boolean);

  if (!clientEmail || !privateKey) return null;
  return { clientEmail, privateKey };
}

async function requestGoogleAccessToken(params: {
  credentials: GoogleServiceAccountCredentials;
  scope: string;
  subject?: string;
  audience?: string;
}): Promise<string | null> {
  const issuedAt = Math.floor(Date.now() / 1000);
  const exp = issuedAt + 3500;
  const header = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = {
    iss: params.credentials.clientEmail,
    scope: params.scope,
    aud: params.audience || "https://oauth2.googleapis.com/token",
    iat: issuedAt,
    exp,
    ...(params.subject ? { sub: params.subject } : {}),
  };
  const claimSet = toBase64Url(JSON.stringify(payload));
  const unsignedJwt = `${header}.${claimSet}`;

  const signer = createSign("RSA-SHA256");
  signer.update(unsignedJwt);
  signer.end();

  const signature = signer
    .sign(params.credentials.privateKey, "base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  const assertion = `${unsignedJwt}.${signature}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    cache: "no-store",
  });

  if (!response.ok) return null;

  const json = (await response.json().catch(() => ({}))) as {
    access_token?: unknown;
    expires_in?: unknown;
  };

  const token = normalizeWhitespace(json.access_token);
  if (!token) return null;

  const expiresInSec = Number.parseInt(String(json.expires_in || "3600"), 10);
  const safeExpiresIn = Number.isFinite(expiresInSec)
    ? Math.max(300, expiresInSec)
    : 3600;

  const cacheKey = [
    params.credentials.clientEmail,
    params.scope,
    params.subject || "",
    params.audience || "",
  ].join("|");

  accessTokenCache.set(cacheKey, {
    token,
    expiresAtMs: Date.now() + safeExpiresIn * 1000,
  });

  return token;
}

export async function getGoogleServiceAccountAccessToken(params: {
  credentials: GoogleServiceAccountCredentials;
  scope: string | string[];
  subject?: string;
  audience?: string;
}): Promise<string | null> {
  const scope = Array.isArray(params.scope)
    ? params.scope.map((row) => normalizeWhitespace(row)).filter(Boolean).join(" ")
    : normalizeWhitespace(params.scope);
  if (!scope) return null;

  const subject = normalizeWhitespace(params.subject).toLowerCase();
  const audience = normalizeWhitespace(params.audience);
  const cacheKey = [params.credentials.clientEmail, scope, subject, audience].join("|");

  const cached = accessTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 30_000) {
    return cached.token;
  }

  const inFlight = accessTokenInFlight.get(cacheKey);
  if (inFlight) return inFlight;

  const request = requestGoogleAccessToken({
    credentials: params.credentials,
    scope,
    subject: subject || undefined,
    audience: audience || undefined,
  });
  accessTokenInFlight.set(cacheKey, request);

  try {
    return await request;
  } finally {
    accessTokenInFlight.delete(cacheKey);
  }
}
