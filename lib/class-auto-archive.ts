import type { ApplicationDatabase } from "@/lib/database";

// These expressions use the database wall clock, including after lock waits.
// The Postgres adapter translates them to Asia/Kuala_Lumpur clock_timestamp().
const today = "strftime('%Y-%m-%d','now','+8 hours')";
const yesterday = "strftime('%Y-%m-%d','now','+8 hours','-1 day')";
const clock = "strftime('%H:%M:%S','now','+8 hours')";
const time = (column: string) => `SUBSTR(CAST(${column} AS TEXT) || ':00',1,8)`;
const future = (alias: string) => `(CAST(${alias}.lesson_date AS TEXT)>${today} OR (CAST(${alias}.lesson_date AS TEXT)=${today} AND ${time(`${alias}.start_time`)}>${clock}))`;
const ongoing = (alias: string) => `((CAST(${alias}.lesson_date AS TEXT)=${today} AND ${time(`${alias}.start_time`)}<=${clock}
  AND (${time(`${alias}.end_time`)}>${clock} OR ${alias}.end_time<${alias}.start_time))
  OR (CAST(${alias}.lesson_date AS TEXT)=${yesterday} AND ${alias}.end_time<${alias}.start_time AND ${time(`${alias}.end_time`)}>${clock}))`;
const eligible = `c.status='ACTIVE'
  AND EXISTS(SELECT 1 FROM class_weekly_slots ws WHERE ws.class_id=c.id AND ws.status='ACTIVE')
  AND NOT EXISTS(SELECT 1 FROM class_weekly_slots ws WHERE ws.class_id=c.id AND ws.status='ACTIVE'
    AND (ws.end_date IS NULL OR CAST(ws.end_date AS TEXT)='' OR CAST(ws.end_date AS TEXT)>=${today}))
  AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.class_id=c.id AND s.status='OPEN')
  AND NOT EXISTS(SELECT 1 FROM lesson_instances li WHERE li.class_id=c.id AND li.status IN ('ACTIVE','REPLACED') AND ${ongoing('li')})
  AND NOT EXISTS(SELECT 1 FROM class_weekly_slots ws WHERE ws.class_id=c.id AND ws.status='ACTIVE'
    AND ws.end_time<ws.start_time AND CAST(ws.end_date AS TEXT)=${yesterday}
    AND ${time('ws.end_time')}>${clock}
    AND ws.weekday=CAST(strftime('%w','now','+8 hours','-1 day') AS INTEGER)
    AND COALESCE(CAST(ws.start_date AS TEXT),CAST(c.start_date AS TEXT))<=${yesterday})`;

/** A mutable outbox receipt in audit_logs; retirement keeps the archive evidence. */
export function retireAutoArchiveStatement(db: ApplicationDatabase, classId: string) {
  return db.prepare("UPDATE audit_logs SET action='CLASS_AUTO_ARCHIVE_RETIRED' WHERE entity_type='CLASS' AND entity_id=? AND action IN ('CLASS_AUTO_ARCHIVED','CLASS_AUTO_ARCHIVED_DONE')").bind(classId);
}

type Receipt = { version: 1; notifyPending: boolean; complete: boolean; leaseUntil: number };
type Effects = {
  notify: (classId: string, operationId: string) => Promise<void>;
  cleanup: (lessonId: string, fromDate: string) => Promise<{ status: string }>;
};

/** No provider calls, source restoration, roster/slot writes or historical writes in the transaction. */
export async function archiveExpiredClasses(db: ApplicationDatabase) {
  const candidates = await db.prepare(`SELECT c.id FROM classes c WHERE ${eligible} ORDER BY c.id LIMIT 100`).all<{id:string}>();
  let archived = 0;
  let failure: unknown;
  for (const { id: classId } of candidates.results) {
    const operationId = crypto.randomUUID();
    const metadata = JSON.stringify({ version: 1, notifyPending: true, complete: false, leaseUntil: 0 } satisfies Receipt);
    const owns = "EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND action='CLASS_AUTO_ARCHIVED')";
    try {
      const results = await db.batch([
        // Same parent-first lock order as QR. D1 batches serialize atomically.
        db.prepare('UPDATE classes SET id=id WHERE id=?').bind(classId),
        db.prepare('SELECT id FROM class_weekly_slots WHERE class_id=? ORDER BY id /* attendance-lock */').bind(classId),
        db.prepare('SELECT id FROM lesson_instances WHERE class_id=? ORDER BY id /* attendance-lock */').bind(classId),
        db.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata)
          SELECT ?,'CLASS_AUTO_ARCHIVED','CLASS',c.id,? FROM classes c WHERE c.id=? AND ${eligible}`)
          .bind(operationId, metadata, classId),
        db.prepare(`UPDATE classes SET status='ARCHIVED',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE' AND ${owns}`).bind(classId,operationId),
        db.prepare(`UPDATE lesson_instances SET status='CANCELLED',reason='Class automatically archived',updated_at=CURRENT_TIMESTAMP
          WHERE class_id=? AND type IN ('REGULAR','EXTRA','REPLACEMENT') AND status IN ('ACTIVE','REPLACED')
          AND ${future('lesson_instances')} AND ${owns}
          AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=lesson_instances.id)`)
          .bind(classId,operationId),
      ]);
      if (results[4].meta.changes) archived++;
    } catch (error) { failure ??= error; }
  }
  if (failure) throw failure;
  return { archived };
}

