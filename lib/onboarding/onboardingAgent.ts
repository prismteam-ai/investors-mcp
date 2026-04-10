import { generateText } from "ai";
import { createPreferredGateway } from "@/lib/ai/gateway";
import { inferAmbiguousReplyContext } from "@/lib/google-chat/ambiguity";
import { buildSharedAgentHelpCharacteristicsBlock } from "@/lib/google-chat/smalltalk";
import {
  listMissingRequiredFields,
  nextRequiredFieldQuestion,
  type RequiredFieldDefinition,
} from "@/lib/google-chat/requiredData";

export type OnboardingSystem = "google_workspace" | "asana" | "deel";

export type OnboardingActor = {
  id?: string;
  email?: string;
  displayName?: string;
};

export type OnboardingCandidateProfile = {
  fullName: string;
  personalEmail: string;
  workEmail: string;
  role: string;
  startDate: string;
  managerEmail: string;
  location: string;
};

export type OnboardingActionStatus =
  | "pending_approval"
  | "approved"
  | "completed"
  | "rejected"
  | "failed";

export type OnboardingProvisioningAction = {
  id: string;
  system: OnboardingSystem;
  status: OnboardingActionStatus;
  requestedAt: string;
  requestedBy: string;
  approvedAt?: string;
  approvedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  rejectedReason?: string;
  executedAt?: string;
  resultRef?: string;
  resultMessage?: string;
  errorMessage?: string;
  dryRun: boolean;
};

export type OnboardingConversationTurn = {
  role: "user" | "assistant";
  message: string;
  at: string;
};

export type OnboardingState = {
  version: 1;
  profile: OnboardingCandidateProfile;
  requestedSystems: OnboardingSystem[];
  actions: OnboardingProvisioningAction[];
  dryRunOnly: boolean;
  lastQuestion: string;
  lastSummary: string;
  lastUpdatedAt: string;
  conversation: OnboardingConversationTurn[];
};

export type RunOnboardingAgentInput = {
  state?: OnboardingState | null;
  message: string;
  actor?: OnboardingActor;
  now?: string;
  dryRunOnly?: boolean;
  enabledSystems?: OnboardingSystem[];
  executeAction?: (params: {
    action: OnboardingProvisioningAction;
    profile: OnboardingCandidateProfile;
    at: string;
  }) => Promise<{ ref: string; message: string }>;
};

export type RunOnboardingAgentResult = {
  state: OnboardingState;
  summary: string;
  nextQuestion: string;
  pendingApprovalCount: number;
  completedCount: number;
  failedCount: number;
};

type ProbabilisticOnboardingInterpretation = {
  profileUpdates: Partial<OnboardingCandidateProfile>;
  requestedSystems: OnboardingSystem[];
  useAllEnabledSystems: boolean;
  startOnboarding: boolean;
  startNewCandidate: boolean;
};

const onboardingGateway = createPreferredGateway();
const ONBOARDING_INTERPRETER_MODEL =
  process.env.ONBOARDING_INTERPRETER_MODEL || "openai/gpt-5.4-nano";
const ONBOARDING_INTERPRETER_TIMEOUT_MS = Number.parseInt(
  String(process.env.ONBOARDING_INTERPRETER_TIMEOUT_MS || "1800"),
  10
);

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeEmail(value: unknown): string {
  return normalizeWhitespace(value).toLowerCase();
}

function normalizeDate(value: unknown): string {
  const text = normalizeWhitespace(value);
  if (!text) return "";
  const toIso = (year: number, month: number, day: number): string => {
    if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return "";
    if (year < 1900 || year > 2100) return "";
    if (month < 1 || month > 12) return "";
    if (day < 1 || day > 31) return "";
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return "";
    }
    return parsed.toISOString().slice(0, 10);
  };

  const isoLike = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoLike) {
    const normalized = toIso(Number.parseInt(isoLike[1], 10), Number.parseInt(isoLike[2], 10), Number.parseInt(isoLike[3], 10));
    if (normalized) return normalized;
  }

  const compactIso = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compactIso) {
    const normalized = toIso(
      Number.parseInt(compactIso[1], 10),
      Number.parseInt(compactIso[2], 10),
      Number.parseInt(compactIso[3], 10)
    );
    if (normalized) return normalized;
  }

  const slashed = text.match(/^(\d{1,2})[/. -](\d{1,2})(?:[/. -](\d{2,4}))?$/);
  if (slashed) {
    const a = Number.parseInt(slashed[1], 10);
    const b = Number.parseInt(slashed[2], 10);
    const yearRaw = slashed[3];
    const currentYear = new Date().getUTCFullYear();
    let year = yearRaw ? Number.parseInt(yearRaw, 10) : currentYear;
    if (yearRaw && yearRaw.length === 2) {
      year += year >= 70 ? 1900 : 2000;
    }

    let month = a;
    let day = b;
    if (a > 12 && b <= 12) {
      day = a;
      month = b;
    } else if (b > 12 && a <= 12) {
      month = a;
      day = b;
    }

    const normalized = toIso(year, month, day);
    if (normalized) return normalized;
  }

  const relative = text.toLowerCase();
  if (relative === "today") {
    return new Date().toISOString().slice(0, 10);
  }
  if (relative === "tomorrow") {
    const next = new Date();
    next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString().slice(0, 10);
  }

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 10);
}

