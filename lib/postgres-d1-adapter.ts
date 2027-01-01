import { timeDatabaseOperation } from '@/lib/database-operation-timing';
import { Client, types, type QueryConfig, type QueryResult, type QueryResultRow } from "pg";
import { signTestStatement } from '@/lib/test-database-capability.mjs';
import { assertTestDatabaseIdentity, TEST_RESOURCES } from '@/lib/test-resource-boundaries.mjs';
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
    .replace(/strftime\('%Y-%m-%d','now','\+8 hours','-1 day'\)/g, "TO_CHAR((clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur') - INTERVAL '1 day','YYYY-MM-DD')")
    .replace(/strftime\('%w','now','\+8 hours','-1 day'\)/g, "TO_CHAR((clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur') - INTERVAL '1 day','D')::integer - 1")
    .replace(/strftime\('%Y-%m-%d','now','\+8 hours'\)/g, "TO_CHAR(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur','YYYY-MM-DD')")
    .replace(/strftime\('%H:%M:%S','now','\+8 hours'\)/g, "TO_CHAR(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur','HH24:MI:SS')")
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

const QUERY_TIMEOUT_MS = 30_000;
// `pg` honours a per-query timeout that its type declarations omit.
type TimedQuery = QueryConfig & { query_timeout: number };
// Bounds unread responses and unsent parameters for very large batches.
const PIPELINE_WINDOW = 32;

/** Plain reads only. Anything else, including WITH, takes the guarded write path. */
const isRead = (statement: PostgresPreparedStatement) => /^\s*SELECT\b/i.test(statement.sourceSql);

/** Wait for every pipelined reply, then report the first failure in wire order. */
async function settleInOrder<T>(replies: Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(replies);
  return settled.map((reply) => {
    if (reply.status === "rejected") throw reply.reason;
    return reply.value;
  });
}

