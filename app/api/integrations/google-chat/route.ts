import { createSign } from "node:crypto";
import mammoth from "mammoth";
import { generateText } from "ai";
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
import { loadPitchRuntimeSettings } from "@/lib/mcp/pitchRuntimeSettings";
import {
  ingestBrainDumpIntoRag,
  type IngestBrainDumpResult,
} from "@/lib/rag/ingestBrainDump";
import {
  buildAgentSmallTalkResponse,
  buildSharedAgentHelpCharacteristicsBlock,
  isLikelySmallTalkMessage,
} from "@/lib/google-chat/smalltalk";
import { CHAT_RESPONSE_EMOJIS } from "@/lib/google-chat/responseStyle";
import { resolveSharedAgentIntent } from "@/lib/google-chat/agentRouteTemplate";
import { createPreferredGateway } from "@/lib/ai/gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SESSION_KEY_PREFIX = "google-chat-pitch-session";
const CHAT_RESPONSE_TIMEOUT_MS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_RESPONSE_TIMEOUT_MS || "8000"),
  10
);
const CHAT_MEDIA_DOWNLOAD_TIMEOUT_MS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_MEDIA_DOWNLOAD_TIMEOUT_MS || "6000"),
  10
);
const CHAT_MAX_TEXT_ATTACHMENT_BYTES = Number.parseInt(
  String(process.env.GOOGLE_CHAT_MAX_TEXT_ATTACHMENT_BYTES || "200000"),
  10
);
const CHAT_MAX_ATTACHMENT_CHARS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_MAX_ATTACHMENT_CHARS || "12000"),
  10
);
const CHAT_MAX_ATTACHMENTS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_MAX_ATTACHMENTS || "2"),
  10
);
const CHAT_MIN_THINKING_MS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_MIN_THINKING_MS || "1200"),
  10
);
const CHAT_BRAIN_DUMP_RAG_ENABLED = (() => {
  const normalized = String(process.env.GOOGLE_CHAT_BRAIN_DUMP_RAG_ENABLED || "true")
    .trim()
    .toLowerCase();
  return !["0", "false", "off", "no"].includes(normalized);
})();
const commentApplyGateway = createPreferredGateway();
const GOOGLE_CHAT_COMMENT_APPLY_MODEL =
  process.env.GOOGLE_CHAT_COMMENT_APPLY_MODEL || "openai/gpt-5.4-nano";
const GOOGLE_CHAT_COMMENT_APPLY_TIMEOUT_MS = Number.parseInt(
  String(process.env.GOOGLE_CHAT_COMMENT_APPLY_TIMEOUT_MS || "3500"),
  10
);

type GoogleChatUser = {
  email?: string;
  displayName?: string;
  type?: string;
  name?: string;
};

type GoogleChatAttachment = {
  name?: string;
  contentName?: string;
  contentType?: string;
  source?: string;
  downloadUri?: string;
  attachmentDataRef?: {
    resourceName?: string;
    attachmentUploadToken?: string;
  };
  driveDataRef?: {
    driveFileId?: string;
  };
};

type PitchReviewerIdentity = {
  id?: string;
  email?: string;
  displayName?: string;
  source?: "google_chat";
};

type ReviewedDocComment = {
  commentId: string;
  author: string;
  quoted: string;
  focus: string;
};

type GoogleChatEvent = {
  type?: string;
  token?: string;
  action?: {
    actionMethodName?: string;
    function?: string;
    parameters?: Array<{
      key?: string;
      value?: string;
    }>;
  };
  common?: {
    invokedFunction?: string;
  };
  commonEventObject?: {
    invokedFunction?: string;
    parameters?: Record<string, unknown>;
  };
  user?: GoogleChatUser;
  message?: {
    name?: string;
    text?: string;
    argumentText?: string;
    sender?: GoogleChatUser;
    thread?: { name?: string };
    attachment?: GoogleChatAttachment[];
    attachments?: GoogleChatAttachment[];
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
      name?: string;
      text?: string;
      argumentText?: string;
      sender?: GoogleChatUser;
      thread?: { name?: string };
      attachment?: GoogleChatAttachment[];
      attachments?: GoogleChatAttachment[];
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
      name?: string;
      text?: string;
      argumentText?: string;
      sender?: GoogleChatUser;
      thread?: { name?: string };
      attachment?: GoogleChatAttachment[];
      attachments?: GoogleChatAttachment[];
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
  lastGeneratedDocUrl?: string;
  lastGeneratedDocId?: string;
  lastGeneratedDocTitle?: string;
  pendingPitchBrainDump?: string;
  pendingPitchRequestedAt?: string;
  pendingDocReviewChoices?: RecentPitchDoc[];
  pendingDocReviewAskedAt?: string;
  lastReviewedDocUrl?: string;
  lastReviewedDocId?: string;
  lastReviewedDocTitle?: string;
  lastReviewedCommentThreads?: ReviewedDocComment[];
  lastReviewedAt?: string;
};

type GoogleServiceAccountCredentials = {
  clientEmail: string;
  privateKey: string;
};

const googleAccessTokenCache = new Map<
  string,
  {
    token: string;
    expiresAtMs: number;
  }
>();
const googleAccessTokenInFlight = new Map<string, Promise<string | null>>();

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function stripWrappingQuotes(value: string): string {
  const trimmed = String(value || "").trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeEmail(value: unknown): string {
  return stripWrappingQuotes(String(value ?? ""))
    .replace(/\\[rn]/gi, " ")
    .replace(/\r/g, " ")
    .replace(/\n/g, " ")
    .replace(/\s+/g, "")
    .toLowerCase();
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

function toBase64Url(value: string): string {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function normalizePrivateKey(value: string): string {
  return stripWrappingQuotes(value).replace(/\\n/g, "\n").trim();
}

function parseServiceAccountCredentialsFromJsonRaw(
  jsonRaw: string
): GoogleServiceAccountCredentials | null {
  if (!jsonRaw) return null;
  const parseCandidates = Array.from(new Set([jsonRaw, stripWrappingQuotes(jsonRaw)])).filter(
    Boolean
  );
  for (const candidate of parseCandidates) {
    try {
      const parsedRaw = JSON.parse(candidate) as unknown;
      const parsed =
        typeof parsedRaw === "string"
          ? (JSON.parse(parsedRaw) as { client_email?: unknown; private_key?: unknown })
          : (parsedRaw as { client_email?: unknown; private_key?: unknown });
      const clientEmail = normalizeEmail(parsed.client_email);
      const privateKey = normalizePrivateKey(String(parsed.private_key || ""));
      if (clientEmail && privateKey) {
        return { clientEmail, privateKey };
      }
    } catch {
      // try next parse candidate
    }
  }
  return null;
}

function getGoogleServiceAccountCredentials(): GoogleServiceAccountCredentials | null {
  const jsonRaw = String(process.env.GOOGLE_CHAT_SERVICE_ACCOUNT_JSON || "").trim();
  if (jsonRaw) {
    const fromJson = parseServiceAccountCredentialsFromJsonRaw(jsonRaw);
    if (fromJson) return fromJson;
  }

  const clientEmail = normalizeEmail(
    process.env.GOOGLE_CHAT_SERVICE_ACCOUNT_EMAIL ||
      process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ||
      ""
  );
  const privateKey = normalizePrivateKey(
    String(
      process.env.GOOGLE_CHAT_SERVICE_ACCOUNT_PRIVATE_KEY ||
        process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY ||
        ""
    )
  );
  if (!clientEmail || !privateKey) return null;
  return { clientEmail, privateKey };
}

function getGoogleDocsImpersonationCredentials(): GoogleServiceAccountCredentials | null {
  const jsonRaw = String(process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_SERVICE_ACCOUNT_JSON || "").trim();
  return parseServiceAccountCredentialsFromJsonRaw(jsonRaw);
}

function envFlagEnabled(value: unknown, defaultValue = false): boolean {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return defaultValue;
  return !["0", "false", "off", "no"].includes(normalized);
}

async function getGoogleAccessToken(
  scopes: string[],
  options?: {
    credentials?: GoogleServiceAccountCredentials | null;
    subject?: string;
  }
): Promise<string | null> {
  const normalizedScopes = Array.from(
    new Set(
      scopes
        .map((scope) => normalizeWhitespace(scope))
        .filter(Boolean)
    )
  ).sort();
  if (!normalizedScopes.length) return null;
  const scopeKey = normalizedScopes.join(" ");
  const credentials = options?.credentials ?? getGoogleServiceAccountCredentials();
  if (!credentials) return null;
  const subject = normalizeEmail(options?.subject || "");
  const cacheKey = `${credentials.clientEmail}|${subject || "-"}|${scopeKey}`;

  const cached = googleAccessTokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 30_000) {
    return cached.token;
  }

  const inFlight = googleAccessTokenInFlight.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const nextInFlight = (async () => {
  const issuedAt = Math.floor(Date.now() / 1000);
  const exp = issuedAt + 3500;
  const header = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims: Record<string, unknown> = {
    iss: credentials.clientEmail,
    scope: scopeKey,
    aud: "https://oauth2.googleapis.com/token",
    iat: issuedAt,
    exp,
  };
  if (subject) claims.sub = subject;
  const claimSet = toBase64Url(JSON.stringify(claims));
  const unsignedJwt = `${header}.${claimSet}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsignedJwt);
  signer.end();
  const signature = signer
    .sign(credentials.privateKey, "base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  const assertion = `${unsignedJwt}.${signature}`;

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    cache: "no-store",
  });
  if (!tokenResponse.ok) return null;

  const payload = (await tokenResponse.json().catch(() => ({}))) as {
    access_token?: unknown;
    expires_in?: unknown;
  };
  const token = normalizeWhitespace(payload.access_token);
  if (!token) return null;
  const expiresInSec = Number.parseInt(String(payload.expires_in || "3600"), 10);
  googleAccessTokenCache.set(cacheKey, {
    token,
    expiresAtMs: Date.now() + (Number.isFinite(expiresInSec) ? Math.max(300, expiresInSec) : 3600) * 1000,
  });
  return token;
  })();

  googleAccessTokenInFlight.set(cacheKey, nextInFlight);
  try {
    return await nextInFlight;
  } finally {
    googleAccessTokenInFlight.delete(cacheKey);
  }
}

async function getGoogleChatAppAccessToken(): Promise<string | null> {
  return getGoogleAccessToken(["https://www.googleapis.com/auth/chat.bot"]);
}

function normalizeSpaceResourceName(value: unknown): string {
  const spaceName = normalizeWhitespace(value);
  if (!spaceName) return "";
  return /^spaces\/[^/]+$/i.test(spaceName) ? spaceName : "";
}

function normalizeMessageResourceName(value: unknown): string {
  const messageName = normalizeWhitespace(value);
  if (!messageName) return "";
  return /^spaces\/[^/]+\/messages\/[^/]+$/i.test(messageName) ? messageName : "";
}

async function createGoogleChatApiMessage(params: {
  spaceName: string;
  threadName?: string;
  text: string;
}): Promise<string | null> {
  const token = await getGoogleChatAppAccessToken();
  if (!token) return null;
  const spaceName = normalizeSpaceResourceName(params.spaceName);
  if (!spaceName) return null;

  const body: Record<string, unknown> = {
    text: truncateText(params.text, 12000),
  };
  const threadName = normalizeThreadResourceName(params.threadName);
  if (threadName) body.thread = { name: threadName };

  try {
    const response = await fetch(`https://chat.googleapis.com/v1/${spaceName}/messages`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (!response.ok) return null;
    const payload = (await response.json().catch(() => ({}))) as { name?: unknown };
    const name = normalizeMessageResourceName(payload.name);
    return name || null;
  } catch {
    return null;
  }
}

async function updateGoogleChatApiMessageText(params: {
  messageName: string;
  text: string;
}): Promise<boolean> {
  const token = await getGoogleChatAppAccessToken();
  if (!token) return false;
  const messageName = normalizeMessageResourceName(params.messageName);
  if (!messageName) return false;

  try {
    const response = await fetch(
      `https://chat.googleapis.com/v1/${messageName}?updateMask=text`,
      {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          text: truncateText(params.text, 12000),
        }),
        cache: "no-store",
      }
    );
    return response.ok;
  } catch {
    return false;
  }
}

function looksLikeEmailAddress(value: string): boolean {
  return /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(normalizeWhitespace(value));
}

function parseEmailList(value: unknown): string[] {
  const raw = String(value ?? "");
  if (!raw.trim()) return [];
  const dedupe = new Set<string>();
  for (const row of raw.split(/[,\n;]+/)) {
    const email = normalizeEmail(row);
    if (!looksLikeEmailAddress(email)) continue;
    dedupe.add(email);
  }
  return Array.from(dedupe);
}

async function findMyDriveFolderId(params: {
  token: string;
  folderName: string;
}): Promise<string | null> {
  const folderName = normalizeWhitespace(params.folderName) || "Pitch Docs";
  const escapedFolderName = folderName.replace(/'/g, "\\'");
  const query = `mimeType='application/vnd.google-apps.folder' and trashed=false and name='${escapedFolderName}'`;
  try {
    const listResponse = await fetch(
      `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({
        q: query,
        fields: "files(id,name)",
        pageSize: "1",
        orderBy: "createdTime desc",
      }).toString()}`,
      {
        headers: {
          authorization: `Bearer ${params.token}`,
        },
        cache: "no-store",
      }
    );
    if (listResponse.ok) {
      const listPayload = (await listResponse.json().catch(() => ({}))) as {
        files?: Array<{ id?: unknown }>;
      };
      const existingFolderId = normalizeWhitespace(listPayload.files?.[0]?.id);
      if (existingFolderId) return existingFolderId;
    }
  } catch {
    return null;
  }

  return null;
}

async function findOrCreateMyDriveFolder(params: {
  token: string;
  folderName: string;
}): Promise<string | null> {
  const folderName = normalizeWhitespace(params.folderName) || "Pitch Docs";
  const existingFolderId = await findMyDriveFolderId({
    token: params.token,
    folderName,
  });
  if (existingFolderId) return existingFolderId;

  try {
    const createResponse = await fetch(
      "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${params.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: folderName,
          mimeType: "application/vnd.google-apps.folder",
        }),
        cache: "no-store",
      }
    );
    if (!createResponse.ok) return null;
    const createPayload = (await createResponse.json().catch(() => ({}))) as {
      id?: unknown;
    };
    return normalizeWhitespace(createPayload.id) || null;
  } catch {
    return null;
  }
}

