import { observeDatabase } from "@/lib/database-update-context";
import { env } from "cloudflare:workers";
import { PostgresD1Database } from "@/lib/postgres-d1-adapter";

export type DatabaseRow = Record<string, unknown>;

export type DatabaseResult<T = DatabaseRow> = {
  results: T[];
  success: boolean;
  meta: {
    changes: number;
  };
};

export interface DatabasePreparedStatement {
  bind(...values: unknown[]): DatabasePreparedStatement;
  first<T = DatabaseRow>(): Promise<T | null>;
  all<T = DatabaseRow>(): Promise<DatabaseResult<T>>;
  run(): Promise<DatabaseResult>;
}

export interface ApplicationDatabase {
  prepare(sql: string): DatabasePreparedStatement;
  batch(statements: DatabasePreparedStatement[]): Promise<DatabaseResult[]>;
}

type RuntimeEnvironment = {
  DB?: unknown;
  HYPERDRIVE?: {
    connectionString?: string;
  };
  BRIGHTPATH_DATABASE?: "d1" | "postgres";
};

let postgresDatabase: PostgresD1Database | undefined;
let postgresConnectionString: string | undefined;

export function getDatabase(): ApplicationDatabase {
  const runtime = env as unknown as RuntimeEnvironment;

  if (runtime.BRIGHTPATH_DATABASE === "postgres") {
    const connectionString = runtime.HYPERDRIVE?.connectionString;
    if (!connectionString) {
      throw new Error("Staging PostgreSQL is selected but the HYPERDRIVE binding is unavailable.");
    }
    if (!postgresDatabase || postgresConnectionString !== connectionString) {
      postgresDatabase = new PostgresD1Database(connectionString);
      postgresConnectionString = connectionString;
    }
    return observeDatabase(postgresDatabase);
  }

  if (!runtime.DB) {
    throw new Error("Database is not configured.");
  }
  return observeDatabase(runtime.DB as ApplicationDatabase);
}
