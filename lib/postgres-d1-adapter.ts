import { timeDatabaseOperation } from '@/lib/database-operation-timing';
import { Client, types, type QueryResult, type QueryResultRow } from "pg";
import type {
  ApplicationDatabase,
  DatabasePreparedStatement,
  DatabaseResult,
  DatabaseRow,
} from "@/lib/database";

// COUNT(*) is int8 in PostgreSQL. BrightPath expects D1-style JavaScript numbers.
types.setTypeParser(20, (value) => Number(value));

function replaceQuestionParameters(sql: string) {
  let parameter = 0;
  let output = "";
  let quote: "'" | '"' | null = null;

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    if (quote) {
      output += character;
      if (character === quote) {
        if (sql[index + 1] === quote) {
          output += sql[index + 1];
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      output += character;
      continue;
    }
    if (character === "?") {
      parameter += 1;
      output += `$${parameter}`;
      continue;
    }
    output += character;
  }
  return output;
}

export function translateSqlForPostgres(source: string) {
  const portableAggregates = source
    // ALL MARKED grace uses the database clock after acquiring session locks.
    .replace(/strftime\(\s*'%Y-%m-%dT%H:%M:%fZ'\s*,\s*s\.all_marked_at\s*,\s*'\+5 minutes'\s*\)/gi, "(s.all_marked_at + INTERVAL '5 minutes')")
    .replace(/\/\* qr-lock \*\//g, "FOR SHARE")
    .replace(/\/\* attendance-lock \*\//g, "FOR UPDATE")
    // QR guards must read the wall clock after waiting for an activation lock.
    .replace(/strftime\(\s*'%Y-%m-%dT%H:%M:%fZ'\s*,\s*'now'\s*\)\s*\/\* qr-clock \*\//gi, "clock_timestamp()")
    .replace(/lower\(hex\(randomblob\(16\)\)\)/gi, "gen_random_uuid()::text")
    .replace(
      /GROUP_CONCAT\(\s*DISTINCT\s+([a-zA-Z0-9_.]+)\s*\)/gi,
      "STRING_AGG(DISTINCT $1::text, ', ')",
    )
    .replace(
      /GROUP_CONCAT\(\s*([a-zA-Z0-9_.]+)\s*,\s*'([^']*)'\s*\)/gi,
      "STRING_AGG($1::text, '$2')",
    )
    .replace(
      /strftime\(\s*'%Y-%m-%dT%H:%M:%fZ'\s*,\s*'now'\s*\)/gi,
      "CURRENT_TIMESTAMP",
    )
    // PostgreSQL cannot infer the type of a parameter used only in an IS NULL
    // predicate. This pattern is used by the optional Class roster filter.
    .replace(/\?\s+IS\s+NULL/gi, "CAST(? AS text) IS NULL");
  return replaceQuestionParameters(portableAggregates);
}

export function normalizePostgresRow<T extends QueryResultRow>(row: T) {
  const dateOnlyColumns = new Set(["start_date", "lesson_date", "original_occurrence_date"]);
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      if (dateOnlyColumns.has(key)) {
        if (value instanceof Date) return [key, value.toISOString().slice(0, 10)];
        if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)) return [key, value.slice(0, 10)];
      }
      return [key, value instanceof Date ? value.toISOString() : value];
    }),
  ) as T;
}

function asDatabaseResult<T extends DatabaseRow>(result: QueryResult<QueryResultRow>): DatabaseResult<T> {
  return {
    results: result.rows.map((row) => normalizePostgresRow(row) as T),
    success: true,
    meta: { changes: result.rowCount ?? 0 },
  };
}

function normalizePostgresError(error: unknown) {
  if (error && typeof error === "object" && "code" in error) {
    const databaseError = error as { code?: string; message?: string };
    if (databaseError.code === "23505") {
      return new Error(`UNIQUE constraint failed: ${databaseError.message ?? "duplicate value"}`);
    }
    if (databaseError.code === "23503") {
      return new Error(`FOREIGN KEY constraint failed: ${databaseError.message ?? "related record"}`);
    }
  }
  return error;
}

