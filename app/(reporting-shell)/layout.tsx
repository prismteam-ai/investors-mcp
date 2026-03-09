import type { ReactNode } from "react";
import styles from "@/app/reporting/reporting-layout.module.css";
import { HeroThemeToggle } from "./hero-theme-toggle";

export default function ReportingShellLayout({ children }: { children: ReactNode }) {
  return (
    <main className={styles.page}>
      <header className={styles.hero}>
        <div className={styles.heroMark}>
          <HeroThemeToggle />
        </div>
        <p className={styles.kicker}>Elephant x Investors MCP</p>
        <h1 className={styles.title}>RAG Coverage Dashboard</h1>
        <p className={styles.subtitle}>Authors, replies, and polling visibility in one view.</p>
      </header>
      {children}
    </main>
  );
}
