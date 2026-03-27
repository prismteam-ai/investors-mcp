import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { AUTH_ALLOWED_GOOGLE_DOMAIN } from "@/lib/auth";
import { authOptions } from "@/lib/auth";
import { SignInButton } from "./sign-in-button";
import styles from "./sign-in-page.module.css";

function normalizeCallbackUrl(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  const normalized = String(raw || "").trim();
  if (!normalized.startsWith("/")) return "/authors";
  if (normalized.startsWith("//")) return "/authors";
  return normalized;
}

function errorMessageFor(error: string | string[] | undefined): string {
  const raw = Array.isArray(error) ? error[0] : error;
  const value = String(raw || "").trim();
  if (!value) return "";
  if (value === "AccessDenied") {
    return `Only Google Workspace users from @${AUTH_ALLOWED_GOOGLE_DOMAIN} can access this dashboard.`;
  }
  return "Sign-in failed. Try again with your Elephant Labs Google account.";
}

export default async function SignInPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getServerSession(authOptions);
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const callbackUrl = normalizeCallbackUrl(resolvedSearchParams?.callbackUrl);
  if (session?.user?.email) {
    redirect(callbackUrl);
  }

  const errorMessage = errorMessageFor(resolvedSearchParams?.error);

  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <div className={styles.brand}>
          <div className={styles.brandMark} aria-hidden="true">
            EL
          </div>
          <p className={styles.brandName}>Elephant x Investors MCP</p>
        </div>
        <p className={styles.kicker}>Sign in with Google</p>
        <h1 className={styles.title}>Sign in</h1>
        <p className={styles.copy}>
          Use your Google account to continue to{" "}
          <span className={styles.appName}>Investors RAG Reporting</span>.
        </p>
        {errorMessage ? <p className={styles.error}>{errorMessage}</p> : null}
        <div className={styles.actions}>
          <SignInButton callbackUrl={callbackUrl} />
          <p className={styles.note}>
            Only Google Workspace accounts from{" "}
            <span className={styles.domain}>@{AUTH_ALLOWED_GOOGLE_DOMAIN}</span> can access this
            dashboard.
          </p>
        </div>
      </section>
    </main>
  );
}
