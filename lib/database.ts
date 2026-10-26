import { observeDatabase } from "@/lib/database-update-context";
import { env } from "cloudflare:workers";
import { PostgresD1Database } from "@/lib/postgres-d1-adapter";
import { TEST_RESOURCES } from '@/lib/test-resource-boundaries.mjs';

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
  ENVIRONMENT?: string;
  TEST_RUNTIME_SQL_SIGNING_KEY?: string;
  TEST_SUPABASE_PROJECT_REF?: string;
  TEST_HYPERDRIVE_ID?: string;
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
  if (runtime.ENVIRONMENT === 'test') {
    if (runtime.BRIGHTPATH_DATABASE !== 'postgres' || runtime.TEST_SUPABASE_PROJECT_REF !== TEST_RESOURCES.project
      || runtime.TEST_HYPERDRIVE_ID !== TEST_RESOURCES.hyperdrive || !/^[a-f0-9]{64}$/.test(runtime.TEST_RUNTIME_SQL_SIGNING_KEY ?? '')) throw new Error('TEST_RUNTIME_CONFIGURATION_REJECTED');
    let identity: URL;
    try { identity = new URL(runtime.HYPERDRIVE?.connectionString ?? ''); } catch { throw new Error('TEST_RUNTIME_CONNECTION_REJECTED'); }
    if (!['postgres:','postgresql:'].includes(identity.protocol) || decodeURIComponent(identity.username) !== TEST_RESOURCES.role || identity.pathname !== '/postgres' || !identity.password || identity.search || identity.hash) throw new Error('TEST_RUNTIME_CONNECTION_REJECTED');
    // Test clients are not cached across secret versions or requests. The live
    // role/project/policy is checked inside every transaction before business SQL.
    return observeDatabase(new PostgresD1Database(runtime.HYPERDRIVE!.connectionString!,runtime.TEST_RUNTIME_SQL_SIGNING_KEY));
  }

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
