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
      Continue With Google
    </button>
  );
}
