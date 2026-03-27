"use client";

import { signIn } from "next-auth/react";
import styles from "./sign-in-page.module.css";

export function SignInButton({ callbackUrl }: { callbackUrl: string }) {
  return (
    <button
      type="button"
      className={styles.button}
      onClick={() => void signIn("google", { callbackUrl })}
    >
      <span className={styles.buttonIcon} aria-hidden="true">
        <svg viewBox="0 0 18 18" role="presentation">
          <path
            fill="#4285F4"
            d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.9c1.7-1.56 2.7-3.87 2.7-6.62Z"
          />
          <path
            fill="#34A853"
            d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.9-2.26c-.8.54-1.82.86-3.06.86-2.35 0-4.34-1.58-5.05-3.7H.96v2.33A9 9 0 0 0 9 18Z"
          />
          <path
            fill="#FBBC05"
            d="M3.95 10.72A5.41 5.41 0 0 1 3.66 9c0-.6.1-1.18.3-1.72V4.95H.96a9 9 0 0 0 0 8.1l2.99-2.33Z"
          />
          <path
            fill="#EA4335"
            d="M9 3.58c1.32 0 2.5.45 3.42 1.32l2.56-2.56C13.46.92 11.42 0 9 0A9 9 0 0 0 .96 4.95l2.99 2.33c.71-2.12 2.7-3.7 5.05-3.7Z"
          />
        </svg>
      </span>
      <span>Continue with Google</span>
    </button>
  );
}
