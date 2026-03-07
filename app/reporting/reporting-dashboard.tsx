"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import styles from "./reporting-dashboard.module.css";
import authorXHandles from "@/data/config/author-x-handles.json";

type AuthorReport = {
  author: string;
  records: number;
  uniqueSources: number;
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

type AuthorRepliesReport = {
  generatedAt: string;
  author: string;
  prefix: string;
  totals: {
    scannedRecords: number;
    replyStyleRecords: number;
    uniqueReplyTargets: number;
    fetchErrors: number;
  };
  replies: ReplyTarget[];
};

type MonitorRun = {
  startedAt: string;
  finishedAt: string;
  durationMs: number | null;
  dryRun: boolean;
  backfill: boolean;
  ingestToRag: boolean;
  batchSizeRequested: number;
  processedAuthorCount: number;
  authorsWithErrors: number;
  fetchedPosts: number;
  newPostsDetected: number;
  processedPosts: number;
  ingestedToRag: number;
  asanaCreated: number;
  stateBlobPath?: string;
  runBlobPath?: string;
  runBlobUrl?: string;
  authorErrors?: Array<{
    author: string;
    handle: string;
    error: string;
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
    newPostsDetected: number;
    processedPosts: number;
    ingestedToRag: number;
    asanaCreated: number;
  };
  runs: MonitorRun[];
};

type AutomationSettings = {
  version: 1;
  updatedAt: string;
  pollIntervalMinutes: number;
  defaultBatchSize: number;
  defaultMaxPostsPerAuthor: number;
  defaultTopK: number;
  modelId: string;
  draftSystemPrompt: string;
  draftPromptTemplate: string;
  responseTones: string[];
};

type ManagedWatchAuthor = {
  author: string;
  handle: string;
  company: string;
  createdAt: string;
};

type SortKey =
  | "author"
  | "company"
  | "uniqueSources"
  | "dateRange";
type ThemeMode = "auto" | "light" | "dark";
type ReportTab = "authors" | "soofiResponses" | "pollingRuns";

const AUTHOR_X_HANDLES: Record<string, string> = authorXHandles;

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

const KNOWN_AUTHOR_BY_HANDLE: Record<string, string> = Object.fromEntries(
  [
    ...Object.entries(AUTHOR_X_HANDLES),
    ...Object.entries(COMPANY_X_HANDLES).map(([author, handle]) => [author, handle]),
  ]
    .map(([author, handle]) => [String(handle).trim().toLowerCase(), String(author).trim()])
    .filter(([handle, author]) => Boolean(handle && author))
);

function formatDate(value: string): string {
  if (!value) return "-";
  const date = new Date(value.length === 10 ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}

function formatDateTime(value: string): string {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().replace("T", " ").replace(".000Z", "Z");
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

function tabToPath(tab: ReportTab): string {
  if (tab === "soofiResponses") return "/replies";
  if (tab === "pollingRuns") return "/polling";
  return "/authors";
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

function parseRequiredToneList(rawValue: string): string[] {
  const rows = rawValue
    .split(/\r?\n/)
    .map((row) => row.replace(/\r/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }

  if (deduped.length < 3 || deduped.length > 5) {
    throw new Error("Response Tone Subtasks must include 3 to 5 unique lines.");
  }

  return deduped;
}

function normalizeHandleInput(value: string): string {
  return value.replace(/^@+/, "").trim().toLowerCase();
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

function toCsv(rows: AuthorReport[]): string {
  const header = [
    "author",
    "records",
    "uniqueSources",
    "companies",
    "publishDateFrom",
    "publishDateTo",
    "contentCreatedAtFrom",
    "contentCreatedAtTo",
    "indexedAtFrom",
    "indexedAtTo",
    "uniquePublishDates",
    "missingDateFields",
  ];

  const escape = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const lines = [
    header.join(","),
    ...rows.map((row) =>
      [
        row.author,
        String(row.records),
        String(row.uniqueSources),
        row.companies.join(" | "),
        row.publishDateFrom,
        row.publishDateTo,
        row.contentCreatedAtFrom,
        row.contentCreatedAtTo,
        row.indexedAtFrom,
        row.indexedAtTo,
        String(row.uniquePublishDates),
        String(row.missingDateFields),
      ]
        .map(escape)
        .join(",")
    ),
  ];
  return lines.join("\n");
}

function downloadCsv(rows: AuthorReport[]) {
  const blob = new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "rag-ingestion-report.csv";
  link.click();
  URL.revokeObjectURL(url);
}

export function ReportingDashboard({
  report,
  repliesReport,
  monitorRunsReport,
  initialTab = "authors",
}: {
  report: IngestionReport;
  repliesReport?: AuthorRepliesReport;
  monitorRunsReport?: MonitorRunsReport;
  initialTab?: "authors" | "replies" | "polling";
}) {
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("uniqueSources");
  const [descending, setDescending] = useState(true);
  const [hideSynthetic, setHideSynthetic] = useState(true);
  const [themeMode, setThemeMode] = useState<ThemeMode>("auto");
  const [showAllPollingRuns, setShowAllPollingRuns] = useState(false);
  const [showAutomationSettings, setShowAutomationSettings] = useState(false);
  const [showAddAuthorSettings, setShowAddAuthorSettings] = useState(false);
  const [automationToken, setAutomationToken] = useState("");
  const [settingsDraft, setSettingsDraft] = useState<AutomationSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsStatus, setSettingsStatus] = useState("");
  const [pollIntervalInput, setPollIntervalInput] = useState("");
  const [batchSizeInput, setBatchSizeInput] = useState("");
  const [maxPostsInput, setMaxPostsInput] = useState("");
  const [topKInput, setTopKInput] = useState("");
  const [responseTonesInput, setResponseTonesInput] = useState("");
  const [managedWatchAuthors, setManagedWatchAuthors] = useState<ManagedWatchAuthor[]>([]);
  const [watchlistLoading, setWatchlistLoading] = useState(false);
  const [watchlistError, setWatchlistError] = useState("");
  const [watchlistAutoLoadedToken, setWatchlistAutoLoadedToken] = useState("");
  const [addAuthorName, setAddAuthorName] = useState("");
  const [addAuthorHandle, setAddAuthorHandle] = useState("");
  const [addAuthorCompany, setAddAuthorCompany] = useState("");
  const [addAuthorPostsInput, setAddAuthorPostsInput] = useState("20");
  const [addAuthorSubmitting, setAddAuthorSubmitting] = useState(false);
  const [addAuthorStatus, setAddAuthorStatus] = useState("");

  const managedHandleByAuthor = useMemo<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const row of managedWatchAuthors) {
      const key = row.author.trim().toLowerCase();
      if (!key || map[key]) continue;
      const handle = normalizeHandleInput(row.handle || "");
      if (!handle) continue;
      map[key] = handle;
    }
    return map;
  }, [managedWatchAuthors]);

  const authorRows = useMemo<AuthorReport[]>(() => {
    const merged = [...report.authors];
    const existing = new Set(merged.map((row) => row.author.trim().toLowerCase()));

    for (const row of managedWatchAuthors) {
      const author = row.author.trim();
      if (!author) continue;
      const key = author.toLowerCase();
      if (existing.has(key)) continue;
      existing.add(key);

      const company = row.company.trim();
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

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem("reportingThemeMode");
      if (stored === "light" || stored === "dark" || stored === "auto") {
        setThemeMode(stored);
      }
    } catch {
      // ignore localStorage access issues
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (themeMode === "auto") {
      delete root.dataset.theme;
    } else {
      root.dataset.theme = themeMode;
    }

    try {
      window.localStorage.setItem("reportingThemeMode", themeMode);
    } catch {
      // ignore localStorage access issues
    }
  }, [themeMode]);

  useEffect(() => {
    try {
      const storedToken = window.localStorage.getItem("automationSettingsToken") || "";
      if (storedToken) setAutomationToken(storedToken);
    } catch {
      // ignore localStorage access issues
    }
  }, []);

  useEffect(() => {
    const trimmed = automationToken.trim();
    if (!trimmed) {
      setWatchlistAutoLoadedToken("");
      return;
    }
    if (watchlistAutoLoadedToken && watchlistAutoLoadedToken !== trimmed) {
      setWatchlistAutoLoadedToken("");
    }
  }, [automationToken, watchlistAutoLoadedToken]);

  const loadAutomationSettings = useCallback(
    async (tokenOverride?: string) => {
      const token = (tokenOverride ?? automationToken).trim();
      if (!token) {
        setSettingsError("Enter an automation token to load settings.");
        setSettingsStatus("");
        return;
      }

      setSettingsLoading(true);
      setSettingsError("");
      setSettingsStatus("");

      try {
        const response = await fetch("/api/automation/settings", {
          method: "GET",
          cache: "no-store",
          headers: {
            authorization: `Bearer ${token}`,
          },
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
        setTopKInput(String(settings.defaultTopK));
        setResponseTonesInput((settings.responseTones || []).join("\n"));
        setSettingsStatus(
          `Loaded settings from ${formatDateTime(settings.updatedAt || new Date().toISOString())}.`
        );
        try {
          window.localStorage.setItem("automationSettingsToken", token);
        } catch {
          // ignore localStorage access issues
        }
      } catch (error) {
        setSettingsError(error instanceof Error ? error.message : String(error));
      } finally {
        setSettingsLoading(false);
      }
    },
    [automationToken]
  );

  const loadManagedWatchlist = useCallback(
    async (tokenOverride?: string) => {
      const token = (tokenOverride ?? automationToken).trim();
      if (!token) {
        setWatchlistError("Enter an automation token to load managed watchlist.");
        return;
      }

      setWatchlistLoading(true);
      setWatchlistError("");
      try {
        const response = await fetch("/api/automation/watchlist", {
          method: "GET",
          cache: "no-store",
          headers: {
            authorization: `Bearer ${token}`,
          },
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
      } catch (error) {
        setWatchlistError(error instanceof Error ? error.message : String(error));
      } finally {
        setWatchlistLoading(false);
      }
    },
    [automationToken]
  );

  const saveAutomationSettings = useCallback(async () => {
    const token = automationToken.trim();
    if (!token) {
      setSettingsError("Enter an automation token to save settings.");
      setSettingsStatus("");
      return;
    }
    if (!settingsDraft) {
      setSettingsError("Load settings before saving.");
      setSettingsStatus("");
      return;
    }

    let pollIntervalMinutes = 0;
    let defaultBatchSize = 0;
    let defaultMaxPostsPerAuthor = 0;
    let defaultTopK = 0;
    let responseTones: string[] = [];
    try {
      pollIntervalMinutes = parseRequiredInteger(
        pollIntervalInput,
        "Poll Interval (minutes)",
        1,
        1440
      );
      defaultBatchSize = parseRequiredInteger(batchSizeInput, "Batch Size", 1, 20);
      defaultMaxPostsPerAuthor = parseRequiredInteger(maxPostsInput, "Max Posts / Author", 1, 100);
      defaultTopK = parseRequiredInteger(topKInput, "Soofi Context Matches (Top K)", 1, 20);
      responseTones = parseRequiredToneList(responseTonesInput);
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
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          pollIntervalMinutes,
          defaultBatchSize,
          defaultMaxPostsPerAuthor,
          defaultTopK,
          modelId: settingsDraft.modelId,
          draftSystemPrompt: settingsDraft.draftSystemPrompt,
          draftPromptTemplate: settingsDraft.draftPromptTemplate,
          responseTones,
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
      setTopKInput(String(updated.defaultTopK));
      setResponseTonesInput((updated.responseTones || []).join("\n"));
      setSettingsStatus(
        `Saved settings at ${formatDateTime(updated.updatedAt || new Date().toISOString())}.`
      );
      try {
        window.localStorage.setItem("automationSettingsToken", token);
      } catch {
        // ignore localStorage access issues
      }
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : String(error));
    } finally {
      setSettingsSaving(false);
    }
  }, [
    automationToken,
    settingsDraft,
    pollIntervalInput,
    batchSizeInput,
    maxPostsInput,
    topKInput,
    responseTonesInput,
  ]);

  const addAuthorAndIngest = useCallback(async () => {
    const token = automationToken.trim();
    const author = addAuthorName.trim();
    const handle = normalizeHandleInput(addAuthorHandle);
    const company = addAuthorCompany.trim();

    if (!token) {
      setWatchlistError("Enter an automation token before adding an author.");
      return;
    }
    if (!author) {
      setWatchlistError("Author name is required.");
      return;
    }
    if (!handle) {
      setWatchlistError("X handle is required.");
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
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ author, handle, company }),
      });
      const watchlistPayload = await watchlistResponse.json().catch(() => ({}));
      if (!watchlistResponse.ok) {
        const message =
          typeof watchlistPayload?.message === "string"
            ? watchlistPayload.message
            : `Failed to add author (HTTP ${watchlistResponse.status})`;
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
        headers: {
          authorization: `Bearer ${token}`,
        },
      });
      const monitorPayload = await monitorResponse.json().catch(() => ({}));
      if (!monitorResponse.ok) {
        const message =
          typeof monitorPayload?.message === "string"
            ? monitorPayload.message
            : `Failed to ingest author posts (HTTP ${monitorResponse.status})`;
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
        `Added @${handle}. Fetched ${processedAuthor?.fetchedPosts ?? 0}, new ${
          processedAuthor?.newPostsDetected ?? 0
        }, processed ${(processedAuthor?.processedPosts || []).length}.`
      );
      setAddAuthorName("");
      setAddAuthorHandle("");
      setAddAuthorCompany("");
    } catch (error) {
      setWatchlistError(error instanceof Error ? error.message : String(error));
    } finally {
      setAddAuthorSubmitting(false);
    }
  }, [automationToken, addAuthorName, addAuthorHandle, addAuthorCompany, addAuthorPostsInput]);

  const fallbackTab = useMemo<ReportTab>(() => {
    if (initialTab === "replies") return "soofiResponses";
    if (initialTab === "polling") return "pollingRuns";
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

  useEffect(() => {
    if (activeTab !== "pollingRuns") return;
    if (!showAutomationSettings) return;
    if (!automationToken.trim()) return;
    if (settingsDraft || settingsLoading) return;
    void loadAutomationSettings();
  }, [
    activeTab,
    showAutomationSettings,
    automationToken,
    loadAutomationSettings,
    settingsDraft,
    settingsLoading,
  ]);

  useEffect(() => {
    if (activeTab !== "authors") return;
    const token = automationToken.trim();
    if (!token) return;
    if (watchlistLoading) return;
    if (watchlistAutoLoadedToken === token) return;
    setWatchlistAutoLoadedToken(token);
    void loadManagedWatchlist(token);
  }, [
    activeTab,
    automationToken,
    watchlistLoading,
    watchlistAutoLoadedToken,
    loadManagedWatchlist,
  ]);

  function handleSort(nextKey: SortKey) {
    if (sortKey === nextKey) {
      setDescending((previous) => !previous);
      return;
    }

    setSortKey(nextKey);
    setDescending(nextKey === "uniqueSources" || nextKey === "dateRange");
  }

  function sortIcon(key: SortKey): string {
    if (sortKey !== key) return "↕";
    return descending ? "↓" : "↑";
  }

  const normalizedQuery = query.trim().toLowerCase();

  const filtered = useMemo(() => {
    const rows = authorRows.filter((row) => {
      if (hideSynthetic && /test|temporal|deploy/i.test(row.author)) {
        return false;
      }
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
      return (a[sortKey] - b[sortKey]) * dir;
    });

    return rows;
  }, [authorRows, normalizedQuery, sortKey, descending, hideSynthetic]);

  const visibleTotals = useMemo(
    () => ({
      authors: filtered.length,
      uniqueSources: filtered.reduce((sum, row) => sum + row.uniqueSources, 0),
    }),
    [filtered]
  );

  const replyRows = useMemo(() => {
    if (!repliesReport?.replies?.length) return [];
    const rows = repliesReport.replies
      .map((row) => {
        const resolvedKnownAuthor =
          row.knownAuthor ||
          KNOWN_AUTHOR_BY_HANDLE[row.handle.toLowerCase()] ||
          `@${row.handle}`;
        return { ...row, resolvedKnownAuthor };
      })
      .filter((row) => {
        if (!normalizedQuery) return true;
        return (
          row.handle.toLowerCase().includes(normalizedQuery) ||
          row.resolvedKnownAuthor.toLowerCase().includes(normalizedQuery)
        );
      });
    return [...rows].sort((a, b) => {
      const dateCompare = (b.lastReplyDate || "").localeCompare(a.lastReplyDate || "");
      if (dateCompare !== 0) return dateCompare;
      if (b.replyRecords !== a.replyRecords) return b.replyRecords - a.replyRecords;
      return a.handle.localeCompare(b.handle);
    });
  }, [repliesReport, normalizedQuery]);

  const monitorRunRows = useMemo(() => {
    if (!monitorRunsReport?.runs?.length) return [];
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const rows = monitorRunsReport.runs.filter((run) => {
      if (!showAllPollingRuns) {
        const startedAtTs = Date.parse(run.startedAt || "");
        if (!Number.isFinite(startedAtTs) || startedAtTs < cutoff) {
          return false;
        }
      }

      if (!normalizedQuery) return true;
      const haystack = [
        run.startedAt,
        run.finishedAt,
        run.runBlobPath || "",
        run.runBlobUrl || "",
        run.stateBlobPath || "",
        run.error || "",
        ...(run.authorErrors?.map((entry) => `${entry.author} ${entry.handle} ${entry.error}`) || []),
        run.dryRun ? "dry-run" : "live",
        run.backfill ? "backfill" : "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });

    return [...rows].sort((a, b) => (b.startedAt || "").localeCompare(a.startedAt || ""));
  }, [monitorRunsReport, normalizedQuery, showAllPollingRuns]);

  const pollingTotals = useMemo(() => {
    return {
      runs: monitorRunRows.length,
      runsWithErrors: monitorRunRows.filter(
        (run) => Boolean(run.error) || run.authorsWithErrors > 0
      ).length,
      fetchedPosts: monitorRunRows.reduce((sum, run) => sum + run.fetchedPosts, 0),
      newPostsDetected: monitorRunRows.reduce((sum, run) => sum + run.newPostsDetected, 0),
      asanaCreated: monitorRunRows.reduce((sum, run) => sum + run.asanaCreated, 0),
    };
  }, [monitorRunRows]);

  const metrics = useMemo(() => {
    if (activeTab === "soofiResponses" && repliesReport) {
      return [
        { label: `${repliesReport.author} Reply Targets`, value: repliesReport.totals.uniqueReplyTargets },
        { label: "Reply-style Posts", value: repliesReport.totals.replyStyleRecords },
        { label: "Scanned Records", value: repliesReport.totals.scannedRecords },
      ];
    }

    if (activeTab === "pollingRuns" && monitorRunsReport) {
      return [
        { label: "Polling Runs", value: pollingTotals.runs },
        { label: "Runs With Errors", value: pollingTotals.runsWithErrors },
        { label: "Fetched Posts", value: pollingTotals.fetchedPosts },
        { label: "New Posts Detected", value: pollingTotals.newPostsDetected },
        { label: "Asana Tasks Created", value: pollingTotals.asanaCreated },
      ];
    }

    return [
      { label: "Authors", value: visibleTotals.authors },
      { label: "Unique Sources", value: visibleTotals.uniqueSources },
    ];
  }, [
    activeTab,
    monitorRunsReport,
    pollingTotals.asanaCreated,
    pollingTotals.fetchedPosts,
    pollingTotals.newPostsDetected,
    pollingTotals.runs,
    pollingTotals.runsWithErrors,
    repliesReport,
    visibleTotals.authors,
    visibleTotals.uniqueSources,
  ]);

  const searchLabel =
    activeTab === "pollingRuns"
      ? "Search run logs"
      : activeTab === "soofiResponses"
        ? "Search handles/authors"
        : "Search author/company";

  const searchPlaceholder =
    activeTab === "pollingRuns"
      ? "e.g. 2026-03-07, dry-run, automation/x-monitor-runs"
      : activeTab === "soofiResponses"
        ? "e.g. vitalikbuterin, Chris Dixon"
        : "e.g. Chris Dixon, @vitalikbuterin, a16z";

  return (
    <div className={styles.content}>
      <section className={styles.controlsRow}>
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
        <label className={styles.themeControl}>
          Theme
          <select
            value={themeMode}
            onChange={(event) => setThemeMode(event.target.value as ThemeMode)}
          >
            <option value="auto">Auto</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <div className={styles.tabBar}>
          <Link
            href={tabToPath("authors")}
            className={`${styles.tabButton} ${
              activeTab === "authors" ? styles.tabButtonActive : ""
            }`}
          >
            Authors in RAG
          </Link>
          {repliesReport ? (
            <Link
              href={tabToPath("soofiResponses")}
              className={`${styles.tabButton} ${
                activeTab === "soofiResponses" ? styles.tabButtonActive : ""
              }`}
            >
              Soofi Replies
            </Link>
          ) : null}
          {monitorRunsReport ? (
            <Link
              href={tabToPath("pollingRuns")}
              className={`${styles.tabButton} ${
                activeTab === "pollingRuns" ? styles.tabButtonActive : ""
              }`}
            >
              Polling Runs
            </Link>
          ) : null}
        </div>
      </section>

      <section className={styles.metrics}>
        {metrics.map((metric) => (
          <article key={metric.label}>
            <h2>{metric.label}</h2>
            <p>{metric.value}</p>
          </article>
        ))}
      </section>

      {activeTab === "soofiResponses" && repliesReport ? (
        <section className={styles.replySection}>
          <div className={styles.replyTableWrap}>
            <table className={styles.replyTable}>
              <thead>
                <tr>
                  <th>Handle</th>
                  <th>Known Author</th>
                  <th>Replies</th>
                  <th>Date Range</th>
                  <th>All Replies</th>
                </tr>
              </thead>
              <tbody>
                {replyRows.map((row) => {
                  const knownAuthorHandle =
                    AUTHOR_X_HANDLES[row.resolvedKnownAuthor] ||
                    COMPANY_X_HANDLES[row.resolvedKnownAuthor.toLowerCase()] ||
                    "";
                  return (
                    <tr key={row.handle}>
                      <td>
                        <a
                          className={styles.xLink}
                          href={`https://x.com/${row.handle}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          @{row.handle}
                        </a>
                      </td>
                      <td>
                        {knownAuthorHandle ? (
                          <a
                            className={styles.xLink}
                            href={`https://x.com/${knownAuthorHandle}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {row.resolvedKnownAuthor}
                          </a>
                        ) : (
                          row.resolvedKnownAuthor
                        )}
                      </td>
                      <td>{row.replyRecords}</td>
                      <td>
                        {formatDate(row.firstReplyDate)} to {formatDate(row.lastReplyDate)}
                      </td>
                      <td>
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
        </section>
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
            <button
              type="button"
              className={styles.settingsToggleButton}
              onClick={() => setShowAutomationSettings((previous) => !previous)}
            >
              {showAutomationSettings ? "Hide automation settings" : "Show automation settings"}
            </button>
          </div>
          {showAutomationSettings ? (
            <section className={styles.settingsCard}>
              <h3>Automation Settings</h3>
              <p className={styles.settingsHint}>
                Configure polling cadence and how posts are compared to Soofi context for drafted
                replies.
              </p>
              <label>
                Automation Token
                <input
                  type="password"
                  value={automationToken}
                  onChange={(event) => setAutomationToken(event.target.value)}
                  placeholder="AUTOMATION_TRIGGER_TOKEN or CRON_SECRET"
                />
              </label>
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
                    !topKInput.trim() ||
                    !responseTonesInput.trim()
                  }
                >
                  {settingsSaving ? "Saving..." : "Save Settings"}
                </button>
              </div>
              {settingsError ? <p className={styles.settingsError}>{settingsError}</p> : null}
              {settingsStatus ? <p className={styles.settingsStatus}>{settingsStatus}</p> : null}
              {settingsDraft ? (
                <>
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
                      Soofi Context Matches (Top K)
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={topKInput}
                        onChange={(event) => setTopKInput(event.target.value)}
                      />
                    </label>
                  </div>
                  <label>
                    Draft Model
                    <input
                      type="text"
                      value={settingsDraft.modelId}
                      onChange={(event) =>
                        setSettingsDraft({
                          ...settingsDraft,
                          modelId: event.target.value,
                        })
                      }
                      placeholder="openai/gpt-4.1-mini"
                    />
                  </label>
                  <label>
                    System Prompt
                    <textarea
                      rows={4}
                      value={settingsDraft.draftSystemPrompt}
                      onChange={(event) =>
                        setSettingsDraft({
                          ...settingsDraft,
                          draftSystemPrompt: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label>
                    Comparison + Draft Prompt Template
                    <textarea
                      rows={11}
                      value={settingsDraft.draftPromptTemplate}
                      onChange={(event) =>
                        setSettingsDraft({
                          ...settingsDraft,
                          draftPromptTemplate: event.target.value,
                        })
                      }
                    />
                  </label>
                  <label>
                    Response Tone Subtasks (3-5, one per line)
                    <textarea
                      rows={6}
                      value={responseTonesInput}
                      onChange={(event) => setResponseTonesInput(event.target.value)}
                      placeholder={
                        "agree\nagree and clarify\nagree and provide practical example from Soofi's perspective\ndisagree\nother"
                      }
                    />
                  </label>
                  <p className={styles.settingsHint}>
                    Template placeholders: {"{{targetAuthor}}"}, {"{{targetHandle}}"},{" "}
                    {"{{targetPostUrl}}"}, {"{{targetPostText}}"}, {"{{contextBlock}}"}.
                  </p>
                </>
              ) : null}
            </section>
          ) : null}
          <div className={styles.pollingTableWrap}>
            <table className={styles.pollingTable}>
              <thead>
                <tr>
                  <th>Started At (UTC)</th>
                  <th>Duration</th>
                  <th>Authors</th>
                  <th>Fetched</th>
                  <th>New</th>
                  <th>Processed</th>
                  <th>Ingested</th>
                  <th>Asana</th>
                  <th>Mode</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {monitorRunRows.map((run, index) => {
                  const mode = run.dryRun ? "dry-run" : run.backfill ? "backfill" : "live";
                  const hasErrors = Boolean(run.error) || run.authorsWithErrors > 0;
                  const errorRows = run.authorErrors || [];
                  return (
                    <tr key={run.runBlobPath || run.startedAt || String(index)}>
                      <td className={styles.mono}>{formatDateTime(run.startedAt)}</td>
                      <td>{formatDurationMs(run.durationMs)}</td>
                      <td>{formatPollingValue(run.processedAuthorCount)}</td>
                      <td>{formatPollingValue(run.fetchedPosts)}</td>
                      <td>{formatPollingValue(run.newPostsDetected)}</td>
                      <td>{formatPollingValue(run.processedPosts)}</td>
                      <td>{formatPollingValue(run.ingestedToRag)}</td>
                      <td>{formatPollingValue(run.asanaCreated)}</td>
                      <td>{mode}</td>
                      <td>
                        {hasErrors ? (
                          <details className={styles.errorDetails}>
                            <summary>
                              errors ({run.authorsWithErrors || (run.error ? 1 : 0)})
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
                            {run.runBlobPath ? (
                              <p className={styles.errorFootnote}>Run blob: {run.runBlobPath}</p>
                            ) : null}
                          </details>
                        ) : (
                          "ok"
                        )}
                      </td>
                    </tr>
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
          <section className={styles.controls}>
            <label className={styles.toggle}>
              <input
                type="checkbox"
                checked={hideSynthetic}
                onChange={(event) => setHideSynthetic(event.target.checked)}
              />
              Hide test/synthetic authors
            </label>
            <div className={styles.settingsActions}>
              <button
                type="button"
                className={styles.settingsToggleButton}
                onClick={() => setShowAddAuthorSettings((previous) => !previous)}
              >
                {showAddAuthorSettings ? "Hide Add Author X Account" : "Show Add Author X Account"}
              </button>
            </div>
          </section>

          {showAddAuthorSettings ? (
            <section className={styles.settingsCard}>
              <h3>Add Author X Account</h3>
              <p className={styles.settingsHint}>
                Add a custom author to the polling watchlist and ingest their latest posts into RAG.
              </p>
              <label>
                Automation Token
                <input
                  type="password"
                  value={automationToken}
                  onChange={(event) => setAutomationToken(event.target.value)}
                  placeholder="AUTOMATION_TRIGGER_TOKEN or CRON_SECRET"
                />
              </label>
              <p className={styles.settingsHint}>
                Watchlist loads automatically when a valid automation token is present.
              </p>
              {watchlistError ? <p className={styles.settingsError}>{watchlistError}</p> : null}
              {addAuthorStatus ? <p className={styles.settingsStatus}>{addAuthorStatus}</p> : null}
              <div className={styles.settingsGrid}>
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
                  {addAuthorSubmitting ? "Adding..." : "Add Author + Ingest"}
                </button>
              </div>
              <p className={styles.settingsHint}>Managed custom authors: {managedWatchAuthors.length}</p>
              {managedWatchAuthors.length > 0 ? (
                <div className={styles.watchlistPills}>
                  {managedWatchAuthors.map((row) => (
                    <span key={row.handle} className={styles.watchlistPill}>
                      @{row.handle} - {row.author}
                    </span>
                  ))}
                </div>
              ) : (
                <p className={styles.settingsHint}>No custom authors added yet.</p>
              )}
            </section>
          ) : null}

          <section className={styles.tableWrap}>
            <div className={styles.tableToolbar}>
              <button
                className={styles.exportButton}
                onClick={() => downloadCsv(filtered)}
                type="button"
                aria-label="Export CSV"
                title="Export CSV"
              >
                <span aria-hidden="true">⤓</span>
                <span className={styles.srOnly}>Export CSV</span>
              </button>
            </div>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("author")}
                      type="button"
                    >
                      Author
                      <span className={styles.sortIcon}>{sortIcon("author")}</span>
                    </button>
                  </th>
                  <th>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("company")}
                      type="button"
                    >
                      Company
                      <span className={styles.sortIcon}>{sortIcon("company")}</span>
                    </button>
                  </th>
                  <th>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("uniqueSources")}
                      type="button"
                    >
                      Unique Sources
                      <span className={styles.sortIcon}>{sortIcon("uniqueSources")}</span>
                    </button>
                  </th>
                  <th>
                    <button
                      className={styles.sortButton}
                      onClick={() => handleSort("dateRange")}
                      type="button"
                    >
                      Date Range
                      <span className={styles.sortIcon}>{sortIcon("dateRange")}</span>
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const authorType = getAuthorType(row);
                  const authorTypeLabel =
                    authorType === "company" ? "Company account" : "Person account";
                  const authorHandle =
                    AUTHOR_X_HANDLES[row.author] || managedHandleByAuthor[row.author.toLowerCase()] || "";
                  return (
                    <tr key={row.author}>
                      <td>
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
                          {authorHandle ? (
                            <a
                              className={styles.xLink}
                              href={`https://x.com/${authorHandle}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {row.author}
                            </a>
                          ) : (
                            row.author
                          )}
                        </span>
                      </td>
                      <td>
                        {row.companies.length > 0 ? (
                          row.companies.map((company, index) => {
                            const handle = COMPANY_X_HANDLES[company.toLowerCase()] || "";
                            const key = `${row.author}-${company}-${index}`;
                            return (
                              <span key={key}>
                                {index > 0 ? ", " : ""}
                                {handle ? (
                                  <a
                                    className={styles.xLink}
                                    href={`https://x.com/${handle}`}
                                    target="_blank"
                                    rel="noreferrer"
                                  >
                                    {company}
                                  </a>
                                ) : (
                                  company
                                )}
                              </span>
                            );
                          })
                        ) : (
                          "-"
                        )}
                      </td>
                      <td>{row.uniqueSources}</td>
                      <td>
                        {formatDate(getDateFrom(row))} to {formatDate(getDateTo(row))}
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