type RecentPitchDoc = {
  id: string;
  name: string;
  url: string;
  modifiedTime: string;
};

async function listRecentPitchDocsFromFolder(params: {
  token: string;
  folderId: string;
  limit?: number;
}): Promise<RecentPitchDoc[]> {
  const folderId = normalizeWhitespace(params.folderId);
  if (!folderId) return [];
  const pageSize = Math.min(Math.max(params.limit || 5, 1), 10);
  const query = `'${folderId.replace(/'/g, "\\'")}' in parents and mimeType='application/vnd.google-apps.document' and trashed=false`;

  try {
    const response = await fetch(
      `https://www.googleapis.com/drive/v3/files?${new URLSearchParams({
        q: query,
        fields: "files(id,name,webViewLink,modifiedTime)",
        pageSize: String(pageSize),
        orderBy: "modifiedTime desc",
        supportsAllDrives: "true",
      }).toString()}`,
      {
        headers: {
          authorization: `Bearer ${params.token}`,
        },
        cache: "no-store",
      }
    );
    if (!response.ok) return [];
    const payload = (await response.json().catch(() => ({}))) as {
      files?: Array<{
        id?: unknown;
        name?: unknown;
        webViewLink?: unknown;
        modifiedTime?: unknown;
      }>;
    };
    const rows = Array.isArray(payload.files) ? payload.files : [];
    return rows
      .map((row) => {
        const id = normalizeWhitespace(row.id);
        const name = normalizeWhitespace(row.name);
        const modifiedTime = normalizeWhitespace(row.modifiedTime);
        const url =
          normalizeWhitespace(row.webViewLink) || (id ? `https://docs.google.com/document/d/${id}/edit` : "");
        if (!id || !name || !url) return null;
        return {
          id,
          name,
          url,
          modifiedTime,
        };
      })
      .filter((row): row is RecentPitchDoc => Boolean(row));
  } catch {
    return [];
  }
}

async function ensureDriveFolderSharedWithEmail(params: {
  token: string;
  folderId: string;
  email: string;
  role?: "reader" | "writer" | "commenter";
}): Promise<boolean> {
  const folderId = normalizeWhitespace(params.folderId);
  const email = normalizeEmail(params.email);
  if (!folderId || !looksLikeEmailAddress(email)) return false;

  try {
    const permissionResponse = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}/permissions?supportsAllDrives=true&sendNotificationEmail=false&fields=id`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${params.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          type: "user",
          role: params.role || "writer",
          emailAddress: email,
        }),
        cache: "no-store",
      }
    );
    if (permissionResponse.ok) return true;

    const payload = (await permissionResponse.json().catch(() => ({}))) as {
      error?: {
        message?: unknown;
        errors?: Array<{ reason?: unknown }>;
      };
    };
    const reason = normalizeWhitespace(payload.error?.errors?.[0]?.reason).toLowerCase();
    const message = normalizeWhitespace(payload.error?.message);
    if (reason === "alreadyexists" || /already has access|already exists/i.test(message)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function createGoogleDocForPitch(params: {
  title: string;
  markdown: string;
  shareWithEmail?: string;
}): Promise<{ url: string; folderUrl?: string; warning?: string } | { error: string } | null> {
  const docsScopes = [
    "https://www.googleapis.com/auth/documents",
    "https://www.googleapis.com/auth/drive",
  ];
  const impersonationSubject = normalizeEmail(
    process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT || ""
  );
  const createInMyDrive = envFlagEnabled(process.env.GOOGLE_CHAT_DOCS_CREATE_IN_MYDRIVE, true);
  const shouldPreferImpersonatedMyDrive =
    createInMyDrive && Boolean(impersonationSubject);
  const allowSharedDriveFallback = envFlagEnabled(
    process.env.GOOGLE_CHAT_DOCS_ALLOW_SHARED_DRIVE_FALLBACK,
    false
  );
  const impersonationCredentials = impersonationSubject
    ? getGoogleDocsImpersonationCredentials()
    : null;
  const fallbackToken = await getGoogleAccessToken(docsScopes);
  const impersonatedToken =
    impersonationSubject && impersonationCredentials
      ? await getGoogleAccessToken(docsScopes, {
          credentials: impersonationCredentials,
          subject: impersonationSubject,
        })
      : null;

  const title = truncateText(normalizeWhitespace(params.title) || "Eevee Agent Pitch", 180);
  const docsParentFolderId = normalizeWhitespace(
    process.env.GOOGLE_CHAT_PITCH_DOCS_PARENT_FOLDER_ID || ""
  );
  const impersonatedFolderName = normalizeWhitespace(
    process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_FOLDER_NAME || "Pitch Docs"
  );
  const impersonatedFolderShareEmails = parseEmailList(
    process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_FOLDER_SHARE_EMAILS ||
      process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_FOLDER_SHARE_EMAIL ||
      "sean@elephant.xyz"
  );
  const requesterEmail = normalizeEmail(params.shareWithEmail || "");
  const folderShareTargets = Array.from(
    new Set([
      ...impersonatedFolderShareEmails,
      ...(looksLikeEmailAddress(requesterEmail) ? [requesterEmail] : []),
    ])
  );
  let documentId = "";
  let documentUrl = "";
  let activeToken = "";
  let activeFolderId = "";
  let folderWarning = "";
  if (createInMyDrive && !impersonationSubject && !allowSharedDriveFallback) {
    return {
      error:
        "Folder-based pitch doc mode is enabled, but GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT is missing. Set it to the owner account (for example eevee@elephant.xyz).",
    };
  }
  if (createInMyDrive && impersonationSubject && !impersonationCredentials && !allowSharedDriveFallback) {
    return {
      error:
        "Folder-based pitch doc mode is enabled, but GOOGLE_CHAT_DOCS_IMPERSONATION_SERVICE_ACCOUNT_JSON is missing or invalid. Set it to the pitch-agent service account JSON.",
    };
  }
  try {
    const attemptCreateWithToken = async (params: {
      token: string;
      parentFolderId?: string;
    }): Promise<
      | {
          ok: true;
          id: string;
          url: string;
        }
      | {
          ok: false;
          reason: string;
          message: string;
        }
    > => {
      const requestBody: Record<string, unknown> = {
        name: title,
        mimeType: "application/vnd.google-apps.document",
      };
      if (params.parentFolderId) {
        requestBody.parents = [params.parentFolderId];
      }
      const createResponse = await fetch(
        "https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,webViewLink",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${params.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(requestBody),
          cache: "no-store",
        }
      );
      if (!createResponse.ok) {
        const errorPayload = (await createResponse.json().catch(() => ({}))) as {
          error?: {
            message?: unknown;
            errors?: Array<{ reason?: unknown }>;
          };
        };
        return {
          ok: false,
          reason: normalizeWhitespace(errorPayload.error?.errors?.[0]?.reason).toLowerCase(),
          message: normalizeWhitespace(errorPayload.error?.message),
        };
      }
      const createPayload = (await createResponse.json().catch(() => ({}))) as {
        id?: unknown;
        webViewLink?: unknown;
      };
      const id = normalizeWhitespace(createPayload.id);
      if (!id) {
        return {
          ok: false,
          reason: "missing_document_id",
          message: "Created a file response without an id.",
        };
      }
      return {
        ok: true,
        id,
        url: normalizeWhitespace(createPayload.webViewLink),
      };
    };

    let createResult:
      | {
          ok: true;
          id: string;
          url: string;
        }
      | {
          ok: false;
          reason: string;
          message: string;
        }
      | null = null;

    if (shouldPreferImpersonatedMyDrive && impersonatedToken) {
      const impersonatedParentFolderId =
        normalizeWhitespace(process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_PARENT_FOLDER_ID || "") ||
        (await findOrCreateMyDriveFolder({
          token: impersonatedToken,
          folderName: impersonatedFolderName,
        }));
      if (impersonatedParentFolderId) {
        const failedShares: string[] = [];
        for (const folderShareEmail of folderShareTargets) {
          const shared = await ensureDriveFolderSharedWithEmail({
            token: impersonatedToken,
            folderId: impersonatedParentFolderId,
            email: folderShareEmail,
            role: "writer",
          });
          if (!shared) {
            failedShares.push(folderShareEmail);
          }
        }
        if (failedShares.length) {
          folderWarning =
            "Created/used the Pitch Docs folder, but couldn't automatically share that folder with: " +
            failedShares.join(", ");
        }
        createResult = await attemptCreateWithToken({
          token: impersonatedToken,
          parentFolderId: impersonatedParentFolderId,
        });
        if (createResult.ok) {
          activeToken = impersonatedToken;
          activeFolderId = impersonatedParentFolderId;
        }
      }
    }

    if ((!createResult || !createResult.ok) && allowSharedDriveFallback && fallbackToken) {
      createResult = await attemptCreateWithToken({
        token: fallbackToken,
        parentFolderId: docsParentFolderId || undefined,
      });
      if (createResult.ok) {
        activeToken = fallbackToken;
        activeFolderId = docsParentFolderId || "";
      }
    }

    if (!createResult || !createResult.ok) {
      const reason = createResult?.reason || "";
      const message = createResult?.message || "";
      if (reason === "storagequotaexceeded") {
        if (impersonationSubject && !impersonatedToken) {
          return {
            error:
              "I couldn't create a Google Doc in the impersonated user Drive because delegated auth failed. Please verify GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT and DWD scopes for Drive/Docs.",
          };
        }
        return {
          error:
            "I couldn't create a Google Doc in the impersonated user's folder. Verify delegated auth and Drive/Docs scopes for GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT.",
        };
      }
      if (!allowSharedDriveFallback && createInMyDrive) {
        return {
          error:
            "I couldn't create a Google Doc in the configured Pitch Docs folder. Shared-drive fallback is disabled; fix impersonated Drive folder access and try again.",
        };
      }
      return {
        error: message
          ? `I couldn't create a Google Doc automatically (${message}).`
          : "I couldn't create a Google Doc automatically with current Google credentials/scopes.",
      };
    }

    documentId = createResult.id;
    documentUrl = createResult.url;
    if (!documentId) return null;
  } catch {
    return null;
  }

  if (!activeToken) return null;

  let warning = folderWarning;
  const markdown = String(params.markdown || "").replace(/\r/g, "").trim();
  const cappedMarkdown =
    markdown.length > 90_000
      ? `${markdown.slice(0, 90_000)}\n\n[Truncated for document size limits]`
      : markdown;
  if (cappedMarkdown) {
    try {
      const updateResponse = await fetch(
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${activeToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            requests: [
              {
                insertText: {
                  location: { index: 1 },
                  text: cappedMarkdown,
                },
              },
            ],
          }),
          cache: "no-store",
        }
      );
      if (!updateResponse.ok) {
        warning = "Created a Google Doc, but could not insert the generated pitch content.";
      }
    } catch {
      warning = "Created a Google Doc, but could not insert the generated pitch content.";
    }
  }

  const emailToShare = normalizeEmail(params.shareWithEmail || "");
  if (emailToShare && looksLikeEmailAddress(emailToShare)) {
    try {
      const permissionResponse = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(documentId)}/permissions?sendNotificationEmail=false`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${activeToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            type: "user",
            role: "writer",
            emailAddress: emailToShare,
          }),
          cache: "no-store",
        }
      );
      if (!permissionResponse.ok && !warning) {
        warning = "Created the Google Doc, but could not automatically share it with you.";
      }
    } catch {
      if (!warning) {
        warning = "Created the Google Doc, but could not automatically share it with you.";
      }
    }
  }

  const folderUrl = activeFolderId
    ? `https://drive.google.com/drive/folders/${encodeURIComponent(activeFolderId)}`
    : "";

  return {
    url: documentUrl || `https://docs.google.com/document/d/${documentId}/edit`,
    folderUrl: folderUrl || undefined,
    warning: warning || undefined,
  };
}

