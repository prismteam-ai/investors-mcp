import { readFile } from "node:fs/promises";

import { requirePostgresSql } from "../lib/db/postgres";

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) {
    throw new Error("Usage: tsx scripts/run-sql-file.ts <path-to-sql-file>");
  }

  const sqlText = await readFile(path, "utf8");
  const sql = requirePostgresSql();
  await sql.unsafe(sqlText);

  console.log(
    JSON.stringify(
      {
        ok: true,
        path,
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