function looksLikeEmail(value: string): boolean {
  return /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(normalizeWhitespace(value));
}

function looksLikePersonName(value: string): boolean {
  const text = normalizeWhitespace(value);
  if (!text) return false;
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 2 || tokens.length > 4) return false;
  const blocked = new Set([
    "a",
    "an",
    "and",
    "asana",
    "at",
    "date",
    "deel",
    "email",
    "for",
    "from",
    "google",
    "i",
    "new",
    "employee",
    "candidate",
    "hire",
    "in",
    "location",
    "manager",
    "of",
    "on",
    "or",
    "role",
    "person",
    "start",
    "systems",
    "the",
    "to",
    "user",
    "like",
    "member",
    "team",
    "want",
    "would",
    "via",
    "with",
    "workspace",
    "onboard",
    "onboarding",
    "unknown",
  ]);
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (!/^[a-z][a-z'’-]*$/i.test(token)) return false;
    if (blocked.has(lower)) return false;
  }
  return true;
}

function hasDateSignalInMessage(message: string): boolean {
  return /\b(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next week)\b/i.test(
    message
  );
}

function sanitizeInferredProfileUpdates(params: {
  message: string;
  updates: Partial<OnboardingCandidateProfile>;
}): Partial<OnboardingCandidateProfile> {
  const message = normalizeWhitespace(params.message);
  const messageLower = message.toLowerCase();
  const source = params.updates || {};
  const out: Partial<OnboardingCandidateProfile> = {};
  const emailsInMessage = new Set(
    (message.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || []).map((row) =>
      normalizeEmail(row)
    )
  );
  const appearsInMessage = (value: string): boolean =>
    Boolean(value) && messageLower.includes(normalizeWhitespace(value).toLowerCase());

  const fullName = normalizeWhitespace(source.fullName);
  if (fullName && looksLikePersonName(fullName) && appearsInMessage(fullName)) {
    out.fullName = fullName;
  }

  const personalEmail = normalizeEmail(source.personalEmail);
  if (personalEmail && looksLikeEmail(personalEmail) && emailsInMessage.has(personalEmail)) {
    out.personalEmail = personalEmail;
  }

  const workEmail = normalizeEmail(source.workEmail);
  if (workEmail && looksLikeEmail(workEmail) && emailsInMessage.has(workEmail)) {
    out.workEmail = workEmail;
  }

  const managerEmail = normalizeEmail(source.managerEmail);
  if (managerEmail && looksLikeEmail(managerEmail) && emailsInMessage.has(managerEmail)) {
    out.managerEmail = managerEmail;
  }

  const normalizedStartDate = normalizeDate(source.startDate);
  if (normalizedStartDate && hasDateSignalInMessage(message)) {
    out.startDate = normalizedStartDate;
  }

  const role = normalizeWhitespace(source.role);
  if (role && appearsInMessage(role)) out.role = role;

  const location = normalizeWhitespace(source.location);
  if (location && appearsInMessage(location)) out.location = location;

  return out;
}

function isOnboardingSystem(value: unknown): value is OnboardingSystem {
  return value === "google_workspace" || value === "asana" || value === "deel";
}

function sanitizeSystems(values: unknown[], fallback: OnboardingSystem[]): OnboardingSystem[] {
  const out: OnboardingSystem[] = [];
  const seen = new Set<OnboardingSystem>();
  for (const value of values) {
    if (!isOnboardingSystem(value)) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  if (out.length > 0) return out;
  return [...fallback];
}

function emptyProfile(): OnboardingCandidateProfile {
  return {
    fullName: "",
    personalEmail: "",
    workEmail: "",
    role: "",
    startDate: "",
    managerEmail: "",
    location: "",
  };
}

function emptyState(dryRunOnly: boolean, nowIso: string): OnboardingState {
  return {
    version: 1,
    profile: emptyProfile(),
    requestedSystems: [],
    actions: [],
    dryRunOnly,
    lastQuestion: "What is the candidate's full name and email?",
    lastSummary: "No onboarding details captured yet.",
    lastUpdatedAt: nowIso,
    conversation: [],
  };
}

function actorLabel(actor?: OnboardingActor): string {
  const label =
    normalizeWhitespace(actor?.displayName) ||
    normalizeEmail(actor?.email) ||
    normalizeWhitespace(actor?.id);
  return label || "unknown";
}

function parseExplicitField(message: string, labels: string[]): string {
  for (const label of labels) {
    const regex = new RegExp(`${label}\\s*:\\s*([^\\n]+)`, "i");
    const match = message.match(regex);
    if (!match) continue;
    const value = normalizeWhitespace(match[1]);
    if (value) return value;
  }
  return "";
}

function inferStartDateFromFreeformMessage(message: string): string {
  const text = normalizeWhitespace(message);
  if (!text) return "";

  const labeled = text.match(/\bstart(?:\s+date)?\b(?:\s*(?:is|=|:|-)\s*|\s+)([^\n]+)/i);
  if (labeled && labeled[1]) {
    const normalized = normalizeDate(labeled[1]);
    if (normalized) return normalized;
  }

  const candidatePatterns = [
    /\b\d{4}[/-]\d{1,2}[/-]\d{1,2}\b/gi,
    /\b\d{8}\b/gi,
    /\b\d{1,2}[/. -]\d{1,2}(?:[/. -]\d{2,4})?\b/gi,
    /\b(?:today|tomorrow)\b/gi,
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,\s*\d{4})?\b/gi,
    /\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:\s+\d{4})?\b/gi,
  ];
  for (const pattern of candidatePatterns) {
    const matches = text.match(pattern) || [];
    for (const raw of matches) {
      const normalized = normalizeDate(raw);
      if (normalized) return normalized;
    }
  }
  return "";
}

