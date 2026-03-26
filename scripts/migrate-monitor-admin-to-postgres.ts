import ingestionReport from "../data/reports/ingestion-report.json";
import { loadMonitorSettings } from "../lib/automation/monitor-settings";
import { loadManagedWatchAuthors } from "../lib/automation/watchlist";
import {
  AUTOMATION_SETTINGS_KEY,
  saveAutomationSettingsToDb,
  upsertManagedWatchAuthorInDb,
} from "../lib/db/monitor-admin";
import { isPostgresConfigured } from "../lib/db/postgres";

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function main(): Promise<void> {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Postgres is not configured. Set POSTGRES_URL_NON_POOLING, POSTGRES_URL, or DATABASE_URL."
    );
  }

  const managedAuthors = await loadManagedWatchAuthors();
  const handleByAuthor = new Map(
    managedAuthors
      .filter((row) => row.author && row.handle)
      .map((row) => [normalizeWhitespace(row.author).toLowerCase(), normalizeWhitespace(row.handle).toLowerCase()])
  );
  for (const row of managedAuthors) {
    await upsertManagedWatchAuthorInDb({
      id: row.id,
      author: row.author,
      handle: row.handle,
      company: row.company,
      companyHandle: row.companyHandle,
      authorAliases: row.authorAliases,
      handleAliases: row.handleAliases,
      source: "blob-migration",
      isActive: true,
    });
  }

  const ragAuthors = Array.isArray(ingestionReport?.authors) ? ingestionReport.authors : [];
  for (const row of ragAuthors) {
    const author = normalizeWhitespace(row?.author);
    const company = Array.isArray(row?.companies)
      ? normalizeWhitespace(row.companies.find((value) => normalizeWhitespace(value)) || "")
      : "";
    const handle = author ? handleByAuthor.get(author.toLowerCase()) || "" : "";
    if (!author) continue;

    await upsertManagedWatchAuthorInDb({
      author,
      handle,
      company,
      source: "rag-import",
      isActive: true,
      mergeWithExisting: true,
    });
  }

  const settings = await loadMonitorSettings();
  await saveAutomationSettingsToDb(AUTOMATION_SETTINGS_KEY, settings);

  console.log(
    JSON.stringify(
      {
        ok: true,
        managedAuthors: managedAuthors.length,
        ragAuthors: ragAuthors.length,
        automationSettings: true,
      },
      null,
      2
    )
  );
}

void main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exitCode = 1;
});
