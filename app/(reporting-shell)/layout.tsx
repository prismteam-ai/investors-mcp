import type { ReactNode } from "react";
import Image from "next/image";
import styles from "@/app/reporting/reporting-layout.module.css";

export default function ReportingShellLayout({ children }: { children: ReactNode }) {
  return (
    <main className={styles.page}>
      <header className={styles.hero}>
        <div className={styles.heroMark} aria-hidden="true">
          <Image src="/elephant-mark.svg" alt="" width={28} height={28} />
        </div>
        <p className={styles.kicker}>Elephant x Investors MCP</p>
        <h1 className={styles.title}>RAG Coverage Report</h1>
        <p className={styles.subtitle}>Authors, replies, and polling visibility in one dashboard.</p>
      </header>
      {children}
    </main>
  );
}