function inferFullNameFromFreeformMessage(message: string): string {
  const text = normalizeWhitespace(message);
  if (!text) return "";

  const normalizeCandidate = (value: string): string =>
    normalizeWhitespace(
      value
        .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, " ")
        .replace(
          /\b(?:name|candidate|full name|candidate email|work email|personal email|email)\s*[:=-]?\s*/gi,
          " "
        )
        .replace(/[|,;]+/g, " ")
    );

  const pickNameFromSegment = (segment: string): string => {
    const normalized = normalizeCandidate(segment);
    if (!normalized) return "";
    if (looksLikePersonName(normalized)) return normalized;

    const tokens = normalized
      .split(/\s+/)
      .map((token) => token.replace(/^[^A-Z'’-]+|[^A-Z'’-]+$/gi, ""))
      .filter(Boolean);

    for (let length = 4; length >= 2; length -= 1) {
      for (let index = 0; index + length <= tokens.length; index += 1) {
        const candidate = tokens.slice(index, index + length).join(" ");
        if (looksLikePersonName(candidate)) {
          return candidate;
        }
      }
    }
    return "";
  };

  const directName = pickNameFromSegment(text);
  if (directName) return directName;

  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (emailMatch && typeof emailMatch.index === "number") {
    const beforeEmail = pickNameFromSegment(text.slice(0, emailMatch.index));
    if (beforeEmail) return beforeEmail;

    const afterEmail = pickNameFromSegment(
      text.slice(emailMatch.index + emailMatch[0].length)
    );
    if (afterEmail) return afterEmail;
  }

  return "";
}

function inferRequestedSystems(
  message: string,
  defaultSystems: OnboardingSystem[]
): OnboardingSystem[] {
  const normalized = normalizeWhitespace(message).toLowerCase();
  const systems = new Set<OnboardingSystem>();
  if (
    /\bgoogle workspace\b|\bworkspace account\b|\bgmail account\b|\bgoogle account\b/.test(
      normalized
    )
  ) {
    systems.add("google_workspace");
  }
  if (/\basana\b/.test(normalized)) {
    systems.add("asana");
  }
  if (/\bdeel\b/.test(normalized)) {
    systems.add("deel");
  }
  if (
    systems.size === 0 &&
    /\b(all|all systems?|everything|all of them)\b/.test(normalized) &&
    /\bonboard\b|\bonboarding\b|\bnew hire\b|\bhire\b|\bemployee setup\b/.test(normalized)
  ) {
    for (const system of defaultSystems) {
      systems.add(system);
    }
  }
  return Array.from(systems);
}

function extractJsonObject(raw: string): string {
  const text = String(raw || "").trim();
  if (!text) return "";
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return "";
  return text.slice(start, end + 1);
}

function sanitizeProbabilisticInterpretation(params: {
  raw: unknown;
  enabledSystems: OnboardingSystem[];
}): ProbabilisticOnboardingInterpretation {
  const source =
    params.raw && typeof params.raw === "object" && !Array.isArray(params.raw)
      ? (params.raw as Record<string, unknown>)
      : {};
  const profileRecord =
    source.profileUpdates &&
    typeof source.profileUpdates === "object" &&
    !Array.isArray(source.profileUpdates)
      ? (source.profileUpdates as Record<string, unknown>)
      : {};
  const normalizeSystemValue = (value: unknown): OnboardingSystem | null => {
    const text = normalizeWhitespace(value).toLowerCase();
    if (!text) return null;
    if (
      text === "google_workspace" ||
      text === "google workspace" ||
      text === "workspace" ||
      text === "google"
    ) {
      return "google_workspace";
    }
    if (text === "asana") return "asana";
    if (text === "deel") return "deel";
    return null;
  };
  const requestedSystemsRaw = Array.isArray(source.requestedSystems)
    ? source.requestedSystems
    : [];
  const requestedSystems = sanitizeSystems(
    requestedSystemsRaw
      .map((value) => normalizeSystemValue(value))
      .filter((value): value is OnboardingSystem => Boolean(value)),
    []
  );
  const useAllEnabledSystems =
    source.useAllEnabledSystems === true ||
    normalizeWhitespace(source.useAllEnabledSystems).toLowerCase() === "true";
  const startOnboarding =
    source.startOnboarding === true ||
    normalizeWhitespace(source.startOnboarding).toLowerCase() === "true";
  const startNewCandidate =
    source.startNewCandidate === true ||
    normalizeWhitespace(source.startNewCandidate).toLowerCase() === "true";
  const profileUpdates: Partial<OnboardingCandidateProfile> = {
    fullName: normalizeWhitespace(profileRecord.fullName),
    personalEmail: normalizeEmail(profileRecord.personalEmail),
    workEmail: normalizeEmail(profileRecord.workEmail),
    role: normalizeWhitespace(profileRecord.role),
    startDate: normalizeDate(profileRecord.startDate),
    managerEmail: normalizeEmail(profileRecord.managerEmail),
    location: normalizeWhitespace(profileRecord.location),
  };
  if (!profileUpdates.fullName) delete profileUpdates.fullName;
  if (!profileUpdates.personalEmail) delete profileUpdates.personalEmail;
  if (!profileUpdates.workEmail) delete profileUpdates.workEmail;
  if (!profileUpdates.role) delete profileUpdates.role;
  if (!profileUpdates.startDate) delete profileUpdates.startDate;
  if (!profileUpdates.managerEmail) delete profileUpdates.managerEmail;
  if (!profileUpdates.location) delete profileUpdates.location;

  return {
    profileUpdates,
    requestedSystems: requestedSystems.filter((system) =>
      params.enabledSystems.includes(system)
    ),
    useAllEnabledSystems,
    startOnboarding,
    startNewCandidate,
  };
}

