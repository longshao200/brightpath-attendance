import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

export function safeMigrationDiagnostic(error) {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const errorMessage = rawMessage
    .replace(/\b(?:postgres(?:ql)?|https?):\/\/\S+/gi, "[redacted-url]")
    .replace(/\b(?:authorization|password|secret|token|user(?:name)?)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\b(?:basic|bearer)\s+\S+/gi, "$1 [redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 300);
  const code = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : undefined;
  return {
    operation: "staging_postgres_migrate",
    errorName: error instanceof Error ? error.name : typeof error,
    errorMessage,
    ...(code ? { databaseCode: code } : {}),
  };
}

async function main() {
  const connectionString = process.env.STAGING_DATABASE_URL;
  if (!connectionString) {
    console.error("staging_migration_configuration_error", { errorMessage: "STAGING_DATABASE_URL is unavailable." });
    process.exitCode = 1;
    return;
  }

  const pool = new pg.Pool({ connectionString, max: 1 });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: "drizzle-postgres",
      migrationsSchema: "drizzle",
      migrationsTable: "__drizzle_migrations",
    });
    console.log("Staging PostgreSQL migrations applied successfully.");
  } catch (error) {
    console.error("staging_migration_failed", safeMigrationDiagnostic(error));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
