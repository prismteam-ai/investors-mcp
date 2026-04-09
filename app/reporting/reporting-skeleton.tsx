import type { ReportRouteTab } from "./render-page";
import styles from "./reporting-dashboard.module.css";

function searchLabel(tab: ReportRouteTab): string {
  if (tab === "replies") return "Search handles/authors";
  if (tab === "polling") return "Search run logs";
  if (tab === "pitch") return "Search prompt versions/directives";
  if (tab === "onboarding") return "Search onboarding requirements";
  return "Search author/company";
}

function metricLabels(tab: ReportRouteTab): string[] {
  if (tab === "replies") {
    return ["Soofi Safavi Reply Targets", "Confirmed Replies", "Scanned Records"];
  }
  if (tab === "polling") {
    return [
      "Polling Runs",
      "Runs With Errors",
      "Fetched Posts",
      "Candidate New Posts",
      "Net New Posts",
      "Asana Tasks Created",
    ];
  }
  if (tab === "pitch") {
    return ["Webhook Token", "Session Persistence", "Prompt Policy Revision", "Field Policy Revision"];
  }
  if (tab === "onboarding") {
    return ["Core Readiness", "Dry Run Mode", "Adapter Coverage", "RAG Ingest"];
  }
  return ["Authors", "Unique Sources"];
}

const COMPACT_POLLING_METRIC_LABELS = new Set([
  "Polling Runs",
  "Runs With Errors",
  "Fetched Posts",
  "Candidate New Posts",
  "Net New Posts",
  "Asana Tasks Created",
]);

function tableHeaders(tab: ReportRouteTab): string[] {
  if (tab === "replies") {
    return ["Target / Known Author", "Replies", "Date Range", "All Replies"];
  }
  if (tab === "polling") {
    return [
      "Started At",
      "Duration",
      "Authors",
      "Fetched",
      "Candidate New",
      "Skipped (In RAG)",
      "Net New",
      "Ingested",
      "Asana",
      "Mode",
      "Status",
    ];
  }
  if (tab === "pitch") {
    return ["Revision", "Created At", "Summary", "Feedback Excerpt", "Directive Delta"];
  }
  if (tab === "onboarding") {
    return ["Requirement", "Status"];
  }
  return [
    "Author",
    "Company",
    "Unique Sources",
    "Similarity to Soofi",
    "Date Range",
    "Manage",
  ];
}

export function ReportingDashboardSkeleton({ initialTab }: { initialTab: ReportRouteTab }) {
  const labels = metricLabels(initialTab);
  const headers = tableHeaders(initialTab);
  const skeletonRowCount = 25;
  const metricsClassName = initialTab === "replies" ? styles.replyMetrics : styles.metrics;
  const tableClassName =
    initialTab === "authors"
      ? `${styles.table} ${styles.authorsTable}`
      : initialTab === "replies"
        ? styles.replyTable
        : initialTab === "polling"
          ? styles.pollingTable
          : styles.pitchPolicyTable;

  function skeletonSizeClass(rowIndex: number, columnIndex: number): string {
    const selector = (rowIndex + columnIndex) % 4;
    if (selector === 0) return styles.skeletonCellSm;
    if (selector === 1) return styles.skeletonCellMd;
    if (selector === 2) return styles.skeletonCellLg;
    return styles.skeletonCellMd;
  }

  function metricSkeletonClass(label: string): string {
    if (initialTab === "polling" && COMPACT_POLLING_METRIC_LABELS.has(label)) {
      return styles.skeletonMetricCompact;
    }
    return styles.skeletonMetric;
  }

  return (
    <div className={styles.content} aria-busy="true" aria-live="polite">
      <section className={styles.controlsRow}>
        <div className={styles.tabBar} aria-label="Sections">
          <span
            className={`${styles.tabButton} ${
              initialTab === "authors" ? styles.tabButtonActive : ""
            }`}
          >
            Authors in RAG
          </span>
          <span
            className={`${styles.tabButton} ${
              initialTab === "replies" ? styles.tabButtonActive : ""
            }`}
          >
            Soofi Replies
          </span>
          <span
            className={`${styles.tabButton} ${
              initialTab === "polling" ? styles.tabButtonActive : ""
            }`}
          >
            Polling Runs
          </span>
          <span
            className={`${styles.tabButton} ${
              initialTab === "pitch" ? styles.tabButtonActive : ""
            }`}
          >
            Pitch Agent
          </span>
          <span
            className={`${styles.tabButton} ${
              initialTab === "onboarding" ? styles.tabButtonActive : ""
            }`}
          >
            Onboarding Agent
          </span>
        </div>
        <label>
          {searchLabel(initialTab)}
          <div className={`${styles.skeletonField} ${styles.skeletonPulse}`} />
        </label>
      </section>

      <section className={metricsClassName}>
        {labels.map((label) => (
          <article key={label}>
            <h2>{label}</h2>
            <p className={`${metricSkeletonClass(label)} ${styles.skeletonPulse}`} />
          </article>
        ))}
      </section>

      {initialTab === "replies" ? (
        <section className={styles.replySection}>
          <div className={styles.replyPanel}>
            <h3 className={styles.replyPanelTitle}>Daily Activity</h3>
            <div className={styles.replyActivityShell}>
              <div className={styles.replyDateControls}>
                <div className={`${styles.skeletonButton} ${styles.skeletonPulse}`} />
                <div className={`${styles.skeletonField} ${styles.skeletonPulse}`} />
                <div className={`${styles.skeletonButton} ${styles.skeletonPulse}`} />
              </div>
              <div className={`${styles.replyActivityGraphSkeleton} ${styles.skeletonPulse}`} />
              <div className={styles.replyActivityCards}>
                {["Posts", "Replies"].map((label) => (
                  <article key={label} className={styles.replyActivityCard}>
                    <h4>{label}</h4>
                    <p className={`${styles.skeletonMetricCompact} ${styles.skeletonPulse}`} />
                  </article>
                ))}
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {initialTab === "polling" ? (
        <section className={styles.pollingControls}>
          <label className={styles.toggle}>
            <input type="checkbox" disabled />
            Show all history
          </label>
          <p className={styles.pollingWindowNote}>Defaulting to last 24 hours.</p>
        </section>
      ) : null}

      <section className={styles.tableWrap}>
        <table className={tableClassName}>
          <thead>
            <tr>
              {headers.map((header) => (
                <th key={header}>{header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: skeletonRowCount }).map((_, rowIndex) => (
              <tr key={rowIndex}>
                {headers.map((header, columnIndex) => (
                  <td key={`${header}-${rowIndex}`}>
                    <div
                      className={`${styles.skeletonCell} ${skeletonSizeClass(
                        rowIndex,
                        columnIndex
                      )} ${styles.skeletonPulse}`}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
