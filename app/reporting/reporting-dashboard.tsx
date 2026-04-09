"use client";

import { type CSSProperties, Fragment, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import styles from "./reporting-dashboard.module.css";

type AuthorReport = {
  author: string;
  records: number;
  uniqueSources: number;
  centroidSimilarityScore?: number;
  centroidSimilarityRaw?: number;
  companies: string[];
  publishDateFrom: string;
  publishDateTo: string;
  contentCreatedAtFrom: string;
  contentCreatedAtTo: string;
  indexedAtFrom: string;
  indexedAtTo: string;
  uniquePublishDates: number;
  missingDateFields: number;
};

type IngestionReport = {
  generatedAt: string;
  prefix: string;
  totals: {
    authors: number;
    records: number;
    uniqueSources: number;
    fetchErrors: number;
  };
  authors: AuthorReport[];
};

type ReplyTarget = {
  handle: string;
  knownAuthor: string;
  replyRecords: number;
  firstReplyDate: string;
  lastReplyDate: string;
  sourceExamples: string[];
};

type DailyReplyActivity = {
  date: string;
  posts: number;
  replies: number;
};

type DailyReplyActivityChartPoint = DailyReplyActivity & {
  dayLabel: string;
  shortDateLabel: string;
};

type ReplyActivityEvent = {
  activityAt: string;
  isReply: boolean;
};

type ReplyActivityByHandleEvent = {
  handle: string;
  activityAt: string;
};

type AuthorRepliesReport = {
  generatedAt: string;
  author: string;
  prefix: string;
  totals: {
    scannedRecords: number;
    replyRecords: number;
    uniqueReplyTargets: number;
    fetchErrors: number;
  };
  dailyActivity: DailyReplyActivity[];
  activityEvents?: ReplyActivityEvent[];
  replyActivityEvents?: ReplyActivityByHandleEvent[];
  replies: ReplyTarget[];
};

type MonitorRun = {
  runId?: string;
  runKey?: string;
  runPath?: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number | null;
  skipped?: boolean;
  skipReason?: string;
  dryRun: boolean;
  backfill: boolean;
  ingestToRag: boolean;
  batchSizeRequested: number;
  processedAuthorCount: number;
  authorsWithErrors: number;
  fetchedPosts: number;
  candidateNewPosts?: number;
  newPostsDetected: number;
  processedPosts: number;
  netNewPosts?: number;
  alreadyInRagSkipped?: number;
  ingestedToRag: number;
  asanaCreated: number;
  statePath?: string;
  authorErrors?: Array<{
    author: string;
    handle: string;
    error: string;
  }>;
  processedAuthors?: Array<{
    author: string;
    company?: string;
    handle: string;
    fetchedPosts: number;
    newPostsDetected: number;
    netNewPosts: number;
    alreadyInRagSkipped: number;
    ingestedToRag: number;
    asanaCreated: number;
    error?: string;
  }>;
  error?: string;
};

type MonitorRunsReport = {
  generatedAt: string;
  prefix: string;
  totals: {
    runs: number;
    dryRuns: number;
    runsWithErrors: number;
    authorsProcessed: number;
    fetchedPosts: number;
    candidateNewPosts?: number;
    newPostsDetected: number;
    processedPosts: number;
    netNewPosts?: number;
    alreadyInRagSkipped?: number;
    ingestedToRag: number;
    asanaCreated: number;
  };
  runs: MonitorRun[];
};

type AutomationSettings = {
  version: 1;
  updatedAt: string;
  paused: boolean;
  pollIntervalMinutes: number;
  defaultBatchSize: number;
  defaultMaxPostsPerAuthor: number;
  asanaTaskSimilarityThreshold: number;
  articleSimilarityThreshold: number;
  modelId: string;
  responseConstraints: string[];
  draftResponsePrompts: string[];
  draftResponsePrompt: string;
};

type ManagedWatchAuthor = {
  id: string;
  author: string;
  authorAliases: string[];
  handle: string;
  handleAliases: string[];
  company: string;
  companyHandle: string;
  createdAt: string;
};

type PitchPromptPolicyRevision = {
  revision: number;
  createdAt: string;
  reviewer: {
    id: string;
    email: string;
    displayName: string;
    source: "google_chat" | "mcp" | "api" | "unknown";
  } | null;
  summary: string;
  feedbackExcerpt: string;
  addedDirectives: string[];
  removedDirectives: string[];
  addedCount: number;
  removedCount: number;
};

type PitchAgentDashboardData = {
  requirements: {
    endpointPath: string;
    environment: string;
    agentCoreReady: boolean;
    blockingIssues: string[];
    warnings: string[];
    webhookTokenConfigured: boolean;
    webhookTokenRequiredInProduction: boolean;
    webhookRequirementSatisfied: boolean;
    aiGatewayAuthConfigured: boolean;
    aiGatewayAuthMode: "oidc" | "api_key" | "none";
    aiGatewayApiKeyConfigured: boolean;
    aiGatewayOidcConfigured: boolean;
    postgresConfigured: boolean;
    sessionPersistenceEnabled: boolean;
    promptPolicyPersistenceEnabled: boolean;
    fieldPolicyPersistenceEnabled: boolean;
    googleChatServiceAccountConfigured: boolean;
    googleChatServiceAccountMode: "json" | "split" | "none";
    attachmentBrainDumpEnabled: boolean;
    docxAttachmentEnabled: boolean;
    thinkingIndicatorEnabled: boolean;
    driveFileAttachmentReadEnabled: boolean;
    brainDumpRagIngestEnabled: boolean;
    brainDumpRagIngestConfigured: boolean;
    blobWriteConfigured: boolean;
    upstashVectorConfigured: boolean;
    upstashVectorUrlConfigured: boolean;
    upstashVectorTokenConfigured: boolean;
    supportedAttachmentFormats: string[];
    currentRuntimeModelId: string;
    runtimeModelPersisted: boolean;
    runtimeModelOptions: string[];
    summonRules: string[];
  };
  runtimeModel?: {
    modelId: string;
    persisted: boolean;
    settingsPath: string;
    options: string[];
  };
  promptPolicy: {
    currentRevision: number;
    updatedAt: string;
    activeDirectives: string[];
    activeDirectiveCount: number;
    persisted: boolean;
    revisions: PitchPromptPolicyRevision[];
  };
  fieldPolicy?: {
    currentRevision: number;
    updatedAt: string;
    activePitchFieldCount: number;
    activeCapabilityFieldCount: number;
    persisted: boolean;
    revisions: Array<{
      revision: number;
      createdAt: string;
      reviewer: {
        id: string;
        email: string;
        displayName: string;
        source: "google_chat" | "mcp" | "api" | "unknown";
      } | null;
      summary: string;
      feedbackExcerpt: string;
      addedFieldKeys: string[];
      updatedFieldKeys: string[];
      removedFieldKeys: string[];
      addedCount: number;
      updatedCount: number;
      removedCount: number;
    }>;
  };
  fallbackQuestions: {
    pitchBuilder: Array<{
      field: string;
      label?: string;
      question: string;
      required?: boolean;
      phase?: string;
    }>;
    capabilityCard: Array<{
      field: string;
      label?: string;
      question: string;
      required?: boolean;
      phase?: string;
    }>;
  };
};

type OnboardingAgentDashboardData = {
  runtimeSettings?: {
    version: number;
    key: string;
    updatedAt: string;
    dryRunOnly: boolean;
    adapters: {
      googleWorkspace: boolean;
      asana: boolean;
      deel: boolean;
    };
    persisted?: boolean;
    settingsPath?: string;
  };
  requirements: {
    endpointPath: string;
    environment: string;
    agentCoreReady: boolean;
    blockingIssues: string[];
    warnings: string[];
    webhookTokenConfigured: boolean;
    webhookTokenRequiredInProduction: boolean;
    webhookRequirementSatisfied: boolean;
    postgresConfigured: boolean;
    sessionPersistenceEnabled: boolean;
    googleChatServiceAccountConfigured: boolean;
    googleChatServiceAccountMode: "json" | "split" | "none";
    workspaceServiceAccountConfigured?: boolean;
    workspaceServiceAccountMode?: "json" | "split" | "none";
    workspaceAdminSubjectConfigured?: boolean;
    dryRunOnly: boolean;
    adapters: {
      googleWorkspace: boolean;
      asana: boolean;
      deel: boolean;
    };
    ragIngestEnabled: boolean;
    ragIngestConfigured: boolean;
    blobWriteConfigured: boolean;
    upstashVectorConfigured: boolean;
    upstashVectorUrlConfigured: boolean;
    upstashVectorTokenConfigured: boolean;
    aiGatewayAuthConfigured: boolean;
    runtimeSettingsPersisted?: boolean;
    runtimeSettingsPath?: string;
    onboardingChatAppName?: string;
    onboardingChatAppAvatarUrl?: string;
    onboardingChatAppIdentityConfigured?: boolean;
  };
  commands: string[];
  supportedSystems: string[];
  notes: string[];
  setupInstructions?: {
    oneTime: Array<{
      title: string;
      details: string;
      linkLabel?: string;
      linkUrl?: string;
    }>;
    perAgent: Array<{
      title: string;
      details: string;
      linkLabel?: string;
      linkUrl?: string;
    }>;
  };
};

type AgentRequirementRow = {
  label: string;
  value: string;
  status?: boolean;
};

type AddAccountMode = "person" | "company";
type SortKey =
  | "author"
  | "company"
  | "uniqueSources"
  | "similarityToSoofi"
  | "dateRange";
type ReplySortKey = "target" | "replyRecords" | "dateRange" | "replyLinks";
type PollingSortKey =
  | "startedAt"
  | "duration"
  | "authors"
  | "fetched"
  | "candidateNew"
  | "netNew"
  | "skippedInRag"
  | "ingested"
  | "asana"
  | "mode"
  | "status";
type ReportTab = "authors" | "soofiResponses" | "pollingRuns" | "pitchAgent" | "onboardingAgent";

const COMPANY_X_HANDLES: Record<string, string> = {
  a16z: "a16z",
  paradigm: "paradigm",
  "anchorage-digital": "Anchorage",
  coinfund: "coinfund_io",
  dragonfly: "dragonfly_xyz",
  "elephant-xyz": "elephant_xyz",
  "electric-capital": "ElectricCapital",
  "haun-ventures": "haunventures",
  pantera: "PanteraCapital",
  reducto: "reductoai",
  variant: "variantfund",
};

const POLLING_TAB_AUTO_REFRESH_MS = 30_000;
const AUTHORS_TAB_AUTO_REFRESH_MS = 30_000;
const DEFAULT_DRAFT_MODEL_ID = "openai/gpt-4.1-mini";
const DEFAULT_AUTOMATION_DRAFT_PROMPT =
  "recommend soofi's articles that are most closely related to this post. in addition, draft a few responses to the post based on the content from the given article. use direct sentiment and verbiage from the soofi articles. in the responses, ask a thought provoking question.";
const DEFAULT_AUTOMATION_RESPONSE_CONSTRAINTS = [
  "Maximum of 280 characters.",
  "Use short, simple sentences.",
  "Use word selection and vocabulary consistent with the matched article.",
  "Maintain a professional, non-confrontational tone.",
];
const AUTOMATION_DRAFT_PROMPT_SLOTS = 4;
const DRAFT_MODEL_OPTIONS = [
  "openai/gpt-5.4",
  "openai/gpt-5.4-mini",
  "openai/gpt-5.4-nano",
  "openai/gpt-5",
  "openai/gpt-5-mini",
  "openai/gpt-5-nano",
  "openai/gpt-4.1-mini",
  "openai/gpt-4.1",
  "openai/gpt-4o-mini",
  "openai/gpt-4o",
  "openai/o4-mini",
  "openai/o3",
];

function formatDate(value: string): string {
  if (!value) return "-";
  const date = new Date(value.length === 10 ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}

function shiftIsoDate(value: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function formatDateTime(value: string): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().replace("T", " ").replace(".000Z", "Z");
}

function formatDateTimeToSecond(
  value: string,
  options?: {
    local?: boolean;
  }
): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (options?.local) {
    const parts = new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      hourCycle: "h23",
    }).formatToParts(date);

    const lookup: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
    for (const part of parts) {
      if (part.type === "literal") continue;
      lookup[part.type] = part.value;
    }

    const year = lookup.year;
    const month = lookup.month;
    const day = lookup.day;
    const hour = lookup.hour;
    const minute = lookup.minute;
    const second = lookup.second;
    if (year && month && day && hour && minute && second) {
      return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
    }
  }
  return date.toISOString().slice(0, 19).replace("T", " ") + "Z";
}

function getLocalTimeZoneLabel(): string {
  try {
    const parts = new Intl.DateTimeFormat(undefined, {
      timeZoneName: "short",
    }).formatToParts(new Date());
    const label = parts.find((part) => part.type === "timeZoneName")?.value?.trim() || "";
    return label || "Local";
  } catch {
    return "Local";
  }
}

function formatDurationMs(value: number | null | undefined): string {
  if (!Number.isFinite(value ?? NaN) || (value ?? 0) < 0) return "-";
  const seconds = Math.round((value ?? 0) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainingSeconds}s`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m`;
}

function formatPollingValue(value: number): string {
  return value === 0 ? "" : String(value);
}

function formatLocalIsoDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatIsoWeekdayLabel(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: "UTC" }).format(date);
}

function formatIsoMonthDayLabel(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    month: "numeric",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function formatSkipReason(value?: string): string {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized) return "skipped";
  if (normalized === "poll-interval-not-reached") return "poll interval not reached";
  if (normalized === "lock-busy") return "run lock busy";
  if (normalized === "watchlist-empty") return "watchlist empty";
  return normalized.replace(/-/g, " ");
}

function tabToPath(tab: ReportTab): string {
  if (tab === "soofiResponses") return "/replies";
  if (tab === "pollingRuns") return "/polling";
  if (tab === "pitchAgent") return "/pitch";
  if (tab === "onboardingAgent") return "/onboarding";
  return "/authors";
}

function pollingRunKey(run: MonitorRun, index: number): string {
  return run.runId || run.runKey || run.startedAt || String(index);
}

function parseRequiredInteger(
  rawValue: string,
  label: string,
  min: number,
  max: number
): number {
  const value = rawValue.trim();
  if (!value) {
    throw new Error(`${label} is required.`);
  }
  if (!/^\d+$/.test(value)) {
    throw new Error(`${label} must be a whole number.`);
  }

  const parsed = Number.parseInt(value, 10);
  if (parsed < min || parsed > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }
  return parsed;
}

