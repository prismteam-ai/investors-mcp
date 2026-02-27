"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import styles from "./reporting-dashboard.module.css";

type AuthorReport = {
  author: string;
  records: number;
  uniqueSources: number;
  companies: string[];
  publishDateFrom: string;
  publishDateTo: string;
  contentCreatedAtFrom: string;
  contentCreatedAtTo: string;
  indexedAtFrom: string;
  indexedAtTo: string;
  uniquePublishDates: number;
  missingDateFields: number;
};

type IngestionReport = {
  generatedAt: string;
  prefix: string;
  totals: {
    authors: number;
    records: number;
    uniqueSources: number;
    fetchErrors: number;
  };
  authors: AuthorReport[];
};

type SortKey =
  | "author"
  | "company"
  | "uniqueSources"
  | "dateRange";
type ThemeMode = "auto" | "light" | "dark";

const AUTHOR_X_HANDLES: Record<string, string> = {
  "Alex Felix": "flexthought",
  "Ali Yahya": "alive_eth",
  "Arianna Simpson": "AriannaSimpson",
  "Alana Levin": "AlanaDLevin",
  "Breck Stodghill": "brxckinridge",
  "Chris Ahn": "ahnchrisj",
  "Chris Burniske": "cburniske",
  "Chris Dixon": "cdixon",
  "Chris Perkins": "perkinscr97",
  "Curtis Spencer": "jubos",
  "Dan Robinson": "danrobinson",
  "Dan Morehead": "dan_pantera",
  "Daniel Barabander": "dbarabander",
  "David Pakman": "pakman",
  "Diogo Monica": "diogomonica",
  "Brad Burnham": "BradUSV",
  "Einar Braathen": "einar_hb",
  "Elijah Fox": "PossibltyResult",
  "Jake Brukhman": "jbrukh",
  "Jack Longarzo": "JackLongarzo",
  "Jesse Walden": "jessewldn",
  "Joel Monegro": "jmonegro",
  "Ken Deeter": "puntium",
  "Gengmo Qi": "0xsudogm",
  "Fred Ehrsam": "FEhrsam",
  "Georgios Konstantopoulos": "gakonst",
  "Haseeb Qureshi": "hosseeb",
  "Jennifer Li": "JenniferHli",
  "Katie Haun": "katie_haun",
  "Mark Beylin": "MarkBeylin",
  "Maria Shen": "MariaShen",
  "Matt Huang": "matthuang",
  "Michael Anderson": "im_manderson",
  "Omar Kanji": "TheOneandOmsy",
  "Rob Hadick": "HadickM",
  "Reducto": "reductoai",
  "Sanat Kapur": "kapursanat",
  "Seth Ginns": "sethginns",
  "Shan Aggarwal": "shanaggarwal",
  "Shayon Sengupta": "shayonsengupta",
  "Shayon Senguptar": "shayonsengupta",
  "Soofi Safavi": "ssafavi",
  "Spencer Applebaum": "SpencerApplebau",
  "Tom Schmidt": "tomhschmidt",
  "Avichal Garg": "avichal",
  "Vance Spencer": "pythianism",
};

const COMPANY_X_HANDLES: Record<string, string> = {
  a16z: "a16z",
  paradigm: "paradigm",
  "anchorage-digital": "Anchorage",
  coinfund: "coinfund_io",
  dragonfly: "dragonfly_xyz",
  "elephant-xyz": "elephant_xyz",
  "electric-capital": "ElectricCapital",
  "haun-ventures": "haunventures",
  pantera: "PanteraCapital",
  reducto: "reductoai",
  variant: "variantfund",
};