async function inferProbabilisticInterpretation(params: {
  message: string;
  state: OnboardingState;
  enabledSystems: OnboardingSystem[];
}): Promise<ProbabilisticOnboardingInterpretation> {
  const message = normalizeWhitespace(params.message);
  if (!message) {
    return {
      profileUpdates: {},
      requestedSystems: [],
      useAllEnabledSystems: false,
      startOnboarding: false,
      startNewCandidate: false,
    };
  }
  try {
    const prompt = [
      "You extract onboarding updates from a user message.",
      "Interpret short replies using the previous assistant question context.",
      "Return strict JSON only:",
      '{',
      '  "profileUpdates": {',
      '    "fullName": "string",',
      '    "personalEmail": "string",',
      '    "workEmail": "string",',
      '    "role": "string",',
      '    "startDate": "YYYY-MM-DD",',
      '    "managerEmail": "string",',
      '    "location": "string"',
      "  },",
      '  "requestedSystems": ["google_workspace|asana|deel"],',
      '  "useAllEnabledSystems": false,',
      '  "startOnboarding": false,',
      '  "startNewCandidate": false',
      "}",
      "",
      "Rules:",
      "1) Do not invent details not present in the message or immediate context.",
      "2) If message means all systems in context, set useAllEnabledSystems=true.",
      "3) requestedSystems should only include systems explicitly requested or clearly implied.",
      "4) Set startOnboarding=true when user intent is to onboard a new candidate/hire, even if details are missing.",
      "5) Set startNewCandidate=true when the user intends to start onboarding for a different/new person than the current active candidate context.",
      "",
      `Enabled systems: ${params.enabledSystems.join(", ") || "(none)"}`,
      "Current state:",
      JSON.stringify(
        {
          profile: params.state.profile,
          requestedSystems: params.state.requestedSystems,
          lastQuestion: params.state.lastQuestion,
        },
        null,
        2
      ),
      "",
      `User message: ${message}`,
    ].join("\n");

    const modelPromise = generateText({
      model: onboardingGateway.languageModel(ONBOARDING_INTERPRETER_MODEL),
      temperature: 0,
      maxOutputTokens: 350,
      prompt,
    });
    const timeoutMs =
      Number.isFinite(ONBOARDING_INTERPRETER_TIMEOUT_MS) &&
      ONBOARDING_INTERPRETER_TIMEOUT_MS >= 500
        ? ONBOARDING_INTERPRETER_TIMEOUT_MS
        : 1800;
    const timeoutPromise = new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), timeoutMs);
    });
    const result = await Promise.race([modelPromise, timeoutPromise]);
    if (!result || typeof result !== "object" || !("text" in result)) {
      return {
        profileUpdates: {},
        requestedSystems: [],
        useAllEnabledSystems: false,
        startOnboarding: false,
        startNewCandidate: false,
      };
    }
    const jsonText = extractJsonObject(String(result.text || ""));
    if (!jsonText) {
      return {
        profileUpdates: {},
        requestedSystems: [],
        useAllEnabledSystems: false,
        startOnboarding: false,
        startNewCandidate: false,
      };
    }
    const parsed = JSON.parse(jsonText);
    return sanitizeProbabilisticInterpretation({
      raw: parsed,
      enabledSystems: params.enabledSystems,
    });
  } catch {
    return {
      profileUpdates: {},
      requestedSystems: [],
      useAllEnabledSystems: false,
      startOnboarding: false,
      startNewCandidate: false,
    };
  }
}

