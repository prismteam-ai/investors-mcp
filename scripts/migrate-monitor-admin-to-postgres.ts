import ingestionReport from "../data/reports/ingestion-report.json";
import authorHandleMap from "../data/config/author-x-handles.json";
import { loadMonitorSettings } from "../lib/automation/monitor-settings";
import { loadManagedWatchAuthors } from "../lib/automation/watchlist";
import { getBlobJson } from "../lib/blob/getBlobJson";
import {
  AUTOMATION_SETTINGS_KEY,
  MONITOR_STATE_KEY,
  type JsonObject,
  saveAutomationSettingsToDb,
  saveMonitorStateToDb,
  upsertManagedWatchAuthorInDb,
} from "../lib/db/monitor-admin";
import { isPostgresConfigured } from "../lib/db/postgres";

const MONITOR_STATE_LATEST_PATH = "automation/x-monitor-state/latest.json";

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
    const handle =
      author && typeof authorHandleMap === "object" && authorHandleMap
        ? normalizeWhitespace(
            (authorHandleMap as Record<string, unknown>)[author]
          ).replace(/^@+/, "").toLowerCase()
        : "";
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

  let migratedState = false;
  try {
    const state = await getBlobJson<JsonObject>(MONITOR_STATE_LATEST_PATH);
    await saveMonitorStateToDb(MONITOR_STATE_KEY, state);
    migratedState = true;
  } catch {
    migratedState = false;
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        managedAuthors: managedAuthors.length,
        ragAuthors: ragAuthors.length,
        automationSettings: true,
        monitorState: migratedState,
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
