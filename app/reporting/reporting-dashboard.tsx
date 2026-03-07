"use client";

import { useEffect, useMemo, useState } from "react";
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

function tabToPath(tab: ReportTab): string {
  if (tab === "soofiResponses") return "/replies";
  if (tab === "pollingRuns") return "/polling";
  return "/authors";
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
    const rows = report.authors.filter((row) => {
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
  }, [report.authors, normalizedQuery, sortKey, descending, hideSynthetic]);

  const visibleTotals = useMemo(
    () => ({
      authors: filtered.length,
      uniqueSources: filtered.reduce((sum, row) => sum + row.uniqueSources, 0),
    }),
    [filtered]
  );

  const replyRows = useMemo(() => {
    if (!repliesReport?.replies?.length) return [];
    const rows = repliesReport.replies.filter((row) => {
      if (!normalizedQuery) return true;
      return (
        row.handle.toLowerCase().includes(normalizedQuery) ||
        row.knownAuthor.toLowerCase().includes(normalizedQuery)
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
                  const knownAuthorHandle = row.knownAuthor
                    ? AUTHOR_X_HANDLES[row.knownAuthor] || ""
                    : "";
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
                        {row.knownAuthor ? (
                          knownAuthorHandle ? (
                            <a
                              className={styles.xLink}
                              href={`https://x.com/${knownAuthorHandle}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {row.knownAuthor}
                            </a>
                          ) : (
                            row.knownAuthor
                          )
                        ) : (
                          "-"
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
          </div>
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
                      <td>{run.processedAuthorCount}</td>
                      <td>{run.fetchedPosts}</td>
                      <td>{run.newPostsDetected}</td>
                      <td>{run.processedPosts}</td>
                      <td>{run.ingestedToRag}</td>
                      <td>{run.asanaCreated}</td>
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
          </section>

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
                          {AUTHOR_X_HANDLES[row.author] ? (
                            <a
                              className={styles.xLink}
                              href={`https://x.com/${AUTHOR_X_HANDLES[row.author]}`}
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
