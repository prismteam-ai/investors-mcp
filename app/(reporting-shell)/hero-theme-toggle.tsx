"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import styles from "@/app/reporting/reporting-layout.module.css";

type ThemeMode = "auto" | "light" | "dark";

function readStoredTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem("reportingThemeMode");
    if (stored === "light" || stored === "dark" || stored === "auto") return stored;
  } catch {
    // ignore
  }
  return "auto";
}

function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === "auto") {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = mode;
  }

  try {
    window.localStorage.setItem("reportingThemeMode", mode);
  } catch {
    // ignore
  }
}

export function HeroThemeToggle() {
  const [themeMode, setThemeMode] = useState<ThemeMode>("auto");
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const initial = readStoredTheme();
    setThemeMode(initial);
    applyTheme(initial);
  }, []);

  useEffect(() => {
    function onDocumentPointerDown(event: MouseEvent | TouchEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (!containerRef.current) return;
      if (containerRef.current.contains(target)) return;
      setIsOpen(false);
    }

    function onDocumentKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    }

    document.addEventListener("mousedown", onDocumentPointerDown);
    document.addEventListener("touchstart", onDocumentPointerDown);
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocumentPointerDown);
      document.removeEventListener("touchstart", onDocumentPointerDown);
      document.removeEventListener("keydown", onDocumentKeyDown);
    };
  }, []);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeMode(mode);
    applyTheme(mode);
    setIsOpen(false);
  }, []);

  return (
    <div className={styles.heroThemeControl} ref={containerRef}>
      <button
        type="button"
        className={styles.heroMarkButton}
        onClick={() => setIsOpen((previous) => !previous)}
        aria-label="Open appearance settings"
        title="Appearance settings"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
      >
        <Image
          className={styles.heroMarkIcon}
          src="/elephant-mark.svg"
          alt=""
          width={28}
          height={28}
        />
        <span className={styles.heroMarkSettingsOverlay} aria-hidden="true">
          {"\u2699"}
        </span>
      </button>
      {isOpen ? (
        <div className={styles.heroThemePopup} role="dialog" aria-label="Appearance settings">
          <p className={styles.heroThemeHeading}>Theme</p>
          <div className={styles.heroThemeOptions}>
            {[
              { value: "auto" as ThemeMode, label: "Auto" },
              { value: "light" as ThemeMode, label: "Light" },
              { value: "dark" as ThemeMode, label: "Dark" },
            ].map((option) => (
              <button
                key={option.value}
                type="button"
                className={`${styles.heroThemeOption} ${
                  themeMode === option.value ? styles.heroThemeOptionActive : ""
                }`}
                onClick={() => setTheme(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