function formatDate(value: string): string {
  if (!value) return "-";
  const date = new Date(value.length === 10 ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}

function getDateFrom(row: AuthorReport): string {
  return row.contentCreatedAtFrom || row.publishDateFrom || "";
}

function getDateTo(row: AuthorReport): string {
  return row.contentCreatedAtTo || row.publishDateTo || "";
}

function getAuthorType(row: AuthorReport): "person" | "company" {
  const normalizedAuthor = row.author.trim().toLowerCase();
  if (normalizedAuthor in COMPANY_X_HANDLES) return "company";
  if (row.companies.some((company) => company.trim().toLowerCase() === normalizedAuthor)) {
    return "company";
  }
  return "person";
}

function toCsv(rows: AuthorReport[]): string {
  const header = [
    "author",
    "records",
    "uniqueSources",
    "companies",
    "publishDateFrom",
    "publishDateTo",
    "contentCreatedAtFrom",
    "contentCreatedAtTo",
    "indexedAtFrom",
    "indexedAtTo",
    "uniquePublishDates",
    "missingDateFields",
  ];

  const escape = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const lines = [
    header.join(","),
    ...rows.map((row) =>
      [
        row.author,
        String(row.records),
        String(row.uniqueSources),
        row.companies.join(" | "),
        row.publishDateFrom,
        row.publishDateTo,
        row.contentCreatedAtFrom,
        row.contentCreatedAtTo,
        row.indexedAtFrom,
        row.indexedAtTo,
        String(row.uniquePublishDates),
        String(row.missingDateFields),
      ]
        .map(escape)
        .join(",")
    ),
  ];
  return lines.join("\n");
}

function downloadCsv(rows: AuthorReport[]) {
  const blob = new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "rag-ingestion-report.csv";
  link.click();
  URL.revokeObjectURL(url);
}

export function ReportingDashboard({ report }: { report: IngestionReport }) {
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("uniqueSources");
  const [descending, setDescending] = useState(true);
  const [hideSynthetic, setHideSynthetic] = useState(true);
  const [themeMode, setThemeMode] = useState<ThemeMode>("auto");

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem("reportingThemeMode");
      if (stored === "light" || stored === "dark" || stored === "auto") {
        setThemeMode(stored);
      }
    } catch {
      // ignore localStorage access issues
    }
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (themeMode === "auto") {
      delete root.dataset.theme;
    } else {
      root.dataset.theme = themeMode;
    }

    try {
      window.localStorage.setItem("reportingThemeMode", themeMode);
    } catch {
      // ignore localStorage access issues
    }
  }, [themeMode]);

  function handleSort(nextKey: SortKey) {
    if (sortKey === nextKey) {
      setDescending((previous) => !previous);
      return;
    }

    setSortKey(nextKey);
    setDescending(nextKey === "uniqueSources" || nextKey === "dateRange");
  }

  function sortIcon(key: SortKey): string {
    if (sortKey !== key) return "↕";
    return descending ? "↓" : "↑";
  }

  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const rows = report.authors.filter((row) => {
      if (hideSynthetic && /test|temporal|deploy/i.test(row.author)) {
        return false;
      }
      if (!normalizedQuery) return true;
      const companyText = row.companies.join(" ").toLowerCase();
      return (
        row.author.toLowerCase().includes(normalizedQuery) ||
        companyText.includes(normalizedQuery)
      );
    });

    rows.sort((a, b) => {
      const dir = descending ? -1 : 1;
      if (sortKey === "author") {
        return a.author.localeCompare(b.author) * dir;
      }
      if (sortKey === "company") {
        const aCompany = a.companies[0] || "";
        const bCompany = b.companies[0] || "";
        return aCompany.localeCompare(bCompany) * dir;
      }
      if (sortKey === "dateRange") {
        const endCompare = getDateTo(a).localeCompare(getDateTo(b));
        if (endCompare !== 0) return endCompare * dir;
        return getDateFrom(a).localeCompare(getDateFrom(b)) * dir;
      }
      return (a[sortKey] - b[sortKey]) * dir;
    });

    return rows;
  }, [report.authors, query, sortKey, descending, hideSynthetic]);

  const visibleTotals = useMemo(
    () => ({
      authors: filtered.length,
      uniqueSources: filtered.reduce((sum, row) => sum + row.uniqueSources, 0),
    }),
    [filtered]
  );

  return (
    <main className={styles.page}>
      <header className={styles.hero}>
        <div className={styles.heroMark} aria-hidden="true">
          <Image src="/elephant-mark.svg" alt="" width={28} height={28} />
        </div>
        <p className={styles.kicker}>Elephant x Investors MCP</p>
        <h1 className={styles.title}>RAG Coverage Report</h1>
        <p className={styles.subtitle}>
          Snapshot generated {new Date(report.generatedAt).toISOString()}
        </p>
      </header>

      <section className={styles.metrics}>
        <article>
          <h2>Authors</h2>
          <p>{visibleTotals.authors}</p>
        </article>
        <article>
          <h2>Unique Sources</h2>
          <p>{visibleTotals.uniqueSources}</p>
        </article>
      </section>

      <section className={styles.controls}>
        <label>
          Search author/company
          <div className={styles.searchWrap}>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="e.g. Chris Dixon, a16z, paradigm"
            />
            {query.length > 0 ? (
              <button
                type="button"
                className={styles.searchClear}
                onClick={() => setQuery("")}
                aria-label="Clear search"
                title="Clear search"
              >
                <span aria-hidden="true">×</span>
                <span className={styles.srOnly}>Clear search</span>
              </button>
            ) : null}
          </div>
        </label>
        <label className={styles.themeControl}>
          Theme
          <select
            value={themeMode}
            onChange={(event) => setThemeMode(event.target.value as ThemeMode)}
          >
            <option value="auto">Auto</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={hideSynthetic}
            onChange={(event) => setHideSynthetic(event.target.checked)}
          />
          Hide test/synthetic authors
        </label>
      </section>

      <section className={styles.tableWrap}>
        <div className={styles.tableToolbar}>
          <button
            className={styles.exportButton}
            onClick={() => downloadCsv(filtered)}
            type="button"
            aria-label="Export CSV"
            title="Export CSV"
          >
            <span aria-hidden="true">⤓</span>
            <span className={styles.srOnly}>Export CSV</span>
          </button>
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>
                <button
                  className={styles.sortButton}
                  onClick={() => handleSort("author")}
                  type="button"
                >
                  Author
                  <span className={styles.sortIcon}>{sortIcon("author")}</span>
                </button>
              </th>
              <th>
                <button
                  className={styles.sortButton}
                  onClick={() => handleSort("company")}
                  type="button"
                >
                  Company
                  <span className={styles.sortIcon}>{sortIcon("company")}</span>
                </button>
              </th>
              <th>
                <button
                  className={styles.sortButton}
                  onClick={() => handleSort("uniqueSources")}
                  type="button"
                >
                  Unique Sources
                  <span className={styles.sortIcon}>{sortIcon("uniqueSources")}</span>
                </button>
              </th>
              <th>
                <button
                  className={styles.sortButton}
                  onClick={() => handleSort("dateRange")}
                  type="button"
                >
                  Date Range
                  <span className={styles.sortIcon}>{sortIcon("dateRange")}</span>
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((row) => {
              const authorType = getAuthorType(row);
              const authorTypeLabel = authorType === "company" ? "Company account" : "Person account";
              return (
              <tr key={row.author}>
                <td>
                  <span className={styles.authorCell}>
                    <span
                      className={`${styles.authorTypeIcon} ${
                        authorType === "company" ? styles.authorTypeCompany : styles.authorTypePerson
                      }`}
                      role="img"
                      aria-label={authorTypeLabel}
                      title={authorTypeLabel}
                    />
                  {AUTHOR_X_HANDLES[row.author] ? (
                    <a
                      className={styles.xLink}
                      href={`https://x.com/${AUTHOR_X_HANDLES[row.author]}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {row.author}
                    </a>
                  ) : (
                    row.author
                  )}
                  </span>
                </td>
                <td>
                  {row.companies.length > 0 ? (
                    row.companies.map((company, index) => {
                      const handle = COMPANY_X_HANDLES[company.toLowerCase()] || "";
                      const key = `${row.author}-${company}-${index}`;
                      return (
                        <span key={key}>
                          {index > 0 ? ", " : ""}
                          {handle ? (
                            <a
                              className={styles.xLink}
                              href={`https://x.com/${handle}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {company}
                            </a>
                          ) : (
                            company
                          )}
                        </span>
                      );
                    })
                  ) : (
                    "-"
                  )}
                </td>
                <td>{row.uniqueSources}</td>
                <td>
                  {formatDate(getDateFrom(row))} to {formatDate(getDateTo(row))}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </main>
  );
}