function listMessageAttachments(payload: GoogleChatEvent): GoogleChatAttachment[] {
  const rows = [
    ...(Array.isArray(payload.message?.attachment) ? payload.message?.attachment || [] : []),
    ...(Array.isArray(payload.message?.attachments) ? payload.message?.attachments || [] : []),
  ];
  const deduped: GoogleChatAttachment[] = [];
  const seen = new Set<string>();
  for (const attachment of rows) {
    const name = normalizeWhitespace(attachment?.contentName || attachment?.name);
    const resourceName = normalizeWhitespace(attachment?.attachmentDataRef?.resourceName);
    const dedupeKey = `${name}|${resourceName}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    deduped.push(attachment);
  }
  return deduped;
}

function isSupportedTextAttachment(attachment: GoogleChatAttachment): boolean {
  const contentType = normalizeWhitespace(attachment.contentType).toLowerCase();
  const fileName = normalizeWhitespace(attachment.contentName || attachment.name).toLowerCase();
  if (contentType.startsWith("text/")) return true;
  if (contentType === "application/json" || contentType === "application/x-ndjson") return true;
  if (contentType === "application/xml" || contentType === "application/yaml") return true;
  if (contentType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    return true;
  }
  if (!fileName) return false;
  return [
    ".txt",
    ".md",
    ".markdown",
    ".docx",
    ".json",
    ".csv",
    ".tsv",
    ".log",
    ".yaml",
    ".yml",
    ".xml",
  ].some((suffix) => fileName.endsWith(suffix));
}

async function decodeAttachmentText(params: {
  attachment: GoogleChatAttachment;
  fileName: string;
  raw: Buffer;
}): Promise<{ text: string; warning?: string }> {
  const { attachment, fileName, raw } = params;
  const contentType = normalizeWhitespace(attachment.contentType).toLowerCase();
  const normalizedName = fileName.toLowerCase();
  const isDocx =
    contentType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    normalizedName.endsWith(".docx");

  if (isDocx) {
    try {
      const extracted = await mammoth.extractRawText({ buffer: raw });
      const cleaned = extracted.value.replace(/\r/g, "").trim();
      if (!cleaned) {
        return { text: "", warning: `${fileName}: DOCX had no readable text.` };
      }
      return { text: cleaned };
    } catch {
      return { text: "", warning: `${fileName}: failed to parse DOCX.` };
    }
  }

  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(raw);
  const cleaned = decoded.replace(/\r/g, "").trim();
  if (!cleaned) {
    return { text: "", warning: `${fileName}: file is empty or not UTF-8 text.` };
  }
  return { text: cleaned };
}

async function extractAttachmentText(payload: GoogleChatEvent): Promise<{
  text: string;
  warnings: string[];
  usedAttachments: string[];
}> {
  const attachments = listMessageAttachments(payload).slice(0, Math.max(0, CHAT_MAX_ATTACHMENTS));
  if (!attachments.length) {
    return { text: "", warnings: [], usedAttachments: [] };
  }

  const token = await getGoogleChatAppAccessToken();
  const warnings: string[] = [];
  const usedAttachments: string[] = [];
  const chunks: string[] = [];
  for (const attachment of attachments) {
    const fileName = normalizeWhitespace(attachment.contentName || attachment.name) || "attachment";
    const source = normalizeWhitespace(attachment.source).toUpperCase();
    if (!isSupportedTextAttachment(attachment)) {
      warnings.push(`${fileName}: unsupported attachment type (${attachment.contentType || "unknown"}).`);
      continue;
    }
    if (source === "DRIVE_FILE") {
      warnings.push(
        `${fileName}: Drive file attachments are not readable by default. Upload a text file directly or paste the text.`
      );
      continue;
    }
    const resourceName = normalizeWhitespace(attachment.attachmentDataRef?.resourceName);
    if (!resourceName) {
      warnings.push(`${fileName}: attachment metadata missing resourceName.`);
      continue;
    }
    if (!token) {
      warnings.push(
        `${fileName}: missing Google service-account credentials for attachment download.`
      );
      continue;
    }

    const mediaUrl = new URL(
      `https://chat.googleapis.com/v1/media/${resourceName.replace(/^\/+/, "")}`
    );
    mediaUrl.searchParams.set("alt", "media");

    let controller: AbortController | null = null;
    let timeout: NodeJS.Timeout | null = null;
    try {
      controller = new AbortController();
      timeout = setTimeout(
        () => controller?.abort(),
        Number.isFinite(CHAT_MEDIA_DOWNLOAD_TIMEOUT_MS) && CHAT_MEDIA_DOWNLOAD_TIMEOUT_MS >= 1500
          ? CHAT_MEDIA_DOWNLOAD_TIMEOUT_MS
          : 6000
      );
      const response = await fetch(mediaUrl, {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) {
        warnings.push(`${fileName}: failed to download attachment (HTTP ${response.status}).`);
        continue;
      }
      const raw = Buffer.from(await response.arrayBuffer());
      const maxBytes = Number.isFinite(CHAT_MAX_TEXT_ATTACHMENT_BYTES) && CHAT_MAX_TEXT_ATTACHMENT_BYTES > 1024
        ? CHAT_MAX_TEXT_ATTACHMENT_BYTES
        : 200000;
      const sliced = raw.byteLength > maxBytes ? raw.subarray(0, maxBytes) : raw;
      const decoded = await decodeAttachmentText({
        attachment,
        fileName,
        raw: sliced,
      });
      if (!decoded.text) {
        warnings.push(decoded.warning || `${fileName}: file is empty or not UTF-8 text.`);
        continue;
      }
      const maxChars = Number.isFinite(CHAT_MAX_ATTACHMENT_CHARS) && CHAT_MAX_ATTACHMENT_CHARS > 200
        ? CHAT_MAX_ATTACHMENT_CHARS
        : 12000;
      const clipped =
        decoded.text.length > maxChars
          ? `${decoded.text.slice(0, maxChars)}\n...[truncated]`
          : decoded.text;
      chunks.push(`Attachment: ${fileName}\n${clipped}`);
      usedAttachments.push(fileName);
    } catch {
      warnings.push(`${fileName}: failed to read attachment content.`);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  return {
    text: chunks.join("\n\n"),
    warnings,
    usedAttachments,
  };
}

function mergeMessageAndAttachmentText(messageText: string, attachmentText: string): string {
  const userText = normalizeWhitespace(messageText);
  const attachment = attachmentText.trim();
  if (userText && attachment) {
    return `${userText}\n\nAttached file content:\n${attachment}`;
  }
  if (attachment) return attachment;
  return userText;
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

function extractCardClickCommand(payload: GoogleChatEvent): ChatCommand | null {
  const actionMethodName =
    normalizeWhitespace(payload.action?.actionMethodName) ||
    normalizeWhitespace(payload.action?.function) ||
    normalizeWhitespace(payload.common?.invokedFunction) ||
    normalizeWhitespace(payload.commonEventObject?.invokedFunction);
  const normalizedMethod = actionMethodName.toLowerCase();
  if (!normalizedMethod) return null;

  const actionParams: Record<string, string> = {};
  const parameters = Array.isArray(payload.action?.parameters) ? payload.action?.parameters || [] : [];
  for (const param of parameters) {
    const key = normalizeWhitespace(param?.key).toLowerCase();
    const value = normalizeWhitespace(param?.value);
    if (!key || !value) continue;
    actionParams[key] = value;
  }
  const commonParameters = payload.commonEventObject?.parameters;
  if (commonParameters && typeof commonParameters === "object" && !Array.isArray(commonParameters)) {
    for (const [keyRaw, valueRaw] of Object.entries(commonParameters)) {
      const key = normalizeWhitespace(keyRaw).toLowerCase();
      const value = normalizeWhitespace(valueRaw);
      if (!key || !value) continue;
      if (!actionParams[key]) actionParams[key] = value;
    }
  }

  if (normalizedMethod === "approve_doc_comments" || normalizedMethod === "approve_doc_comment") {
    const approveText =
      normalizeWhitespace(actionParams.approve) ||
      normalizeWhitespace(actionParams.selection) ||
      normalizeWhitespace(actionParams.comment) ||
      "all";
    const url =
      normalizeWhitespace(actionParams.doc_url) ||
      normalizeWhitespace(actionParams.docurl) ||
      normalizeWhitespace(actionParams.url);
    return {
      kind: "approveDocComments",
      text: approveText,
      url,
    };
  }

  if (normalizedMethod === "review_doc_comments") {
    const url =
      normalizeWhitespace(actionParams.doc_url) ||
      normalizeWhitespace(actionParams.docurl) ||
      normalizeWhitespace(actionParams.url);
    return { kind: "reviewDoc", url };
  }

  return null;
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
    replyThreadName?: string;
    workspaceAddon?: boolean;
    cardsV2?: unknown[];
    actionResponseType?: "NEW_MESSAGE" | "UPDATE_MESSAGE";
  }
): Response {
  if (options?.workspaceAddon) {
    const message: Record<string, unknown> = { text };
    if (Array.isArray(options.cardsV2) && options.cardsV2.length) {
      message.cardsV2 = options.cardsV2;
    }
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
  if (Array.isArray(options?.cardsV2) && options.cardsV2.length) body.cardsV2 = options.cardsV2;
  if (options?.actionResponseType) {
    body.actionResponse = {
      type: options.actionResponseType,
    };
  }
  if (options?.replyThreadName) body.thread = { name: options.replyThreadName };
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
  const expected = normalizeWhitespace(
    process.env.PITCH_GOOGLE_CHAT_WEBHOOK_TOKEN || process.env.GOOGLE_CHAT_WEBHOOK_TOKEN
  );
  if (!expected) {
    if (process.env.NODE_ENV === "production") {
      return "PITCH_GOOGLE_CHAT_WEBHOOK_TOKEN (or GOOGLE_CHAT_WEBHOOK_TOKEN) is not configured.";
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
    lastGeneratedDocUrl: normalizeWhitespace(source.lastGeneratedDocUrl),
    lastGeneratedDocId: normalizeWhitespace(source.lastGeneratedDocId),
    lastGeneratedDocTitle: normalizeWhitespace(source.lastGeneratedDocTitle),
    pendingPitchBrainDump: normalizeWhitespace(source.pendingPitchBrainDump),
    pendingPitchRequestedAt: normalizeWhitespace(source.pendingPitchRequestedAt),
    pendingDocReviewChoices: Array.isArray(source.pendingDocReviewChoices)
      ? (source.pendingDocReviewChoices as RecentPitchDoc[])
      : [],
    pendingDocReviewAskedAt: normalizeWhitespace(source.pendingDocReviewAskedAt),
    lastReviewedDocUrl: normalizeWhitespace(source.lastReviewedDocUrl),
    lastReviewedDocId: normalizeWhitespace(source.lastReviewedDocId),
    lastReviewedDocTitle: normalizeWhitespace(source.lastReviewedDocTitle),
    lastReviewedCommentThreads: Array.isArray(source.lastReviewedCommentThreads)
      ? (source.lastReviewedCommentThreads as ReviewedDocComment[])
      : [],
    lastReviewedAt: normalizeWhitespace(source.lastReviewedAt),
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
    lastGeneratedDocUrl: "",
    lastGeneratedDocId: "",
    lastGeneratedDocTitle: "",
    pendingPitchBrainDump: "",
    pendingPitchRequestedAt: "",
    pendingDocReviewChoices: [],
    pendingDocReviewAskedAt: "",
    lastReviewedDocUrl: "",
    lastReviewedDocId: "",
    lastReviewedDocTitle: "",
    lastReviewedCommentThreads: [],
    lastReviewedAt: "",
    cleared: true,
  } as unknown as JsonObject);
}

type ChatCommand =
  | { kind: "help" }
  | { kind: "reset" }
  | { kind: "startPitch"; text: string }
  | { kind: "reviewDoc"; url: string }
  | { kind: "approveDocComments"; text: string; url: string }
  | { kind: "switchMode"; mode: "pitch_builder" | "capability_card" }
  | { kind: "feedback"; feedback: string }
  | { kind: "finalize"; feedback: string }
  | { kind: "brainDump"; text: string }
  | { kind: "message"; text: string }
  | { kind: "smalltalk"; text: string };

function extractGoogleDocUrl(value: string): string {
  const text = String(value || "");
  const match = text.match(/https?:\/\/docs\.google\.com\/document\/d\/[A-Za-z0-9_-]+[^\s)>"']*/i);
  return normalizeWhitespace(match?.[0]);
}

function extractGoogleDocId(value: string): string {
  const text = normalizeWhitespace(value);
  const match = text.match(/docs\.google\.com\/document\/d\/([A-Za-z0-9_-]+)/i);
  return normalizeWhitespace(match?.[1]);
}

function shouldApproveDocumentComments(value: string, hasReviewedComments = false): boolean {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return false;
  const hasApprovalSignal =
    /\b(approve|approved|approving|apply|applied|accept|accepted|resolve|resolved|mark (?:them )?done)\b/i.test(
      normalized
    );
  if (!hasApprovalSignal) return false;
  const hasCommentScope =
    /\b(comment|comments|thread|threads|suggestion|suggestions|feedback|recommended changes?)\b/i.test(
      normalized
    );
  if (hasCommentScope) return true;
  if (/\b(all|everything|every one|#?\d+)\b/i.test(normalized) && hasReviewedComments) return true;
  return false;
}

function shouldReviewDocumentComments(value: string): boolean {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return false;
  const hasDocScope =
    /docs\.google\.com\/document\/d\//i.test(normalized) ||
    /\b(google\s*doc|document|doc|pitch)\b/i.test(normalized);
  if (!hasDocScope) return false;
  const hasCommentScope =
    /\b(comment|comments|comment thread|comment threads|feedback|recommended changes?|suggested changes?|suggestions?)\b/i.test(
      normalized
    );
  if (hasCommentScope) return true;
  return /\breview\s+(?:this|that|the|my)?\s*(?:google\s*)?(?:doc|document|pitch)\b/i.test(normalized);
}

function shouldStartPitch(value: string): boolean {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return false;
  if (
    /\b(start over|reset|clear (this )?(session|thread)|new session|wipe (the )?state|forget (this|it))\b/i.test(
      normalized
    )
  ) {
    return false;
  }
  return /\b(start|begin|kick off|create|build|draft|generate)\b/i.test(normalized) &&
    /\b(pitch|three[- ]?pager|3[- ]?pager)\b/i.test(normalized);
}

function shouldStartPitchInContext(params: {
  text: string;
  hasPendingPitchContext: boolean;
  hasState: boolean;
}): boolean {
  const normalized = normalizeWhitespace(params.text).toLowerCase();
  if (!normalized) return false;
  if (shouldStartPitch(normalized)) return true;
  if (params.hasState || !params.hasPendingPitchContext) return false;
  if (
    /\b(start over|reset|clear (this )?(session|thread)|new session|wipe (the )?state|forget (this|it))\b/i.test(
      normalized
    )
  ) {
    return false;
  }
  return (
    /\b(go ahead|proceed|do it|kick off|get started|start now|begin now)\b/i.test(normalized) ||
    /^(yes|yep|yeah|sure|ok|okay)[.!?,\s]*(let'?s\s+)?(start|begin|go ahead|proceed|do it)\b/i.test(
      normalized
    ) ||
    /^(let'?s\s+)?(start|begin)\b/i.test(normalized)
  );
}

function isLikelyDirectiveOnlyStartRequest(value: string): boolean {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return true;
  const directivePatterns = [
    /^(please\s+)?(can|could|would)\s+you\s+(start|begin|kick off|get started|proceed|go ahead)\b/i,
    /^(please\s+)?(start|begin|kick off|get started|proceed|go ahead)\b/i,
    /^(yes|yep|yeah|sure|ok|okay)[.!?,\s]*(let'?s\s+)?(start|begin|proceed|go ahead|do it)\b/i,
  ];
  if (!directivePatterns.some((pattern) => pattern.test(normalized))) return false;
  return !/\b(for|about|on|with|using|focus|here|context|idea|market|customer|problem)\b/i.test(normalized);
}

function normalizeTitleKey(value: string): string {
  return normalizeWhitespace(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function scoreDocTitleMatch(input: string, candidateTitle: string): number {
  const inputKey = normalizeTitleKey(input);
  const titleKey = normalizeTitleKey(candidateTitle);
  if (!inputKey || !titleKey) return 0;
  if (inputKey === titleKey) return 1;
  if (titleKey.includes(inputKey) || inputKey.includes(titleKey)) return 0.92;

  const inputTokens = new Set(inputKey.split(" ").filter((t) => t.length >= 3));
  const titleTokens = new Set(titleKey.split(" ").filter((t) => t.length >= 3));
  if (!inputTokens.size || !titleTokens.size) return 0;
  let overlap = 0;
  for (const token of inputTokens) {
    if (titleTokens.has(token)) overlap += 1;
  }
  if (!overlap) return 0;
  const jaccard = overlap / (inputTokens.size + titleTokens.size - overlap);
  const coverage = overlap / Math.max(1, Math.min(inputTokens.size, titleTokens.size));
  return Math.max(jaccard, coverage * 0.9);
}

function resolveDocChoiceFromUserReply(params: {
  userReply: string;
  choices: RecentPitchDoc[];
}): RecentPitchDoc | null {
  const text = normalizeWhitespace(params.userReply);
  const choices = Array.isArray(params.choices) ? params.choices : [];
  if (!text || !choices.length) return null;

  const byUrlId = extractGoogleDocId(text);
  if (byUrlId) {
    const match = choices.find((doc) => doc.id === byUrlId);
    if (match) return match;
  }

  const numberMatch = text.match(/(?:^|[^\d])(?:option|doc|document|#)?\s*(\d{1,2})(?:[^\d]|$)/i);
  if (numberMatch) {
    const index = Number.parseInt(numberMatch[1], 10) - 1;
    if (index >= 0 && index < choices.length) return choices[index];
  }
  const ordinalMap: Array<[RegExp, number]> = [
    [/\bfirst\b/i, 0],
    [/\bsecond\b/i, 1],
    [/\bthird\b/i, 2],
    [/\bfourth\b/i, 3],
    [/\bfifth\b/i, 4],
  ];
  for (const [pattern, index] of ordinalMap) {
    if (pattern.test(text) && index < choices.length) return choices[index];
  }

  const scored = choices
    .map((choice) => ({
      choice,
      score: scoreDocTitleMatch(text, choice.name),
    }))
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return null;
  const best = scored[0];
  const second = scored[1];
  if (best.score >= 0.72 && (!second || best.score - second.score >= 0.08)) {
    return best.choice;
  }
  return null;
}

function parseSlashCommand(input: string): ChatCommand {
  const text = normalizeWhitespace(input);
  if (!text) return { kind: "message", text: "" };

  if (/^\/help\b/i.test(text)) return { kind: "help" };

  if (/^\/reset\b/i.test(text)) return { kind: "reset" };

  const startMatch = text.match(/^\/start(?:[_ -]?pitch)?(?:\s+([\s\S]+))?$/i);
  if (startMatch) {
    return { kind: "startPitch", text: normalizeWhitespace(startMatch[1] || "") };
  }

  const reviewMatch = text.match(
    /^\/review(?:[_ -]?(?:doc|document|comments?|changes?))?(?:\s+([\s\S]+))?$/i
  );
  if (reviewMatch) {
    const explicitUrl = extractGoogleDocUrl(normalizeWhitespace(reviewMatch[1] || ""));
    return { kind: "reviewDoc", url: explicitUrl || "" };
  }

  const approveMatch = text.match(
    /^\/approve(?:[_ -]?(?:comment|comments?|document[_ -]?comments?))?(?:\s+([\s\S]+))?$/i
  );
  if (approveMatch) {
    const raw = normalizeWhitespace(approveMatch[1] || "");
    return {
      kind: "approveDocComments",
      text: raw,
      url: extractGoogleDocUrl(raw),
    };
  }

  if (/^\/capability(?:[_ -]?definition|[_ -]?card)?\b/i.test(text)) {
    return { kind: "switchMode", mode: "capability_card" };
  }

  if (/^\/pitch\b/i.test(text)) {
    return { kind: "switchMode", mode: "pitch_builder" };
  }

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

function parseNaturalLanguageCommand(input: string): ChatCommand | null {
  const text = normalizeWhitespace(input);
  if (!text) return null;

  if (shouldApproveDocumentComments(text, false)) {
    return { kind: "approveDocComments", text, url: extractGoogleDocUrl(text) };
  }

  if (shouldReviewDocumentComments(text)) {
    return { kind: "reviewDoc", url: extractGoogleDocUrl(text) };
  }

  if (shouldStartPitch(text)) {
    return { kind: "startPitch", text };
  }

  if (/^(help|commands?|what can you do|how do i use(?: this| you)?|usage)$/i.test(text)) {
    return { kind: "help" };
  }

  if (
    /^(reset|start over|clear (this )?(session|thread)|new session|wipe (the )?state|forget (this|it))$/i.test(
      text
    ) ||
    /^(please\s+)?(can|could|would)\s+you\s+(reset|start over|clear (this )?(session|thread)|new session|wipe (the )?state|forget (this|it))[?.!]*$/i.test(
      text
    ) ||
    /^(please\s+)?i( would|'d)?\s+like\s+to\s+(reset|start over|clear (this )?(session|thread)|new session|wipe (the )?state|forget (this|it))[?.!]*$/i.test(
      text
    )
  ) {
    return { kind: "reset" };
  }

  if (/^(switch to )?\/?capability(?:[_ -]?definition|[_ -]?card)?( mode)?$/i.test(text)) {
    return { kind: "switchMode", mode: "capability_card" };
  }

  if (/^(switch to |back to )?\/?pitch( builder)?( mode)?$/i.test(text)) {
    return { kind: "switchMode", mode: "pitch_builder" };
  }

  const feedbackMatch = text.match(/^feedback(?:\s*:\s*|\s+)([\s\S]+)$/i);
  if (feedbackMatch) {
    return { kind: "feedback", feedback: normalizeWhitespace(feedbackMatch[1]) };
  }

  const finalizeMatch = text.match(
    /^(finalize|finalise|generate (the )?(full )?(pitch|3[- ]?pager|three[- ]?pager)|produce (the )?(full )?(pitch|3[- ]?pager|three[- ]?pager)|create (the )?(full )?(pitch|3[- ]?pager|three[- ]?pager))(?:\s*:\s*|\s+([\s\S]+))?$/i
  );
  if (finalizeMatch) {
    return { kind: "finalize", feedback: normalizeWhitespace(finalizeMatch[13] || "") };
  }

  return null;
}

function fallbackIntentHeuristic(params: {
  text: string;
  hasState: boolean;
  hasAttachmentText: boolean;
  hasPendingPitchContext: boolean;
  hasReviewedComments: boolean;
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

  if (shouldApproveDocumentComments(text, params.hasReviewedComments)) {
    return { kind: "approveDocComments", text, url: extractGoogleDocUrl(text) };
  }

  if (
    shouldStartPitchInContext({
      text,
      hasPendingPitchContext: params.hasPendingPitchContext,
      hasState: params.hasState,
    })
  ) {
    return { kind: "startPitch", text };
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

  if (
    isLikelySmallTalkMessage(text) &&
    !params.hasAttachmentText
  ) {
    return { kind: "smalltalk", text };
  }

  if (!params.hasState) {
    return { kind: "message", text };
  }

  if (params.hasAttachmentText) {
    return { kind: "message", text };
  }

  return { kind: "message", text };
}

async function resolveCommandIntent(params: {
  text: string;
  hasState: boolean;
  hasLastQuestion: boolean;
  lastQuestion: string;
  hasAttachmentText: boolean;
  hasPendingPitchContext: boolean;
  hasReviewedComments: boolean;
}): Promise<ChatCommand> {
  const slash = parseSlashCommand(params.text);
  const normalized = normalizeWhitespace(params.text);
  if (!normalized) {
    if (params.hasAttachmentText) {
      return params.hasState
        ? { kind: "message", text: "" }
        : { kind: "message", text: "" };
    }
    return slash;
  }
  if (normalized.startsWith("/")) return slash;

  if (shouldApproveDocumentComments(normalized, params.hasReviewedComments)) {
    return { kind: "approveDocComments", text: normalized, url: extractGoogleDocUrl(normalized) };
  }

  if (shouldReviewDocumentComments(normalized)) {
    return { kind: "reviewDoc", url: extractGoogleDocUrl(normalized) };
  }
  if (
    shouldStartPitchInContext({
      text: normalized,
      hasPendingPitchContext: params.hasPendingPitchContext,
      hasState: params.hasState,
    })
  ) {
    return { kind: "startPitch", text: normalized };
  }

  const naturalLanguageCommand = parseNaturalLanguageCommand(normalized);
  if (naturalLanguageCommand) return naturalLanguageCommand;

  const inferred = await resolveSharedAgentIntent({
    agentName: "Pitch Agent",
    modeHint: "pitch_builder",
    message: normalized,
    allowedIntents: [
      "help",
      "reset",
      "start_pitch",
      "review_doc",
      "approve_doc_comments",
      "feedback",
      "finalize",
      "brain_dump",
      "message",
      "smalltalk",
    ],
    defaultIntent: "message",
    context: {
      hasState: params.hasState,
      hasLastQuestion: params.hasLastQuestion,
      lastQuestion: params.lastQuestion,
      hasAttachmentText: params.hasAttachmentText,
      hasPendingPitchContext: params.hasPendingPitchContext,
      hasReviewedComments: params.hasReviewedComments,
    },
    intentGuidance: [
      "Choose brain_dump when this starts/substantively defines an idea to build.",
      "Choose feedback when user asks for edits or revisions to an existing pitch.",
      "Choose review_doc when user asks to review or summarize Google Doc document comments/comment threads (not revision history).",
      "Choose approve_doc_comments when user asks to approve/apply one or all reviewed document comments.",
      "Choose start_pitch when user explicitly asks to start/begin creating a pitch.",
      "When a pending pitch context already exists, choose start_pitch if the user says go ahead/proceed/start now.",
      "Choose finalize when user asks for full 3-pager generation/completion.",
      "Choose reset when user asks to clear or start over.",
      "Choose smalltalk for greetings/chit-chat that should not start pitch work.",
      "Choose help when user asks usage/how-to/commands.",
      "Otherwise choose message.",
    ],
  });
  if (inferred.ambiguityApplied) {
    return { kind: "message", text: inferred.transformedMessage };
  }

  const intent = inferred.intent;
  const intentText = inferred.transformedMessage || normalized;
  const llmIntent: ChatCommand | null =
    intent === "help"
      ? { kind: "help" }
        : intent === "reset"
          ? { kind: "reset" }
          : intent === "start_pitch"
            ? { kind: "startPitch", text: intentText }
          : intent === "approve_doc_comments"
            ? { kind: "approveDocComments", text: intentText, url: extractGoogleDocUrl(intentText) }
        : intent === "feedback"
          ? { kind: "feedback", feedback: intentText }
          : intent === "review_doc"
            ? { kind: "reviewDoc", url: extractGoogleDocUrl(intentText) }
          : intent === "finalize"
            ? { kind: "finalize", feedback: "" }
            : intent === "smalltalk"
              ? { kind: "smalltalk", text: intentText }
              : intent === "brain_dump"
                ? { kind: "brainDump", text: intentText }
                : intent === "message"
                  ? { kind: "message", text: intentText }
                  : null;

  if (llmIntent) {
    if (llmIntent.kind === "message" && !params.hasState) {
      return llmIntent;
    }
    if (llmIntent.kind === "smalltalk" && params.hasAttachmentText) {
      return { kind: "message", text: normalized };
    }
    if (llmIntent.kind === "brainDump" && !params.hasState) {
      return { kind: "message", text: intentText };
    }
    return llmIntent;
  }
  return fallbackIntentHeuristic({
    text: intentText,
    hasState: params.hasState,
    hasAttachmentText: params.hasAttachmentText,
    hasPendingPitchContext: params.hasPendingPitchContext,
    hasReviewedComments: params.hasReviewedComments,
  });
}

function buildHelpText(): string {
  return [
    "🤖 Who I Am:",
    "- I am Eevee, your Pitch assistant.",
    "- I help turn rough ideas into a clear, sellable Agent pitch.",
    "",
    "✅ What I Can Do:",
    "- Collect an initial brain dump and guide you one question at a time.",
    "- Build a complete 3-pager pitch with positioning, capabilities, and commercial framing.",
    "- Apply feedback and revisions, then regenerate the pitch.",
    "- Create a Google Doc for the finalized pitch and share the link in chat.",
    "- Review Google Doc document comments/comment threads (not revision history) and summarize them back in chat.",
    "- Apply approved document comments back into the doc (approve one-by-one or all), then resolve those comment threads.",
    "",
    "🧭 Natural language works (commands are optional):",
    buildSharedAgentHelpCharacteristicsBlock(),
    "- Start whenever you're ready by saying things like 'start the pitch', 'begin drafting', or 'go ahead'.",
    "- Send plain text to continue the guided pitch conversation once started.",
    "- Attach a brain-dump file (.txt, .md, .docx, .json, .csv, .log, .yaml, .xml).",
    "- Say things like 'finalize this now' or 'apply this feedback: ...'.",
    "- Paste a Google Doc link and ask me to review document comments or comment threads.",
    "- After review, say things like 'approve comment 2' or 'approve all comments'.",
    "- Document review means comment threads only (not revision history).",
    "- Say 'reset and start over' to clear this thread's pitch session.",
    "",
    "⌨️ Slash commands (optional shortcuts):",
    "- `/feedback <changes>` to apply reviewer feedback and return an updated pitch.",
    "- `/finalize` to generate the full 3-pager from current state.",
    "- `/finalize <feedback>` to include reviewer feedback while finalizing.",
    "- `/review-doc <google-doc-url>` (or `/review-comments <google-doc-url>`) to summarize document comments.",
    "- `/approve-comments <all|number>` to approve and apply reviewed comments (example: `/approve-comments 2`).",
    "- `/reset` to clear this thread's pitch session.",
  ].join("\n");
}

type DriveCommentReply = {
  content?: unknown;
  action?: unknown;
  author?: {
    displayName?: unknown;
  };
  createdTime?: unknown;
};

type DriveCommentThread = {
  id?: unknown;
  content?: unknown;
  resolved?: unknown;
  author?: {
    displayName?: unknown;
  };
  createdTime?: unknown;
  quotedFileContent?: {
    value?: unknown;
  };
  replies?: DriveCommentReply[];
};

async function summarizeRecommendedChangesForDoc(params: {
  url: string;
}): Promise<{
  text: string;
  docId: string;
  docUrl: string;
  docName: string;
  comments: ReviewedDocComment[];
}> {
  const docId = extractGoogleDocId(params.url);
  if (!docId) {
    return {
      text:
        "Please share a valid Google Doc link so I can review document comments (format: https://docs.google.com/document/d/<DOC_ID>/...).",
      docId: "",
      docUrl: "",
      docName: "",
      comments: [],
    };
  }

  const impersonationSubject = normalizeEmail(process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT || "");
  const impersonationCredentials = getGoogleDocsImpersonationCredentials();
  if (!impersonationSubject || !impersonationCredentials) {
    return {
      text:
        "I couldn't review document comments because docs impersonation is not configured. Set GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT and GOOGLE_CHAT_DOCS_IMPERSONATION_SERVICE_ACCOUNT_JSON.",
      docId,
      docUrl: `https://docs.google.com/document/d/${docId}/edit`,
      docName: "Google Doc",
      comments: [],
    };
  }

  const token = await getGoogleAccessToken(
    ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/documents"],
    {
      credentials: impersonationCredentials,
      subject: impersonationSubject,
    }
  );
  if (!token) {
    return {
      text: "I couldn't acquire a Google access token to review document comments.",
      docId,
      docUrl: `https://docs.google.com/document/d/${docId}/edit`,
      docName: "Google Doc",
      comments: [],
    };
  }

  const fileMetaResponse = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}?fields=id,name,webViewLink`,
    {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
    }
  );
  const fileMetaPayload = (await fileMetaResponse.json().catch(() => ({}))) as {
    name?: unknown;
    webViewLink?: unknown;
    error?: { message?: unknown };
  };
  if (!fileMetaResponse.ok) {
    const reason = normalizeWhitespace(fileMetaPayload.error?.message) || `HTTP ${fileMetaResponse.status}`;
    return {
      text: `I couldn't open that Google Doc for document-comment review (${reason}).`,
      docId,
      docUrl: `https://docs.google.com/document/d/${docId}/edit`,
      docName: "Google Doc",
      comments: [],
    };
  }

  const commentsResponse = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/comments?includeDeleted=false&pageSize=100&fields=comments(id,content,resolved,author(displayName),createdTime,quotedFileContent(value),replies(content,action,author(displayName),createdTime))`,
    {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
    }
  );
  const commentsPayload = (await commentsResponse.json().catch(() => ({}))) as {
    comments?: DriveCommentThread[];
    error?: { message?: unknown };
  };
  if (!commentsResponse.ok) {
    const reason = normalizeWhitespace(commentsPayload.error?.message) || `HTTP ${commentsResponse.status}`;
    return {
      text: `I couldn't read comment threads for that doc (${reason}).`,
      docId,
      docUrl: `https://docs.google.com/document/d/${docId}/edit`,
      docName: normalizeWhitespace(fileMetaPayload.name) || "Google Doc",
      comments: [],
    };
  }

  const comments = Array.isArray(commentsPayload.comments) ? commentsPayload.comments : [];
  const unresolved = comments.filter((thread) => thread.resolved !== true);
  const threadsToSummarize = unresolved.length ? unresolved : comments;
  const normalizedThreads = threadsToSummarize
    .map((thread) => {
      const commentId = normalizeWhitespace(thread.id);
      const author = normalizeWhitespace(thread.author?.displayName) || "Unknown reviewer";
      const quoted = normalizeWhitespace(thread.quotedFileContent?.value);
      const topComment = normalizeWhitespace(thread.content);
      const textualReplies = Array.isArray(thread.replies)
        ? thread.replies
            .map((reply) => normalizeWhitespace(reply.content))
            .filter(Boolean)
        : [];
      const latestReply = textualReplies.length ? textualReplies[textualReplies.length - 1] : "";
      const focus = latestReply || topComment;
      if (!commentId || (!focus && !quoted)) return null;
      return {
        commentId,
        author,
        quoted,
        focus,
      };
    })
    .filter((row): row is ReviewedDocComment => Boolean(row))
    .slice(0, 8);

  const docName = normalizeWhitespace(fileMetaPayload.name) || "Google Doc";
  const docUrl =
    normalizeWhitespace(fileMetaPayload.webViewLink) || `https://docs.google.com/document/d/${docId}/edit`;
  if (!comments.length) {
    return {
      text: `I reviewed document comments in "${docName}". I don't see comment threads yet, so there are no document comments to summarize.\n\nDoc: ${docUrl}`,
      docId,
      docUrl,
      docName,
      comments: [],
    };
  }
  if (!normalizedThreads.length) {
    return {
      text: `I reviewed document comments in "${docName}". There are comment threads, but none contained readable text to summarize.\n\nDoc: ${docUrl}`,
      docId,
      docUrl,
      docName,
      comments: [],
    };
  }

  const summaryLines = normalizedThreads.map((row, index) => {
    const quotedPrefix = row.quoted ? `On "${truncateText(row.quoted, 120)}": ` : "";
    return `${index + 1}. ${row.author}: ${quotedPrefix}${truncateText(row.focus, 220)}`;
  });

  const header = unresolved.length
    ? `I reviewed document comments in "${docName}" and found ${unresolved.length} unresolved comment thread(s) (out of ${comments.length} total).`
    : `I reviewed document comments in "${docName}" and summarized ${comments.length} comment thread(s).`;

  return {
    text: truncateText(
      `${header}\n\n${summaryLines.join("\n")}\n\nReply with "approve all comments" or "approve comment 2" to apply approvals.\n\nDoc: ${docUrl}`,
      12000
    ),
    docId,
    docUrl,
    docName,
    comments: normalizedThreads,
  };
}

type ApproveCommentSelection =
  | { mode: "all" }
  | { mode: "indexes"; indexes: number[] };

function parseApproveCommentSelection(value: string): ApproveCommentSelection | null {
  const normalized = normalizeWhitespace(value).toLowerCase();
  if (!normalized) return null;
  if (/\b(all|everything|every(?:thing| one)?|all of them)\b/i.test(normalized)) {
    return { mode: "all" };
  }
  const indexes = new Set<number>();
  const regex = /(?:#|comment\s+|item\s+|thread\s+)?(\d{1,2})/gi;
  let match: RegExpExecArray | null = regex.exec(normalized);
  while (match) {
    const oneBased = Number.parseInt(match[1], 10);
    if (Number.isFinite(oneBased) && oneBased >= 1) {
      indexes.add(oneBased - 1);
    }
    match = regex.exec(normalized);
  }
  if (indexes.size) {
    return { mode: "indexes", indexes: Array.from(indexes).sort((a, b) => a - b) };
  }
  return null;
}

function buildReviewApprovalCards(summary: {
  docUrl: string;
  docName: string;
  comments: ReviewedDocComment[];
}): unknown[] {
  if (!summary.comments.length || !summary.docUrl) return [];
  const topComments = summary.comments.slice(0, 4);
  const buttons: Array<Record<string, unknown>> = topComments.map((comment, index) => ({
    text: `Approve #${index + 1}`,
    onClick: {
      action: {
        function: "approve_doc_comments",
        parameters: [
          { key: "approve", value: String(index + 1) },
          { key: "doc_url", value: summary.docUrl },
        ],
      },
    },
  }));
  buttons.push({
    text: "Approve All",
    onClick: {
      action: {
        function: "approve_doc_comments",
        parameters: [
          { key: "approve", value: "all" },
          { key: "doc_url", value: summary.docUrl },
        ],
      },
    },
  });
  return [
    {
      cardId: "review_doc_comments",
      card: {
        header: {
          title: `Review: ${truncateText(summary.docName || "Google Doc", 80)}`,
          subtitle: "Approve one comment at a time or all comments",
        },
        sections: [
          {
            widgets: [
              {
                textParagraph: {
                  text: "Use these buttons or reply in chat (for example: \"approve comment 2\" or \"approve all comments\").",
                },
              },
              {
                buttonList: {
                  buttons,
                },
              },
            ],
          },
        ],
      },
    },
  ];
}

function inferReplacementFromComment(comment: ReviewedDocComment): { oldText: string; newText: string } | null {
  const focus = normalizeWhitespace(comment.focus);
  const quoted = normalizeWhitespace(comment.quoted);
  if (!focus) return null;
  const replaceMatch = focus.match(/replace\s+["“]?(.+?)["”]?\s+with\s+["“]?(.+?)["”]?$/i);
  if (replaceMatch) {
    const oldText = normalizeWhitespace(replaceMatch[1]);
    const newText = normalizeWhitespace(replaceMatch[2]);
    if (oldText && newText && oldText !== newText) return { oldText, newText };
  }
  const changeToMatch = focus.match(/change\s+["“]?(.+?)["”]?\s+to\s+["“]?(.+?)["”]?$/i);
  if (changeToMatch) {
    const oldText = normalizeWhitespace(changeToMatch[1]);
    const newText = normalizeWhitespace(changeToMatch[2]);
    if (oldText && newText && oldText !== newText) return { oldText, newText };
  }
  const insteadOfMatch = focus.match(/use\s+["“]?(.+?)["”]?\s+instead of\s+["“]?(.+?)["”]?$/i);
  if (insteadOfMatch) {
    const newText = normalizeWhitespace(insteadOfMatch[1]);
    const oldText = normalizeWhitespace(insteadOfMatch[2]);
    if (oldText && newText && oldText !== newText) return { oldText, newText };
  }
  return null;
}

async function rewriteQuotedTextFromComment(params: {
  docTitle: string;
  quotedText: string;
  commentInstruction: string;
}): Promise<string> {
  const quotedText = normalizeWhitespace(params.quotedText);
  const commentInstruction = normalizeWhitespace(params.commentInstruction);
  if (!quotedText || !commentInstruction) return "";

  const prompt = [
    "You are editing a document passage based on reviewer feedback.",
    "Return ONLY the revised passage text, with no quotes and no explanation.",
    "Do not copy the instruction as-is into the passage.",
    "Keep the same language and style as the original passage.",
    "If the instruction asks for more detail, expand with concrete specifics while preserving intent.",
    "",
    `Document title: ${normalizeWhitespace(params.docTitle) || "Untitled"}`,
    `Original passage: ${quotedText}`,
    `Reviewer comment: ${commentInstruction}`,
  ].join("\n");

  try {
    const rewritePromise = generateText({
      model: commentApplyGateway.languageModel(GOOGLE_CHAT_COMMENT_APPLY_MODEL),
      prompt,
      temperature: 0.2,
      maxOutputTokens: 400,
    });
    const timeoutMs =
      Number.isFinite(GOOGLE_CHAT_COMMENT_APPLY_TIMEOUT_MS) &&
      GOOGLE_CHAT_COMMENT_APPLY_TIMEOUT_MS >= 1200
        ? GOOGLE_CHAT_COMMENT_APPLY_TIMEOUT_MS
        : 3500;
    const timed = await withTimeout(rewritePromise, timeoutMs);
    if (timed.timedOut) return "";
    const rewritten = normalizeWhitespace(timed.value.text);
    if (!rewritten || rewritten.toLowerCase() === quotedText.toLowerCase()) return "";
    if (rewritten.length < Math.min(12, Math.max(4, quotedText.length / 3))) return "";
    return rewritten;
  } catch {
    return "";
  }
}

async function applyApprovedCommentsToDoc(params: {
  docUrl: string;
  selectionText: string;
  availableComments: ReviewedDocComment[];
  docTitle: string;
}): Promise<{ text: string; resolvedIds: string[] }> {
  const docId = extractGoogleDocId(params.docUrl);
  if (!docId) {
    return {
      text: "I couldn't determine which Google Doc to update. Share the doc link and try again.",
      resolvedIds: [],
    };
  }
  if (!params.availableComments.length) {
    return {
      text:
        "I don't have reviewed comment threads in context yet. Ask me to review document comments first, then approve one or all.",
      resolvedIds: [],
    };
  }

  const selection = parseApproveCommentSelection(params.selectionText);
  if (!selection) {
    return {
      text:
        "Tell me which comment(s) to approve, for example: \"approve comment 2\" or \"approve all comments\".",
      resolvedIds: [],
    };
  }

  const chosen =
    selection.mode === "all"
      ? params.availableComments
      : selection.indexes
          .map((index) => params.availableComments[index])
          .filter((row): row is ReviewedDocComment => Boolean(row));
  if (!chosen.length) {
    return {
      text:
        "I couldn't match that to reviewed comments. Try \"approve all comments\" or a valid number from the latest review.",
      resolvedIds: [],
    };
  }

  const impersonationSubject = normalizeEmail(process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT || "");
  const impersonationCredentials = getGoogleDocsImpersonationCredentials();
  if (!impersonationSubject || !impersonationCredentials) {
    return {
      text:
        "I couldn't approve comments because docs impersonation is not configured. Set GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT and GOOGLE_CHAT_DOCS_IMPERSONATION_SERVICE_ACCOUNT_JSON.",
      resolvedIds: [],
    };
  }
  const token = await getGoogleAccessToken(
    ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/documents"],
    {
      credentials: impersonationCredentials,
      subject: impersonationSubject,
    }
  );
  if (!token) {
    return {
      text: "I couldn't acquire a Google access token to approve document comments.",
      resolvedIds: [],
    };
  }

  const outcomes: string[] = [];
  const resolvedIds: string[] = [];
  for (let index = 0; index < chosen.length; index += 1) {
    const comment = chosen[index];
    let replacement = inferReplacementFromComment(comment);
    if (!replacement && comment.quoted && comment.focus) {
      const rewritten = await rewriteQuotedTextFromComment({
        docTitle: params.docTitle,
        quotedText: comment.quoted,
        commentInstruction: comment.focus,
      });
      if (rewritten) {
        replacement = {
          oldText: normalizeWhitespace(comment.quoted),
          newText: rewritten,
        };
      }
    }
    let applied = false;
    if (replacement) {
      try {
        const updateResponse = await fetch(
          `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              requests: [
                {
                  replaceAllText: {
                    containsText: {
                      text: replacement.oldText,
                      matchCase: false,
                    },
                    replaceText: replacement.newText,
                  },
                },
              ],
            }),
            cache: "no-store",
          }
        );
        applied = updateResponse.ok;
      } catch {
        applied = false;
      }
    }

    let resolved = false;
    let resolveReason = "";
    try {
      const resolveResponse = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/comments/${encodeURIComponent(comment.commentId)}/replies?supportsAllDrives=true&fields=id,action`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            content: applied
              ? "Approved via Eevee in Google Chat. Applied a best-effort doc text update."
              : "Approved via Eevee in Google Chat.",
            action: "resolve",
          }),
          cache: "no-store",
        }
      );
      resolved = resolveResponse.ok;
      if (!resolved) {
        const errorPayload = (await resolveResponse.json().catch(() => ({}))) as {
          error?: { message?: unknown };
        };
        resolveReason = normalizeWhitespace(errorPayload.error?.message) || `HTTP ${resolveResponse.status}`;
      }
    } catch {
      resolved = false;
      resolveReason = "request failed";
    }
    if (resolved) resolvedIds.push(comment.commentId);

    const label = `#${index + 1} (${comment.author})`;
    if (applied && resolved) {
      outcomes.push(`${label}: applied and resolved.`);
    } else if (resolved) {
      outcomes.push(`${label}: approved and resolved (no direct text edit inferred).`);
    } else {
      outcomes.push(
        `${label}: couldn't resolve automatically${resolveReason ? ` (${truncateText(resolveReason, 160)})` : ""}.`
      );
    }
  }

  return {
    text:
      `Processed ${chosen.length} approval request(s) for document comments.\n\n` +
      outcomes.map((line, i) => `${i + 1}. ${line}`).join("\n") +
      `\n\nDoc: https://docs.google.com/document/d/${docId}/edit`,
    resolvedIds,
  };
}

async function buildDocReviewSelectionPrompt(): Promise<{ text: string; choices: RecentPitchDoc[] }> {
  const impersonationSubject = normalizeEmail(process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_SUBJECT || "");
  const impersonationCredentials = getGoogleDocsImpersonationCredentials();
  if (!impersonationSubject || !impersonationCredentials) {
    return {
      text:
        "Tell me which Google Doc comments to review by sharing its link. I couldn't load recent-doc suggestions because docs impersonation is not configured.",
      choices: [],
    };
  }

  const token = await getGoogleAccessToken(
    ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/documents"],
    {
      credentials: impersonationCredentials,
      subject: impersonationSubject,
    }
  );
  if (!token) {
    return {
      text:
        "Tell me which Google Doc comments to review by sharing its link. I couldn't acquire a Google access token to fetch recent docs.",
      choices: [],
    };
  }

  const folderName = normalizeWhitespace(
    process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_FOLDER_NAME || "Pitch Docs"
  );
  const folderId =
    normalizeWhitespace(process.env.GOOGLE_CHAT_DOCS_IMPERSONATION_PARENT_FOLDER_ID || "") ||
    (await findMyDriveFolderId({
      token,
      folderName,
    }));
  if (!folderId) {
    return {
      text:
        "I couldn't find the Pitch Docs folder yet. Share the Google Doc link whose comments you want reviewed, and I will summarize the document comments.",
      choices: [],
    };
  }

  const recentDocs = await listRecentPitchDocsFromFolder({
    token,
    folderId,
    limit: 5,
  });
  if (!recentDocs.length) {
    return {
      text:
        "I couldn't find recent docs in the Pitch Docs folder yet. Share the Google Doc link whose comments you want reviewed.",
      choices: [],
    };
  }

  const suggestions = recentDocs.map((doc, index) => {
    const modified = normalizeWhitespace(doc.modifiedTime);
    const modifiedLabel = modified ? ` (updated ${modified.slice(0, 10)})` : "";
    return `${index + 1}. ${doc.name}${modifiedLabel}\n${doc.url}`;
  });
  return {
    text:
      "Which Google Doc comments should I review? Here are the most recent docs in the Pitch Docs folder:\n\n" +
      suggestions.join("\n\n") +
      "\n\nReply with the number, title, or link of the doc whose comments you want reviewed.",
    choices: recentDocs,
  };
}

function buildChatResponseText(params: {
  result: Awaited<ReturnType<typeof runAgentCapabilityPitchBuilder>>;
}): string {
  const emoji = CHAT_RESPONSE_EMOJIS;
  const { result } = params;
  const lines: string[] = [];
  lines.push(
    `${emoji.mode} Mode: ${result.mode} | Phase: ${result.phase} | Readiness: ${result.readinessScore}%`
  );
  lines.push("");
  lines.push(`${emoji.summary} Summary: ${result.summaryBack}`);
  if (result.mode === "capability_card") {
    lines.push("");
    lines.push(
      `${emoji.capability} Capability cards are tracked separately and flow into the final pitch.`
    );
  }

  if (result.pressureTest) {
    lines.push("");
    lines.push(`${emoji.pressureTest} Pressure Test: ${result.pressureTest}`);
  }

  if (result.promptPolicyUpdate) {
    lines.push("");
    lines.push(
      `${emoji.promptPolicy} Prompt Policy Update: revision ${result.promptPolicy.currentRevision} (${result.promptPolicyUpdate.applied ? "applied" : "no-change"})`
    );
    if (result.promptPolicyUpdate.summary) {
      lines.push(`${emoji.note} Policy Summary: ${result.promptPolicyUpdate.summary}`);
    }
  }

  if (result.fieldPolicyUpdate) {
    lines.push("");
    lines.push(
      `${emoji.fieldPolicy} Field Policy Update: revision ${result.fieldPolicy.currentRevision} (${result.fieldPolicyUpdate.applied ? "applied" : "no-change"})`
    );
    if (result.fieldPolicyUpdate.summary) {
      lines.push(`${emoji.note} Field Policy Summary: ${result.fieldPolicyUpdate.summary}`);
    }
  }

  if (result.finalPitch) {
    lines.push("");
    lines.push(`${emoji.updatedPitch} Pitch finalized. Sharing Google Doc link below.`);
  } else if (result.nextQuestion) {
    lines.push("");
    lines.push(`${emoji.next} Next Question: ${result.nextQuestion}`);
  }

  return truncateText(lines.join("\n"), 12000);
}

function formatCapabilityDefinitionContent(
  card: Awaited<ReturnType<typeof runAgentCapabilityPitchBuilder>>["capabilityCards"][number]
): string {
  const lines = [
    `Capability Name: ${normalizeWhitespace(card.name) || "Untitled capability"}`,
    `Problem: ${normalizeWhitespace(card.problem) || "N/A"}`,
    `Trigger: ${normalizeWhitespace(card.trigger) || "N/A"}`,
    `Inputs: ${normalizeWhitespace(card.inputs) || "N/A"}`,
    `Reasoning: ${normalizeWhitespace(card.reasoning) || "N/A"}`,
    `Action: ${normalizeWhitespace(card.action) || "N/A"}`,
    `Output: ${normalizeWhitespace(card.output) || "N/A"}`,
    `Human Review: ${normalizeWhitespace(card.humanReview) || "N/A"}`,
    `Business Value: ${normalizeWhitespace(card.businessValue) || "N/A"}`,
  ];
  const extra = card.extraFields || {};
  for (const [key, value] of Object.entries(extra)) {
    const normalizedKey = normalizeWhitespace(key);
    const normalizedValue = normalizeWhitespace(value);
    if (!normalizedKey || !normalizedValue) continue;
    lines.push(`${normalizedKey}: ${normalizedValue}`);
  }
  return lines.join("\n");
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

function normalizeThreadResourceName(value: unknown): string {
  const threadName = normalizeWhitespace(value);
  if (!threadName) return "";
  return /^spaces\/[^/]+\/threads\/[^/]+$/i.test(threadName) ? threadName : "";
}

function spaceNameFromThreadResourceName(value: unknown): string {
  const threadName = normalizeThreadResourceName(value);
  if (!threadName) return "";
  const match = threadName.match(/^(spaces\/[^/]+)\/threads\/[^/]+$/i);
  return match ? match[1] : "";
}

function sleep(ms: number): Promise<void> {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveBrainDumpIngestionWarning(
  promise: Promise<IngestBrainDumpResult> | null
): Promise<string> {
  if (!promise) return "";
  const timed = await withTimeout(
    promise
      .then(() => ({ ok: true as const }))
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`[google-chat] brain dump RAG ingestion failed: ${message}`);
        return { ok: false as const, message };
      }),
    1500
  );
  if (timed.timedOut) return "";
  if (timed.value.ok) return "";
  return `\n\nRAG ingest note: ${truncateText(timed.value.message, 240)}`;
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
  const messageName = normalizeWhitespace(payload.message?.name);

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
  const sessionThreadName = rawThreadName || messageName || `space:${spaceName}`;
  return { spaceName, sessionThreadName, replyThreadName: rawThreadName || undefined };
}

function isSummoned(params: {
  payload: GoogleChatEvent;
  messageText: string;
  eventType: string;
  isWorkspaceAddon: boolean;
  commandKind:
    | "help"
    | "reset"
    | "startPitch"
    | "reviewDoc"
    | "approveDocComments"
    | "switchMode"
    | "feedback"
    | "finalize"
    | "brainDump"
    | "message"
    | "smalltalk";
}): boolean {
  const { payload, eventType, isWorkspaceAddon, commandKind } = params;

  if (isDirectMessageSpace(payload)) return true;
  if (isWorkspaceAddon && eventType === "MESSAGE" && !payload.space) return true;
  if (commandKind === "help" || commandKind === "reset" || commandKind === "switchMode") return true;
  if (commandKind === "startPitch") return true;
  if (commandKind === "reviewDoc") return true;
  if (commandKind === "approveDocComments") return true;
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
  const { spaceName, sessionThreadName, replyThreadName } = resolveSessionIdentity({
    payload,
    isWorkspaceAddon,
    eventType,
    senderEmail,
  });
  const sessionKey = toSessionKey(spaceName, sessionThreadName);

  if (eventType === "ADDED_TO_SPACE") {
    return googleChatTextResponse(
      buildHelpText(),
      {
        replyThreadName,
        workspaceAddon: isWorkspaceAddon,
      }
    );
  }

  const rawMessage =
    normalizeWhitespace(payload.message?.argumentText) ||
    normalizeWhitespace(payload.message?.text);
  const messageText = stripGoogleChatMentions(rawMessage);
  const cardClickCommand = extractCardClickCommand(payload);
  const initialCommand = parseSlashCommand(messageText);
  const initialNaturalLanguageCommand =
    initialCommand.kind === "message" ? parseNaturalLanguageCommand(messageText) : null;
  const effectiveInitialCommand: ChatCommand =
    cardClickCommand ||
    (initialNaturalLanguageCommand && initialNaturalLanguageCommand.kind !== "message"
      ? initialNaturalLanguageCommand
      : initialCommand);
  if (
    !isSummoned({
      payload,
      messageText,
      eventType,
      isWorkspaceAddon,
      commandKind: effectiveInitialCommand.kind,
    })
  ) {
    return responseJson(200, {});
  }

  let effectiveReplyThreadName = replyThreadName || undefined;
  const chatApiSpaceName =
    normalizeSpaceResourceName(payload.space?.name) ||
    spaceNameFromThreadResourceName(effectiveReplyThreadName) ||
    spaceNameFromThreadResourceName(payload.message?.thread?.name) ||
    spaceNameFromThreadResourceName(payload.thread?.name);
  const shouldWarmGoogleChatToken = listMessageAttachments(payload).length > 0;
  if (shouldWarmGoogleChatToken) {
    // Fire and forget to reduce attachment processing latency.
    void getGoogleChatAppAccessToken();
  }

  const respondWithFinal = async (text: string, cardsV2?: unknown[]): Promise<Response> => {
    const finalText = truncateText(text, 12000);
    return googleChatTextResponse(finalText, {
      replyThreadName: effectiveReplyThreadName,
      workspaceAddon: isWorkspaceAddon,
      cardsV2,
      actionResponseType: !isWorkspaceAddon && eventType === "CARD_CLICKED" ? "NEW_MESSAGE" : undefined,
    });
  };
  const respondWithFinalText = async (text: string): Promise<Response> => respondWithFinal(text);

  const attachmentExtraction = await extractAttachmentText(payload);
  const existingSession = (await loadSession(sessionKey)) || null;
  effectiveReplyThreadName =
    replyThreadName || normalizeThreadResourceName(existingSession?.threadName) || undefined;
  let command =
    cardClickCommand ||
    (await resolveCommandIntent({
      text: messageText,
      hasState: Boolean(existingSession?.state),
      hasLastQuestion: Boolean(existingSession?.lastQuestion),
      lastQuestion: existingSession?.lastQuestion || "",
      hasAttachmentText: Boolean(attachmentExtraction.text),
      hasPendingPitchContext: Boolean(normalizeWhitespace(existingSession?.pendingPitchBrainDump)),
      hasReviewedComments: Boolean(existingSession?.lastReviewedCommentThreads?.length),
    }));

  if (
    existingSession?.pendingDocReviewChoices?.length &&
    (command.kind === "message" || command.kind === "reviewDoc")
  ) {
    const selectedDoc = resolveDocChoiceFromUserReply({
      userReply: messageText,
      choices: existingSession.pendingDocReviewChoices,
    });
    if (selectedDoc) {
      command = {
        kind: "reviewDoc",
        url: selectedDoc.url,
      };
    }
  }

  if (command.kind === "help") {
    const attachmentNote = attachmentExtraction.warnings.length
      ? `\n\nAttachment notes:\n- ${attachmentExtraction.warnings.join("\n- ")}`
      : "";
    return await respondWithFinalText(`${buildHelpText()}${attachmentNote}`);
  }

  if (command.kind === "reset") {
    await clearSession(sessionKey);
    return await respondWithFinalText(
      "Session reset for this thread.\nI will not start a new pitch until you are ready.\nWhen you want to begin, send a brain dump."
    );
  }

  if (command.kind === "reviewDoc") {
    let reviewUrl = normalizeWhitespace(command.url) || extractGoogleDocUrl(messageText);
    let usedActiveThreadDoc = false;
    if (!reviewUrl) {
      const latestThreadDocUrl = normalizeWhitespace(existingSession?.lastGeneratedDocUrl);
      if (latestThreadDocUrl) {
        reviewUrl = latestThreadDocUrl;
        usedActiveThreadDoc = true;
      }
    }
    if (!reviewUrl) {
      const selectionPrompt = await buildDocReviewSelectionPrompt();
      const nowIso = new Date().toISOString();
      const nextSession: GoogleChatPitchSession = {
        version: 1,
        sessionKey,
        updatedAt: nowIso,
        createdAt: existingSession?.createdAt || nowIso,
        spaceName,
        threadName: effectiveReplyThreadName || sessionThreadName,
        lastActorEmail: senderEmail,
        turnCount: (existingSession?.turnCount || 0) + 1,
        state: existingSession?.state || null,
        lastQuestion: existingSession?.lastQuestion || "",
        lastSummary: existingSession?.lastSummary || "",
        lastPromptPolicyRevision: existingSession?.lastPromptPolicyRevision || 0,
        lastGeneratedDocUrl: normalizeWhitespace(existingSession?.lastGeneratedDocUrl),
        lastGeneratedDocId: normalizeWhitespace(existingSession?.lastGeneratedDocId),
        lastGeneratedDocTitle: normalizeWhitespace(existingSession?.lastGeneratedDocTitle),
        pendingPitchBrainDump: normalizeWhitespace(existingSession?.pendingPitchBrainDump),
        pendingPitchRequestedAt: normalizeWhitespace(existingSession?.pendingPitchRequestedAt),
        pendingDocReviewChoices: selectionPrompt.choices,
        pendingDocReviewAskedAt: selectionPrompt.choices.length ? nowIso : "",
      };
      await saveSession(nextSession);
      return await respondWithFinalText(selectionPrompt.text);
    }
    const summary = await summarizeRecommendedChangesForDoc({
      url: reviewUrl,
    });
    const nowIso = new Date().toISOString();
    const nextSession: GoogleChatPitchSession = {
      version: 1,
      sessionKey,
      updatedAt: nowIso,
      createdAt: existingSession?.createdAt || nowIso,
      spaceName,
      threadName: effectiveReplyThreadName || sessionThreadName,
      lastActorEmail: senderEmail,
      turnCount: (existingSession?.turnCount || 0) + 1,
      state: existingSession?.state || null,
      lastQuestion: existingSession?.lastQuestion || "",
      lastSummary: existingSession?.lastSummary || "",
      lastPromptPolicyRevision: existingSession?.lastPromptPolicyRevision || 0,
      lastGeneratedDocUrl: normalizeWhitespace(existingSession?.lastGeneratedDocUrl),
      lastGeneratedDocId: normalizeWhitespace(existingSession?.lastGeneratedDocId),
      lastGeneratedDocTitle: normalizeWhitespace(existingSession?.lastGeneratedDocTitle),
      pendingPitchBrainDump: normalizeWhitespace(existingSession?.pendingPitchBrainDump),
      pendingPitchRequestedAt: normalizeWhitespace(existingSession?.pendingPitchRequestedAt),
      pendingDocReviewChoices: [],
      pendingDocReviewAskedAt: "",
      lastReviewedDocUrl: summary.docUrl,
      lastReviewedDocId: summary.docId,
      lastReviewedDocTitle: summary.docName,
      lastReviewedCommentThreads: summary.comments,
      lastReviewedAt: nowIso,
    };
    await saveSession(nextSession);
    const preface = usedActiveThreadDoc
      ? "No document link was provided, so I reviewed comments in the latest doc created in this active thread.\n\n"
      : "";
    return await respondWithFinal(
      `${preface}${summary.text}`,
      buildReviewApprovalCards({
        docUrl: summary.docUrl,
        docName: summary.docName,
        comments: summary.comments,
      })
    );
  }

  if (command.kind === "approveDocComments") {
    const explicitDocUrl = normalizeWhitespace(command.url) || extractGoogleDocUrl(messageText);
    const fallbackReviewedDocUrl = normalizeWhitespace(existingSession?.lastReviewedDocUrl);
    const reviewUrl = explicitDocUrl || fallbackReviewedDocUrl;
    if (!reviewUrl) {
      return await respondWithFinalText(
        "I need a reviewed document context first. Ask me to review document comments, then approve one or all comments."
      );
    }

    let availableComments = Array.isArray(existingSession?.lastReviewedCommentThreads)
      ? existingSession?.lastReviewedCommentThreads || []
      : [];
    let reviewedDocTitle = normalizeWhitespace(existingSession?.lastReviewedDocTitle);
    if (extractGoogleDocId(reviewUrl) !== normalizeWhitespace(existingSession?.lastReviewedDocId)) {
      const refreshed = await summarizeRecommendedChangesForDoc({ url: reviewUrl });
      availableComments = refreshed.comments;
      reviewedDocTitle = refreshed.docName;
    }

    const approvalText = normalizeWhitespace(command.text) || "all";
    const approvalResult = await applyApprovedCommentsToDoc({
      docUrl: reviewUrl,
      selectionText: approvalText,
      availableComments,
      docTitle: reviewedDocTitle || "Google Doc",
    });
    const remainingComments = availableComments.filter(
      (row) => !approvalResult.resolvedIds.includes(row.commentId)
    );
    const nowIso = new Date().toISOString();
    const nextSession: GoogleChatPitchSession = {
      version: 1,
      sessionKey,
      updatedAt: nowIso,
      createdAt: existingSession?.createdAt || nowIso,
      spaceName,
      threadName: effectiveReplyThreadName || sessionThreadName,
      lastActorEmail: senderEmail,
      turnCount: (existingSession?.turnCount || 0) + 1,
      state: existingSession?.state || null,
      lastQuestion: existingSession?.lastQuestion || "",
      lastSummary: existingSession?.lastSummary || "",
      lastPromptPolicyRevision: existingSession?.lastPromptPolicyRevision || 0,
      lastGeneratedDocUrl: normalizeWhitespace(existingSession?.lastGeneratedDocUrl),
      lastGeneratedDocId: normalizeWhitespace(existingSession?.lastGeneratedDocId),
      lastGeneratedDocTitle: normalizeWhitespace(existingSession?.lastGeneratedDocTitle),
      pendingPitchBrainDump: normalizeWhitespace(existingSession?.pendingPitchBrainDump),
      pendingPitchRequestedAt: normalizeWhitespace(existingSession?.pendingPitchRequestedAt),
      pendingDocReviewChoices: [],
      pendingDocReviewAskedAt: "",
      lastReviewedDocUrl: reviewUrl,
      lastReviewedDocId: extractGoogleDocId(reviewUrl),
      lastReviewedDocTitle: reviewedDocTitle,
      lastReviewedCommentThreads: remainingComments,
      lastReviewedAt: nowIso,
    };
    await saveSession(nextSession);
    return await respondWithFinal(
      approvalResult.text,
      buildReviewApprovalCards({
        docUrl: reviewUrl,
        docName: reviewedDocTitle || "Google Doc",
        comments: remainingComments,
      })
    );
  }

  if (existingSession?.pendingDocReviewChoices?.length && command.kind === "message") {
    const options = existingSession.pendingDocReviewChoices.map((doc, index) => {
      const modified = normalizeWhitespace(doc.modifiedTime);
      const modifiedLabel = modified ? ` (updated ${modified.slice(0, 10)})` : "";
      return `${index + 1}. ${doc.name}${modifiedLabel}\n${doc.url}`;
    });
    const suggestionsText = options.length ? `\n\n${options.join("\n\n")}` : "";
    return await respondWithFinalText(
      "I couldn't confidently match that to one of the suggested docs yet. Reply with the number, title, or full link of the doc whose comments you want reviewed." +
        suggestionsText
    );
  }

  if (command.kind === "smalltalk") {
    const base = buildAgentSmallTalkResponse({
      hasState: Boolean(existingSession?.state),
      lastQuestion: existingSession?.lastQuestion,
      introWithoutState: [
        "Hi. I can help turn your idea into a sellable Agent pitch.",
        "Send a brain dump in text, or attach a file (.txt, .md, .docx, .json, .csv, .log, .yaml, .xml).",
      ],
    });
    const attachmentNote = attachmentExtraction.warnings.length
      ? `\n\nAttachment notes:\n- ${attachmentExtraction.warnings.join("\n- ")}`
      : "";
    return await respondWithFinalText(`${base}${attachmentNote}`);
  }

  if (!existingSession?.state && (command.kind === "message" || command.kind === "brainDump")) {
    const pendingText = mergeMessageAndAttachmentText(command.text, attachmentExtraction.text);
    const nowIso = new Date().toISOString();
    const nextSession: GoogleChatPitchSession = {
      version: 1,
      sessionKey,
      updatedAt: nowIso,
      createdAt: existingSession?.createdAt || nowIso,
      spaceName,
      threadName: effectiveReplyThreadName || sessionThreadName,
      lastActorEmail: senderEmail,
      turnCount: (existingSession?.turnCount || 0) + 1,
      state: existingSession?.state || null,
      lastQuestion: existingSession?.lastQuestion || "",
      lastSummary: existingSession?.lastSummary || "",
      lastPromptPolicyRevision: existingSession?.lastPromptPolicyRevision || 0,
      lastGeneratedDocUrl: normalizeWhitespace(existingSession?.lastGeneratedDocUrl),
      lastGeneratedDocId: normalizeWhitespace(existingSession?.lastGeneratedDocId),
      lastGeneratedDocTitle: normalizeWhitespace(existingSession?.lastGeneratedDocTitle),
      pendingPitchBrainDump: pendingText,
      pendingPitchRequestedAt: pendingText ? nowIso : normalizeWhitespace(existingSession?.pendingPitchRequestedAt),
      pendingDocReviewChoices: Array.isArray(existingSession?.pendingDocReviewChoices)
        ? existingSession?.pendingDocReviewChoices || []
        : [],
      pendingDocReviewAskedAt: normalizeWhitespace(existingSession?.pendingDocReviewAskedAt),
    };
    await saveSession(nextSession);
    return await respondWithFinalText(
      "I captured your draft context. I won't start building the pitch until you ask.\n\nWhen you're ready, say something like \"start the pitch\", \"begin drafting\", or `/start`."
    );
  }

  if (command.kind === "startPitch" && existingSession?.state) {
    return await respondWithFinalText(
      "A pitch session is already active in this thread. Share feedback or ask me to finalize."
    );
  }

  let runtimeModelId = "";
  try {
    const runtimeModel = await loadPitchRuntimeSettings();
    runtimeModelId = normalizeWhitespace(runtimeModel.settings.modelId);
  } catch {
    runtimeModelId = "";
  }

  const callInput: AgentCapabilityPitchBuilderInput = {
    state: existingSession?.state || undefined,
    modelId: runtimeModelId || undefined,
  };
  let pitchBrainDumpIngestionPromise: Promise<IngestBrainDumpResult> | null = null;
  let capabilityDefinitionIngestionPromise: Promise<IngestBrainDumpResult> | null = null;

  if (command.kind === "switchMode") {
    const hasState = Boolean(existingSession?.state);
    callInput.mode = command.mode;
    callInput.action = hasState ? "continue" : "start";
    const switchPrompt =
      command.mode === "capability_card"
        ? "Switch to capability definition mode and ask me the next capability question."
        : "Switch to pitch-building mode and ask me the next pitch question.";
    if (hasState) {
      callInput.userResponse = switchPrompt;
    } else {
      callInput.brainDump = switchPrompt;
    }
  } else if (command.kind === "feedback") {
    callInput.action = "finalize";
    callInput.reviewerFeedback = mergeMessageAndAttachmentText(
      command.feedback,
      attachmentExtraction.text
    ) || command.feedback;
    callInput.reviewerIdentity = senderIdentity;
  } else if (command.kind === "finalize") {
    callInput.action = "finalize";
    const finalizeFeedback = mergeMessageAndAttachmentText(
      command.feedback,
      attachmentExtraction.text
    );
    if (finalizeFeedback) {
      callInput.reviewerFeedback = finalizeFeedback;
      callInput.reviewerIdentity = senderIdentity;
    }
  } else if (command.kind === "startPitch") {
    callInput.action = "start";
    const combinedStartText = mergeMessageAndAttachmentText(command.text, attachmentExtraction.text);
    const pendingText = normalizeWhitespace(existingSession?.pendingPitchBrainDump);
    const directiveOnly = isLikelyDirectiveOnlyStartRequest(combinedStartText);
    const startText = pendingText
      ? directiveOnly
        ? pendingText
        : mergeMessageAndAttachmentText(pendingText, combinedStartText)
      : directiveOnly
        ? ""
        : combinedStartText;
    if (!startText) {
      return await respondWithFinalText(
        "I can start as soon as you provide the pitch context. Share your idea first, then ask me to start."
      );
    }
    callInput.brainDump = startText;
  } else {
    const hasState = Boolean(existingSession?.state);
    callInput.action = hasState ? "continue" : "start";
    const mergedUserInput = mergeMessageAndAttachmentText(
      command.text,
      attachmentExtraction.text
    );
    if (!mergedUserInput) {
      const attachmentNote = attachmentExtraction.warnings.length
        ? `\n\nAttachment notes:\n- ${attachmentExtraction.warnings.join("\n- ")}`
        : "";
      return await respondWithFinalText(
        `I did not receive readable text yet.\nShare your brain dump in chat or attach a supported text file.${attachmentNote}`
      );
    }
    if (hasState) {
      callInput.userResponse = mergedUserInput;
    } else {
      callInput.brainDump = mergedUserInput;
      if (CHAT_BRAIN_DUMP_RAG_ENABLED) {
        pitchBrainDumpIngestionPromise = ingestBrainDumpIntoRag({
          content: mergedUserInput,
          brainDumpType: "pitch",
          title: "Pitch Brain Dump",
          submitter: {
            id: senderIdentity.id || undefined,
            email: senderIdentity.email || undefined,
            displayName: senderIdentity.displayName || undefined,
            source: senderIdentity.source || undefined,
          },
          sourceChannel: "google_chat",
          sourceSpaceName: chatApiSpaceName || spaceName,
          sourceThreadName: effectiveReplyThreadName || sessionThreadName,
          sourceMessageName: normalizeWhitespace(payload.message?.name) || undefined,
          sourceSessionKey: sessionKey,
          usedAttachments: attachmentExtraction.usedAttachments,
          submittedAt: new Date().toISOString(),
        });
      }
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
      return await respondWithFinalText(
        [
          "I received your message, but processing exceeded Chat's response window.",
          "Please retry with a shorter input to continue the guided flow.",
          "You can also send `/help` to confirm connectivity.",
        ].join("\n")
      );
    }

    const result = timed.value;
    if (CHAT_BRAIN_DUMP_RAG_ENABLED && result.capabilityCardCompleted && result.capabilityCards.length) {
      const latestCard = result.capabilityCards[result.capabilityCards.length - 1];
      const titleBase = normalizeWhitespace(latestCard?.name) || "Untitled capability";
      capabilityDefinitionIngestionPromise = ingestBrainDumpIntoRag({
        content: formatCapabilityDefinitionContent(latestCard),
        brainDumpType: "capability_definition",
        title: `Capability Definition: ${titleBase}`,
        submitter: {
          id: senderIdentity.id || undefined,
          email: senderIdentity.email || undefined,
          displayName: senderIdentity.displayName || undefined,
          source: senderIdentity.source || undefined,
        },
        sourceChannel: "google_chat",
        sourceSpaceName: chatApiSpaceName || spaceName,
        sourceThreadName: effectiveReplyThreadName || sessionThreadName,
        sourceMessageName: normalizeWhitespace(payload.message?.name) || undefined,
        sourceSessionKey: sessionKey,
        usedAttachments: attachmentExtraction.usedAttachments,
        submittedAt: new Date().toISOString(),
      });
    }

    const nowIso = new Date().toISOString();
    const nextSession: GoogleChatPitchSession = {
      version: 1,
      sessionKey,
      updatedAt: nowIso,
      createdAt: existingSession?.createdAt || nowIso,
      spaceName,
      threadName: effectiveReplyThreadName || sessionThreadName,
      lastActorEmail: senderEmail,
      turnCount: (existingSession?.turnCount || 0) + 1,
      state: result.state,
      lastQuestion: result.nextQuestion || "",
      lastSummary: result.summaryBack || "",
      lastPromptPolicyRevision: result.promptPolicy.currentRevision,
      lastGeneratedDocUrl: normalizeWhitespace(existingSession?.lastGeneratedDocUrl),
      lastGeneratedDocId: normalizeWhitespace(existingSession?.lastGeneratedDocId),
      lastGeneratedDocTitle: normalizeWhitespace(existingSession?.lastGeneratedDocTitle),
      pendingPitchBrainDump: "",
      pendingPitchRequestedAt: "",
      pendingDocReviewChoices: [],
      pendingDocReviewAskedAt: "",
    };

    let pitchDocNote = "";
    if (result.finalPitch) {
      const agentNameSection = result.finalPitch.sections.find((section) =>
        /agent name/i.test(normalizeWhitespace(section.title))
      );
      const agentName = normalizeWhitespace(agentNameSection?.content) || "Agent Pitch";
      const doc = await createGoogleDocForPitch({
        title: `${agentName} - Eevee Pitch - ${nowIso.slice(0, 10)}`,
        markdown: result.finalPitch.threePagerMarkdown,
        shareWithEmail: senderEmail || undefined,
      });
      if (doc && "url" in doc) {
        pitchDocNote = `\n\nGoogle Doc: ${doc.url}`;
        if (doc.folderUrl) {
          pitchDocNote += `\nPitch Docs Folder: ${doc.folderUrl}`;
        }
        nextSession.lastGeneratedDocUrl = doc.url;
        nextSession.lastGeneratedDocId = extractGoogleDocId(doc.url);
        nextSession.lastGeneratedDocTitle = `${agentName} - Eevee Pitch - ${nowIso.slice(0, 10)}`;
        if (doc.warning) {
          pitchDocNote += `\nDoc note: ${doc.warning}`;
        }
      } else if (doc && "error" in doc) {
        pitchDocNote = `\n\nGoogle Doc note: ${doc.error}`;
      } else {
        pitchDocNote =
          "\n\nGoogle Doc note: I couldn't create a Google Doc automatically with current Google credentials/scopes.";
      }
    }

    await saveSession(nextSession);

    const text = buildChatResponseText({
      result,
    });
    const attachmentNote = attachmentExtraction.warnings.length
      ? `\n\nAttachment notes:\n- ${attachmentExtraction.warnings.join("\n- ")}`
      : attachmentExtraction.usedAttachments.length
        ? `\n\nUsed attachment(s): ${attachmentExtraction.usedAttachments.join(", ")}`
        : "";
    const ragIngestionWarning = [
      await resolveBrainDumpIngestionWarning(pitchBrainDumpIngestionPromise),
      await resolveBrainDumpIngestionWarning(capabilityDefinitionIngestionPromise),
    ]
      .filter(Boolean)
      .join("");
    return await respondWithFinalText(`${text}${pitchDocNote}${attachmentNote}${ragIngestionWarning}`);
  } catch (error) {
    return await respondWithFinalText(
      `Pitch builder failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}