function profileUpdatesFromMessage(message: string): Partial<OnboardingCandidateProfile> {
  const updates: Partial<OnboardingCandidateProfile> = {};
  const fullName = parseExplicitField(message, ["name", "candidate", "full name"]);
  if (fullName) updates.fullName = fullName;
  if (!updates.fullName) {
    const inferredFullName = inferFullNameFromFreeformMessage(message);
    if (inferredFullName) updates.fullName = inferredFullName;
  }

  const role = parseExplicitField(message, ["role", "title", "position"]);
  if (role) updates.role = role;

  const location = parseExplicitField(message, ["location", "country", "region"]);
  if (location) updates.location = location;

  const startDateRaw = parseExplicitField(message, ["start date", "start"]);
  const startDate = normalizeDate(startDateRaw);
  if (startDate) updates.startDate = startDate;
  if (!updates.startDate) {
    const inferredStartDate = inferStartDateFromFreeformMessage(message);
    if (inferredStartDate) updates.startDate = inferredStartDate;
  }

  const managerEmailRaw = parseExplicitField(message, ["manager", "manager email"]);
  const managerEmail = normalizeEmail(managerEmailRaw);
  if (managerEmail) updates.managerEmail = managerEmail;

  const explicitWorkEmail = normalizeEmail(
    parseExplicitField(message, ["work email", "company email"])
  );
  if (explicitWorkEmail) updates.workEmail = explicitWorkEmail;
  const explicitPersonalEmail = normalizeEmail(
    parseExplicitField(message, ["personal email", "candidate email", "email"])
  );
  if (explicitPersonalEmail) updates.personalEmail = explicitPersonalEmail;

  const discoveredEmails = Array.from(
    new Set(
      (message.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [])
        .map((row) => normalizeEmail(row))
        .filter(Boolean)
    )
  );
  if (discoveredEmails.length) {
    if (!updates.workEmail && discoveredEmails.some((row) => !/gmail\.com$/i.test(row))) {
      updates.workEmail = discoveredEmails.find((row) => !/gmail\.com$/i.test(row)) || "";
    }
    if (!updates.personalEmail) {
      updates.personalEmail = discoveredEmails[0];
    }
    if (!updates.managerEmail && discoveredEmails.length > 1) {
      updates.managerEmail = discoveredEmails[1];
    }
  }

  return updates;
}

function mergeProfile(
  current: OnboardingCandidateProfile,
  updates: Partial<OnboardingCandidateProfile>
): OnboardingCandidateProfile {
  return {
    fullName: normalizeWhitespace(updates.fullName || current.fullName),
    personalEmail: normalizeEmail(updates.personalEmail || current.personalEmail),
    workEmail: normalizeEmail(updates.workEmail || current.workEmail),
    role: normalizeWhitespace(updates.role || current.role),
    startDate: normalizeDate(updates.startDate || current.startDate),
    managerEmail: normalizeEmail(updates.managerEmail || current.managerEmail),
    location: normalizeWhitespace(updates.location || current.location),
  };
}

const ONBOARDING_REQUIRED_PROFILE_FIELDS: Array<
  RequiredFieldDefinition<OnboardingCandidateProfile>
> = [
  {
    key: "full_name",
    label: "full name",
    question: "What is the candidate's full name?",
    isMissing: (profile) => !normalizeWhitespace(profile.fullName),
  },
  {
    key: "candidate_email",
    label: "candidate email",
    question: "What is the candidate's email address?",
    isMissing: (profile) =>
      !normalizeEmail(profile.personalEmail) && !normalizeEmail(profile.workEmail),
  },
  {
    key: "start_date",
    label: "start date",
    question: "What is the candidate's start date?",
    isMissing: (profile) => !normalizeDate(profile.startDate),
  },
];

function missingProfileFields(profile: OnboardingCandidateProfile): string[] {
  return listMissingRequiredFields({
    state: profile,
    requiredFields: ONBOARDING_REQUIRED_PROFILE_FIELDS,
  }).map((field) => field.label);
}

function actionId(system: OnboardingSystem, nowIso: string, index: number): string {
  const compact = nowIso.replace(/[^0-9]/g, "").slice(0, 14);
  return `${system}-${compact}-${index + 1}`;
}

function existingActionForSystem(
  actions: OnboardingProvisioningAction[],
  system: OnboardingSystem
): OnboardingProvisioningAction | undefined {
  return actions.find(
    (row) => row.system === system && row.status !== "rejected" && row.status !== "failed"
  );
}

function simulateProvisioning(params: {
  system: OnboardingSystem;
  profile: OnboardingCandidateProfile;
  dryRun: boolean;
  at: string;
}): { ref: string; message: string } {
  const { system, profile, dryRun, at } = params;
  const ref = `${system}:${profile.workEmail || profile.personalEmail}:${at.slice(0, 19)}`;
  if (system === "google_workspace") {
    return {
      ref,
      message: dryRun
        ? `DRY-RUN: would create Google Workspace account for ${profile.fullName}.`
        : `Created Google Workspace account for ${profile.fullName}.`,
    };
  }
  if (system === "asana") {
    return {
      ref,
      message: dryRun
        ? `DRY-RUN: would invite ${profile.fullName} to Asana.`
        : `Invited ${profile.fullName} to Asana.`,
    };
  }
  return {
    ref,
    message: dryRun
      ? `DRY-RUN: would start Deel onboarding for ${profile.fullName}.`
      : `Started Deel onboarding for ${profile.fullName}.`,
  };
}

type OnboardingCommand = {
  kind: "help" | "reset" | "status" | "approve" | "reject" | "message";
  target?: string;
  reason?: string;
};

