import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import styles from "@/app/reporting/reporting-layout.module.css";
import { authOptions, isAllowedGoogleAccount } from "@/lib/auth";
import { HeroThemeToggle } from "./hero-theme-toggle";

export default async function ReportingShellLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession(authOptions);
  const email = String(session?.user?.email || "").trim().toLowerCase();
  const hostedDomain = String(
    (session as typeof session & { hostedDomain?: string })?.hostedDomain || ""
  )
    .trim()
    .toLowerCase();
  if (!isAllowedGoogleAccount({ email, hd: hostedDomain })) {
    redirect("/sign-in?callbackUrl=/authors");
  }

  return (
    <main className={styles.page}>
      <header className={styles.hero}>
        <div className={styles.heroMark}>
          <HeroThemeToggle email={email} />
        </div>
        <p className={styles.kicker}>Elephant x Investors MCP</p>
        <h1 className={styles.title}>RAG Coverage Dashboard</h1>
        <p className={styles.subtitle}>Authors, replies, and polling visibility in one view.</p>
      </header>
      {children}
    </main>
  );
}
