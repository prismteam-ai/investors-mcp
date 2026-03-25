import type { ReportRouteTab } from "./render-page";
import styles from "./reporting-dashboard.module.css";

function searchLabel(tab: ReportRouteTab): string {
  if (tab === "replies") return "Search handles/authors";
  if (tab === "polling") return "Search run logs";
  return "Search author/company";
}

function metricLabels(tab: ReportRouteTab): string[] {
  if (tab === "replies") {
    return ["Soofi Safavi Reply Targets", "Reply-style Posts", "Scanned Records"];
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
      "Started At (Local)",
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
  return [
    "Author",
    "Company",
    "Unique Sources",
    "Centroid Status",
    "Similarity to Soofi",
    "Date Range",
    "Manage",
  ];
}

export function ReportingDashboardSkeleton({ initialTab }: { initialTab: ReportRouteTab }) {
  const labels = metricLabels(initialTab);
  const headers = tableHeaders(initialTab);
  const skeletonRowCount = 25;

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
        <label>
          {searchLabel(initialTab)}
          <div className={`${styles.skeletonField} ${styles.skeletonPulse}`} />
        </label>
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
        </div>
      </section>

      <section className={styles.metrics}>
        {labels.map((label) => (
          <article key={label}>
            <h2>{label}</h2>
            <p className={`${metricSkeletonClass(label)} ${styles.skeletonPulse}`} />
          </article>
        ))}
      </section>

      {initialTab === "authors" ? (
        <section className={styles.controls}>
          <div className={styles.settingsActions}>
            <button type="button" className={styles.settingsToggleButton}>
              Show Add Author X Account
            </button>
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
          <button type="button" className={styles.settingsToggleButton}>
            Show automation settings
          </button>
        </section>
      ) : null}

      <section className={styles.tableWrap}>
        <table className={styles.table}>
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