/** CAS leases serialize retries; mappings are the durable remaining Calendar work. */
export async function processAutoArchiveEffects(db: ApplicationDatabase, effects: Effects, now = Date.now()) {
  const jobs = await db.prepare(`SELECT a.id,a.entity_id,a.metadata FROM audit_logs a JOIN classes c ON c.id=a.entity_id
    WHERE a.action='CLASS_AUTO_ARCHIVED' AND c.status='ARCHIVED' ORDER BY a.created_at,a.id`).all<{id:string;entity_id:string;metadata:string}>();
  let processed = 0;
  let cleanupBudget = 20;
  for (const job of jobs.results) {
    const state = JSON.parse(job.metadata) as Receipt;
    if (state.complete || state.leaseUntil > now) continue;
    if (processed >= 20 || cleanupBudget === 0) break;
    const claimed = JSON.stringify({...state, leaseUntil: now + 10 * 60_000});
    const claim = await db.prepare("UPDATE audit_logs SET metadata=? WHERE id=? AND action='CLASS_AUTO_ARCHIVED' AND metadata=?")
      .bind(claimed,job.id,job.metadata).run();
    if (!claim.meta.changes) continue;
    processed++;
    let notifyPending = state.notifyPending;
    let complete = false;
    try {
      if (notifyPending) {
        try { await effects.notify(job.entity_id,job.id); notifyPending = false; }
        catch { /* Refresh outages must not block independent Calendar cleanup. */ }
      }
      // Recheck the live archive receipt before each provider call. Each
      // DELETE is exact-owned and idempotent; no event discovery is performed.
      const limit = cleanupBudget;
      const rows = await db.prepare(`SELECT DISTINCT li.id,li.lesson_date FROM lesson_instances li
        JOIN classes c ON c.id=li.class_id JOIN lesson_calendar_links l ON l.lesson_instance_id=li.id
        WHERE li.class_id=? AND c.status='ARCHIVED' AND li.status!='COMPLETED' AND ${future('li')}
        AND l.provider='GOOGLE' AND l.google_event_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id)
        AND EXISTS(SELECT 1 FROM audit_logs a WHERE a.id=? AND a.action='CLASS_AUTO_ARCHIVED' AND a.metadata=?)
        ORDER BY li.lesson_date,li.id LIMIT ?`).bind(job.entity_id,job.id,claimed,limit).all<{id:string;lesson_date:string}>();
      cleanupBudget -= rows.results.length;
      let failed = false;
      for (const lesson of rows.results) {
        const current = await db.prepare("SELECT id FROM audit_logs WHERE id=? AND action='CLASS_AUTO_ARCHIVED' AND metadata=?")
          .bind(job.id,claimed).first();
        if (!current) break;
        if ((await effects.cleanup(lesson.id,String(lesson.lesson_date).slice(0,10))).status === 'FAILED') failed = true;
      }
      complete = !notifyPending && !failed && rows.results.length < limit;
    } catch { /* Keep durable pending work for the next scheduled tick. */ }
    await db.prepare("UPDATE audit_logs SET metadata=?,action=? WHERE id=? AND action='CLASS_AUTO_ARCHIVED' AND metadata=?")
      .bind(JSON.stringify({...state,notifyPending,complete,leaseUntil:0}),complete ? 'CLASS_AUTO_ARCHIVED_DONE' : 'CLASS_AUTO_ARCHIVED',job.id,claimed).run();
  }
  return { processed };
}
