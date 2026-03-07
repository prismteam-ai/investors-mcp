import type { ReportRouteTab } from "./render-page";
import styles from "./reporting-dashboard.module.css";

function tabLabel(tab: ReportRouteTab): string {
  if (tab === "replies") return "Soofi Replies";
  if (tab === "polling") return "Polling Runs";
  return "Authors in RAG";
}

export function ReportingDashboardSkeleton({ initialTab }: { initialTab: ReportRouteTab }) {
  return (
    <div className={styles.content} aria-busy="true" aria-live="polite">
      <section className={styles.controlsRow}>
        <label>
          Loading
          <div className={`${styles.skeletonField} ${styles.skeletonPulse}`} />
        </label>
        <label className={styles.themeControl}>
          Theme
          <div className={`${styles.skeletonField} ${styles.skeletonPulse}`} />
        </label>
        <div className={styles.tabBar} aria-label="Sections">
          <span className={styles.tabButton}>Authors in RAG</span>
          <span className={styles.tabButton}>Soofi Replies</span>
          <span className={styles.tabButton}>Polling Runs</span>
        </div>
      </section>

      <section className={styles.metrics}>
        <article>
          <h2>{tabLabel(initialTab)}</h2>
          <p className={`${styles.skeletonMetric} ${styles.skeletonPulse}`} />
        </article>
        <article>
          <h2>Loading</h2>
          <p className={`${styles.skeletonMetric} ${styles.skeletonPulse}`} />
        </article>
      </section>

      <section className={styles.tableWrap}>
        <div className={`${styles.skeletonRow} ${styles.skeletonPulse}`} />
        <div className={`${styles.skeletonRow} ${styles.skeletonPulse}`} />
        <div className={`${styles.skeletonRow} ${styles.skeletonPulse}`} />
        <div className={`${styles.skeletonRow} ${styles.skeletonPulse}`} />
      </section>
    </div>
  );
}