export function normalizePostgresRow<T extends QueryResultRow>(row: T) {
  const dateOnlyColumns = new Set(["start_date", "end_date", "lesson_date", "original_occurrence_date"]);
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
  private readonly testSigningKey?: string;

  constructor(connectionString: string, testSigningKey?: string) {
    this.connectionString = connectionString;
    this.testSigningKey = testSigningKey;
  }

  prepare(sql: string) {
    return new PostgresPreparedStatement(this, sql);
  }

  private createClient() {
    // Signed Test statements embed the live transaction ID, so they stay serial.
    const pipeline = !this.testSigningKey;
    const client = new Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: 10_000,
      query_timeout: QUERY_TIMEOUT_MS,
      pipeline,
    });
    // A pipelined timeout destroys the socket, which also emits 'error'. Every
    // pending query already rejects with the cause, so the event adds nothing.
    if (pipeline) client.on("error", () => undefined);
    return client;
  }

  private async beginTransaction(client: Client) {
    // Hyperdrive may reuse PostgreSQL server connections, so session-level SET
    // state is not a safe boundary. A transaction pins these settings to the
    // same transaction as every application statement sent through this adapter.
    try {
      // This constant, parameter-free simple query uses one wire round trip.
      // Keep SET LOCAL inside BEGIN: pooled connections must not leak settings.
      await client.query("BEGIN; SET LOCAL search_path TO brightpath, public; SET LOCAL TIME ZONE 'UTC'");
      if (this.testSigningKey) {
        const identity = (await client.query(`SELECT current_user AS username,current_database() AS database,txid_current()::text AS transaction,
          r.rolsuper AS superuser,r.rolbypassrls AS bypassrls,r.rolcreatedb AS createdb,r.rolcreaterole AS createrole,r.rolreplication AS replication,
          EXISTS(SELECT 1 FROM pg_catalog.pg_class c WHERE c.relowner=r.oid) OR EXISTS(SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspowner=r.oid) OR EXISTS(SELECT 1 FROM pg_catalog.pg_proc p WHERE p.proowner=r.oid) AS owner,
          EXISTS(SELECT 1 FROM pg_catalog.pg_roles p WHERE p.oid<>r.oid AND pg_has_role(r.oid,p.oid,'MEMBER')) AS "privilegedMembership",
          has_schema_privilege(r.oid,'public','CREATE') OR has_database_privilege(r.oid,current_database(),'CREATE') OR
          has_schema_privilege('brightpath_test_executor','public','CREATE') OR has_database_privilege('brightpath_test_executor',current_database(),'CREATE') AS "unsafeCreate",
          brightpath_test_runtime_security.identity() AS installed
          FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)).rows[0];
        assertTestDatabaseIdentity({ ...identity, user: identity.username, project: identity.installed?.project,
          host: TEST_RESOURCES.host, hyperdrive: TEST_RESOURCES.hyperdrive });
        if (identity.unsafeCreate !== false || identity.installed?.version !== 1 || identity.installed?.plan !== TEST_RESOURCES.bootstrapPlanSha256
          || identity.installed.executorSecure !== true || identity.installed.allRls !== true || identity.installed.policies !== TEST_RESOURCES.runtimePolicyCount) throw new Error('TEST_RUNTIME_POLICY_IDENTITY_REJECTED');
        return String(identity.transaction);
      }
    } catch (error) {
      await timeDatabaseOperation('rollback',()=>client.query("ROLLBACK")).catch(() => undefined);
      throw error;
    }
  }

  private async query<T extends DatabaseRow>(client: Client, statement: PostgresPreparedStatement, transaction?: string) {
    const sql = translateSqlForPostgres(statement.sourceSql);
    if (this.testSigningKey) {
      if (!transaction) throw new Error('TEST_RUNTIME_TRANSACTION_REQUIRED');
      const capability = await signTestStatement(sql, statement.values, transaction, this.testSigningKey);
      const response = await timeDatabaseOperation('query',()=>client.query('SELECT brightpath_test_runtime_security.execute($1,$2) AS result', [capability.payload,capability.signature]));
      const result = response.rows[0]?.result;
      if (!result || !Array.isArray(result.rows) || typeof result.changes !== 'number') throw new Error('TEST_RUNTIME_RESPONSE_INVALID');
      const rows = result.rows.map((row: Record<string,unknown>) => Object.fromEntries(Object.entries(row).map(([key,value])=>[
        key, typeof value==='string' && /(?:_at|_until|_for)$/.test(key) && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : value,
      ])));
      return { results: capability.returnsRows ? rows as T[] : [], success:true, meta:{changes:result.changes} };
    }
    const result = await timeDatabaseOperation('query',()=>client.query(sql, statement.values));
    return asDatabaseResult<T>(result);
  }

  /**
   * Send BEGIN, the reads and COMMIT without waiting between them: one network
   * round trip instead of N+2. Only safe for reads. A pooler that rejected BEGIN
   * alone could run the following statements outside the transaction.
   */
  private async pipelineReads(client: Client, statements: PostgresPreparedStatement[]) {
    const begin = timeDatabaseOperation('begin',()=>this.beginTransaction(client));
    const reads = statements.map((statement, index) => this.pipelinedQuery(client, statement, index));
    const end: TimedQuery = { text: "COMMIT", query_timeout: QUERY_TIMEOUT_MS * (statements.length + 1) };
    const commit = timeDatabaseOperation('commit',()=>client.query(end));
    const [, ...results] = await settleInOrder<unknown>([begin, ...reads, commit]);
    return results.slice(0, statements.length) as DatabaseResult[];
  }

  /** Inside an open transaction: a failed statement makes PostgreSQL refuse the rest. */
  private async pipelineStatements(client: Client, statements: PostgresPreparedStatement[]) {
    const results: DatabaseResult[] = [];
    for (let offset = 0; offset < statements.length; offset += PIPELINE_WINDOW) {
      results.push(...await settleInOrder(statements.slice(offset, offset + PIPELINE_WINDOW)
        .map((statement, index) => this.pipelinedQuery(client, statement, index))));
    }
    return results;
  }

  private async pipelinedQuery(client: Client, statement: PostgresPreparedStatement, index: number) {
    // Timers start when a statement is sent, so allow for the ones ahead of it.
    const query: TimedQuery = { text: translateSqlForPostgres(statement.sourceSql), values: statement.values, query_timeout: QUERY_TIMEOUT_MS * (index + 1) };
    return asDatabaseResult(await timeDatabaseOperation('query',()=>client.query(query)));
  }

  async execute<T extends DatabaseRow = DatabaseRow>(statement: PostgresPreparedStatement) {
    const client = this.createClient();
    let transactionStarted = false;
    try {
      await timeDatabaseOperation('connect',()=>client.connect());
      if (!this.testSigningKey && isRead(statement)) {
        transactionStarted = true;
        return (await this.pipelineReads(client, [statement]))[0] as DatabaseResult<T>;
      }
      const transaction = await timeDatabaseOperation('begin',()=>this.beginTransaction(client));
      transactionStarted = true;
      const result = await this.query<T>(client, statement, transaction);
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
    const owned = statements.map((statement) => {
      if (!(statement instanceof PostgresPreparedStatement)) {
        throw new Error("A PostgreSQL batch received a statement from another database adapter.");
      }
      return statement;
    });
    const client = this.createClient();
    let transactionStarted = false;
    try {
      await timeDatabaseOperation('connect',()=>client.connect());
      if (!this.testSigningKey && owned.every(isRead)) {
        transactionStarted = true;
        return await this.pipelineReads(client, owned);
      }
      const transaction = await timeDatabaseOperation('begin',()=>this.beginTransaction(client));
      transactionStarted = true;
      let results: DatabaseResult[] = [];
      if (this.testSigningKey) for (const statement of owned) results.push(await this.query(client, statement, transaction));
      else results = await this.pipelineStatements(client, owned);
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
