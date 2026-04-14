import { isPostgresConfigured, requirePostgresSql } from "../lib/db/postgres";

const EXACT_KEYS = [
  "agent-capability-pitch-runtime-settings",
  "agent-capability-pitch-policy",
  "agent-capability-pitch-field-policy",
] as const;

const PREFIX_KEYS = [
  "google-chat-pitch-session:",
] as const;

type CleanupSummary = {
  exact: Array<{ key: string; count: number }>;
  prefixes: Array<{ prefix: string; count: number }>;
  total: number;
};

function parseApplyFlag(argv: string[]): boolean {
  return argv.includes("--apply");
}

async function countMatches(): Promise<CleanupSummary> {
  const sql = requirePostgresSql();

  const exact = await Promise.all(
    EXACT_KEYS.map(async (key) => {
      const rows = await sql<{ count: number }[]>`
        select count(*)::int as count
        from automation_settings
        where key = ${key}
      `;
      return { key, count: rows[0]?.count || 0 };
    })
  );

  const prefixes = await Promise.all(
    PREFIX_KEYS.map(async (prefix) => {
      const rows = await sql<{ count: number }[]>`
        select count(*)::int as count
        from automation_settings
        where key like ${`${prefix}%`}
      `;
      return { prefix, count: rows[0]?.count || 0 };
    })
  );

  const total =
    exact.reduce((sum, row) => sum + row.count, 0) +
    prefixes.reduce((sum, row) => sum + row.count, 0);

  return { exact, prefixes, total };
}

async function applyCleanup(): Promise<void> {
  const sql = requirePostgresSql();

  for (const key of EXACT_KEYS) {
    await sql`
      delete from automation_settings
      where key = ${key}
    `;
  }

  for (const prefix of PREFIX_KEYS) {
    await sql`
      delete from automation_settings
      where key like ${`${prefix}%`}
    `;
  }
}

async function main() {
  if (!isPostgresConfigured()) {
    throw new Error(
      "Postgres is not configured. Set POSTGRES_URL_NON_POOLING, POSTGRES_URL, or DATABASE_URL."
    );
  }

  const apply = parseApplyFlag(process.argv);
  const before = await countMatches();

  console.log("Pitch-agent DB cleanup summary (automation_settings):");
  for (const row of before.exact) {
    console.log(`- key ${row.key}: ${row.count}`);
  }
  for (const row of before.prefixes) {
    console.log(`- prefix ${row.prefix}*: ${row.count}`);
  }
  console.log(`- total matches: ${before.total}`);

  if (!apply) {
    console.log("\nDry run only. Re-run with --apply to delete these records.");
    return;
  }

  await applyCleanup();
  const after = await countMatches();
  console.log(`\nCleanup complete. Remaining matches: ${after.total}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
