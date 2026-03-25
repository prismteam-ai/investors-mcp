import postgres from "postgres";

const POSTGRES_CONNECTION_STRING =
  process.env.POSTGRES_URL_NON_POOLING ||
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.POSTGRES_URL ||
  process.env.DATABASE_URL ||
  "";

let sqlSingleton: ReturnType<typeof postgres> | null | undefined = undefined;

export function getPostgresConnectionString(): string {
  return POSTGRES_CONNECTION_STRING;
}

export function isPostgresConfigured(): boolean {
  return Boolean(POSTGRES_CONNECTION_STRING.trim());
}

export function getPostgresSql(): ReturnType<typeof postgres> | null {
  if (!isPostgresConfigured()) return null;
  if (sqlSingleton !== undefined) return sqlSingleton;

  sqlSingleton = postgres(POSTGRES_CONNECTION_STRING, {
    max: 1,
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false,
  });
  return sqlSingleton;
}

export function requirePostgresSql(): ReturnType<typeof postgres> {
  const sql = getPostgresSql();
  if (!sql) {
    throw new Error(
      "Postgres is not configured. Set POSTGRES_URL_NON_POOLING, POSTGRES_URL, or DATABASE_URL."
      + " DATABASE_URL_UNPOOLED is also supported."
    );
  }
  return sql;
}
