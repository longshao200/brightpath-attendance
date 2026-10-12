import { AsyncLocalStorage } from "node:async_hooks";
import type { ApplicationDatabase, DatabasePreparedStatement } from "@/lib/database";

type CommitObserver = (committedAt: number) => void;
const context = new AsyncLocalStorage<CommitObserver>();
const originals = new WeakMap<DatabasePreparedStatement, { statement: DatabasePreparedStatement; sql: string }>();
const modelWrite = (sql: string) => /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"?brightpath"?\.)?"?(?:teachers|classes|class_teachers|class_weekly_slots|class_slot_teachers|class_slot_provider_mappings|students|enrolments|lesson_instances|attendance_sessions|attendance_records|zoom_booking_requests|zoom_class_mappings)\b/i.test(sql);
export const withDatabaseUpdates = <T>(observe: CommitObserver, run: () => T) => context.run(observe, run);

/** Observe acknowledged commits; never changes SQL, transactions or results. */
export function observeDatabase(db: ApplicationDatabase): ApplicationDatabase {
  const notify = context.getStore();
  if (!notify) return db;
  const changed = (sql: string, result: { success?: boolean; meta?: { changes?: number } }) => result?.success !== false && modelWrite(sql) && Number(result?.meta?.changes) > 0;
  const publish = () => { try { notify(Date.now()); } catch { console.error("brightpath_commit_notification_failed"); } };
  const wrap = (statement: DatabasePreparedStatement, sql: string): DatabasePreparedStatement => {
    const prepared: DatabasePreparedStatement = {
      bind: (...values) => wrap(statement.bind(...values), sql),
      async first<T>() { const result = await statement.first<T>(); if (modelWrite(sql) && result) publish(); return result; },
      async all<T>() { const result = await statement.all<T>(); if (changed(sql, result)) publish(); return result; },
      async run() { const result = await statement.run(); if (changed(sql, result)) publish(); return result; },
    };
    originals.set(prepared, { statement, sql });
    return prepared;
  };
  return {
    prepare: sql => wrap(db.prepare(sql), sql),
    async batch(statements) {
      const entries = statements.map(statement => originals.get(statement) ?? { statement, sql: "" });
      const result = await db.batch(entries.map(entry => entry.statement));
      if (entries.some((entry, index) => changed(entry.sql, result[index]))) publish();
      return result;
    },
  };
}