class PostgresPreparedStatement implements DatabasePreparedStatement {
  private readonly database: PostgresD1Database;
  readonly sourceSql: string;
  readonly values: unknown[];

  constructor(
    database: PostgresD1Database,
    sourceSql: string,
    values: unknown[] = [],
  ) {
    this.database = database;
    this.sourceSql = sourceSql;
    this.values = values;
  }

  bind(...values: unknown[]) {
    return new PostgresPreparedStatement(this.database, this.sourceSql, values);
  }

  async first<T = DatabaseRow>() {
    const result = await this.database.execute(this);
    return (result.results[0] as T | undefined) ?? null;
  }

  async all<T = DatabaseRow>() {
    return this.database.execute<T>(this);
  }

  async run() {
    return this.database.execute(this);
  }
}

export class PostgresD1Database implements ApplicationDatabase {
  private readonly connectionString: string;

  constructor(connectionString: string) {
    this.connectionString = connectionString;
  }

  prepare(sql: string) {
    return new PostgresPreparedStatement(this, sql);
  }

  private createClient() {
    return new Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: 10_000,
      query_timeout: 30_000,
    });
  }

  private async beginTransaction(client: Client) {
    // Hyperdrive may reuse PostgreSQL server connections, so session-level SET
    // state is not a safe boundary. A transaction pins these settings to the
    // same transaction as every application statement sent through this adapter.
    try {
      // This constant, parameter-free simple query uses one wire round trip.
      // Keep SET LOCAL inside BEGIN: pooled connections must not leak settings.
      await client.query("BEGIN; SET LOCAL search_path TO brightpath, public; SET LOCAL TIME ZONE 'UTC'");
    } catch (error) {
      await timeDatabaseOperation('rollback',()=>client.query("ROLLBACK")).catch(() => undefined);
      throw error;
    }
  }

  private async query<T extends DatabaseRow>(client: Client, statement: PostgresPreparedStatement) {
    const sql = translateSqlForPostgres(statement.sourceSql);
    const result = await timeDatabaseOperation('query',()=>client.query(sql, statement.values));
    return asDatabaseResult<T>(result);
  }

  async execute<T extends DatabaseRow = DatabaseRow>(statement: PostgresPreparedStatement) {
    const client = this.createClient();
    let transactionStarted = false;
    try {
      await timeDatabaseOperation('connect',()=>client.connect());
      await timeDatabaseOperation('begin',()=>this.beginTransaction(client));
      transactionStarted = true;
      const result = await this.query<T>(client, statement);
      await timeDatabaseOperation('commit',()=>client.query("COMMIT"));
      return result;
    } catch (error) {
      if (transactionStarted) await timeDatabaseOperation('rollback',()=>client.query("ROLLBACK")).catch(() => undefined);
      throw normalizePostgresError(error);
    } finally {
      await timeDatabaseOperation('close',()=>client.end()).catch(() => undefined);
    }
  }

  async batch(statements: DatabasePreparedStatement[]) {
    const client = this.createClient();
    let transactionStarted = false;
    try {
      await timeDatabaseOperation('connect',()=>client.connect());
      await timeDatabaseOperation('begin',()=>this.beginTransaction(client));
      transactionStarted = true;
      const results: DatabaseResult[] = [];
      for (const statement of statements) {
        if (!(statement instanceof PostgresPreparedStatement)) {
          throw new Error("A PostgreSQL batch received a statement from another database adapter.");
        }
        results.push(await this.query(client, statement));
      }
      await timeDatabaseOperation('commit',()=>client.query("COMMIT"));
      return results;
    } catch (error) {
      if (transactionStarted) await timeDatabaseOperation('rollback',()=>client.query("ROLLBACK")).catch(() => undefined);
      throw normalizePostgresError(error);
    } finally {
      await timeDatabaseOperation('close',()=>client.end()).catch(() => undefined);
    }
  }
}