function parseRequiredDecimal(
  rawValue: string,
  label: string,
  min: number,
  max: number
): number {
  const value = rawValue.trim();
  if (!value) {
    throw new Error(`${label} is required.`);
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${label} must be a number.`);
  }
  if (parsed < min || parsed > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }
  return parsed;
}

function normalizeHandleInput(value: string): string {
  return value.replace(/^@+/, "").trim().toLowerCase();
}

function normalizeAuthorKey(value: string): string {
  return value.replace(/\s+/g, "").trim().toLowerCase();
}

function isTestOrDevAuthorLabel(value: string): boolean {
  const label = value.trim().toLowerCase();
  if (!label) return false;

  const compact = label.replace(/[^a-z0-9]/g, "");
  if (
    compact.startsWith("testinvestor") ||
    compact.startsWith("deploytest") ||
    compact.startsWith("temporaltest")
  ) {
    return true;
  }

  return /\b(test|deploy|temporal)\b/.test(label);
}

function managedCompanyDisplay(row: ManagedWatchAuthor): string {
  return row.company.trim() || (row.companyHandle ? `@${row.companyHandle}` : "");
}

function getManagedAuthorLookupKeys(row: ManagedWatchAuthor): string[] {
  const keys = new Set<string>();
  const authorVariants = [row.author, ...(row.authorAliases || [])];
  const handleVariants = [row.handle, ...(row.handleAliases || [])];

  for (const value of authorVariants) {
    const key = normalizeAuthorKey(value);
    if (key) keys.add(key);
  }

  for (const value of handleVariants) {
    const handle = normalizeHandleInput(value);
    if (!handle) continue;
    keys.add(normalizeAuthorKey(handle));
    keys.add(normalizeAuthorKey(`@${handle}`));
  }

  return Array.from(keys);
}

function getDateFrom(row: AuthorReport): string {
  return row.contentCreatedAtFrom || row.publishDateFrom || "";
}

function getDateTo(row: AuthorReport): string {
  return row.contentCreatedAtTo || row.publishDateTo || "";
}

function getAuthorType(row: AuthorReport): "person" | "company" {
  const normalizedAuthor = row.author.trim().toLowerCase();
  if (normalizedAuthor in COMPANY_X_HANDLES) return "company";
  if (row.companies.some((company) => company.trim().toLowerCase() === normalizedAuthor)) {
    return "company";
  }
  return "person";
}

function formatSimilarityScore(score?: number): string {
  if (!Number.isFinite(score)) return "-";
  return (score as number).toFixed(2);
}

function formatRuntimeModelOptionLabel(modelId: string): string {
  const trimmed = modelId.trim();
  if (!trimmed) return modelId;
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex < 0) return trimmed;
  const provider = trimmed.slice(0, slashIndex).toUpperCase();
  const model = trimmed.slice(slashIndex + 1);
  if (!provider || !model) return trimmed;
  return `${model} (${provider})`;
}

export function ReportingDashboard({
  report,
  repliesReport,
  monitorRunsReport,
  initialManagedWatchAuthors = [],
  initialTab = "authors",
}: {
  report: IngestionReport;
  repliesReport?: AuthorRepliesReport;
  monitorRunsReport?: MonitorRunsReport;
  initialManagedWatchAuthors?: ManagedWatchAuthor[];
  initialTab?: "authors" | "replies" | "polling" | "pitch" | "onboarding";
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("dateRange");
  const [descending, setDescending] = useState(true);
  const [replySortKey, setReplySortKey] = useState<ReplySortKey>("dateRange");
  const [replySortDescending, setReplySortDescending] = useState(true);
  const [pollingSortKey, setPollingSortKey] = useState<PollingSortKey>("startedAt");
  const [pollingSortDescending, setPollingSortDescending] = useState(true);
  const [selectedReplyDate, setSelectedReplyDate] = useState("");
  const [showAllPollingRuns, setShowAllPollingRuns] = useState(false);
  const [showAutomationSettings, setShowAutomationSettings] = useState(false);
  const [showAddAuthorSettings, setShowAddAuthorSettings] = useState(false);
  const [expandedPollingRunKeys, setExpandedPollingRunKeys] = useState<Record<string, boolean>>({});
  const [settingsDraft, setSettingsDraft] = useState<AutomationSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsStatus, setSettingsStatus] = useState("");
  const [pollIntervalInput, setPollIntervalInput] = useState("");
  const [batchSizeInput, setBatchSizeInput] = useState("");
  const [maxPostsInput, setMaxPostsInput] = useState("");
  const [asanaTaskSimilarityThresholdInput, setAsanaTaskSimilarityThresholdInput] = useState("0");
  const [articleSimilarityThresholdInput, setArticleSimilarityThresholdInput] = useState("0.7");
  const [modelIdInput, setModelIdInput] = useState(DEFAULT_DRAFT_MODEL_ID);
  const [responseConstraintsInput, setResponseConstraintsInput] = useState(
    DEFAULT_AUTOMATION_RESPONSE_CONSTRAINTS.join("\n")
  );
  const [draftPromptInputs, setDraftPromptInputs] = useState<string[]>([
    DEFAULT_AUTOMATION_DRAFT_PROMPT,
    "",
    "",
    "",
  ]);
  const [managedWatchAuthors, setManagedWatchAuthors] =
    useState<ManagedWatchAuthor[]>(initialManagedWatchAuthors);
  const [watchlistLoading, setWatchlistLoading] = useState(false);
  const [watchlistError, setWatchlistError] = useState("");
  const [watchlistLoaded, setWatchlistLoaded] = useState(initialManagedWatchAuthors.length > 0);
  const [addAccountMode, setAddAccountMode] = useState<AddAccountMode>("person");
  const [addAuthorName, setAddAuthorName] = useState("");
  const [addAuthorHandle, setAddAuthorHandle] = useState("");
  const [addAuthorCompany, setAddAuthorCompany] = useState("");
  const [addAuthorCompanyHandle, setAddAuthorCompanyHandle] = useState("");
  const [addCompanyName, setAddCompanyName] = useState("");
  const [addCompanyHandle, setAddCompanyHandle] = useState("");
  const [addAuthorPostsInput, setAddAuthorPostsInput] = useState("20");
  const [addAuthorSubmitting, setAddAuthorSubmitting] = useState(false);
  const [addAuthorStatus, setAddAuthorStatus] = useState("");
  const [editingWatchAuthorId, setEditingWatchAuthorId] = useState("");
  const [editingWatchAuthorHandle, setEditingWatchAuthorHandle] = useState("");
  const [editAuthorName, setEditAuthorName] = useState("");
  const [editAuthorHandle, setEditAuthorHandle] = useState("");
  const [editAuthorCompany, setEditAuthorCompany] = useState("");
  const [editAuthorCompanyHandle, setEditAuthorCompanyHandle] = useState("");
  const [updateAuthorSubmitting, setUpdateAuthorSubmitting] = useState(false);
  const [updateAuthorStatus, setUpdateAuthorStatus] = useState("");
  const [pendingTab, setPendingTab] = useState<ReportTab | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [localTimeZoneLabel, setLocalTimeZoneLabel] = useState("Local");
  const [pitchAgentData, setPitchAgentData] = useState<PitchAgentDashboardData | null>(null);
  const [pitchAgentLoading, setPitchAgentLoading] = useState(false);
  const [pitchAgentError, setPitchAgentError] = useState("");
  const [pitchAgentStatus, setPitchAgentStatus] = useState("");
  const [pitchAgentModelInput, setPitchAgentModelInput] = useState("openai/gpt-5.4-mini");
  const [pitchAgentModelSaving, setPitchAgentModelSaving] = useState(false);
  const [onboardingAgentData, setOnboardingAgentData] = useState<OnboardingAgentDashboardData | null>(null);
  const [onboardingAgentLoading, setOnboardingAgentLoading] = useState(false);
  const [onboardingAgentError, setOnboardingAgentError] = useState("");
  const [onboardingAgentStatus, setOnboardingAgentStatus] = useState("");
  const [onboardingRuntimeSaving, setOnboardingRuntimeSaving] = useState(false);
  const [onboardingRuntimeDraftDryRunOnly, setOnboardingRuntimeDraftDryRunOnly] = useState(true);
  const [onboardingRuntimeDraftAdapters, setOnboardingRuntimeDraftAdapters] = useState({
    googleWorkspace: true,
    asana: true,
    deel: true,
  });

  useEffect(() => {
    setHydrated(true);
    setLocalTimeZoneLabel(getLocalTimeZoneLabel());
  }, []);

  const normalizeDraftPromptInputs = useCallback((value?: string[]) => {
    const rows = Array.isArray(value) ? value : [];
    const prompts = Array.from({ length: AUTOMATION_DRAFT_PROMPT_SLOTS }, (_, index) => {
      return String(rows[index] ?? "").replace(/\r/g, "").trim();
    });
    if (!prompts.some((prompt) => prompt)) {
      prompts[0] = DEFAULT_AUTOMATION_DRAFT_PROMPT;
    }
    return prompts;
  }, []);

  const normalizeResponseConstraintsInput = useCallback((value?: string[] | string) => {
    const rows = Array.isArray(value)
      ? value
      : typeof value === "string"
        ? value.split(/\r?\n/)
        : [];
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const cleaned = String(row ?? "").replace(/\r/g, "").replace(/\s+/g, " ").trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(cleaned);
      if (deduped.length >= 8) break;
    }
    return deduped.length > 0 ? deduped : [...DEFAULT_AUTOMATION_RESPONSE_CONSTRAINTS];
  }, []);

  const managedHandleByAuthor = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const row of managedWatchAuthors) {
      const handle = normalizeHandleInput(row.handle || "");
      if (!handle) continue;
      const keys = getManagedAuthorLookupKeys(row);
      for (const key of keys) {
        if (map[key]) continue;
        map[key] = handle;
      }
    }
    return map;
  }, [managedWatchAuthors]);

  const knownAuthorByHandle = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const row of managedWatchAuthors) {
      const author = row.author.trim();
      if (!author) continue;
      for (const value of [row.handle, ...(row.handleAliases || [])]) {
        const handle = normalizeHandleInput(value || "");
        if (!handle || map[handle]) continue;
        map[handle] = author;
      }
    }
    for (const [author, value] of Object.entries(COMPANY_X_HANDLES)) {
      const handle = normalizeHandleInput(value);
      if (!handle || map[handle]) continue;
      map[handle] = author;
    }
    return map;
  }, [managedWatchAuthors]);

  const managedWatchAuthorByAuthor = useMemo<Record<string, ManagedWatchAuthor>>(() => {
    const map: Record<string, ManagedWatchAuthor> = {};
    for (const row of managedWatchAuthors) {
      const keys = getManagedAuthorLookupKeys(row);
      for (const key of keys) {
        if (map[key]) continue;
        map[key] = row;
      }
    }
    return map;
  }, [managedWatchAuthors]);

  const authorRows = useMemo<AuthorReport[]>(() => {
    const merged = [...report.authors];
    const existing = new Set(merged.map((row) => normalizeAuthorKey(row.author)));

    for (const row of managedWatchAuthors) {
      const author = row.author.trim();
      if (!author) continue;
      const aliasKeys = getManagedAuthorLookupKeys(row);
      if (aliasKeys.some((key) => existing.has(key))) continue;
      existing.add(normalizeAuthorKey(author));

      const company = managedCompanyDisplay(row);
      merged.push({
        author,
        records: 0,
        uniqueSources: 0,
        companies: company ? [company] : [],
        publishDateFrom: "",
        publishDateTo: "",
        contentCreatedAtFrom: "",
        contentCreatedAtTo: "",
        indexedAtFrom: "",
        indexedAtTo: "",
        uniquePublishDates: 0,
        missingDateFields: 0,
      });
    }

    return merged;
  }, [report.authors, managedWatchAuthors]);

  const resolvedAuthorRows = useMemo<AuthorReport[]>(() => {
    const mergedByAuthor = new Map<string, AuthorReport>();

    for (const row of authorRows) {
      const managed = managedWatchAuthorByAuthor[normalizeAuthorKey(row.author)];
      const company = managed ? managedCompanyDisplay(managed) : "";
      const resolvedRow: AuthorReport = managed
        ? {
            ...row,
            author: managed.author,
            companies: company ? [company] : row.companies,
          }
        : row;

      const key = normalizeAuthorKey(resolvedRow.author);
      if (!key) continue;

      const existing = mergedByAuthor.get(key);
      if (!existing) {
        mergedByAuthor.set(key, resolvedRow);
        continue;
      }

      mergedByAuthor.set(key, {
        ...existing,
        records: Math.max(existing.records, resolvedRow.records),
        uniqueSources: Math.max(existing.uniqueSources, resolvedRow.uniqueSources),
        centroidSimilarityScore:
          existing.centroidSimilarityRaw ?? -1 >= (resolvedRow.centroidSimilarityRaw ?? -1)
            ? existing.centroidSimilarityScore
            : resolvedRow.centroidSimilarityScore,
        centroidSimilarityRaw: Math.max(
          existing.centroidSimilarityRaw ?? -1,
          resolvedRow.centroidSimilarityRaw ?? -1
        ),
        companies: Array.from(new Set([...existing.companies, ...resolvedRow.companies])),
        publishDateFrom: [existing.publishDateFrom, resolvedRow.publishDateFrom]
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b))[0] || "",
        publishDateTo: [existing.publishDateTo, resolvedRow.publishDateTo]
          .filter(Boolean)
          .sort((a, b) => b.localeCompare(a))[0] || "",
        contentCreatedAtFrom: [existing.contentCreatedAtFrom, resolvedRow.contentCreatedAtFrom]
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b))[0] || "",
        contentCreatedAtTo: [existing.contentCreatedAtTo, resolvedRow.contentCreatedAtTo]
          .filter(Boolean)
          .sort((a, b) => b.localeCompare(a))[0] || "",
        indexedAtFrom: [existing.indexedAtFrom, resolvedRow.indexedAtFrom]
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b))[0] || "",
        indexedAtTo: [existing.indexedAtTo, resolvedRow.indexedAtTo]
          .filter(Boolean)
          .sort((a, b) => b.localeCompare(a))[0] || "",
        uniquePublishDates: Math.max(existing.uniquePublishDates, resolvedRow.uniquePublishDates),
        missingDateFields: Math.min(existing.missingDateFields, resolvedRow.missingDateFields),
      });
    }

    return Array.from(mergedByAuthor.values());
  }, [authorRows, managedWatchAuthorByAuthor]);

  const watchedAuthorRows = useMemo<AuthorReport[]>(() => {
    if (!managedWatchAuthors.length) return [];

    const byAuthorKey = new Map(
      resolvedAuthorRows.map((row) => [normalizeAuthorKey(row.author), row] as const)
    );

    return managedWatchAuthors
      .filter((managedRow) => !isTestOrDevAuthorLabel(managedRow.author))
      .map((managedRow) => {
      const author = managedRow.author.trim();
      const key = normalizeAuthorKey(author);
      const existing = byAuthorKey.get(key);
      if (existing) return existing;

      const company = managedCompanyDisplay(managedRow);
      return {
        author,
        records: 0,
        uniqueSources: 0,
        companies: company ? [company] : [],
        publishDateFrom: "",
        publishDateTo: "",
        contentCreatedAtFrom: "",
        contentCreatedAtTo: "",
        indexedAtFrom: "",
        indexedAtTo: "",
        uniquePublishDates: 0,
        missingDateFields: 0,
      };
    });
  }, [managedWatchAuthors, resolvedAuthorRows]);

  const loadAutomationSettings = useCallback(async () => {
    setSettingsLoading(true);
    setSettingsError("");
    setSettingsStatus("");

    try {
      const response = await fetch("/api/automation/settings", {
        method: "GET",
        cache: "no-store",
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to load settings (HTTP ${response.status})`;
        throw new Error(message);
      }

      const settings = (payload as { settings?: AutomationSettings }).settings;
      if (!settings) {
        throw new Error("Settings payload was empty.");
      }

      setSettingsDraft(settings);
      setPollIntervalInput(String(settings.pollIntervalMinutes));
      setBatchSizeInput(String(settings.defaultBatchSize));
      setMaxPostsInput(String(settings.defaultMaxPostsPerAuthor));
      setAsanaTaskSimilarityThresholdInput(String(settings.asanaTaskSimilarityThreshold ?? 0));
      setArticleSimilarityThresholdInput(String(settings.articleSimilarityThreshold));
      setModelIdInput(settings.modelId || DEFAULT_DRAFT_MODEL_ID);
      setResponseConstraintsInput(
        normalizeResponseConstraintsInput(settings.responseConstraints).join("\n")
      );
      setDraftPromptInputs(
        normalizeDraftPromptInputs(
          settings.draftResponsePrompts?.length
            ? settings.draftResponsePrompts
            : [settings.draftResponsePrompt?.trim() || DEFAULT_AUTOMATION_DRAFT_PROMPT]
        )
      );
      setSettingsStatus(
        `Loaded settings from ${formatDateTime(settings.updatedAt || new Date().toISOString())}.`
      );
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : String(error));
    } finally {
      setSettingsLoading(false);
    }
  }, [normalizeDraftPromptInputs, normalizeResponseConstraintsInput]);

  const loadManagedWatchlist = useCallback(async () => {
    setWatchlistLoading(true);
    setWatchlistError("");
    try {
      const response = await fetch("/api/automation/watchlist", {
        method: "GET",
        cache: "no-store",
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to load watchlist (HTTP ${response.status})`;
        throw new Error(message);
      }

      setManagedWatchAuthors(
        Array.isArray((payload as { authors?: ManagedWatchAuthor[] }).authors)
          ? ((payload as { authors?: ManagedWatchAuthor[] }).authors ?? [])
          : []
      );
      setWatchlistLoaded(true);
    } catch (error) {
      setWatchlistError(error instanceof Error ? error.message : String(error));
    } finally {
      setWatchlistLoading(false);
    }
  }, []);

  const loadPitchAgentData = useCallback(async () => {
    setPitchAgentLoading(true);
    setPitchAgentError("");
    setPitchAgentStatus("");
    try {
      const response = await fetch("/api/automation/pitch-agent", {
        method: "GET",
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to load pitch-agent data (HTTP ${response.status})`;
        throw new Error(message);
      }

      const data = payload as PitchAgentDashboardData & {
        ok?: boolean;
      };
      if (!data?.promptPolicy || !data?.requirements) {
        throw new Error("Pitch-agent payload was incomplete.");
      }

      setPitchAgentData(data);
      setPitchAgentModelInput(
        data.requirements.currentRuntimeModelId ||
          data.runtimeModel?.modelId ||
          "openai/gpt-5.4-mini"
      );
      setPitchAgentStatus(
        `Loaded pitch-agent settings at ${formatDateTime(
          data.promptPolicy.updatedAt || new Date().toISOString()
        )}.`
      );
    } catch (error) {
      setPitchAgentError(error instanceof Error ? error.message : String(error));
    } finally {
      setPitchAgentLoading(false);
    }
  }, []);

  const loadOnboardingAgentData = useCallback(async () => {
    setOnboardingAgentLoading(true);
    setOnboardingAgentError("");
    setOnboardingAgentStatus("");
    try {
      const response = await fetch("/api/automation/onboarding-agent", {
        method: "GET",
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to load onboarding-agent data (HTTP ${response.status})`;
        throw new Error(message);
      }
      const data = payload as OnboardingAgentDashboardData & {
        ok?: boolean;
      };
      if (!data?.requirements) {
        throw new Error("Onboarding-agent payload was incomplete.");
      }
      setOnboardingAgentData(data);
      setOnboardingRuntimeDraftDryRunOnly(
        typeof data.runtimeSettings?.dryRunOnly === "boolean"
          ? data.runtimeSettings.dryRunOnly
          : data.requirements.dryRunOnly
      );
      setOnboardingRuntimeDraftAdapters({
        googleWorkspace:
          typeof data.runtimeSettings?.adapters?.googleWorkspace === "boolean"
            ? data.runtimeSettings.adapters.googleWorkspace
            : data.requirements.adapters.googleWorkspace,
        asana:
          typeof data.runtimeSettings?.adapters?.asana === "boolean"
            ? data.runtimeSettings.adapters.asana
            : data.requirements.adapters.asana,
        deel:
          typeof data.runtimeSettings?.adapters?.deel === "boolean"
            ? data.runtimeSettings.adapters.deel
            : data.requirements.adapters.deel,
      });
      setOnboardingAgentStatus(
        `Loaded onboarding-agent settings at ${formatDateTime(new Date().toISOString())}.`
      );
    } catch (error) {
      setOnboardingAgentError(error instanceof Error ? error.message : String(error));
    } finally {
      setOnboardingAgentLoading(false);
    }
  }, []);

  const savePitchAgentRuntimeModel = useCallback(
    async (resetToDefault = false) => {
      const modelId = pitchAgentModelInput.trim();
      if (!resetToDefault && !modelId) {
        setPitchAgentError("Select a runtime model before saving.");
        setPitchAgentStatus("");
        return;
      }

      setPitchAgentModelSaving(true);
      setPitchAgentError("");
      setPitchAgentStatus("");
      try {
        const response = await fetch("/api/automation/pitch-agent", {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            modelId,
            resetToDefault,
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          const message =
            typeof payload?.message === "string"
              ? payload.message
              : `Failed to save runtime model (HTTP ${response.status})`;
          throw new Error(message);
        }

        const runtimeModel = (payload as { runtimeModel?: { modelId?: string } }).runtimeModel;
        if (runtimeModel?.modelId) {
          setPitchAgentModelInput(runtimeModel.modelId);
        }
        await loadPitchAgentData();
        setPitchAgentStatus(
          `Saved runtime model at ${formatDateTime(new Date().toISOString())}.`
        );
      } catch (error) {
        setPitchAgentError(error instanceof Error ? error.message : String(error));
      } finally {
        setPitchAgentModelSaving(false);
      }
    },
    [loadPitchAgentData, pitchAgentModelInput]
  );

  const pitchAgentModelOptions = useMemo(() => {
    const sourceOptions =
      pitchAgentData?.requirements?.runtimeModelOptions?.length
        ? pitchAgentData.requirements.runtimeModelOptions
        : DRAFT_MODEL_OPTIONS;
    const deduped = Array.from(new Set(sourceOptions.map((row) => row.trim()).filter(Boolean)));
    const trimmed = pitchAgentModelInput.trim();
    if (!trimmed) return deduped;
    if (deduped.includes(trimmed)) return deduped;
    return [trimmed, ...deduped];
  }, [pitchAgentData?.requirements?.runtimeModelOptions, pitchAgentModelInput]);

  const saveOnboardingRuntimeSettings = useCallback(async () => {
    setOnboardingRuntimeSaving(true);
    setOnboardingAgentError("");
    setOnboardingAgentStatus("");
    try {
      const response = await fetch("/api/automation/onboarding-agent", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          dryRunOnly: onboardingRuntimeDraftDryRunOnly,
          adapters: {
            googleWorkspace: onboardingRuntimeDraftAdapters.googleWorkspace,
            asana: onboardingRuntimeDraftAdapters.asana,
            deel: onboardingRuntimeDraftAdapters.deel,
          },
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to save onboarding runtime settings (HTTP ${response.status})`;
        throw new Error(message);
      }
      await loadOnboardingAgentData();
      setOnboardingAgentStatus(
        `Saved onboarding runtime settings at ${formatDateTime(new Date().toISOString())}.`
      );
    } catch (error) {
      setOnboardingAgentError(error instanceof Error ? error.message : String(error));
    } finally {
      setOnboardingRuntimeSaving(false);
    }
  }, [
    loadOnboardingAgentData,
    onboardingRuntimeDraftAdapters.asana,
    onboardingRuntimeDraftAdapters.deel,
    onboardingRuntimeDraftAdapters.googleWorkspace,
    onboardingRuntimeDraftDryRunOnly,
  ]);

  const saveAutomationSettings = useCallback(async () => {
    if (!settingsDraft) {
      setSettingsError("Load settings before saving.");
      setSettingsStatus("");
      return;
    }

    let pollIntervalMinutes = 0;
    let defaultBatchSize = 0;
    let defaultMaxPostsPerAuthor = 0;
    let asanaTaskSimilarityThreshold = 0;
    let articleSimilarityThreshold = 0;
    const responseConstraints = normalizeResponseConstraintsInput(responseConstraintsInput);
    const draftResponsePrompts = normalizeDraftPromptInputs(draftPromptInputs);
    try {
      pollIntervalMinutes = parseRequiredInteger(
        pollIntervalInput,
        "Poll Interval (minutes)",
        1,
        1440
      );
      defaultBatchSize = parseRequiredInteger(batchSizeInput, "Batch Size", 1, 20);
      defaultMaxPostsPerAuthor = parseRequiredInteger(maxPostsInput, "Max Posts / Author", 1, 100);
      asanaTaskSimilarityThreshold = parseRequiredDecimal(
        asanaTaskSimilarityThresholdInput,
        "Asana Task Similarity Threshold",
        0,
        1
      );
      articleSimilarityThreshold = parseRequiredDecimal(
        articleSimilarityThresholdInput,
        "Article Recommendation Threshold",
        0,
        1
      );
      if (!draftResponsePrompts.some((prompt) => prompt.trim())) {
        throw new Error("At least one response prompt is required.");
      }
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : String(error));
      setSettingsStatus("");
      return;
    }

    setSettingsSaving(true);
    setSettingsError("");
    setSettingsStatus("");

    try {
      const response = await fetch("/api/automation/settings", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          paused: settingsDraft.paused,
          pollIntervalMinutes,
          defaultBatchSize,
          defaultMaxPostsPerAuthor,
          asanaTaskSimilarityThreshold,
          articleSimilarityThreshold,
          modelId: modelIdInput.trim(),
          responseConstraints,
          draftResponsePrompts,
          draftResponsePrompt: draftResponsePrompts.find((prompt) => prompt.trim()) || "",
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to save settings (HTTP ${response.status})`;
        throw new Error(message);
      }

      const updated = (payload as { settings?: AutomationSettings }).settings;
      if (!updated) {
        throw new Error("Settings save returned no settings payload.");
      }

      setSettingsDraft(updated);
      setPollIntervalInput(String(updated.pollIntervalMinutes));
      setBatchSizeInput(String(updated.defaultBatchSize));
      setMaxPostsInput(String(updated.defaultMaxPostsPerAuthor));
      setAsanaTaskSimilarityThresholdInput(String(updated.asanaTaskSimilarityThreshold ?? 0));
      setArticleSimilarityThresholdInput(String(updated.articleSimilarityThreshold));
      setModelIdInput(updated.modelId || DEFAULT_DRAFT_MODEL_ID);
      setResponseConstraintsInput(
        normalizeResponseConstraintsInput(updated.responseConstraints).join("\n")
      );
      setDraftPromptInputs(
        normalizeDraftPromptInputs(
          updated.draftResponsePrompts?.length
            ? updated.draftResponsePrompts
            : [updated.draftResponsePrompt?.trim() || DEFAULT_AUTOMATION_DRAFT_PROMPT]
        )
      );
      setSettingsStatus(
        `Saved settings at ${formatDateTime(updated.updatedAt || new Date().toISOString())}.`
      );
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : String(error));
    } finally {
      setSettingsSaving(false);
    }
  }, [
    settingsDraft,
    pollIntervalInput,
    batchSizeInput,
    maxPostsInput,
    asanaTaskSimilarityThresholdInput,
    articleSimilarityThresholdInput,
    modelIdInput,
    responseConstraintsInput,
    draftPromptInputs,
    normalizeDraftPromptInputs,
    normalizeResponseConstraintsInput,
  ]);

  const modelOptions = useMemo(() => {
    const trimmed = modelIdInput.trim();
    if (!trimmed) return DRAFT_MODEL_OPTIONS;
    if (DRAFT_MODEL_OPTIONS.includes(trimmed)) return DRAFT_MODEL_OPTIONS;
    return [trimmed, ...DRAFT_MODEL_OPTIONS];
  }, [modelIdInput]);

  const toggleAutomationPaused = useCallback(async () => {
    if (!settingsDraft) {
      setSettingsError("Load settings before updating pause state.");
      setSettingsStatus("");
      return;
    }

    const nextPaused = !settingsDraft.paused;
    setSettingsSaving(true);
    setSettingsError("");
    setSettingsStatus("");

    try {
      const response = await fetch("/api/automation/settings", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          paused: nextPaused,
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to update pause state (HTTP ${response.status})`;
        throw new Error(message);
      }

      const updated = (payload as { settings?: AutomationSettings }).settings;
      if (!updated) {
        throw new Error("Pause update returned no settings payload.");
      }

      setSettingsDraft(updated);
      setSettingsStatus(
        updated.paused
          ? "Polling is paused. Scheduled polling will not run."
          : "Polling resumed. Scheduled polling is active."
      );
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : String(error));
    } finally {
      setSettingsSaving(false);
    }
  }, [settingsDraft]);

  const addAuthorAndIngest = useCallback(async () => {
    const isCompanyAccount = addAccountMode === "company";
    const author = isCompanyAccount ? addCompanyName.trim() : addAuthorName.trim();
    const handle = normalizeHandleInput(isCompanyAccount ? addCompanyHandle : addAuthorHandle);
    const company = isCompanyAccount ? addCompanyName.trim() : addAuthorCompany.trim();
    const companyHandle = normalizeHandleInput(
      isCompanyAccount ? addCompanyHandle : addAuthorCompanyHandle
    );

    if (isCompanyAccount) {
      if (!company) {
        setWatchlistError("Company name is required.");
        return;
      }
    } else if (!author) {
      setWatchlistError("Author name is required.");
      return;
    }

    if (!handle) {
      setWatchlistError("X handle is required.");
      return;
    }
    if (companyHandle && !/^[a-z0-9_]{1,15}$/.test(companyHandle)) {
      setWatchlistError("Company X handle must be 1-15 chars using letters, numbers, or underscore.");
      return;
    }

    let maxPosts = 20;
    try {
      maxPosts = parseRequiredInteger(addAuthorPostsInput, "Initial posts to ingest", 1, 100);
    } catch (error) {
      setWatchlistError(error instanceof Error ? error.message : String(error));
      return;
    }

    setAddAuthorSubmitting(true);
    setWatchlistError("");
    setAddAuthorStatus("");

    try {
      const watchlistResponse = await fetch("/api/automation/watchlist", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          author,
          handle,
          company,
          companyHandle,
        }),
      });
      const watchlistPayload = await watchlistResponse.json().catch(() => ({}));
      if (!watchlistResponse.ok) {
        const message =
          typeof watchlistPayload?.message === "string"
            ? watchlistPayload.message
            : `Failed to add account (HTTP ${watchlistResponse.status})`;
        throw new Error(message);
      }

      setManagedWatchAuthors(
        Array.isArray((watchlistPayload as { authors?: ManagedWatchAuthor[] }).authors)
          ? ((watchlistPayload as { authors?: ManagedWatchAuthor[] }).authors ?? [])
          : []
      );

      const params = new URLSearchParams({
        author: handle,
        backfill: "true",
        force: "true",
        ingestToRag: "true",
        dryRun: "false",
        batchSize: "1",
        maxPostsPerAuthor: String(maxPosts),
      });
      const monitorResponse = await fetch(`/api/automation/monitor-x?${params.toString()}`, {
        method: "GET",
      });
      const monitorPayload = await monitorResponse.json().catch(() => ({}));
      if (!monitorResponse.ok) {
        const message =
          typeof monitorPayload?.message === "string"
            ? monitorPayload.message
            : `Failed to ingest account posts (HTTP ${monitorResponse.status})`;
        throw new Error(message);
      }

      const processedAuthor = Array.isArray(
        (monitorPayload as { processedAuthors?: Array<{ handle?: string; processedPosts?: unknown[] }> })
          .processedAuthors
      )
        ? (
            monitorPayload as {
              processedAuthors?: Array<{
                handle?: string;
                fetchedPosts?: number;
                newPostsDetected?: number;
                processedPosts?: unknown[];
              }>;
            }
          ).processedAuthors?.find((row) => normalizeHandleInput(row.handle || "") === handle)
        : undefined;

      setAddAuthorStatus(
        `${isCompanyAccount ? "Added company" : "Added"} @${handle}. Fetched ${
          processedAuthor?.fetchedPosts ?? 0
        }, new ${processedAuthor?.newPostsDetected ?? 0}, processed ${
          (processedAuthor?.processedPosts || []).length
        }.`
      );
      if (isCompanyAccount) {
        setAddCompanyName("");
        setAddCompanyHandle("");
      } else {
        setAddAuthorName("");
        setAddAuthorHandle("");
        setAddAuthorCompany("");
        setAddAuthorCompanyHandle("");
      }
      router.refresh();
    } catch (error) {
      setWatchlistError(error instanceof Error ? error.message : String(error));
    } finally {
      setAddAuthorSubmitting(false);
    }
  }, [
    addAccountMode,
    addAuthorName,
    addAuthorHandle,
    addAuthorCompany,
    addAuthorCompanyHandle,
    addCompanyName,
    addCompanyHandle,
    addAuthorPostsInput,
    router,
  ]);

  const openManagedAuthorEditor = useCallback((row: ManagedWatchAuthor) => {
    setEditingWatchAuthorId(row.id || "");
    setEditingWatchAuthorHandle(row.handle);
    setEditAuthorName(row.author);
    setEditAuthorHandle(row.handle);
    setEditAuthorCompany(row.company);
    setEditAuthorCompanyHandle(row.companyHandle || "");
    setUpdateAuthorStatus("");
    setWatchlistError("");
  }, []);

  const closeManagedAuthorEditor = useCallback(() => {
    setEditingWatchAuthorId("");
    setEditingWatchAuthorHandle("");
    setEditAuthorName("");
    setEditAuthorHandle("");
    setEditAuthorCompany("");
    setEditAuthorCompanyHandle("");
    setUpdateAuthorStatus("");
  }, []);

  const updateManagedAuthor = useCallback(async () => {
    const id = editingWatchAuthorId.trim();
    const originalHandle = normalizeHandleInput(editingWatchAuthorHandle);
    const author = editAuthorName.trim();
    const handle = normalizeHandleInput(editAuthorHandle);
    const company = editAuthorCompany.trim();
    const companyHandle = normalizeHandleInput(editAuthorCompanyHandle);

    if (!author) {
      setWatchlistError("Author name is required.");
      return;
    }
    if (handle && !/^[a-z0-9_]{1,15}$/.test(handle)) {
      setWatchlistError("X handle must be 1-15 chars using letters, numbers, or underscore.");
      return;
    }
    if (companyHandle && !/^[a-z0-9_]{1,15}$/.test(companyHandle)) {
      setWatchlistError("Company X handle must be 1-15 chars using letters, numbers, or underscore.");
      return;
    }

    setUpdateAuthorSubmitting(true);
    setWatchlistError("");
    setUpdateAuthorStatus("");

    try {
      const response = await fetch("/api/automation/watchlist", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id,
          originalHandle,
          author,
          handle,
          company,
          companyHandle,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to update author (HTTP ${response.status})`;
        throw new Error(message);
      }

      const nextAuthors = Array.isArray((payload as { authors?: ManagedWatchAuthor[] }).authors)
        ? ((payload as { authors?: ManagedWatchAuthor[] }).authors ?? [])
        : [];
      setManagedWatchAuthors(nextAuthors);
      closeManagedAuthorEditor();
      router.refresh();
    } catch (error) {
      setWatchlistError(error instanceof Error ? error.message : String(error));
    } finally {
      setUpdateAuthorSubmitting(false);
    }
  }, [
    editingWatchAuthorId,
    editingWatchAuthorHandle,
    editAuthorName,
    editAuthorHandle,
    editAuthorCompany,
    editAuthorCompanyHandle,
    closeManagedAuthorEditor,
    router,
  ]);

  const removeManagedAuthorFromPolling = useCallback(async () => {
    const id = editingWatchAuthorId.trim();
    const originalHandle = normalizeHandleInput(editingWatchAuthorHandle);
    const existing = managedWatchAuthors.find((row) =>
      id ? row.id === id : normalizeHandleInput(row.handle) === originalHandle
    );
    if (!existing) {
      setWatchlistError("Managed author was not found.");
      return;
    }

    const confirmed = window.confirm(
      `Remove ${existing.author} from polling? Existing RAG content will be kept.`
    );
    if (!confirmed) return;

    setUpdateAuthorSubmitting(true);
    setWatchlistError("");
    setUpdateAuthorStatus("");

    try {
      const response = await fetch("/api/automation/watchlist", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: existing.id || id,
          originalHandle: originalHandle || existing.handle,
          author: existing.author,
          handle: existing.handle,
          company: existing.company,
          companyHandle: existing.companyHandle,
          isActive: false,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message =
          typeof payload?.message === "string"
            ? payload.message
            : `Failed to remove author from polling (HTTP ${response.status})`;
        throw new Error(message);
      }

      const nextAuthors = Array.isArray((payload as { authors?: ManagedWatchAuthor[] }).authors)
        ? ((payload as { authors?: ManagedWatchAuthor[] }).authors ?? [])
        : [];
      setManagedWatchAuthors(nextAuthors);
      closeManagedAuthorEditor();
      router.refresh();
    } catch (error) {
      setWatchlistError(error instanceof Error ? error.message : String(error));
    } finally {
      setUpdateAuthorSubmitting(false);
    }
  }, [
    editingWatchAuthorId,
    editingWatchAuthorHandle,
    managedWatchAuthors,
    closeManagedAuthorEditor,
    router,
  ]);

  const fallbackTab = useMemo<ReportTab>(() => {
    if (initialTab === "replies") return "soofiResponses";
    if (initialTab === "polling") return "pollingRuns";
    if (initialTab === "pitch") return "pitchAgent";
    if (initialTab === "onboarding") return "onboardingAgent";
    return "authors";
  }, [initialTab]);

  const activeTab = useMemo<ReportTab>(() => {
    if (fallbackTab === "soofiResponses" && !repliesReport) {
      return "authors";
    }
    if (fallbackTab === "pollingRuns" && !monitorRunsReport) {
      return repliesReport ? "soofiResponses" : "authors";
    }
    return fallbackTab;
  }, [fallbackTab, repliesReport, monitorRunsReport]);

  const visibleActiveTab = pendingTab ?? activeTab;

  useEffect(() => {
    setPendingTab(null);
  }, [pathname]);

  useEffect(() => {
    function onShellAction(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      const action = (event.detail as { action?: string } | null)?.action;
      if (action === "open-automation-settings" && activeTab === "pollingRuns") {
        setShowAddAuthorSettings(false);
        setShowAutomationSettings(true);
      }
      if (action === "open-add-author-settings" && activeTab === "authors") {
        setShowAutomationSettings(false);
        setShowAddAuthorSettings(true);
      }
    }

    window.addEventListener("reporting-shell-action", onShellAction as EventListener);
    return () => {
      window.removeEventListener("reporting-shell-action", onShellAction as EventListener);
    };
  }, [activeTab]);

  useEffect(() => {
    if (!showAutomationSettings && !showAddAuthorSettings && !editingWatchAuthorId && !editingWatchAuthorHandle) {
      return;
    }

    function onDialogKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setShowAutomationSettings(false);
        setShowAddAuthorSettings(false);
        closeManagedAuthorEditor();
      }
    }

    document.addEventListener("keydown", onDialogKeyDown);
    return () => {
      document.removeEventListener("keydown", onDialogKeyDown);
    };
  }, [
    closeManagedAuthorEditor,
    editingWatchAuthorHandle,
    editingWatchAuthorId,
    showAddAuthorSettings,
    showAutomationSettings,
  ]);

  useEffect(() => {
    if (activeTab !== "pollingRuns") return;
    if (!showAutomationSettings) return;
    if (settingsDraft || settingsLoading) return;
    void loadAutomationSettings();
  }, [
    activeTab,
    showAutomationSettings,
    loadAutomationSettings,
    settingsDraft,
    settingsLoading,
  ]);

  useEffect(() => {
    if (activeTab !== "authors") return;
    if (watchlistLoading) return;
    if (watchlistLoaded) return;
    void loadManagedWatchlist();
  }, [
    activeTab,
    watchlistLoading,
    watchlistLoaded,
    loadManagedWatchlist,
  ]);

  useEffect(() => {
    if (activeTab !== "pitchAgent") return;
    if (pitchAgentLoading) return;
    if (pitchAgentData) return;
    void loadPitchAgentData();
  }, [activeTab, loadPitchAgentData, pitchAgentData, pitchAgentLoading]);

  useEffect(() => {
    if (activeTab !== "onboardingAgent") return;
    if (onboardingAgentLoading) return;
    if (onboardingAgentData) return;
    void loadOnboardingAgentData();
  }, [activeTab, loadOnboardingAgentData, onboardingAgentData, onboardingAgentLoading]);

  function handleSort(nextKey: SortKey) {
    if (sortKey === nextKey) {
      setDescending((previous) => !previous);
      return;
    }

    setSortKey(nextKey);
    setDescending(
      nextKey === "uniqueSources" ||
        nextKey === "dateRange" ||
        nextKey === "similarityToSoofi"
    );
  }

  function sortIcon(key: SortKey): string {
    if (sortKey !== key) return "↕";
    return descending ? "↓" : "↑";
  }

  function handleReplySort(nextKey: ReplySortKey) {
    if (replySortKey === nextKey) {
      setReplySortDescending((previous) => !previous);
      return;
    }
    setReplySortKey(nextKey);
    setReplySortDescending(nextKey !== "target");
  }

  function replySortIcon(key: ReplySortKey): string {
    if (replySortKey !== key) return "↕";
    return replySortDescending ? "↓" : "↑";
  }

  function handlePollingSort(nextKey: PollingSortKey) {
    if (pollingSortKey === nextKey) {
      setPollingSortDescending((previous) => !previous);
      return;
    }
    setPollingSortKey(nextKey);
    setPollingSortDescending(
      nextKey !== "mode" && nextKey !== "status"
    );
  }

  function pollingSortIcon(key: PollingSortKey): string {
    if (pollingSortKey !== key) return "↕";
    return pollingSortDescending ? "↓" : "↑";
  }

  const normalizedQuery = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    const rows = watchedAuthorRows.filter((row) => {
      if (!normalizedQuery) return true;
      const companyText = row.companies.join(" ").toLowerCase();
      return (
        row.author.toLowerCase().includes(normalizedQuery) ||
        companyText.includes(normalizedQuery)
      );
    });

    rows.sort((a, b) => {
      const dir = descending ? -1 : 1;
      if (sortKey === "author") {
        return a.author.localeCompare(b.author) * dir;
      }
      if (sortKey === "company") {
        const aCompany = a.companies[0] || "";
        const bCompany = b.companies[0] || "";
        return aCompany.localeCompare(bCompany) * dir;
      }
      if (sortKey === "dateRange") {
        const endCompare = getDateTo(a).localeCompare(getDateTo(b));
        if (endCompare !== 0) return endCompare * dir;
        return getDateFrom(a).localeCompare(getDateFrom(b)) * dir;
      }
      if (sortKey === "similarityToSoofi") {
        const aScore = Number.isFinite(a.centroidSimilarityRaw ?? NaN)
          ? (a.centroidSimilarityRaw as number)
          : -1;
        const bScore = Number.isFinite(b.centroidSimilarityRaw ?? NaN)
          ? (b.centroidSimilarityRaw as number)
          : -1;
        if (aScore !== bScore) return (aScore - bScore) * dir;
        return a.author.localeCompare(b.author) * dir;
      }
      return (a[sortKey] - b[sortKey]) * dir;
    });

    return rows;
  }, [watchedAuthorRows, normalizedQuery, sortKey, descending]);

  const visibleTotals = useMemo(
    () => ({
      authors: filtered.length,
      uniqueSources: filtered.reduce((sum, row) => sum + row.uniqueSources, 0),
    }),
    [filtered]
  );

  const replyRows = useMemo(() => {
    if (!repliesReport?.replies?.length) return [];
    const localReplyDateRangeByHandle = new Map<string, { first: string; last: string }>();
    if (Array.isArray(repliesReport.replyActivityEvents)) {
      for (const event of repliesReport.replyActivityEvents) {
        const handle = String(event.handle || "").trim().toLowerCase();
        if (!handle) continue;
        const date = formatLocalIsoDate(event.activityAt);
        if (!date) continue;
        const existing = localReplyDateRangeByHandle.get(handle);
        if (!existing) {
          localReplyDateRangeByHandle.set(handle, { first: date, last: date });
          continue;
        }
        if (date < existing.first) existing.first = date;
        if (date > existing.last) existing.last = date;
      }
    }

    const rows = repliesReport.replies
      .map((row) => {
        const resolvedKnownAuthor =
          row.knownAuthor ||
          knownAuthorByHandle[row.handle.toLowerCase()] ||
          `@${row.handle}`;
        const localDateRange = localReplyDateRangeByHandle.get(row.handle.toLowerCase());
        return {
          ...row,
          resolvedKnownAuthor,
          displayFirstReplyDate: localDateRange?.first || row.firstReplyDate,
          displayLastReplyDate: localDateRange?.last || row.lastReplyDate,
        };
      })
      .filter((row) => {
        if (!normalizedQuery) return true;
        return (
          row.handle.toLowerCase().includes(normalizedQuery) ||
          row.resolvedKnownAuthor.toLowerCase().includes(normalizedQuery)
        );
      });
    return [...rows].sort((a, b) => {
      const direction = replySortDescending ? -1 : 1;
      if (replySortKey === "target") {
        const targetA = `${a.handle} ${a.resolvedKnownAuthor}`.toLowerCase();
        const targetB = `${b.handle} ${b.resolvedKnownAuthor}`.toLowerCase();
        return targetA.localeCompare(targetB) * direction;
      }
      if (replySortKey === "replyRecords") {
        return (a.replyRecords - b.replyRecords) * direction;
      }
      if (replySortKey === "replyLinks") {
        const linksA = Array.isArray(a.sourceExamples) ? a.sourceExamples.length : 0;
        const linksB = Array.isArray(b.sourceExamples) ? b.sourceExamples.length : 0;
        return (linksA - linksB) * direction;
      }
      const dateCompare =
        (a.displayLastReplyDate || "").localeCompare(b.displayLastReplyDate || "") * direction;
      if (dateCompare !== 0) return dateCompare;
      const startDateCompare =
        (a.displayFirstReplyDate || "").localeCompare(b.displayFirstReplyDate || "") * direction;
      if (startDateCompare !== 0) return startDateCompare;
      if (a.replyRecords !== b.replyRecords) return (a.replyRecords - b.replyRecords) * direction;
      return a.handle.localeCompare(b.handle) * direction;
    });
  }, [knownAuthorByHandle, normalizedQuery, repliesReport, replySortDescending, replySortKey]);

  const dailyReplyActivityRows = useMemo(() => {
    if (Array.isArray(repliesReport?.activityEvents) && repliesReport.activityEvents.length) {
      const grouped = new Map<string, DailyReplyActivity>();
      for (const event of repliesReport.activityEvents) {
        const date = formatLocalIsoDate(event.activityAt);
        if (!date) continue;
        if (!grouped.has(date)) {
          grouped.set(date, {
            date,
            posts: 0,
            replies: 0,
          });
        }
        const row = grouped.get(date)!;
        if (event.isReply) {
          row.replies += 1;
        } else {
          row.posts += 1;
        }
      }
      return Array.from(grouped.values()).sort((a, b) => b.date.localeCompare(a.date));
    }

    if (!repliesReport?.dailyActivity?.length) return [];
    return [...repliesReport.dailyActivity].sort((a, b) => b.date.localeCompare(a.date));
  }, [repliesReport]);

  const dailyReplyActivityByDate = useMemo(() => {
    return new Map(dailyReplyActivityRows.map((row) => [row.date, row]));
  }, [dailyReplyActivityRows]);

  const latestReplyActivityDate = dailyReplyActivityRows[0]?.date || "";
  const oldestReplyActivityDate = dailyReplyActivityRows[dailyReplyActivityRows.length - 1]?.date || "";

  useEffect(() => {
    if (!dailyReplyActivityRows.length) {
      if (selectedReplyDate) {
        setSelectedReplyDate("");
      }
      return;
    }
    if (!selectedReplyDate) {
      setSelectedReplyDate(latestReplyActivityDate);
    }
  }, [dailyReplyActivityRows, latestReplyActivityDate, selectedReplyDate]);

  const selectedReplyActivity = useMemo(() => {
    const effectiveDate = selectedReplyDate || latestReplyActivityDate;
    if (!effectiveDate) return null;
    return (
      dailyReplyActivityByDate.get(effectiveDate) || {
        date: effectiveDate,
        posts: 0,
        replies: 0,
      }
    );
  }, [dailyReplyActivityByDate, latestReplyActivityDate, selectedReplyDate]);

  const lastSevenReplyActivity = useMemo<DailyReplyActivityChartPoint[]>(() => {
    if (!latestReplyActivityDate) return [];
    const byDate = new Map(dailyReplyActivityRows.map((row) => [row.date, row]));
    const rows: DailyReplyActivityChartPoint[] = [];
    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = shiftIsoDate(latestReplyActivityDate, -offset);
      if (!date) continue;
      const matched = byDate.get(date);
      rows.push({
        date,
        posts: matched?.posts ?? 0,
        replies: matched?.replies ?? 0,
        dayLabel: formatIsoWeekdayLabel(date),
        shortDateLabel: formatIsoMonthDayLabel(date),
      });
    }
    return rows;
  }, [dailyReplyActivityRows, latestReplyActivityDate]);

  const lastSevenReplyActivityMax = useMemo(() => {
    return lastSevenReplyActivity.reduce(
      (max, row) => Math.max(max, row.posts, row.replies),
      0
    );
  }, [lastSevenReplyActivity]);

  const canGoToPreviousReplyDate = Boolean(
    selectedReplyActivity?.date && oldestReplyActivityDate && selectedReplyActivity.date > oldestReplyActivityDate
  );
  const canGoToNextReplyDate = Boolean(
    selectedReplyActivity?.date && latestReplyActivityDate && selectedReplyActivity.date < latestReplyActivityDate
  );

  function handleShiftReplyDate(days: number) {
    if (!selectedReplyActivity?.date) return;
    const nextDate = shiftIsoDate(selectedReplyActivity.date, days);
    if (!nextDate) return;
    if (oldestReplyActivityDate && nextDate < oldestReplyActivityDate) return;
    if (latestReplyActivityDate && nextDate > latestReplyActivityDate) return;
    setSelectedReplyDate(nextDate);
  }

  const monitorRunRows = useMemo(() => {
    if (!monitorRunsReport?.runs?.length) return [];
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const rows = monitorRunsReport.runs.filter((run) => {
      const hasProcessedAuthors =
        run.processedAuthorCount > 0 || (Array.isArray(run.processedAuthors) && run.processedAuthors.length > 0);
      if (!hasProcessedAuthors) {
        return false;
      }

      if (!showAllPollingRuns) {
        const startedAtTs = Date.parse(run.startedAt || "");
        if (!Number.isFinite(startedAtTs) || startedAtTs < cutoff) {
          return false;
        }
      }

      if (!normalizedQuery) return true;
      const haystack = [
        run.runId || "",
        run.runKey || "",
        run.runPath || "",
        run.startedAt,
        run.finishedAt,
        run.statePath || "",
        run.skipped ? "skipped" : "",
        run.skipReason || "",
        run.error || "",
        ...(run.authorErrors?.map((entry) => `${entry.author} ${entry.handle} ${entry.error}`) || []),
        ...(run.processedAuthors?.map(
          (entry) => `${entry.author} ${entry.company || ""} ${entry.handle} ${entry.error || ""}`
        ) || []),
        run.dryRun ? "dry-run" : "live",
        run.backfill ? "backfill" : "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });

    return [...rows].sort((a, b) => {
      const direction = pollingSortDescending ? -1 : 1;
      if (pollingSortKey === "startedAt") {
        return (a.startedAt || "").localeCompare(b.startedAt || "") * direction;
      }
      if (pollingSortKey === "duration") {
        const durationA = Number.isFinite(a.durationMs ?? NaN) ? (a.durationMs as number) : -1;
        const durationB = Number.isFinite(b.durationMs ?? NaN) ? (b.durationMs as number) : -1;
        return (durationA - durationB) * direction;
      }
      if (pollingSortKey === "authors") {
        return (a.processedAuthorCount - b.processedAuthorCount) * direction;
      }
      if (pollingSortKey === "fetched") {
        return (a.fetchedPosts - b.fetchedPosts) * direction;
      }
      if (pollingSortKey === "candidateNew") {
        return (a.newPostsDetected - b.newPostsDetected) * direction;
      }
      if (pollingSortKey === "netNew") {
        const netA = Number.isFinite(a.netNewPosts) ? (a.netNewPosts as number) : a.newPostsDetected;
        const netB = Number.isFinite(b.netNewPosts) ? (b.netNewPosts as number) : b.newPostsDetected;
        return (netA - netB) * direction;
      }
      if (pollingSortKey === "skippedInRag") {
        const skipA = Number.isFinite(a.alreadyInRagSkipped) ? (a.alreadyInRagSkipped as number) : 0;
        const skipB = Number.isFinite(b.alreadyInRagSkipped) ? (b.alreadyInRagSkipped as number) : 0;
        return (skipA - skipB) * direction;
      }
      if (pollingSortKey === "ingested") {
        return (a.ingestedToRag - b.ingestedToRag) * direction;
      }
      if (pollingSortKey === "asana") {
        return (a.asanaCreated - b.asanaCreated) * direction;
      }
      if (pollingSortKey === "mode") {
        const modeA = a.dryRun ? "dry-run" : a.backfill ? "backfill" : "live";
        const modeB = b.dryRun ? "dry-run" : b.backfill ? "backfill" : "live";
        return modeA.localeCompare(modeB) * direction;
      }
      const statusA = Boolean(a.error) || a.authorsWithErrors > 0 ? 2 : a.skipped ? 1 : 0;
      const statusB = Boolean(b.error) || b.authorsWithErrors > 0 ? 2 : b.skipped ? 1 : 0;
      return (statusA - statusB) * direction;
    });
  }, [
    monitorRunsReport,
    normalizedQuery,
    showAllPollingRuns,
    pollingSortDescending,
    pollingSortKey,
  ]);

  const pollingTotals = useMemo(() => {
    return {
      runs: monitorRunRows.length,
      runsWithErrors: monitorRunRows.filter(
        (run) => Boolean(run.error) || run.authorsWithErrors > 0
      ).length,
      fetchedPosts: monitorRunRows.reduce((sum, run) => sum + run.fetchedPosts, 0),
      candidateNewPosts: monitorRunRows.reduce((sum, run) => sum + run.newPostsDetected, 0),
      netNewPosts: monitorRunRows.reduce(
        (sum, run) =>
          sum +
          (Number.isFinite(run.netNewPosts) ? (run.netNewPosts as number) : run.newPostsDetected),
        0
      ),
      alreadyInRagSkipped: monitorRunRows.reduce(
        (sum, run) => sum + (Number.isFinite(run.alreadyInRagSkipped) ? (run.alreadyInRagSkipped as number) : 0),
        0
      ),
      asanaCreated: monitorRunRows.reduce((sum, run) => sum + run.asanaCreated, 0),
    };
  }, [monitorRunRows]);

  useEffect(() => {
    if (activeTab !== "pollingRuns") return;
    if (showAllPollingRuns) return;
    if (!monitorRunsReport?.runs?.length) return;
    if (monitorRunRows.length > 0) return;
    setShowAllPollingRuns(true);
  }, [activeTab, showAllPollingRuns, monitorRunsReport, monitorRunRows.length]);

  useEffect(() => {
    if (activeTab !== "pollingRuns") return;

    const intervalId = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      router.refresh();
    }, POLLING_TAB_AUTO_REFRESH_MS);

    return () => window.clearInterval(intervalId);
  }, [activeTab, router]);

  useEffect(() => {
    if (activeTab !== "authors") return;

    const intervalId = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      router.refresh();
    }, AUTHORS_TAB_AUTO_REFRESH_MS);

    return () => window.clearInterval(intervalId);
  }, [activeTab, router]);

  const togglePollingRunDetails = useCallback((key: string) => {
    setExpandedPollingRunKeys((previous) => ({
      ...previous,
      [key]: !previous[key],
    }));
  }, []);

  const metrics = useMemo(() => {
    if (activeTab === "soofiResponses" && repliesReport) {
      return [
        { label: `${repliesReport.author} Reply Targets`, value: repliesReport.totals.uniqueReplyTargets },
        { label: "Confirmed Replies", value: repliesReport.totals.replyRecords },
        { label: "Scanned Records", value: repliesReport.totals.scannedRecords },
      ];
    }

    if (activeTab === "pollingRuns" && monitorRunsReport) {
      return [
        { label: "Polling Runs", value: pollingTotals.runs },
        { label: "Runs With Errors", value: pollingTotals.runsWithErrors },
        { label: "Fetched Posts", value: pollingTotals.fetchedPosts },
        { label: "Candidate New Posts", value: pollingTotals.candidateNewPosts },
        { label: "Net New Posts", value: pollingTotals.netNewPosts },
        { label: "Asana Tasks Created", value: pollingTotals.asanaCreated },
      ];
    }

    if (activeTab === "pitchAgent") {
      const requirements = pitchAgentData?.requirements;
      const sessionPersistenceMetricValue = requirements
        ? requirements.postgresConfigured
          ? "Enabled"
          : "Disabled"
        : "Loading...";
      return [
        {
          label: "Runtime Model",
          value: requirements?.currentRuntimeModelId || "Loading...",
        },
        {
          label: "Session Persistence",
          value: sessionPersistenceMetricValue,
        },
        {
          label: "Prompt Policy Revision",
          value: pitchAgentData?.promptPolicy?.currentRevision ?? 0,
        },
        {
          label: "Field Policy Revision",
          value: pitchAgentData?.fieldPolicy?.currentRevision ?? 0,
        },
      ];
    }

    if (activeTab === "onboardingAgent") {
      const requirements = onboardingAgentData?.requirements;
      const adaptersEnabled = requirements
        ? [
            requirements.adapters.googleWorkspace,
            requirements.adapters.asana,
            requirements.adapters.deel,
          ].filter(Boolean).length
        : 0;
      return [
        {
          label: "Onboarding Core",
          value: requirements ? (requirements.agentCoreReady ? "Ready" : "Blocked") : "Loading...",
        },
        {
          label: "Dry Run Mode",
          value: requirements ? (requirements.dryRunOnly ? "Enabled" : "Disabled") : "Loading...",
        },
        {
          label: "Adapters Enabled",
          value: requirements ? `${adaptersEnabled}/3` : "Loading...",
        },
        {
          label: "RAG Ingest",
          value: requirements
            ? requirements.ragIngestEnabled
              ? requirements.ragIngestConfigured
                ? "Configured"
                : "Misconfigured"
              : "Disabled"
            : "Loading...",
        },
      ];
    }

    return [
      { label: "Authors", value: visibleTotals.authors },
      { label: "Unique Sources", value: visibleTotals.uniqueSources },
    ];
  }, [
    activeTab,
    monitorRunsReport,
    onboardingAgentData?.requirements,
    pollingTotals.asanaCreated,
    pollingTotals.candidateNewPosts,
    pollingTotals.fetchedPosts,
    pollingTotals.netNewPosts,
    pollingTotals.runs,
    pollingTotals.runsWithErrors,
    pitchAgentData?.requirements,
    pitchAgentData?.promptPolicy?.currentRevision,
    pitchAgentData?.fieldPolicy?.currentRevision,
    repliesReport,
    visibleTotals.authors,
    visibleTotals.uniqueSources,
  ]);

  const searchLabel =
    activeTab === "pollingRuns"
      ? "Search run logs"
      : activeTab === "onboardingAgent"
        ? "Search onboarding requirements/commands"
      : activeTab === "pitchAgent"
        ? "Search policy revisions/directives/fields"
      : activeTab === "soofiResponses"
        ? "Search handles/authors"
        : "Search author/company";

  const searchPlaceholder =
    activeTab === "pollingRuns"
      ? "e.g. 2026-03-07, dry-run, db://monitor_runs"
      : activeTab === "onboardingAgent"
        ? "e.g. dry-run, webhook, /approve, deel"
      : activeTab === "pitchAgent"
        ? "e.g. revision 4, sean.hogan, ROI language, pricingDrivers"
      : activeTab === "soofiResponses"
        ? "e.g. vitalikbuterin, Chris Dixon"
        : "e.g. Chris Dixon, @vitalikbuterin, a16z";

  const filteredFieldPolicyRevisions = useMemo(() => {
    const rows = pitchAgentData?.fieldPolicy?.revisions || [];
    const filteredRows = !normalizedQuery
      ? rows
      : rows.filter((row) => {
      const haystack = [
        `revision ${row.revision}`,
        row.createdAt,
        row.reviewer?.id || "",
        row.reviewer?.email || "",
        row.reviewer?.displayName || "",
        row.reviewer?.source || "",
        row.summary,
        row.feedbackExcerpt,
        ...(row.addedFieldKeys || []),
        ...(row.updatedFieldKeys || []),
        ...(row.removedFieldKeys || []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
    return [...filteredRows].sort((left, right) => right.revision - left.revision);
  }, [normalizedQuery, pitchAgentData?.fieldPolicy?.revisions]);

  const filteredPromptPolicyRevisions = useMemo(() => {
    const rows = pitchAgentData?.promptPolicy?.revisions || [];
    const filteredRows = !normalizedQuery
      ? rows
      : rows.filter((row) => {
      const haystack = [
        `revision ${row.revision}`,
        row.createdAt,
        row.reviewer?.id || "",
        row.reviewer?.email || "",
        row.reviewer?.displayName || "",
        row.reviewer?.source || "",
        row.summary,
        row.feedbackExcerpt,
        ...(row.addedDirectives || []),
        ...(row.removedDirectives || []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
    return [...filteredRows].sort((left, right) => right.revision - left.revision);
  }, [normalizedQuery, pitchAgentData?.promptPolicy?.revisions]);

  const promptPolicyRevisionChartRows = useMemo(() => {
    const rows = pitchAgentData?.promptPolicy?.revisions || [];
    return [...rows]
      .sort((left, right) => right.revision - left.revision)
      .slice(0, 12);
  }, [pitchAgentData?.promptPolicy?.revisions]);

  const promptPolicyRevisionChartMax = useMemo(() => {
    return promptPolicyRevisionChartRows.reduce((max, row) => {
      const changes = (row.addedCount || 0) + (row.removedCount || 0);
      return Math.max(max, changes);
    }, 0);
  }, [promptPolicyRevisionChartRows]);

  const fieldPolicyRevisionChartRows = useMemo(() => {
    const rows = pitchAgentData?.fieldPolicy?.revisions || [];
    return [...rows]
      .sort((left, right) => right.revision - left.revision)
      .slice(0, 12);
  }, [pitchAgentData?.fieldPolicy?.revisions]);

  const fieldPolicyRevisionChartMax = useMemo(() => {
    return fieldPolicyRevisionChartRows.reduce((max, row) => {
      const changes = (row.addedCount || 0) + (row.updatedCount || 0) + (row.removedCount || 0);
      return Math.max(max, changes);
    }, 0);
  }, [fieldPolicyRevisionChartRows]);

  const pitchAgentRequirements = pitchAgentData?.requirements;
  const pitchAgentEndpointPath =
    pitchAgentRequirements?.endpointPath || "/api/integrations/google-chat";
  const pitchAgentEnvironment = pitchAgentRequirements?.environment || "loading...";
  const pitchAgentSummonRules = pitchAgentRequirements?.summonRules || [];
  const aiGatewayAuthModeText = pitchAgentRequirements
    ? pitchAgentRequirements.aiGatewayAuthMode
    : "loading...";
  const serviceAccountModeText = pitchAgentRequirements
    ? pitchAgentRequirements.googleChatServiceAccountMode
    : "loading...";
  const blockingIssueCount = pitchAgentRequirements?.blockingIssues?.length || 0;
  const readinessWarnings = pitchAgentRequirements?.warnings || [];
  const readinessBlockingIssues = pitchAgentRequirements?.blockingIssues || [];
  const supportedAttachmentFormatsText = pitchAgentRequirements
    ? pitchAgentRequirements.supportedAttachmentFormats.join(", ")
    : "loading...";
  const showPitchAgentSkeleton = pitchAgentLoading && !pitchAgentData;
  const onboardingAgentRequirements = onboardingAgentData?.requirements;
  const onboardingAgentEndpointPath =
    onboardingAgentRequirements?.endpointPath || "/api/integrations/google-chat/onboarding";
  const onboardingRuntimeCurrentDryRunOnly =
    typeof onboardingAgentData?.runtimeSettings?.dryRunOnly === "boolean"
      ? onboardingAgentData.runtimeSettings.dryRunOnly
      : onboardingAgentRequirements?.dryRunOnly ?? true;
  const onboardingRuntimeCurrentAdapters = useMemo(
    () => ({
      googleWorkspace:
        typeof onboardingAgentData?.runtimeSettings?.adapters?.googleWorkspace === "boolean"
          ? onboardingAgentData.runtimeSettings.adapters.googleWorkspace
          : onboardingAgentRequirements?.adapters.googleWorkspace ?? true,
      asana:
        typeof onboardingAgentData?.runtimeSettings?.adapters?.asana === "boolean"
          ? onboardingAgentData.runtimeSettings.adapters.asana
          : onboardingAgentRequirements?.adapters.asana ?? true,
      deel:
        typeof onboardingAgentData?.runtimeSettings?.adapters?.deel === "boolean"
          ? onboardingAgentData.runtimeSettings.adapters.deel
          : onboardingAgentRequirements?.adapters.deel ?? true,
    }),
    [
      onboardingAgentData?.runtimeSettings?.adapters?.asana,
      onboardingAgentData?.runtimeSettings?.adapters?.deel,
      onboardingAgentData?.runtimeSettings?.adapters?.googleWorkspace,
      onboardingAgentRequirements?.adapters.asana,
      onboardingAgentRequirements?.adapters.deel,
      onboardingAgentRequirements?.adapters.googleWorkspace,
    ]
  );
  const onboardingRuntimeDraftDirty =
    onboardingRuntimeDraftDryRunOnly !== onboardingRuntimeCurrentDryRunOnly ||
    onboardingRuntimeDraftAdapters.googleWorkspace !== onboardingRuntimeCurrentAdapters.googleWorkspace ||
    onboardingRuntimeDraftAdapters.asana !== onboardingRuntimeCurrentAdapters.asana ||
    onboardingRuntimeDraftAdapters.deel !== onboardingRuntimeCurrentAdapters.deel;
  const onboardingBlockingIssues = useMemo(
    () => onboardingAgentRequirements?.blockingIssues || [],
    [onboardingAgentRequirements?.blockingIssues]
  );
  const onboardingWarnings = useMemo(
    () => onboardingAgentRequirements?.warnings || [],
    [onboardingAgentRequirements?.warnings]
  );
  const onboardingRequirementRows = useMemo<AgentRequirementRow[]>(() => {
    if (!onboardingAgentRequirements) return [];
    return [
      {
        label: "Endpoint",
        value: onboardingAgentEndpointPath,
      },
      {
        label: "Webhook Token Configured",
        value: onboardingAgentRequirements.webhookTokenConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.webhookTokenConfigured,
      },
      {
        label: "Webhook Requirement Satisfied",
        value: onboardingAgentRequirements.webhookRequirementSatisfied ? "yes" : "no",
        status: onboardingAgentRequirements.webhookRequirementSatisfied,
      },
      {
        label: "Postgres Configured",
        value: onboardingAgentRequirements.postgresConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.postgresConfigured,
      },
      {
        label: "Session Persistence Enabled",
        value: onboardingAgentRequirements.sessionPersistenceEnabled ? "yes" : "no",
        status: onboardingAgentRequirements.sessionPersistenceEnabled,
      },
      {
        label: "Google Chat Service Account Configured",
        value: onboardingAgentRequirements.googleChatServiceAccountConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.googleChatServiceAccountConfigured,
      },
      {
        label: "Onboarding Chat Service Account Source",
        value: onboardingAgentRequirements.googleChatServiceAccountMode,
      },
      {
        label: "Workspace Service Account Configured",
        value: onboardingAgentRequirements.workspaceServiceAccountConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.workspaceServiceAccountConfigured,
      },
      {
        label: "Workspace Service Account Source",
        value: onboardingAgentRequirements.workspaceServiceAccountMode || "none",
      },
      {
        label: "Workspace Admin Subject Configured",
        value: onboardingAgentRequirements.workspaceAdminSubjectConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.workspaceAdminSubjectConfigured,
      },
      {
        label: "Dry Run Mode",
        value: onboardingAgentRequirements.dryRunOnly ? "enabled" : "disabled",
        status: onboardingAgentRequirements.dryRunOnly,
      },
      {
        label: "Google Workspace Adapter Enabled",
        value: onboardingAgentRequirements.adapters.googleWorkspace ? "yes" : "no",
        status: onboardingAgentRequirements.adapters.googleWorkspace,
      },
      {
        label: "Asana Adapter Enabled",
        value: onboardingAgentRequirements.adapters.asana ? "yes" : "no",
        status: onboardingAgentRequirements.adapters.asana,
      },
      {
        label: "Deel Adapter Enabled",
        value: onboardingAgentRequirements.adapters.deel ? "yes" : "no",
        status: onboardingAgentRequirements.adapters.deel,
      },
      {
        label: "RAG Ingest Enabled",
        value: onboardingAgentRequirements.ragIngestEnabled ? "yes" : "no",
        status: onboardingAgentRequirements.ragIngestEnabled,
      },
      {
        label: "RAG Ingest Configured",
        value: onboardingAgentRequirements.ragIngestConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.ragIngestConfigured,
      },
      {
        label: "Blob Write Token Configured",
        value: onboardingAgentRequirements.blobWriteConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.blobWriteConfigured,
      },
      {
        label: "Upstash Vector Configured",
        value: onboardingAgentRequirements.upstashVectorConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.upstashVectorConfigured,
      },
      {
        label: "Upstash Vector URL Configured",
        value: onboardingAgentRequirements.upstashVectorUrlConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.upstashVectorUrlConfigured,
      },
      {
        label: "Upstash Vector Token Configured",
        value: onboardingAgentRequirements.upstashVectorTokenConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.upstashVectorTokenConfigured,
      },
      {
        label: "AI Gateway Auth Configured",
        value: onboardingAgentRequirements.aiGatewayAuthConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.aiGatewayAuthConfigured,
      },
      {
        label: "Onboarding App Identity Configured",
        value: onboardingAgentRequirements.onboardingChatAppIdentityConfigured ? "yes" : "no",
        status: onboardingAgentRequirements.onboardingChatAppIdentityConfigured,
      },
      {
        label: "Onboarding App Name",
        value: onboardingAgentRequirements.onboardingChatAppName || "(not set)",
      },
      {
        label: "Onboarding App Avatar URL",
        value: onboardingAgentRequirements.onboardingChatAppAvatarUrl || "(not set)",
      },
      {
        label: "Runtime Settings Persisted",
        value: onboardingAgentRequirements.runtimeSettingsPersisted ? "yes" : "no",
        status: onboardingAgentRequirements.runtimeSettingsPersisted,
      },
      {
        label: "Runtime Settings Path",
        value: onboardingAgentRequirements.runtimeSettingsPath || "env://ONBOARDING_RUNTIME_SETTINGS",
      },
    ];
  }, [onboardingAgentEndpointPath, onboardingAgentRequirements]);
  const filteredOnboardingRequirementRows = useMemo(() => {
    if (!normalizedQuery) return onboardingRequirementRows;
    return onboardingRequirementRows.filter((row) =>
      `${row.label} ${row.value}`.toLowerCase().includes(normalizedQuery)
    );
  }, [normalizedQuery, onboardingRequirementRows]);
  const filteredOnboardingCommands = useMemo(() => {
    const rows = onboardingAgentData?.commands || [];
    if (!normalizedQuery) return rows;
    return rows.filter((row) => row.toLowerCase().includes(normalizedQuery));
  }, [normalizedQuery, onboardingAgentData?.commands]);
  const filteredOnboardingSystems = useMemo(() => {
    const rows = onboardingAgentData?.supportedSystems || [];
    if (!normalizedQuery) return rows;
    return rows.filter((row) => row.toLowerCase().includes(normalizedQuery));
  }, [normalizedQuery, onboardingAgentData?.supportedSystems]);
  const filteredOnboardingNotes = useMemo(() => {
    const rows = onboardingAgentData?.notes || [];
    if (!normalizedQuery) return rows;
    return rows.filter((row) => row.toLowerCase().includes(normalizedQuery));
  }, [normalizedQuery, onboardingAgentData?.notes]);
  const filteredOnboardingOneTimeSetupSteps = useMemo(() => {
    const rows = onboardingAgentData?.setupInstructions?.oneTime || [];
    if (!normalizedQuery) return rows;
    return rows.filter((row) =>
      `${row.title} ${row.details} ${row.linkLabel || ""} ${row.linkUrl || ""}`
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [normalizedQuery, onboardingAgentData?.setupInstructions?.oneTime]);
  const filteredOnboardingPerAgentSetupSteps = useMemo(() => {
    const rows = onboardingAgentData?.setupInstructions?.perAgent || [];
    if (!normalizedQuery) return rows;
    return rows.filter((row) =>
      `${row.title} ${row.details} ${row.linkLabel || ""} ${row.linkUrl || ""}`
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [normalizedQuery, onboardingAgentData?.setupInstructions?.perAgent]);
  const filteredOnboardingBlockingIssues = useMemo(() => {
    if (!normalizedQuery) return onboardingBlockingIssues;
    return onboardingBlockingIssues.filter((row) => row.toLowerCase().includes(normalizedQuery));
  }, [normalizedQuery, onboardingBlockingIssues]);
  const filteredOnboardingWarnings = useMemo(() => {
    if (!normalizedQuery) return onboardingWarnings;
    return onboardingWarnings.filter((row) => row.toLowerCase().includes(normalizedQuery));
  }, [normalizedQuery, onboardingWarnings]);
  const showOnboardingAgentSkeleton = onboardingAgentLoading && !onboardingAgentData;
  const renderBooleanRequirementStatus = (value?: boolean) => {
    if (value === true) {
      return (
        <span className={`${styles.requirementStatusBadge} ${styles.requirementStatusYes}`}>
          Yes
        </span>
      );
    }
    if (value === false) {
      return (
        <span className={`${styles.requirementStatusBadge} ${styles.requirementStatusNo}`}>
          No
        </span>
      );
    }
    return (
      <span className={`${styles.requirementStatusBadge} ${styles.requirementStatusLoading}`}>
        Loading
      </span>
    );
  };

  return (
    <div className={styles.content}>
      <section className={styles.controlsRow}>
        <div className={styles.tabBar}>
          <Link
            href={tabToPath("authors")}
            className={`${styles.tabButton} ${
              visibleActiveTab === "authors" ? styles.tabButtonActive : ""
            }`}
            onClick={(event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              setPendingTab("authors");
            }}
          >
            Authors in RAG
          </Link>
          {repliesReport ? (
            <Link
              href={tabToPath("soofiResponses")}
              className={`${styles.tabButton} ${
                visibleActiveTab === "soofiResponses" ? styles.tabButtonActive : ""
              }`}
              onClick={(event) => {
                if (
                  event.defaultPrevented ||
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                setPendingTab("soofiResponses");
              }}
            >
              Soofi Replies
            </Link>
          ) : null}
          {monitorRunsReport ? (
            <Link
              href={tabToPath("pollingRuns")}
              className={`${styles.tabButton} ${
                visibleActiveTab === "pollingRuns" ? styles.tabButtonActive : ""
              }`}
              onClick={(event) => {
                if (
                  event.defaultPrevented ||
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                ) {
                  return;
                }
                setPendingTab("pollingRuns");
              }}
            >
              Polling Runs
            </Link>
          ) : null}
          <Link
            href={tabToPath("pitchAgent")}
            className={`${styles.tabButton} ${
              visibleActiveTab === "pitchAgent" ? styles.tabButtonActive : ""
            }`}
            onClick={(event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              setPendingTab("pitchAgent");
            }}
          >
            Pitch Agent
          </Link>
          <Link
            href={tabToPath("onboardingAgent")}
            className={`${styles.tabButton} ${
              visibleActiveTab === "onboardingAgent" ? styles.tabButtonActive : ""
            }`}
            onClick={(event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              ) {
                return;
              }
              setPendingTab("onboardingAgent");
            }}
          >
            Onboarding Agent
          </Link>
        </div>
        <label>
          {searchLabel}
          <div className={styles.searchWrap}>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={searchPlaceholder}
            />
            {query.length > 0 ? (
              <button
                type="button"
                className={styles.searchClear}
                onClick={() => setQuery("")}
                aria-label="Clear search"
                title="Clear search"
              >
                <span aria-hidden="true">×</span>
                <span className={styles.srOnly}>Clear search</span>
              </button>
            ) : null}
          </div>
        </label>
      </section>

      <section
        className={activeTab === "soofiResponses" ? styles.replyMetrics : styles.metrics}
      >
        {metrics.map((metric) => (
          <article key={metric.label}>
            <h2>{metric.label}</h2>
            <p>{metric.value}</p>
          </article>
        ))}
      </section>

      {activeTab === "soofiResponses" && repliesReport ? (
        <section className={styles.replySection}>
          {selectedReplyActivity ? (
            <div className={styles.replyPanel}>
              <h3 className={styles.replyPanelTitle}>Daily Activity</h3>
              <div className={styles.replyActivityShell}>
                <label className={styles.replyDatePicker}>
                  <div className={styles.replyDateControls}>
                    <button
                      type="button"
                      className={styles.replyDateStepButton}
                      onClick={() => handleShiftReplyDate(-1)}
                      disabled={!canGoToPreviousReplyDate}
                    >
                      Previous
                    </button>
                    <input
                      className={styles.replyDateInput}
                      type="date"
                      aria-label="Select activity date"
                      value={selectedReplyActivity.date}
                      min={oldestReplyActivityDate || undefined}
                      max={latestReplyActivityDate || undefined}
                      onChange={(event) => setSelectedReplyDate(event.target.value)}
                    />
                    <button
                      type="button"
                      className={styles.replyDateStepButton}
                      onClick={() => handleShiftReplyDate(1)}
                      disabled={!canGoToNextReplyDate}
                    >
                      Next
                    </button>
                  </div>
                </label>
                {lastSevenReplyActivity.length ? (
                  <div className={styles.replyActivityGraph}>
                    <div className={styles.replyActivityGraphHeader}>
                      <h4 className={styles.replyActivityGraphTitle}>
                        Posts and Replies by Day (Last 7 Days)
                      </h4>
                      <div className={styles.replyActivityGraphLegend} aria-hidden="true">
                        <span className={styles.replyActivityGraphLegendItem}>
                          <span
                            className={`${styles.replyActivityGraphLegendSwatch} ${styles.replyActivityGraphLegendPosts}`}
                          />
                          Posts
                        </span>
                        <span className={styles.replyActivityGraphLegendItem}>
                          <span
                            className={`${styles.replyActivityGraphLegendSwatch} ${styles.replyActivityGraphLegendReplies}`}
                          />
                          Replies
                        </span>
                      </div>
                    </div>
                    <div className={styles.replyActivityGraphScroll}>
                      <div
                        className={styles.replyActivityGraphGrid}
                        role="img"
                        aria-label="Posts and replies by day for the last seven days"
                      >
                        {lastSevenReplyActivity.map((row) => {
                          const postsBarHeight = lastSevenReplyActivityMax
                            ? Math.max(
                                (row.posts / lastSevenReplyActivityMax) * 100,
                                row.posts > 0 ? 8 : 2
                              )
                            : 2;
                          const repliesBarHeight = lastSevenReplyActivityMax
                            ? Math.max(
                                (row.replies / lastSevenReplyActivityMax) * 100,
                                row.replies > 0 ? 8 : 2
                              )
                            : 2;
                          const postsBarStyle: CSSProperties = { height: `${postsBarHeight}%` };
                          const repliesBarStyle: CSSProperties = { height: `${repliesBarHeight}%` };
                          return (
                            <div key={row.date} className={styles.replyActivityGraphDay}>
                              <div className={styles.replyActivityGraphBars}>
                                <span
                                  className={`${styles.replyActivityGraphBar} ${styles.replyActivityGraphBarPosts} ${
                                    row.posts === 0 ? styles.replyActivityGraphBarZero : ""
                                  }`}
                                  style={postsBarStyle}
                                  title={`Posts on ${row.date}: ${row.posts}`}
                                />
                                <span
                                  className={`${styles.replyActivityGraphBar} ${styles.replyActivityGraphBarReplies} ${
                                    row.replies === 0 ? styles.replyActivityGraphBarZero : ""
                                  }`}
                                  style={repliesBarStyle}
                                  title={`Replies on ${row.date}: ${row.replies}`}
                                />
                              </div>
                              <div className={styles.replyActivityGraphCounts}>
                                <span>{row.posts}</span>
                                <span>{row.replies}</span>
                              </div>
                              <div className={styles.replyActivityGraphDate}>
                                <span>{row.dayLabel}</span>
                                <span>{row.shortDateLabel}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ) : null}
                <div className={styles.replyActivityCards}>
                  <article className={styles.replyActivityCard}>
                    <h4>Posts</h4>
                    <p>{selectedReplyActivity.posts}</p>
                  </article>
                  <article className={styles.replyActivityCard}>
                    <h4>Replies</h4>
                    <p>{selectedReplyActivity.replies}</p>
                  </article>
                </div>
              </div>
            </div>
          ) : null}
          <div className={styles.replyPanel}>
            <h3 className={styles.replyPanelTitle}>Reply Targets</h3>
            <div className={styles.replyTableWrap}>
              <table className={styles.replyTable}>
                <thead>
                  <tr>
                    <th className={styles.sortableHeader}>
                      <button
                        className={styles.sortButton}
                        onClick={() => handleReplySort("target")}
                        type="button"
                      >
                        Target / Known Author
                        <span className={styles.sortIcon}>{replySortIcon("target")}</span>
                      </button>
                    </th>
                    <th className={styles.sortableHeader}>
                      <button
                        className={styles.sortButton}
                        onClick={() => handleReplySort("replyRecords")}
                        type="button"
                      >
                        Replies
                        <span className={styles.sortIcon}>{replySortIcon("replyRecords")}</span>
                      </button>
                    </th>
                    <th className={styles.sortableHeader}>
                      <button
                        className={styles.sortButton}
                        onClick={() => handleReplySort("dateRange")}
                        type="button"
                      >
                        Date Range
                        <span className={styles.sortIcon}>{replySortIcon("dateRange")}</span>
                      </button>
                    </th>
                    <th className={styles.sortableHeader}>
                      <button
                        className={styles.sortButton}
                        onClick={() => handleReplySort("replyLinks")}
                        type="button"
                      >
                        All Replies
                        <span className={styles.sortIcon}>{replySortIcon("replyLinks")}</span>
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {replyRows.map((row) => {
                    const knownAuthorForRow = knownAuthorByHandle[row.handle.toLowerCase()] || "";
                    const hasKnownAuthorName = Boolean((row.knownAuthor || knownAuthorForRow).trim());
                    const targetLabel = hasKnownAuthorName ? row.resolvedKnownAuthor : `@${row.handle}`;
                    return (
                      <tr key={row.handle}>
                        <td className={styles.linkCell}>
                          <a
                            className={styles.cellLinkCompact}
                            href={`https://x.com/${row.handle}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {targetLabel}
                          </a>
                        </td>
                        <td>{row.replyRecords}</td>
                        <td>
                          {formatDate(row.displayFirstReplyDate)} to{" "}
                          {formatDate(row.displayLastReplyDate)}
                        </td>
                        <td className={row.sourceExamples?.length ? styles.linkCell : undefined}>
                          {row.sourceExamples?.length ? (
                            <details className={styles.replyLinks}>
                              <summary>Open ({row.sourceExamples.length})</summary>
                              <div className={styles.replyLinksList}>
                                {row.sourceExamples.map((uri, index) => (
                                  <a
                                    key={`${row.handle}-${index}`}
                                    className={styles.xLink}
                                    href={uri}
                                    target="_blank"
                                    rel="noreferrer"
                                  >
                                    #{index + 1}
                                  </a>
                                ))}
                              </div>
                            </details>
                          ) : (
                            "-"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      ) : null}

      {activeTab === "pitchAgent" ? (
        showPitchAgentSkeleton ? (
          <section className={styles.pitchAgentSection}>
            <div className={styles.pitchAgentGrid}>
              <article className={styles.pitchAgentCard}>
                <div className={styles.pitchAgentCardHeader}>
                  <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                  <span className={`${styles.skeletonButton} ${styles.skeletonPulse}`} />
                </div>
                <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
                <div className={styles.runtimeModelControl}>
                  <span className={`${styles.skeletonCell} ${styles.skeletonCellSm} ${styles.skeletonPulse}`} />
                  <span className={`${styles.skeletonField} ${styles.skeletonPulse}`} />
                  <div className={styles.settingsActions}>
                    <span className={`${styles.skeletonButton} ${styles.skeletonPulse}`} />
                    <span className={`${styles.skeletonButton} ${styles.skeletonPulse}`} />
                  </div>
                </div>
                <ul className={styles.pitchAgentRequirementList}>
                  {Array.from({ length: 10 }).map((_, index) => (
                    <li key={`pitch-agent-requirement-skeleton-${index}`}>
                      <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                      <span className={`${styles.skeletonCell} ${styles.skeletonCellSm} ${styles.skeletonPulse}`} />
                    </li>
                  ))}
                </ul>
              </article>
            </div>
            <article className={styles.pitchAgentCard}>
              <div className={styles.pitchAgentCardHeader}>
                <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                <span className={`${styles.skeletonCell} ${styles.skeletonCellSm} ${styles.skeletonPulse}`} />
              </div>
              <span className={`${styles.skeletonCell} ${styles.skeletonCellSm} ${styles.skeletonPulse}`} />
              <div className={`${styles.pitchPolicyChart} ${styles.skeletonPulse}`}>
                <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
                <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
              </div>
              <div className={styles.pitchPolicyTableWrap}>
                {Array.from({ length: 5 }).map((_, index) => (
                  <div key={`pitch-policy-skeleton-row-${index}`} className={styles.skeletonRow}>
                    <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
                  </div>
                ))}
              </div>
            </article>
            <article className={styles.pitchAgentCard}>
              <div className={styles.pitchAgentCardHeader}>
                <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                <span className={`${styles.skeletonCell} ${styles.skeletonCellSm} ${styles.skeletonPulse}`} />
              </div>
              <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
              <div className={`${styles.pitchPolicyChart} ${styles.skeletonPulse}`}>
                <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
                <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
              </div>
              <div className={styles.pitchPolicyTableWrap}>
                {Array.from({ length: 5 }).map((_, index) => (
                  <div key={`field-policy-skeleton-row-${index}`} className={styles.skeletonRow}>
                    <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
                  </div>
                ))}
              </div>
            </article>
          </section>
        ) : (
        <section className={styles.pitchAgentSection}>
          <div className={styles.pitchAgentGrid}>
            <article className={styles.pitchAgentCard}>
              <div className={styles.pitchAgentCardHeader}>
                <h3>Configuration Requirements</h3>
                <button
                  type="button"
                  className={styles.settingsToggleButton}
                  onClick={() => void loadPitchAgentData()}
                  disabled={pitchAgentLoading}
                >
                  {pitchAgentLoading ? "Loading..." : "Reload"}
                </button>
              </div>
              {pitchAgentError ? <p className={styles.settingsError}>{pitchAgentError}</p> : null}
              {pitchAgentStatus ? <p className={styles.settingsStatus}>{pitchAgentStatus}</p> : null}
              <p className={styles.settingsHint}>
                Environment: <strong>{pitchAgentEnvironment}</strong> | Core readiness:{" "}
                {renderBooleanRequirementStatus(pitchAgentRequirements?.agentCoreReady)} | Blocking issues:{" "}
                <strong>{blockingIssueCount}</strong>
              </p>
              <div className={styles.runtimeModelControl}>
                <div className={styles.runtimeModelHeader}>
                  <label htmlFor="pitch-runtime-model">Runtime Model</label>
                  <span className={styles.runtimeModelMeta}>
                    Current: {pitchAgentRequirements?.currentRuntimeModelId || "loading..."}
                  </span>
                </div>
                <select
                  id="pitch-runtime-model"
                  className={styles.runtimeModelSelect}
                  value={pitchAgentModelInput}
                  onChange={(event) => setPitchAgentModelInput(event.target.value)}
                  disabled={pitchAgentLoading || pitchAgentModelSaving}
                >
                  {pitchAgentModelOptions.map((modelId) => (
                    <option key={`pitch-runtime-model-${modelId}`} value={modelId}>
                      {formatRuntimeModelOptionLabel(modelId)}
                    </option>
                  ))}
                </select>
                <p className={styles.runtimeModelHint}>
                  Saves an override for new pitch-agent runs across threads.
                </p>
              </div>
              <div className={styles.settingsActions}>
                <button
                  type="button"
                  className={styles.settingsToggleButton}
                  onClick={() => void savePitchAgentRuntimeModel(false)}
                  disabled={pitchAgentLoading || pitchAgentModelSaving || !pitchAgentModelInput.trim()}
                >
                  {pitchAgentModelSaving ? "Saving..." : "Save Runtime Model"}
                </button>
                <button
                  type="button"
                  className={styles.settingsToggleButton}
                  onClick={() => void savePitchAgentRuntimeModel(true)}
                  disabled={pitchAgentLoading || pitchAgentModelSaving}
                >
                  Reset To Default
                </button>
              </div>
              <ul className={styles.pitchAgentRequirementList}>
                <li>
                  <span>Endpoint</span>
                  <code>{pitchAgentEndpointPath}</code>
                </li>
                <li>
                  <span>Runtime Model (Current)</span>
                  <code>{pitchAgentRequirements?.currentRuntimeModelId || "loading..."}</code>
                </li>
                <li>
                  <span>Runtime Model Persisted</span>
                  {renderBooleanRequirementStatus(pitchAgentRequirements?.runtimeModelPersisted)}
                </li>
                <li>
                  <span>AI Gateway Auth Configured</span>
                  {renderBooleanRequirementStatus(pitchAgentRequirements?.aiGatewayAuthConfigured)}
                </li>
                <li>
                  <span>AI Gateway Auth Mode</span>
                  <strong>{aiGatewayAuthModeText}</strong>
                </li>
                <li>
                  <span>Webhook Token Configured</span>
                  {renderBooleanRequirementStatus(pitchAgentRequirements?.webhookTokenConfigured)}
                </li>
                <li>
                  <span>Webhook Token Required in Production</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.webhookTokenRequiredInProduction
                  )}
                </li>
                <li>
                  <span>Webhook Requirement Satisfied</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.webhookRequirementSatisfied
                  )}
                </li>
                <li>
                  <span>Postgres Configured</span>
                  {renderBooleanRequirementStatus(pitchAgentRequirements?.postgresConfigured)}
                </li>
                <li>
                  <span>Prompt Policy Persistence Enabled</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.promptPolicyPersistenceEnabled
                  )}
                </li>
                <li>
                  <span>Field Policy Persistence Enabled</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.fieldPolicyPersistenceEnabled
                  )}
                </li>
                <li>
                  <span>Google Chat Service Account Configured</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.googleChatServiceAccountConfigured
                  )}
                </li>
                <li>
                  <span>Service Account Source</span>
                  <strong>{serviceAccountModeText}</strong>
                </li>
                <li>
                  <span>Attachment Brain Dumps Enabled</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.attachmentBrainDumpEnabled
                  )}
                </li>
                <li>
                  <span>DOCX Brain Dumps Enabled</span>
                  {renderBooleanRequirementStatus(pitchAgentRequirements?.docxAttachmentEnabled)}
                </li>
                <li>
                  <span>Thinking Indicator Enabled</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.thinkingIndicatorEnabled
                  )}
                </li>
                <li>
                  <span>Drive File Attachment Reads Enabled</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.driveFileAttachmentReadEnabled
                  )}
                </li>
                <li>
                  <span>Brain Dump RAG Ingest Enabled</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.brainDumpRagIngestEnabled
                  )}
                </li>
                <li>
                  <span>Brain Dump RAG Ingest Configured</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.brainDumpRagIngestConfigured
                  )}
                </li>
                <li>
                  <span>Blob Write Token Configured</span>
                  {renderBooleanRequirementStatus(pitchAgentRequirements?.blobWriteConfigured)}
                </li>
                <li>
                  <span>Upstash Vector Configured</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.upstashVectorConfigured
                  )}
                </li>
                <li>
                  <span>Upstash Vector URL Configured</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.upstashVectorUrlConfigured
                  )}
                </li>
                <li>
                  <span>Upstash Vector Token Configured</span>
                  {renderBooleanRequirementStatus(
                    pitchAgentRequirements?.upstashVectorTokenConfigured
                  )}
                </li>
                <li>
                  <span>Supported Attachment Formats</span>
                  <code>{supportedAttachmentFormatsText}</code>
                </li>
              </ul>
              {readinessBlockingIssues.length ? (
                <>
                  <h4 className={styles.subsectionTitle}>Blocking Issues</h4>
                  <ul className={styles.pitchAgentDirectiveList}>
                    {readinessBlockingIssues.map((row, index) => (
                      <li key={`pitch-agent-blocker-${index}`}>{row}</li>
                    ))}
                  </ul>
                </>
              ) : null}
              {readinessWarnings.length ? (
                <>
                  <h4 className={styles.subsectionTitle}>Warnings</h4>
                  <ul className={styles.pitchAgentDirectiveList}>
                    {readinessWarnings.map((row, index) => (
                      <li key={`pitch-agent-warning-${index}`}>{row}</li>
                    ))}
                  </ul>
                </>
              ) : null}
              <h4 className={styles.subsectionTitle}>Summon Rules</h4>
              <ul className={styles.pitchAgentDirectiveList}>
                {pitchAgentSummonRules.map((rule, index) => (
                  <li key={`summon-rule-${index}`}>{rule}</li>
                ))}
              </ul>
            </article>
          </div>

          <article className={styles.pitchAgentCard}>
            <div className={styles.pitchAgentCardHeader}>
              <h3>Active Directives</h3>
              <p className={styles.settingsHint}>
                Current revision: <strong>{pitchAgentData?.promptPolicy?.currentRevision ?? 0}</strong>
              </p>
            </div>
            <p className={styles.settingsHint}>
              Active directives: <strong>{pitchAgentData?.promptPolicy?.activeDirectiveCount ?? 0}</strong>
            </p>
            <div className={styles.pitchPolicyChart}>
              <div className={styles.pitchPolicyChartHeader}>
                <h4>Change Volume (Latest 12 Revisions)</h4>
                <div className={styles.pitchPolicyLegend} aria-hidden="true">
                  <span className={styles.pitchPolicyLegendItem}>
                    <span
                      className={`${styles.pitchPolicyLegendSwatch} ${styles.pitchPolicyLegendAdded}`}
                    />
                    Added
                  </span>
                  <span className={styles.pitchPolicyLegendItem}>
                    <span
                      className={`${styles.pitchPolicyLegendSwatch} ${styles.pitchPolicyLegendRemoved}`}
                    />
                    Removed
                  </span>
                </div>
              </div>
              {promptPolicyRevisionChartRows.length ? (
                <div className={styles.pitchPolicyChartRows}>
                  {promptPolicyRevisionChartRows.map((row) => {
                    const addedWidth = promptPolicyRevisionChartMax
                      ? Math.max((row.addedCount / promptPolicyRevisionChartMax) * 100, row.addedCount ? 4 : 2)
                      : 2;
                    const removedWidth = promptPolicyRevisionChartMax
                      ? Math.max(
                          (row.removedCount / promptPolicyRevisionChartMax) * 100,
                          row.removedCount ? 4 : 2
                        )
                      : 2;
                    const addedStyle: CSSProperties = { width: `${addedWidth}%` };
                    const removedStyle: CSSProperties = { width: `${removedWidth}%` };
                    return (
                      <div key={`prompt-policy-chart-${row.revision}`} className={styles.pitchPolicyChartRow}>
                        <span className={styles.pitchPolicyChartLabel}>r{row.revision}</span>
                        <div className={styles.pitchPolicyChartBars}>
                          <span
                            className={styles.pitchPolicyChartBarAdded}
                            style={addedStyle}
                            title={`Revision ${row.revision}: added ${row.addedCount}`}
                          />
                          <span
                            className={styles.pitchPolicyChartBarRemoved}
                            style={removedStyle}
                            title={`Revision ${row.revision}: removed ${row.removedCount}`}
                          />
                        </div>
                        <span className={styles.pitchPolicyChartCounts}>
                          +{row.addedCount} / -{row.removedCount}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className={styles.settingsHint}>No prompt policy revisions captured yet.</p>
              )}
            </div>
            <div className={styles.pitchPolicyTableWrap}>
              <table className={styles.pitchPolicyTable}>
                <thead>
                  <tr>
                    <th>Revision</th>
                    <th>Created At ({hydrated ? localTimeZoneLabel : "Local"})</th>
                    <th>Reviewer</th>
                    <th>Summary</th>
                    <th>Feedback Excerpt</th>
                    <th>Directive Delta</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPromptPolicyRevisions.map((row) => (
                    <tr key={`prompt-policy-revision-${row.revision}`}>
                      <td className={styles.mono}>r{row.revision}</td>
                      <td className={styles.mono}>
                        {formatDateTimeToSecond(row.createdAt, { local: hydrated })}
                      </td>
                      <td>
                        {row.reviewer
                          ? row.reviewer.displayName
                            || row.reviewer.email
                            || row.reviewer.id
                          : "-"}
                      </td>
                      <td>{row.summary || "-"}</td>
                      <td>{row.feedbackExcerpt || "-"}</td>
                      <td>
                        <div className={styles.pitchPolicyDeltaCell}>
                          <span>
                            +{" "}
                            {row.addedDirectives.length
                              ? row.addedDirectives.join("; ")
                              : "none"}
                          </span>
                          <span>
                            -{" "}
                            {row.removedDirectives.length
                              ? row.removedDirectives.join("; ")
                              : "none"}
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!filteredPromptPolicyRevisions.length ? (
              <p className={styles.pollingEmpty}>
                No prompt policy revisions matched the current filter.
              </p>
            ) : null}
            <h4 className={styles.subsectionTitle}>Directive List</h4>
            <ul className={styles.pitchAgentDirectiveList}>
              {(pitchAgentData?.promptPolicy?.activeDirectives || []).map((directive, index) => (
                <li key={`active-directive-${index}`}>{directive}</li>
              ))}
            </ul>
          </article>

          <article className={styles.pitchAgentCard}>
            <div className={styles.pitchAgentCardHeader}>
              <h3>Field Policy</h3>
              <p className={styles.settingsHint}>
                Current revision: <strong>{pitchAgentData?.fieldPolicy?.currentRevision ?? 0}</strong>
              </p>
            </div>
            <p className={styles.settingsHint}>
              Active pitch fields: <strong>{pitchAgentData?.fieldPolicy?.activePitchFieldCount ?? 0}</strong>{" "}
              | Active capability fields: <strong>{pitchAgentData?.fieldPolicy?.activeCapabilityFieldCount ?? 0}</strong>
            </p>
            <div className={styles.pitchPolicyChart}>
              <div className={styles.pitchPolicyChartHeader}>
                <h4>Change Volume (Latest 12 Revisions)</h4>
                <div className={styles.pitchPolicyLegend} aria-hidden="true">
                  <span className={styles.pitchPolicyLegendItem}>
                    <span
                      className={`${styles.pitchPolicyLegendSwatch} ${styles.pitchPolicyLegendAdded}`}
                    />
                    Added/Updated
                  </span>
                  <span className={styles.pitchPolicyLegendItem}>
                    <span
                      className={`${styles.pitchPolicyLegendSwatch} ${styles.pitchPolicyLegendRemoved}`}
                    />
                    Removed
                  </span>
                </div>
              </div>
              {fieldPolicyRevisionChartRows.length ? (
                <div className={styles.pitchPolicyChartRows}>
                  {fieldPolicyRevisionChartRows.map((row) => {
                    const addOrUpdateCount = (row.addedCount || 0) + (row.updatedCount || 0);
                    const addOrUpdateWidth = fieldPolicyRevisionChartMax
                      ? Math.max((addOrUpdateCount / fieldPolicyRevisionChartMax) * 100, addOrUpdateCount ? 4 : 2)
                      : 2;
                    const removedWidth = fieldPolicyRevisionChartMax
                      ? Math.max((row.removedCount / fieldPolicyRevisionChartMax) * 100, row.removedCount ? 4 : 2)
                      : 2;
                    const addOrUpdateStyle: CSSProperties = { width: `${addOrUpdateWidth}%` };
                    const removedStyle: CSSProperties = { width: `${removedWidth}%` };
                    return (
                      <div key={`field-policy-chart-${row.revision}`} className={styles.pitchPolicyChartRow}>
                        <span className={styles.pitchPolicyChartLabel}>r{row.revision}</span>
                        <div className={styles.pitchPolicyChartBars}>
                          <span
                            className={styles.pitchPolicyChartBarAdded}
                            style={addOrUpdateStyle}
                            title={`Revision ${row.revision}: added ${row.addedCount}, updated ${row.updatedCount}`}
                          />
                          <span
                            className={styles.pitchPolicyChartBarRemoved}
                            style={removedStyle}
                            title={`Revision ${row.revision}: removed ${row.removedCount}`}
                          />
                        </div>
                        <span className={styles.pitchPolicyChartCounts}>
                          +{row.addedCount}/{row.updatedCount} / -{row.removedCount}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className={styles.settingsHint}>No field policy revisions captured yet.</p>
              )}
            </div>
            <div className={styles.pitchPolicyTableWrap}>
              <table className={styles.pitchPolicyTable}>
                <thead>
                  <tr>
                    <th>Revision</th>
                    <th>Created At ({hydrated ? localTimeZoneLabel : "Local"})</th>
                    <th>Reviewer</th>
                    <th>Summary</th>
                    <th>Feedback Excerpt</th>
                    <th>Field Delta</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredFieldPolicyRevisions.map((row) => (
                    <tr key={`field-policy-revision-${row.revision}`}>
                      <td className={styles.mono}>r{row.revision}</td>
                      <td className={styles.mono}>
                        {formatDateTimeToSecond(row.createdAt, { local: hydrated })}
                      </td>
                      <td>
                        {row.reviewer
                          ? row.reviewer.displayName
                            || row.reviewer.email
                            || row.reviewer.id
                          : "-"}
                      </td>
                      <td>{row.summary || "-"}</td>
                      <td>{row.feedbackExcerpt || "-"}</td>
                      <td>
                        <div className={styles.pitchPolicyDeltaCell}>
                          <span>
                            +{" "}
                            {row.addedFieldKeys.length
                              ? row.addedFieldKeys.join("; ")
                              : "none"}
                          </span>
                          <span>
                            ~{" "}
                            {row.updatedFieldKeys.length
                              ? row.updatedFieldKeys.join("; ")
                              : "none"}
                          </span>
                          <span>
                            -{" "}
                            {row.removedFieldKeys.length
                              ? row.removedFieldKeys.join("; ")
                              : "none"}
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!filteredFieldPolicyRevisions.length ? (
              <p className={styles.pollingEmpty}>
                No field policy revisions matched the current filter.
              </p>
            ) : null}
            <h4 className={styles.subsectionTitle}>Fallback Questions (Deterministic)</h4>
            <p className={styles.settingsHint}>
              Used when model output omits a usable next question.
            </p>
            <h4 className={styles.subsectionTitle}>Pitch Builder Fields</h4>
            <ul className={styles.pitchAgentDirectiveList}>
              {(pitchAgentData?.fallbackQuestions?.pitchBuilder || []).map((row, index) => (
                <li key={`fallback-pitch-${row.field}-${index}`}>
                  <span className={styles.mono}>{row.field}</span>
                  {row.required ? " (required)" : " (optional)"}
                  {row.phase ? ` [${row.phase}]` : ""}
                  {": "}
                  {row.question}
                </li>
              ))}
            </ul>
            <h4 className={styles.subsectionTitle}>Capability Card Fields</h4>
            <ul className={styles.pitchAgentDirectiveList}>
              {(pitchAgentData?.fallbackQuestions?.capabilityCard || []).map((row, index) => (
                <li key={`fallback-capability-${row.field}-${index}`}>
                  <span className={styles.mono}>{row.field}</span>
                  {row.required ? " (required)" : " (optional)"}
                  {row.phase ? ` [${row.phase}]` : ""}
                  {": "}
                  {row.question}
                </li>
              ))}
            </ul>
          </article>
        </section>
        )
      ) : null}

      {activeTab === "onboardingAgent" ? (
        showOnboardingAgentSkeleton ? (
          <section className={styles.pitchAgentSection}>
            <div className={styles.pitchAgentGrid}>
              <article className={styles.pitchAgentCard}>
                <div className={styles.pitchAgentCardHeader}>
                  <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                  <span className={`${styles.skeletonButton} ${styles.skeletonPulse}`} />
                </div>
                <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
                <ul className={styles.pitchAgentRequirementList}>
                  {Array.from({ length: 10 }).map((_, index) => (
                    <li key={`onboarding-agent-requirement-skeleton-${index}`}>
                      <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                      <span className={`${styles.skeletonCell} ${styles.skeletonCellSm} ${styles.skeletonPulse}`} />
                    </li>
                  ))}
                </ul>
              </article>
              <article className={styles.pitchAgentCard}>
                <div className={styles.pitchAgentCardHeader}>
                  <span className={`${styles.skeletonCell} ${styles.skeletonCellMd} ${styles.skeletonPulse}`} />
                </div>
                <span className={`${styles.skeletonCell} ${styles.skeletonCellSm} ${styles.skeletonPulse}`} />
                <ul className={styles.pitchAgentDirectiveList}>
                  {Array.from({ length: 8 }).map((_, index) => (
                    <li key={`onboarding-agent-command-skeleton-${index}`}>
                      <span className={`${styles.skeletonCell} ${styles.skeletonCellLg} ${styles.skeletonPulse}`} />
                    </li>
                  ))}
                </ul>
              </article>
            </div>
          </section>
        ) : (
          <section className={styles.pitchAgentSection}>
            <div className={styles.pitchAgentGrid}>
              <article className={styles.pitchAgentCard}>
                <div className={styles.pitchAgentCardHeader}>
                  <h3>Configuration Requirements</h3>
                  <button
                    type="button"
                    className={styles.settingsToggleButton}
                    onClick={() => void loadOnboardingAgentData()}
                    disabled={onboardingAgentLoading}
                  >
                    {onboardingAgentLoading ? "Loading..." : "Reload"}
                  </button>
                </div>
                {onboardingAgentError ? (
                  <p className={styles.settingsError}>{onboardingAgentError}</p>
                ) : null}
                {onboardingAgentStatus ? (
                  <p className={styles.settingsStatus}>{onboardingAgentStatus}</p>
                ) : null}
                <p className={styles.settingsHint}>
                  Environment:{" "}
                  <strong>{onboardingAgentRequirements?.environment || "loading..."}</strong> | Core
                  readiness: {renderBooleanRequirementStatus(onboardingAgentRequirements?.agentCoreReady)} |
                  Blocking issues: <strong>{onboardingBlockingIssues.length}</strong>
                </p>
                <h4 className={styles.subsectionTitle}>Runtime Controls</h4>
                <p className={styles.settingsHint}>
                  Save these to control dry-run/live execution and adapter availability for the
                  dedicated onboarding chat app.
                </p>
                <div className={styles.settingsGrid}>
                  <label className={styles.toggle}>
                    <input
                      type="checkbox"
                      checked={onboardingRuntimeDraftDryRunOnly}
                      onChange={(event) =>
                        setOnboardingRuntimeDraftDryRunOnly(event.target.checked)
                      }
                      disabled={onboardingRuntimeSaving || onboardingAgentLoading}
                    />
                    Dry Run Only
                  </label>
                  <label className={styles.toggle}>
                    <input
                      type="checkbox"
                      checked={onboardingRuntimeDraftAdapters.googleWorkspace}
                      onChange={(event) =>
                        setOnboardingRuntimeDraftAdapters((previous) => ({
                          ...previous,
                          googleWorkspace: event.target.checked,
                        }))
                      }
                      disabled={onboardingRuntimeSaving || onboardingAgentLoading}
                    />
                    Google Workspace Adapter
                  </label>
                  <label className={styles.toggle}>
                    <input
                      type="checkbox"
                      checked={onboardingRuntimeDraftAdapters.asana}
                      onChange={(event) =>
                        setOnboardingRuntimeDraftAdapters((previous) => ({
                          ...previous,
                          asana: event.target.checked,
                        }))
                      }
                      disabled={onboardingRuntimeSaving || onboardingAgentLoading}
                    />
                    Asana Adapter
                  </label>
                  <label className={styles.toggle}>
                    <input
                      type="checkbox"
                      checked={onboardingRuntimeDraftAdapters.deel}
                      onChange={(event) =>
                        setOnboardingRuntimeDraftAdapters((previous) => ({
                          ...previous,
                          deel: event.target.checked,
                        }))
                      }
                      disabled={onboardingRuntimeSaving || onboardingAgentLoading}
                    />
                    Deel Adapter
                  </label>
                </div>
                <div className={styles.settingsActions}>
                  <button
                    type="button"
                    onClick={() => void saveOnboardingRuntimeSettings()}
                    disabled={
                      onboardingRuntimeSaving ||
                      onboardingAgentLoading ||
                      !onboardingRuntimeDraftDirty
                    }
                  >
                    {onboardingRuntimeSaving ? "Saving..." : "Save Runtime Settings"}
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryActionButton}
                    onClick={() => {
                      setOnboardingRuntimeDraftDryRunOnly(onboardingRuntimeCurrentDryRunOnly);
                      setOnboardingRuntimeDraftAdapters({ ...onboardingRuntimeCurrentAdapters });
                    }}
                    disabled={onboardingRuntimeSaving || onboardingAgentLoading}
                  >
                    Reset Draft
                  </button>
                </div>
                <ul className={styles.pitchAgentRequirementList}>
                  {filteredOnboardingRequirementRows.map((row, index) => (
                    <li key={`onboarding-requirement-${row.label}-${index}`}>
                      <span>{row.label}</span>
                      {typeof row.status === "boolean" ? (
                        renderBooleanRequirementStatus(row.status)
                      ) : row.label === "Endpoint" ? (
                        <code>{row.value || onboardingAgentEndpointPath}</code>
                      ) : (
                        <strong>{row.value || "-"}</strong>
                      )}
                    </li>
                  ))}
                </ul>
                {!filteredOnboardingRequirementRows.length ? (
                  <p className={styles.pollingEmpty}>
                    No onboarding requirements matched the current filter.
                  </p>
                ) : null}
                {filteredOnboardingBlockingIssues.length ? (
                  <>
                    <h4 className={styles.subsectionTitle}>Blocking Issues</h4>
                    <ul className={styles.pitchAgentDirectiveList}>
                      {filteredOnboardingBlockingIssues.map((row, index) => (
                        <li key={`onboarding-agent-blocker-${index}`}>{row}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
                {filteredOnboardingWarnings.length ? (
                  <>
                    <h4 className={styles.subsectionTitle}>Warnings</h4>
                    <ul className={styles.pitchAgentDirectiveList}>
                      {filteredOnboardingWarnings.map((row, index) => (
                        <li key={`onboarding-agent-warning-${index}`}>{row}</li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </article>
              <article className={styles.pitchAgentCard}>
                <div className={styles.pitchAgentCardHeader}>
                  <h3>Operations</h3>
                </div>
                <h4 className={styles.subsectionTitle}>Supported Commands</h4>
                <ul className={styles.pitchAgentDirectiveList}>
                  {filteredOnboardingCommands.map((row, index) => (
                    <li key={`onboarding-command-${index}`}>
                      <code>{row}</code>
                    </li>
                  ))}
                </ul>
                {!filteredOnboardingCommands.length ? (
                  <p className={styles.pollingEmpty}>No commands matched the current filter.</p>
                ) : null}
                <h4 className={styles.subsectionTitle}>Supported Systems</h4>
                <ul className={styles.pitchAgentDirectiveList}>
                  {filteredOnboardingSystems.map((row, index) => (
                    <li key={`onboarding-system-${index}`}>
                      <span className={styles.mono}>{row}</span>
                    </li>
                  ))}
                </ul>
                {!filteredOnboardingSystems.length ? (
                  <p className={styles.pollingEmpty}>No systems matched the current filter.</p>
                ) : null}
                <h4 className={styles.subsectionTitle}>Notes</h4>
                <ul className={styles.pitchAgentDirectiveList}>
                  {filteredOnboardingNotes.map((row, index) => (
                    <li key={`onboarding-note-${index}`}>{row}</li>
                  ))}
                </ul>
                {!filteredOnboardingNotes.length ? (
                  <p className={styles.pollingEmpty}>No notes matched the current filter.</p>
                ) : null}
                <h4 className={styles.subsectionTitle}>Manual Setup Instructions</h4>
                <p className={styles.settingsHint}>
                  Steps are split between one-time platform setup and per-agent setup.
                </p>
                <h4 className={styles.subsectionTitle}>One-Time Platform Setup</h4>
                <ul className={styles.pitchAgentDirectiveList}>
                  {filteredOnboardingOneTimeSetupSteps.map((step, index) => (
                    <li key={`onboarding-onetime-step-${index}`}>
                      <strong>{step.title}</strong>: {step.details}{" "}
                      {step.linkUrl ? (
                        <>
                          (<a href={step.linkUrl} target="_blank" rel="noreferrer">
                            {step.linkLabel || step.linkUrl}
                          </a>)
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
                <h4 className={styles.subsectionTitle}>
                  Per-Agent Setup (Repeat For Each New Chat Agent)
                </h4>
                <ul className={styles.pitchAgentDirectiveList}>
                  {filteredOnboardingPerAgentSetupSteps.map((step, index) => (
                    <li key={`onboarding-peragent-step-${index}`}>
                      <strong>{step.title}</strong>: {step.details}{" "}
                      {step.linkUrl ? (
                        <>
                          (<a href={step.linkUrl} target="_blank" rel="noreferrer">
                            {step.linkLabel || step.linkUrl}
                          </a>)
                        </>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {!filteredOnboardingOneTimeSetupSteps.length &&
                !filteredOnboardingPerAgentSetupSteps.length ? (
                  <p className={styles.pollingEmpty}>No setup instructions matched the current filter.</p>
                ) : null}
              </article>
            </div>
          </section>
        )
      ) : null}

      {showAutomationSettings && activeTab === "pollingRuns" ? (
        <div
          className={styles.dialogBackdrop}
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setShowAutomationSettings(false);
            }
          }}
        >
          <div
            className={styles.dialogShell}
            role="dialog"
            aria-modal="true"
            aria-label="Automation Settings"
          >
            <section className={styles.settingsCard}>
              <div className={styles.dialogHeader}>
                <div>
                  <h3>Automation Settings</h3>
                  <p className={styles.settingsHint}>Configure polling cadence and execution controls.</p>
                </div>
                <button
                  type="button"
                  className={styles.dialogCloseButton}
                  onClick={() => setShowAutomationSettings(false)}
                  aria-label="Close automation settings"
                >
                  ×
                </button>
              </div>
              <div className={styles.settingsActions}>
                <button
                  type="button"
                  onClick={() => void loadAutomationSettings()}
                  disabled={settingsLoading}
                >
                  {settingsLoading ? "Loading..." : "Load Settings"}
                </button>
                <button
                  type="button"
                  onClick={() => void saveAutomationSettings()}
                  disabled={
                    settingsSaving ||
                    !settingsDraft ||
                    !pollIntervalInput.trim() ||
                    !batchSizeInput.trim() ||
                    !maxPostsInput.trim() ||
                    !asanaTaskSimilarityThresholdInput.trim() ||
                    !articleSimilarityThresholdInput.trim() ||
                    !modelIdInput.trim() ||
                    !draftPromptInputs.some((prompt) => prompt.trim())
                  }
                >
                  {settingsSaving ? "Saving..." : "Save Settings"}
                </button>
                <button
                  type="button"
                  onClick={() => void toggleAutomationPaused()}
                  disabled={settingsSaving || settingsLoading || !settingsDraft}
                >
                  {settingsDraft?.paused ? "Resume Polling" : "Pause Polling"}
                </button>
              </div>
              {settingsError ? <p className={styles.settingsError}>{settingsError}</p> : null}
              {settingsStatus ? <p className={styles.settingsStatus}>{settingsStatus}</p> : null}
              {settingsDraft ? (
                <>
                  <p className={styles.settingsHint}>
                    Polling status: <strong>{settingsDraft.paused ? "Paused" : "Active"}</strong>
                  </p>
                  <div className={styles.settingsGrid}>
                    <label>
                      Poll Interval (minutes)
                      <input
                        type="number"
                        min={1}
                        max={1440}
                        value={pollIntervalInput}
                        onChange={(event) => setPollIntervalInput(event.target.value)}
                      />
                    </label>
                    <label>
                      Batch Size
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={batchSizeInput}
                        onChange={(event) => setBatchSizeInput(event.target.value)}
                      />
                    </label>
                    <label>
                      Max Posts / Author
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={maxPostsInput}
                        onChange={(event) => setMaxPostsInput(event.target.value)}
                      />
                    </label>
                    <label>
                      Asana Task Similarity Threshold
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.01}
                        value={asanaTaskSimilarityThresholdInput}
                        onChange={(event) => setAsanaTaskSimilarityThresholdInput(event.target.value)}
                      />
                    </label>
                    <label>
                      Article Recommendation Threshold
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.01}
                        value={articleSimilarityThresholdInput}
                        onChange={(event) => setArticleSimilarityThresholdInput(event.target.value)}
                      />
                    </label>
                    <label>
                      Draft Model
                      <select
                        value={modelIdInput}
                        onChange={(event) => setModelIdInput(event.target.value)}
                      >
                        {modelOptions.map((modelId) => (
                          <option key={modelId} value={modelId}>
                            {modelId}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <p className={styles.settingsHint}>
                    Parent Asana tasks are created only when the best Soofi article raw similarity meets or exceeds this threshold. Set to <strong>0</strong> to always allow task creation.
                  </p>
                  <label>
                    Response Constraints
                    <textarea
                      rows={5}
                      value={responseConstraintsInput}
                      onChange={(event) => setResponseConstraintsInput(event.target.value)}
                      placeholder="One shared constraint per line."
                    />
                  </label>
                  <p className={styles.settingsHint}>
                    Recommendations and Asana subtasks are generated only when a matched article&apos;s raw similarity meets or exceeds the article recommendation threshold.
                  </p>
                  <p className={styles.settingsHint}>
                    Shared constraints supplement the built-in response rules.
                  </p>
                  {draftPromptInputs.map((prompt, index) => (
                    <label key={`draft-prompt-${index}`}>
                      {`Response Prompt ${index + 1}`}
                      <textarea
                        rows={5}
                        value={prompt}
                        onChange={(event) => {
                          const next = [...draftPromptInputs];
                          next[index] = event.target.value;
                          setDraftPromptInputs(next);
                        }}
                        placeholder={
                          index === 0
                            ? "Primary prompt used for article recommendations and drafted responses."
                            : "Optional alternate prompt for additional recommended responses."
                        }
                      />
                    </label>
                  ))}
                </>
              ) : null}
            </section>
          </div>
        </div>
      ) : null}

      {showAddAuthorSettings && activeTab === "authors" ? (
        <div
          className={styles.dialogBackdrop}
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setShowAddAuthorSettings(false);
            }
          }}
        >
          <div
            className={styles.dialogShell}
            role="dialog"
            aria-modal="true"
            aria-label="Add X Account"
          >
            <section className={styles.settingsCard}>
              <div className={styles.dialogHeader}>
                <div>
                  <h3>Add X Account</h3>
                  <p className={styles.settingsHint}>
                    {addAccountMode === "company"
                      ? "Add a custom company X account to the polling watchlist and ingest its latest posts into RAG."
                      : "Add a custom author to the polling watchlist and ingest their latest posts into RAG."}
                  </p>
                </div>
                <button
                  type="button"
                  className={styles.dialogCloseButton}
                  onClick={() => setShowAddAuthorSettings(false)}
                  aria-label="Close add account dialog"
                >
                  ×
                </button>
              </div>
              {watchlistError ? <p className={styles.settingsError}>{watchlistError}</p> : null}
              {addAuthorStatus ? <p className={styles.settingsStatus}>{addAuthorStatus}</p> : null}
              <div className={styles.tabBar} role="tablist" aria-label="Account type">
                <button
                  type="button"
                  role="tab"
                  aria-selected={addAccountMode === "person"}
                  className={`${styles.tabButton} ${
                    addAccountMode === "person" ? styles.tabButtonActive : ""
                  }`}
                  onClick={() => setAddAccountMode("person")}
                >
                  Author Account
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={addAccountMode === "company"}
                  className={`${styles.tabButton} ${
                    addAccountMode === "company" ? styles.tabButtonActive : ""
                  }`}
                  onClick={() => setAddAccountMode("company")}
                >
                  Company Account
                </button>
              </div>
              <div className={styles.settingsGrid}>
                {addAccountMode === "company" ? (
                  <>
                    <label>
                      Company Name
                      <input
                        type="text"
                        value={addCompanyName}
                        onChange={(event) => setAddCompanyName(event.target.value)}
                        placeholder="e.g. dragonfly"
                      />
                    </label>
                    <label>
                      Company X Handle
                      <input
                        type="text"
                        value={addCompanyHandle}
                        onChange={(event) => setAddCompanyHandle(event.target.value)}
                        placeholder="e.g. dragonfly_xyz (or @dragonfly_xyz)"
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      Author Name
                      <input
                        type="text"
                        value={addAuthorName}
                        onChange={(event) => setAddAuthorName(event.target.value)}
                        placeholder="e.g. Jane Doe"
                      />
                    </label>
                    <label>
                      X Handle
                      <input
                        type="text"
                        value={addAuthorHandle}
                        onChange={(event) => setAddAuthorHandle(event.target.value)}
                        placeholder="e.g. janedoe (or @janedoe)"
                      />
                    </label>
                    <label>
                      Company (optional)
                      <input
                        type="text"
                        value={addAuthorCompany}
                        onChange={(event) => setAddAuthorCompany(event.target.value)}
                        placeholder="e.g. dragonfly"
                      />
                    </label>
                    <label>
                      Company X Handle (optional)
                      <input
                        type="text"
                        value={addAuthorCompanyHandle}
                        onChange={(event) => setAddAuthorCompanyHandle(event.target.value)}
                        placeholder="e.g. dragonfly_xyz (or @dragonfly_xyz)"
                      />
                    </label>
                  </>
                )}
                <label>
                  Initial Posts to Ingest
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={addAuthorPostsInput}
                    onChange={(event) => setAddAuthorPostsInput(event.target.value)}
                  />
                </label>
              </div>
              <div className={styles.settingsActions}>
                <button
                  type="button"
                  onClick={() => void addAuthorAndIngest()}
                  disabled={addAuthorSubmitting}
                >
                  {addAuthorSubmitting
                    ? "Adding..."
                    : addAccountMode === "company"
                      ? "Add Company + Ingest"
                      : "Add Author + Ingest"}
                </button>
              </div>
              <p className={styles.settingsHint}>Managed authors: {managedWatchAuthors.length}</p>
              {managedWatchAuthors.length > 0 ? (
                <div className={styles.watchlistPills}>
                  {managedWatchAuthors.map((row) => (
                    <span key={row.id || `${row.author}-${row.handle}`} className={styles.watchlistPill}>
                      {row.handle ? `@${row.handle} - ${row.author}` : row.author}
                    </span>
                  ))}
                </div>
              ) : (
                <p className={styles.settingsHint}>No managed authors added yet.</p>
              )}
            </section>
          </div>
        </div>
      ) : null}

      {activeTab === "pollingRuns" && monitorRunsReport ? (
        <section className={styles.pollingSection}>
          <div className={styles.pollingControls}>
            <label className={styles.toggle}>
              <input
                type="checkbox"
                checked={showAllPollingRuns}
                onChange={(event) => setShowAllPollingRuns(event.target.checked)}
              />
              Show all history
            </label>
            {!showAllPollingRuns ? (
              <p className={styles.pollingWindowNote}>Defaulting to last 24 hours.</p>
            ) : null}
          </div>
          <div className={styles.pollingTableWrap}>
            <table className={styles.pollingTable}>
              <thead>
                <tr>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("startedAt")}
                      type="button"
                    >
                      Started At ({hydrated ? localTimeZoneLabel : "Local"})
                      <span className={styles.sortIcon}>{pollingSortIcon("startedAt")}</span>
                    </button>
                  </th>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("duration")}
                      type="button"
                    >
                      Duration
                      <span className={styles.sortIcon}>{pollingSortIcon("duration")}</span>
                    </button>
                  </th>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("authors")}
                      type="button"
                    >
                      Authors
                      <span className={styles.sortIcon}>{pollingSortIcon("authors")}</span>
                    </button>
                  </th>
                  <th
                    className={styles.sortableHeader}
                    title="Fetched: total posts retrieved from sources for the polled authors in this run (bounded by max posts per author and source availability)."
                  >
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("fetched")}
                      type="button"
                    >
                      Fetched
                      <span className={styles.sortIcon}>{pollingSortIcon("fetched")}</span>
                    </button>
                  </th>
                  <th
                    className={styles.sortableHeader}
                    title="Candidate New: posts detected as new versus each author's last-seen status before RAG dedupe."
                  >
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("candidateNew")}
                      type="button"
                    >
                      Candidate New
                      <span className={styles.sortIcon}>{pollingSortIcon("candidateNew")}</span>
                    </button>
                  </th>
                  <th
                    className={styles.sortableHeader}
                    title="Skipped (In RAG): candidate new posts skipped because the same source URI already exists in RAG."
                  >
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("skippedInRag")}
                      type="button"
                    >
                      Skipped (In RAG)
                      <span className={styles.sortIcon}>{pollingSortIcon("skippedInRag")}</span>
                    </button>
                  </th>
                  <th
                    className={styles.sortableHeader}
                    title="Net New: processed posts minus Skipped (In RAG)."
                  >
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("netNew")}
                      type="button"
                    >
                      Net New
                      <span className={styles.sortIcon}>{pollingSortIcon("netNew")}</span>
                    </button>
                  </th>
                  <th
                    className={styles.sortableHeader}
                    title="Ingested: posts actually written into RAG in this run."
                  >
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("ingested")}
                      type="button"
                    >
                      Ingested
                      <span className={styles.sortIcon}>{pollingSortIcon("ingested")}</span>
                    </button>
                  </th>
                  <th className={styles.sortableHeader} title="Asana tasks created from processed posts in this run.">
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("asana")}
                      type="button"
                    >
                      Asana
                      <span className={styles.sortIcon}>{pollingSortIcon("asana")}</span>
                    </button>
                  </th>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("mode")}
                      type="button"
                    >
                      Mode
                      <span className={styles.sortIcon}>{pollingSortIcon("mode")}</span>
                    </button>
                  </th>
                  <th className={`${styles.sortableHeader} ${styles.pollingStatusColumn}`}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handlePollingSort("status")}
                      type="button"
                    >
                      Status
                      <span className={styles.sortIcon}>{pollingSortIcon("status")}</span>
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {monitorRunRows.map((run, index) => {
                  const isSkipped = Boolean(run.skipped);
                  const skipReasonLabel = formatSkipReason(run.skipReason);
                  const mode = run.dryRun ? "dry-run" : run.backfill ? "backfill" : "live";
                  const hasErrors = Boolean(run.error) || run.authorsWithErrors > 0;
                  const errorRows = run.authorErrors || [];
                  const runKey = pollingRunKey(run, index);
                  const processedAuthors = run.processedAuthors || [];
                  const canDrillDown = processedAuthors.length > 0;
                  const drillDownOpen = canDrillDown && Boolean(expandedPollingRunKeys[runKey]);
                  const errorCount = run.authorsWithErrors || (run.error ? 1 : 0);
                  return (
                    <Fragment key={runKey}>
                      <tr
                        className={[
                          canDrillDown ? styles.pollingRunInteractiveRow : "",
                          drillDownOpen ? styles.pollingRunExpandedRow : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={canDrillDown ? () => togglePollingRunDetails(runKey) : undefined}
                      >
                        <td
                          className={styles.mono}
                        >
                          <div className={styles.runStartedAtCell}>
                            {canDrillDown ? (
                              <span className={styles.runExpandIcon} aria-hidden="true">
                                {drillDownOpen ? "▾" : "▸"}
                              </span>
                            ) : (
                              <span className={styles.runExpandSpacer} aria-hidden="true" />
                            )}
                            <span>{formatDateTimeToSecond(run.startedAt, { local: hydrated })}</span>
                          </div>
                        </td>
                        <td>{formatDurationMs(run.durationMs)}</td>
                        <td>
                          {run.processedAuthorCount > 0 ? (
                            formatPollingValue(run.processedAuthorCount)
                          ) : isSkipped ? (
                            <span
                              className={styles.pollingSkipLabel}
                              title={`Skipped: ${skipReasonLabel}`}
                            >
                              Skipped
                            </span>
                          ) : (
                            formatPollingValue(run.processedAuthorCount)
                          )}
                        </td>
                        <td>{formatPollingValue(run.fetchedPosts)}</td>
                        <td>{formatPollingValue(run.newPostsDetected)}</td>
                        <td>{formatPollingValue(run.alreadyInRagSkipped ?? 0)}</td>
                        <td>
                          {formatPollingValue(
                            Number.isFinite(run.netNewPosts) ? run.netNewPosts ?? 0 : run.newPostsDetected
                          )}
                        </td>
                        <td>{formatPollingValue(run.ingestedToRag)}</td>
                        <td>{formatPollingValue(run.asanaCreated)}</td>
                        <td>{isSkipped ? `${mode} (skipped)` : mode}</td>
                        <td className={styles.pollingStatusColumn}>
                          {hasErrors ? (
                            <details className={styles.errorDetails}>
                              <summary className={styles.statusSummary}>
                                <span
                                  className={`${styles.statusDot} ${styles.statusDotError}`}
                                  aria-hidden="true"
                                />
                                <span className={styles.srOnly}>errors ({errorCount})</span>
                              </summary>
                              {run.error ? (
                                <p className={styles.errorRunText}>{run.error}</p>
                              ) : null}
                              {errorRows.length > 0 ? (
                                <ul className={styles.errorList}>
                                  {errorRows.map((entry, errorIndex) => (
                                    <li key={`${entry.handle}-${errorIndex}`}>
                                      <span className={styles.errorMeta}>
                                        {entry.author || "(unknown)"} {entry.handle ? `(@${entry.handle})` : ""}
                                      </span>
                                      <span className={styles.errorMessage}>{entry.error}</span>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <p className={styles.errorRunText}>
                                  No author-level error details were stored for this run.
                                </p>
                              )}
                              {run.runPath ? (
                                <p className={styles.errorFootnote}>Run record: {run.runPath}</p>
                              ) : null}
                            </details>
                          ) : (
                            <span
                              className={`${styles.statusDot} ${
                                isSkipped ? styles.statusDotSkipped : styles.statusDotOk
                              }`}
                              aria-label={isSkipped ? `skipped: ${skipReasonLabel}` : "ok"}
                              title={isSkipped ? `skipped: ${skipReasonLabel}` : "ok"}
                              role="img"
                            />
                          )}
                        </td>
                      </tr>
                      {drillDownOpen
                        ? processedAuthors.map((authorRow, authorIndex) => {
                            const authorRowKey =
                              `${runKey}-${authorRow.author}-${authorRow.handle}-${authorIndex}`.toLowerCase();
                            const normalizedHandle = normalizeHandleInput(authorRow.handle || "");
                            return (
                              <tr key={authorRowKey} className={styles.pollingLineItemRow}>
                                <td
                                  className={`${styles.mono} ${normalizedHandle ? styles.linkCell : ""}`.trim()}
                                >
                                  {normalizedHandle ? (
                                    <a
                                      className={styles.cellLinkCompact}
                                      href={`https://x.com/${normalizedHandle}`}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      <span className={styles.pollingLineItemAuthor}>
                                        {authorRow.author || "-"}
                                        {authorRow.company ? (
                                          <span className={styles.pollingLineItemCompany}>
                                            {authorRow.company}
                                          </span>
                                        ) : null}
                                      </span>
                                    </a>
                                  ) : (
                                    <span className={styles.pollingLineItemAuthor}>
                                      {authorRow.author || "-"}
                                      {authorRow.company ? (
                                        <span className={styles.pollingLineItemCompany}>
                                          {authorRow.company}
                                        </span>
                                      ) : null}
                                    </span>
                                  )}
                                </td>
                                <td />
                                <td />
                                <td>{formatPollingValue(authorRow.fetchedPosts)}</td>
                                <td>{formatPollingValue(authorRow.newPostsDetected)}</td>
                                <td>{formatPollingValue(authorRow.alreadyInRagSkipped)}</td>
                                <td>{formatPollingValue(authorRow.netNewPosts)}</td>
                                <td>{formatPollingValue(authorRow.ingestedToRag)}</td>
                                <td>{formatPollingValue(authorRow.asanaCreated)}</td>
                                <td />
                                <td className={styles.pollingStatusColumn}>
                                  {authorRow.error ? (
                                    <span
                                      className={`${styles.statusDot} ${styles.statusDotError}`}
                                      title={authorRow.error}
                                      aria-label="error"
                                      role="img"
                                    />
                                  ) : (
                                    <span
                                      className={`${styles.statusDot} ${styles.statusDotOk}`}
                                      title="ok"
                                      aria-label="ok"
                                      role="img"
                                    />
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!monitorRunRows.length ? (
            <p className={styles.pollingEmpty}>
              No polling runs matched the current filter.
            </p>
          ) : null}
        </section>
      ) : null}

      {activeTab === "authors" ? (
        <>
          {editingWatchAuthorId || editingWatchAuthorHandle ? (
            <div
              className={styles.dialogBackdrop}
              role="presentation"
              onClick={(event) => {
                if (event.target === event.currentTarget) {
                  closeManagedAuthorEditor();
                }
              }}
            >
              <div
                className={styles.dialogShell}
                role="dialog"
                aria-modal="true"
                aria-label="Edit X Account"
              >
                <section className={styles.settingsCard}>
                  <div className={styles.dialogHeader}>
                    <div>
                      <h3>Edit X Account</h3>
                      <p className={styles.settingsHint}>
                        Update the managed author registry. Polling only uses rows that have an X handle. Existing RAG
                        blobs are not renamed retroactively.
                      </p>
                    </div>
                    <button
                      type="button"
                      className={styles.dialogCloseButton}
                      onClick={closeManagedAuthorEditor}
                      aria-label="Close edit account dialog"
                    >
                      ×
                    </button>
                  </div>
                  {watchlistError ? <p className={styles.settingsError}>{watchlistError}</p> : null}
                  {updateAuthorStatus ? <p className={styles.settingsStatus}>{updateAuthorStatus}</p> : null}
                  <div className={styles.settingsGrid}>
                    <label>
                      Author Name
                      <input
                        type="text"
                        value={editAuthorName}
                        onChange={(event) => setEditAuthorName(event.target.value)}
                        placeholder="e.g. Jane Doe"
                      />
                    </label>
                    <label>
                      X Handle (optional)
                      <input
                        type="text"
                        value={editAuthorHandle}
                        onChange={(event) => setEditAuthorHandle(event.target.value)}
                        placeholder="e.g. janedoe (or @janedoe)"
                      />
                    </label>
                    <label>
                      Company (optional)
                      <input
                        type="text"
                        value={editAuthorCompany}
                        onChange={(event) => setEditAuthorCompany(event.target.value)}
                        placeholder="e.g. dragonfly"
                      />
                    </label>
                    <label>
                      Company X Handle (optional)
                      <input
                        type="text"
                        value={editAuthorCompanyHandle}
                        onChange={(event) => setEditAuthorCompanyHandle(event.target.value)}
                        placeholder="e.g. dragonfly_xyz (or @dragonfly_xyz)"
                      />
                    </label>
                  </div>
                  <div className={styles.settingsActions}>
                    <button
                      type="button"
                      onClick={() => void updateManagedAuthor()}
                      disabled={updateAuthorSubmitting}
                    >
                      {updateAuthorSubmitting ? "Saving..." : "Save Changes"}
                    </button>
                    <button
                      type="button"
                      className={styles.dangerActionButton}
                      onClick={() => void removeManagedAuthorFromPolling()}
                      disabled={
                        updateAuthorSubmitting ||
                        (!editingWatchAuthorId.trim() && !editingWatchAuthorHandle.trim())
                      }
                    >
                      Remove From Polling
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryActionButton}
                      onClick={closeManagedAuthorEditor}
                      disabled={updateAuthorSubmitting}
                    >
                      Cancel
                    </button>
                  </div>
                </section>
              </div>
            </div>
          ) : null}

          <section className={styles.tableWrap}>
            <table className={`${styles.table} ${styles.authorsTable}`}>
              <thead>
                <tr>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("author")}
                      type="button"
                    >
                      Author
                      <span className={styles.sortIcon}>{sortIcon("author")}</span>
                    </button>
                  </th>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("company")}
                      type="button"
                    >
                      Company
                      <span className={styles.sortIcon}>{sortIcon("company")}</span>
                    </button>
                  </th>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("uniqueSources")}
                      type="button"
                    >
                      Unique Sources
                      <span className={styles.sortIcon}>{sortIcon("uniqueSources")}</span>
                    </button>
                  </th>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("similarityToSoofi")}
                      type="button"
                    >
                      Similarity to Soofi
                      <span className={styles.sortIcon}>{sortIcon("similarityToSoofi")}</span>
                    </button>
                  </th>
                  <th className={styles.sortableHeader}>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("dateRange")}
                      type="button"
                    >
                      Date Range
                      <span className={styles.sortIcon}>{sortIcon("dateRange")}</span>
                    </button>
                  </th>
                  <th>Manage</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const managedAuthor = managedWatchAuthorByAuthor[normalizeAuthorKey(row.author)];
                  const editableAuthor =
                    managedAuthor ||
                    ({
                      id: "",
                      author: row.author,
                      authorAliases: [],
                      handle: "",
                      handleAliases: [],
                      company: row.companies[0] || "",
                      companyHandle: "",
                      createdAt: "",
                    } satisfies ManagedWatchAuthor);
                  const authorType = getAuthorType(row);
                  const authorTypeLabel =
                    authorType === "company" ? "Company account" : "Person account";
                  const authorHandle =
                    managedAuthor?.handle ||
                    managedHandleByAuthor[normalizeAuthorKey(row.author)] ||
                    "";
                  const resolveCompanyHandle = (company: string): string => {
                    const companyKey = company.trim();
                    if (!companyKey) return "";
                    if (managedAuthor?.companyHandle) {
                      const managedCompany = managedCompanyDisplay(managedAuthor);
                      if (!managedCompany || managedCompany === companyKey) {
                        return managedAuthor.companyHandle;
                      }
                    }
                    if (companyKey.startsWith("@")) {
                      return normalizeHandleInput(companyKey);
                    }
                    const builtInHandle = COMPANY_X_HANDLES[companyKey.toLowerCase()] || "";
                    if (builtInHandle) return builtInHandle;
                    return /^[a-z0-9_]{1,15}$/i.test(companyKey)
                      ? normalizeHandleInput(companyKey)
                      : "";
                  };
                  const hasCompanyLink = row.companies.some((company) => Boolean(resolveCompanyHandle(company)));
                  return (
                    <tr key={row.author} className={styles.authorRow}>
                      <td className={authorHandle ? styles.linkCell : undefined}>
                        {authorHandle ? (
                          <a
                            className={styles.cellLink}
                            href={`https://x.com/${authorHandle}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <span className={styles.authorCell}>
                              <span
                                className={`${styles.authorTypeIcon} ${
                                  authorType === "company"
                                    ? styles.authorTypeCompany
                                    : styles.authorTypePerson
                                }`}
                                role="img"
                                aria-label={authorTypeLabel}
                                title={authorTypeLabel}
                              />
                              {row.author}
                            </span>
                          </a>
                        ) : (
                          <span className={styles.authorCell}>
                            <span
                              className={`${styles.authorTypeIcon} ${
                                authorType === "company"
                                  ? styles.authorTypeCompany
                                  : styles.authorTypePerson
                              }`}
                              role="img"
                              aria-label={authorTypeLabel}
                              title={authorTypeLabel}
                            />
                            {row.author}
                          </span>
                        )}
                      </td>
                      <td className={hasCompanyLink ? styles.linkCell : undefined}>
                        {row.companies.length > 0 ? (
                          (() => {
                            if (row.companies.length === 1) {
                              const company = row.companies[0];
                              const handle = resolveCompanyHandle(company);
                              return handle ? (
                                <a
                                  className={styles.cellLink}
                                  href={`https://x.com/${handle}`}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {company}
                                </a>
                              ) : (
                                company
                              );
                            }

                            return (
                              <div className={styles.companyCellList}>
                                {row.companies.map((company, index) => {
                                  const handle = resolveCompanyHandle(company);
                                  const key = `${row.author}-${company}-${index}`;
                                  return (
                                    <Fragment key={key}>
                                      {index > 0 ? (
                                        <span className={styles.companyCellSeparator} aria-hidden="true">
                                          ,
                                        </span>
                                      ) : null}
                                      {handle ? (
                                        <a
                                          className={styles.companyCellLink}
                                          href={`https://x.com/${handle}`}
                                          target="_blank"
                                          rel="noreferrer"
                                        >
                                          {company}
                                        </a>
                                      ) : (
                                        <span>{company}</span>
                                      )}
                                    </Fragment>
                                  );
                                })}
                              </div>
                            );
                          })()
                        ) : (
                          "-"
                        )}
                      </td>
                      <td>{row.uniqueSources}</td>
                      <td
                        title={
                          Number.isFinite(row.centroidSimilarityRaw ?? NaN)
                            ? `Cosine similarity: ${row.centroidSimilarityRaw}`
                            : undefined
                        }
                      >
                        {formatSimilarityScore(row.centroidSimilarityRaw)}
                      </td>
                      <td>
                        {formatDate(getDateFrom(row))} to {formatDate(getDateTo(row))}
                      </td>
                      <td className={styles.rowActionCell}>
                        <button
                          type="button"
                          className={styles.rowActionButton}
                          onClick={() => openManagedAuthorEditor(editableAuthor)}
                          aria-label={`Edit ${editableAuthor.author}`}
                          title={`Edit ${editableAuthor.author}`}
                        >
                          Edit
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </div>
  );
}