function parseCommand(message: string): OnboardingCommand {
  const text = normalizeWhitespace(message);
  if (!text) return { kind: "message" };
  if (/^\/help\b/i.test(text)) return { kind: "help" };
  if (/^\/reset\b/i.test(text)) return { kind: "reset" };
  if (/^\/status\b/i.test(text)) return { kind: "status" };
  const approve = text.match(/^\/approve(?:\s+([\w:-]+|all))?$/i);
  if (approve) return { kind: "approve", target: normalizeWhitespace(approve[1] || "all").toLowerCase() };
  const reject = text.match(/^\/reject\s+([\w:-]+|all)(?:\s+(.+))?$/i);
  if (reject) {
    return {
      kind: "reject",
      target: normalizeWhitespace(reject[1]).toLowerCase(),
      reason: normalizeWhitespace(reject[2] || ""),
    };
  }
  return { kind: "message" };
}

function inferNaturalApprovalCommand(params: {
  message: string;
  state: OnboardingState;
}): OnboardingCommand | null {
  const text = normalizeWhitespace(params.message);
  if (!text) return null;

  const pending = params.state.actions.filter((row) => row.status === "pending_approval");
  if (!pending.length) return null;

  const normalized = text.toLowerCase();
  if (
    /\b(reject|decline|deny|cancel|pause|hold off|wait)\b/.test(normalized) ||
    /\b(don't|do not|not)\s+approve\b/.test(normalized)
  ) {
    return null;
  }

  for (const action of pending) {
    if (normalized.includes(action.id.toLowerCase())) {
      return { kind: "approve", target: action.id.toLowerCase() };
    }
  }

  const systemMentions: Record<OnboardingSystem, RegExp> = {
    google_workspace: /\b(google workspace|workspace|gmail|google account)\b/,
    asana: /\basana\b/,
    deel: /\bdeel\b/,
  };
  const mentionedTargets = pending.filter((row) => systemMentions[row.system].test(normalized));
  const explicitAll = /\b(all|everything|all of them|all pending)\b/.test(normalized);
  const strongApprovalSignal =
    /\b(approve|approved|approval|go ahead|proceed|execute|run it|run them|ship it|lgtm)\b/.test(
      normalized
    ) || explicitAll;
  const contextualYesSignal =
    /\b(yes|yep|sure|ok|okay|sounds good|works for me|do it)\b/.test(normalized) &&
    /\bapprove pending actions\b/i.test(params.state.lastQuestion);

  if (!strongApprovalSignal && !contextualYesSignal) {
    return null;
  }
  if (explicitAll) {
    return { kind: "approve", target: "all" };
  }
  if (mentionedTargets.length === 1) {
    return { kind: "approve", target: mentionedTargets[0].id.toLowerCase() };
  }
  if (pending.length === 1) {
    return { kind: "approve", target: pending[0].id.toLowerCase() };
  }
  return { kind: "approve", target: "all" };
}

function helpText(): string {
  return [
    "Onboarding agent can draft and execute onboarding actions with approvals.",
    "Shared characteristics:",
    buildSharedAgentHelpCharacteristicsBlock(),
    "Required candidate attributes: full name, candidate email, start date.",
    "Provide candidate details and requested systems (Google Workspace, Asana, Deel).",
    "Commands:",
    "- /status",
    "- /approve <action-id|all>",
    "- /reject <action-id|all> [reason]",
    "- /reset",
    "You can also approve with natural language (for example: 'approve all' or 'go ahead').",
  ].join("\n");
}

function summarizeState(state: OnboardingState): string {
  const pending = state.actions.filter((row) => row.status === "pending_approval").length;
  const completed = state.actions.filter((row) => row.status === "completed").length;
  const failed = state.actions.filter((row) => row.status === "failed").length;
  const requestedSystems = state.requestedSystems.length
    ? state.requestedSystems.join(", ")
    : "none";
  const candidate = state.profile.fullName || "unknown";
  const email = state.profile.workEmail || state.profile.personalEmail || "unknown";
  return `Candidate: ${candidate} (${email}) | Requested: ${requestedSystems} | Pending approvals: ${pending} | Completed: ${completed} | Failed: ${failed}`;
}

function hasOngoingOnboardingWorkflow(state: OnboardingState): boolean {
  const hasCandidateData = Boolean(
    normalizeWhitespace(state.profile.fullName) ||
      normalizeEmail(state.profile.personalEmail) ||
      normalizeEmail(state.profile.workEmail) ||
      normalizeWhitespace(state.profile.role) ||
      normalizeDate(state.profile.startDate) ||
      normalizeEmail(state.profile.managerEmail) ||
      normalizeWhitespace(state.profile.location)
  );
  const hasNonTerminalActions = state.actions.some(
    (row) => row.status === "pending_approval" || row.status === "approved"
  );
  const hasAnyActions = state.actions.length > 0;
  const hasRequestedSystems = state.requestedSystems.length > 0;
  const hasDraftWithoutActions = hasCandidateData && !hasAnyActions;
  const hasRequestedWithoutActions = hasRequestedSystems && !hasAnyActions;
  return hasNonTerminalActions || hasDraftWithoutActions || hasRequestedWithoutActions;
}

function hasMeaningfulOnboardingState(state: OnboardingState): boolean {
  const profile = state.profile;
  const hasProfileData = Boolean(
    normalizeWhitespace(profile.fullName) ||
      normalizeEmail(profile.personalEmail) ||
      normalizeEmail(profile.workEmail) ||
      normalizeWhitespace(profile.role) ||
      normalizeDate(profile.startDate) ||
      normalizeEmail(profile.managerEmail) ||
      normalizeWhitespace(profile.location)
  );
  return hasProfileData || state.requestedSystems.length > 0 || state.actions.length > 0;
}

function shouldStartNewOnboardingFlow(params: {
  message: string;
  interpretedMessage: string;
  state: OnboardingState;
  startOnboarding: boolean;
  startNewCandidate: boolean;
}): boolean {
  if (!hasMeaningfulOnboardingState(params.state)) return false;
  if (params.startNewCandidate) return true;

  const combined = normalizeWhitespace(`${params.message}\n${params.interpretedMessage}`).toLowerCase();
  if (!combined) return false;

  if (!params.startOnboarding) return false;
  const hasNewnessSignal = /\b(new|another|next|different)\b/.test(combined);
  const hasOnboardingSignal = /\b(onboard|onboarding|hire|employee|candidate|team member)\b/.test(
    combined
  );
  return hasNewnessSignal && hasOnboardingSignal;
}

function nextQuestion(state: OnboardingState): string {
  const pending = state.actions.filter((row) => row.status === "pending_approval");
  if (pending.length) {
    const ids = pending.map((row) => row.id).join(", ");
    return `Approve pending actions with /approve <id>, /approve all, or natural language like "approve all". Pending IDs: ${ids}`;
  }
  const missing = listMissingRequiredFields({
    state: state.profile,
    requiredFields: ONBOARDING_REQUIRED_PROFILE_FIELDS,
  });
  if (missing.length) {
    const intro =
      missing.length === ONBOARDING_REQUIRED_PROFILE_FIELDS.length
        ? "Great, I can help with onboarding."
        : "";
    return nextRequiredFieldQuestion({
      state: state.profile,
      requiredFields: ONBOARDING_REQUIRED_PROFILE_FIELDS,
      intro,
    });
  }
  if (!state.requestedSystems.length) {
    return "Which systems should I onboard them into? (google workspace, asana, deel, or all)";
  }
  return "Add updates or run /status.";
}

async function applyApprove(
  state: OnboardingState,
  actor: string,
  target: string,
  nowIso: string,
  executeAction?: RunOnboardingAgentInput["executeAction"]
): Promise<OnboardingState> {
  const nextActions = state.actions.map((action) => ({ ...action }));
  const candidates = nextActions.filter((row) => row.status === "pending_approval");
  const targets =
    target === "all" ? candidates : candidates.filter((row) => row.id.toLowerCase() === target);

  for (const action of targets) {
    action.status = "approved";
    action.approvedAt = nowIso;
    action.approvedBy = actor;
    try {
      const result = executeAction
        ? await executeAction({ action: { ...action }, profile: state.profile, at: nowIso })
        : simulateProvisioning({
            system: action.system,
            profile: state.profile,
            dryRun: action.dryRun,
            at: nowIso,
          });
      action.status = "completed";
      action.executedAt = nowIso;
      action.resultRef = result.ref;
      action.resultMessage = result.message;
    } catch (error) {
      action.status = "failed";
      action.errorMessage = error instanceof Error ? error.message : String(error);
      action.executedAt = nowIso;
    }
  }

  return {
    ...state,
    actions: nextActions,
  };
}

function applyReject(
  state: OnboardingState,
  actor: string,
  target: string,
  reason: string,
  nowIso: string
): OnboardingState {
  const nextActions = state.actions.map((action) => ({ ...action }));
  const pending = nextActions.filter((row) => row.status === "pending_approval");
  const targets =
    target === "all" ? pending : pending.filter((row) => row.id.toLowerCase() === target);
  for (const action of targets) {
    action.status = "rejected";
    action.rejectedAt = nowIso;
    action.rejectedBy = actor;
    action.rejectedReason = reason || "No reason provided.";
  }
  return {
    ...state,
    actions: nextActions,
  };
}

export async function runOnboardingAgent(
  input: RunOnboardingAgentInput
): Promise<RunOnboardingAgentResult> {
  const nowIso = normalizeWhitespace(input.now) || new Date().toISOString();
  const actor = actorLabel(input.actor);
  const enabledSystems = sanitizeSystems(
    input.enabledSystems || ["google_workspace", "asana", "deel"],
    ["google_workspace", "asana", "deel"]
  );
  const dryRunOnly =
    typeof input.dryRunOnly === "boolean" ? input.dryRunOnly : input.state?.dryRunOnly ?? true;

  let state = input.state ? { ...input.state } : emptyState(dryRunOnly, nowIso);
  state.profile = { ...state.profile };
  state.actions = [...state.actions];
  state.requestedSystems = sanitizeSystems(state.requestedSystems || [], []);
  state.conversation = [...state.conversation];
  state.dryRunOnly = dryRunOnly;

  const message = normalizeWhitespace(input.message);
  const parsedCommand = parseCommand(message);
  const command =
    parsedCommand.kind === "message"
      ? inferNaturalApprovalCommand({ message, state }) || parsedCommand
      : parsedCommand;

  if (command.kind === "reset") {
    const hadOngoingWorkflow = hasOngoingOnboardingWorkflow(state);
    const hadPriorContext = hasMeaningfulOnboardingState(state);
    const userTurnMessage = message || "/reset";
    state = emptyState(dryRunOnly, nowIso);
    state.conversation.push({ role: "user", message: userTurnMessage, at: nowIso });
    const summary = hadOngoingWorkflow
      ? "Cancelled the onboarding workflow in progress."
      : hadPriorContext
        ? "No onboarding workflow was in progress, but I cleared the previous onboarding context."
        : "No onboarding workflow was in progress.";
    const nextQuestion =
      "Reach out anytime when you want to start onboarding someone new.";
    state.lastSummary = summary;
    state.lastQuestion = nextQuestion;
    state.lastUpdatedAt = nowIso;
    state.conversation.push({ role: "assistant", message: `${summary}\n${nextQuestion}`, at: nowIso });
    return {
      state,
      summary,
      nextQuestion,
      pendingApprovalCount: 0,
      completedCount: 0,
      failedCount: 0,
    };
  } else if (command.kind === "help") {
    state.conversation.push({ role: "user", message, at: nowIso });
    state.lastSummary = "Displayed onboarding help.";
    state.lastQuestion = "Share candidate details to start onboarding.";
    state.lastUpdatedAt = nowIso;
    return {
      state,
      summary: helpText(),
      nextQuestion: state.lastQuestion,
      pendingApprovalCount: state.actions.filter((row) => row.status === "pending_approval").length,
      completedCount: state.actions.filter((row) => row.status === "completed").length,
      failedCount: state.actions.filter((row) => row.status === "failed").length,
    };
  } else {
    const userTurnMessage = message || "(empty)";
    state.conversation.push({ role: "user", message: userTurnMessage, at: nowIso });

    if (command.kind === "approve") {
      state = await applyApprove(
        state,
        actor,
        command.target || "all",
        nowIso,
        input.executeAction
      );
    } else if (command.kind === "reject") {
      state = applyReject(state, actor, command.target || "all", command.reason || "", nowIso);
    } else if (command.kind === "status") {
      // no state change
    } else {
      const ambiguousInterpretation = await inferAmbiguousReplyContext({
        message,
        lastQuestion: state.lastQuestion,
        choicesHint: enabledSystems.join(", "),
        modeHint: "onboarding",
      });
      const interpretedMessage = ambiguousInterpretation.contextApplied
        ? ambiguousInterpretation.interpretedMessage
        : message;
      const probabilisticInterpretation = await inferProbabilisticInterpretation({
        message: interpretedMessage,
        state,
        enabledSystems,
      });
      if (
        shouldStartNewOnboardingFlow({
          message,
          interpretedMessage,
          state,
          startOnboarding: probabilisticInterpretation.startOnboarding,
          startNewCandidate: probabilisticInterpretation.startNewCandidate,
        })
      ) {
        state = emptyState(dryRunOnly, nowIso);
        state.conversation.push({ role: "user", message: userTurnMessage, at: nowIso });
      }
      const inferredProfileUpdates = sanitizeInferredProfileUpdates({
        message: `${message}\n${interpretedMessage}`,
        updates: probabilisticInterpretation.profileUpdates,
      });
      const updates = {
        ...inferredProfileUpdates,
        ...profileUpdatesFromMessage(interpretedMessage),
        ...profileUpdatesFromMessage(message),
      };
      state.profile = mergeProfile(state.profile, updates);
      let inferredSystems = sanitizeSystems(
        [
          ...inferRequestedSystems(message, enabledSystems),
          ...inferRequestedSystems(interpretedMessage, enabledSystems),
        ],
        []
      );
      if (
        ambiguousInterpretation.useAllFromLastQuestion ||
        probabilisticInterpretation.useAllEnabledSystems
      ) {
        inferredSystems = [...enabledSystems];
      }
      if (probabilisticInterpretation.requestedSystems.length) {
        inferredSystems = sanitizeSystems(
          [...inferredSystems, ...probabilisticInterpretation.requestedSystems],
          inferredSystems
        );
      }
      if (inferredSystems.length) {
        state.requestedSystems = sanitizeSystems(
          [...state.requestedSystems, ...inferredSystems],
          []
        );
      }

      const missing = missingProfileFields(state.profile);
      if (!missing.length && state.requestedSystems.length) {
        const nextActions = [...state.actions];
        for (const system of state.requestedSystems) {
          if (existingActionForSystem(nextActions, system)) continue;
          nextActions.push({
            id: actionId(system, nowIso, nextActions.length),
            system,
            status: "pending_approval",
            requestedAt: nowIso,
            requestedBy: actor,
            dryRun: state.dryRunOnly,
          });
        }
        state.actions = nextActions;
      }
    }
  }

  const summary = summarizeState(state);
  const followUp = nextQuestion(state);
  state.lastSummary = summary;
  state.lastQuestion = followUp;
  state.lastUpdatedAt = nowIso;
  state.conversation.push({ role: "assistant", message: `${summary}\n${followUp}`, at: nowIso });

  const pendingApprovalCount = state.actions.filter((row) => row.status === "pending_approval").length;
  const completedCount = state.actions.filter((row) => row.status === "completed").length;
  const failedCount = state.actions.filter((row) => row.status === "failed").length;

  return {
    state,
    summary,
    nextQuestion: followUp,
    pendingApprovalCount,
    completedCount,
    failedCount,
  };
}

export function buildOnboardingHelpText(): string {
  return helpText();
}
