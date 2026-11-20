import type { ApplicationDatabase } from "@/lib/database";
import { RECOVERY_RETENTION_DAYS } from "@/lib/recovery";

type Actor = { id: string; role: string; actorRole?: string; teacherId?: string | null };
type Row = Record<string, unknown>;
export class StudentRemovalError extends Error {
  constructor(message: string, public status: number, public code: string, public outcome = "UNCONFIRMED", public splitSafe = false) { super(message); }
}
export function studentRemovalInput(operation: unknown, ids: unknown) {
  if (typeof operation !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(operation)) throw new StudentRemovalError("A valid removal operation ID is required.", 400, "INVALID_REMOVAL", "NOT_REMOVED");
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(id => typeof id !== "string" || !id.trim() || id.length > 200)) throw new StudentRemovalError("Select 1 to 200 valid Student IDs.", 400, "INVALID_REMOVAL", "NOT_REMOVED");
  return { operationId: operation, studentIds: [...new Set(ids.map(id => id.trim()))].sort() };
}
function authorize(actor: Actor) {
  if (!["MAIN_ADMIN", "TEACHER"].includes(actor.role)) throw new StudentRemovalError("You are not allowed to permanently remove Students.", 403, "REMOVAL_FORBIDDEN", "NOT_REMOVED");
}
const parseIds = (value: unknown): string[] => JSON.parse(String(value));
const studentColumns = ["id", "english_full_name", "normalized_english_name", "preferred_name", "phone", "father_phone", "mother_phone", "guardian_name", "guardian_contact", "school", "level", "notes", "created_by_account_id", "status", "created_at", "updated_at"];
const enrolmentColumns = ["id", "class_id", "student_id", "status", "enrolled_at", "ended_at"];
const referenceColumns = ["id", "attendance_session_id", "class_id", "status", "check_in_time"];
const jsonRow = (alias: string, columns: string[]) => `json_object(${columns.map(column => `'${column}',${alias}.${column}`).join(",")})`;

function statements(db: ApplicationDatabase, operationId: string, postgres: boolean) {
  const op = "(SELECT op FROM removal_context)";
  const stmt = (source: string) => db.prepare(`WITH removal_context AS (SELECT CAST(? AS text) AS op) ${source.replaceAll("$op", op)}`).bind(operationId);
  const ids = (field: string) => postgres ? `SELECT jsonb_array_elements_text(CAST(${field} AS jsonb))` : `SELECT value FROM json_each(${field})`;
  const selected = ids("(SELECT student_ids FROM student_removal_operations WHERE id=$op)");
  const affected = ids("(SELECT affected_class_ids FROM student_removal_operations WHERE id=$op)");
  const pending = "EXISTS (SELECT 1 FROM student_removal_operations WHERE id=$op AND completed=0)";
  const clock = postgres ? "CAST(EXTRACT(EPOCH FROM clock_timestamp())*1000 AS bigint)" : "CAST((julianday('now')-2440587.5)*86400000 AS integer)";
  // SQLite 3.54+ drops the JSON subtype when an array crosses a scalar subquery, so
  // json(...) re-applies it; otherwise json_object nests the array as a string.
  const jsonArray = (sql: string) => postgres ? `COALESCE((SELECT jsonb_agg(to_jsonb(item)) FROM (${sql}) item),'[]'::jsonb)` : `json((SELECT COALESCE(json_group_array(json(item)),json('[]')) FROM (${sql})))`;
  const entity = postgres ? "to_jsonb(st)" : jsonRow("st", studentColumns);
  const enrolments = jsonArray(postgres ? "SELECT e.* FROM enrolments e WHERE e.student_id=st.id ORDER BY e.id" : `SELECT ${jsonRow("e", enrolmentColumns)} AS item FROM enrolments e WHERE e.student_id=st.id ORDER BY e.id`);
  const references = jsonArray(postgres ? `SELECT ${referenceColumns.map(c => `ar.${c}`).join(",")} FROM attendance_records ar WHERE ar.student_id=st.id ORDER BY ar.id` : `SELECT ${jsonRow("ar", referenceColumns)} AS item FROM attendance_records ar WHERE ar.student_id=st.id ORDER BY ar.id`);
  const snapshot = `${postgres ? "jsonb_build_object" : "json_object"}('entity',${entity},'enrolments',${enrolments},'historicalAttendanceReferences',${references})`;
  const classSql = `SELECT class_id FROM enrolments WHERE student_id IN (${selected}) UNION SELECT class_id FROM attendance_records WHERE student_id IN (${selected})`;
  const classJson = postgres ? `(SELECT COALESCE(jsonb_agg(class_id),'[]'::jsonb)::text FROM (${classSql}) c)` : `(SELECT COALESCE(json_group_array(class_id),'[]') FROM (${classSql}) c)`;
  return { stmt, selected, affected, pending, clock, snapshot, classJson };
}

async function readReceipt(db: ApplicationDatabase, actor: Actor, operationId: string, studentIds: string[], statusCheck = false) {
  let receipt: Row | null;
  try { receipt = await db.prepare("SELECT * FROM student_removal_operations WHERE id=?").bind(operationId).first<Row>(); }
  catch (error) {
    const missingSchema=/no such table|no such column|relation .* does not exist|column .* does not exist/i.test(error instanceof Error?error.message:"");
    throw new StudentRemovalError(`${missingSchema?"Student removal is unavailable: the operation receipt schema is not ready.":"The operation receipt could not be read right now."} ${statusCheck ? "The previous outcome cannot be checked; do not submit another deletion." : "No deletion was started."}`,503,missingSchema?"STUDENT_REMOVAL_SCHEMA_NOT_READY":"STUDENT_REMOVAL_RECEIPT_UNAVAILABLE",statusCheck?"UNCONFIRMED":"NOT_REMOVED");
  }
  if (receipt && (receipt.requested_by_account_id !== actor.id || receipt.student_ids !== JSON.stringify(studentIds))) throw new StudentRemovalError("This operation ID belongs to a different selection or account. Nothing was changed by this request.", 409, "REMOVAL_MISMATCH", "NOT_REMOVED");
  return receipt;
}

/** Pure receipt reads: never fences, resumes, or submits a removal. */
export async function studentRemovalSupersessionStatus(db: ApplicationDatabase, actor: Actor, operation: unknown, ids: unknown, postgres: boolean, observedAt: unknown) {
  authorize(actor);
  const { operationId, studentIds } = studentRemovalInput(operation, ids);
  const old = await db.prepare("SELECT requested_by_account_id,student_ids,created_at,completed FROM student_removal_operations WHERE id=?").bind(operationId).first<Row>();
  const originalIds = old ? new Set(parseIds(old.student_ids)) : null;
  if (old && (old.requested_by_account_id !== actor.id || studentIds.some(studentId => !originalIds!.has(studentId)))) {
    throw new StudentRemovalError("Operation identity belongs to another account or selection.", 409, "REMOVAL_MISMATCH");
  }
  const pending = { ok: true, operationId, accountId: actor.id, outcome: "UNCONFIRMED" };
  // Prefer the original completed receipt over supersession of an unknown one.
  if(Number(old?.completed))return pending;
  // An absent legacy receipt has no server timestamp. A retained journal start
  // or verification timestamp supplies a conservative lower bound; no bound
  // means that an earlier historical deletion cannot be called superseding.
  const since = old?.created_at ?? observedAt;
  if (typeof since !== "string" || !Number.isFinite(Date.parse(since))) return pending;
  const wanted = postgres ? "SELECT jsonb_array_elements_text(CAST(? AS jsonb)) AS student_id" : "SELECT value AS student_id FROM json_each(?)";
  const covered = postgres ? "SELECT jsonb_array_elements_text(CAST(r.student_ids AS jsonb)) AS student_id" : "SELECT value AS student_id FROM json_each(r.student_ids)";
  const after = postgres ? "r.created_at>CAST(? AS timestamptz)" : "julianday(r.created_at)>julianday(?)";
  const newer = await db.prepare(`SELECT r.id,r.created_at FROM student_removal_operations r
    WHERE r.requested_by_account_id=? AND r.id!=? AND r.completed=1 AND ${after}
      AND NOT EXISTS(SELECT 1 FROM (${wanted}) wanted WHERE NOT EXISTS(SELECT 1 FROM (${covered}) covered WHERE covered.student_id=wanted.student_id))
    ORDER BY r.created_at DESC,r.id DESC LIMIT 1`).bind(actor.id, operationId, since, JSON.stringify(studentIds)).first<Row>();
  return newer ? { ...pending, outcome: "SUPERSEDED", completedOperationId: String(newer.id), receiptCreatedAt: String(newer.created_at), coveredStudentIds: studentIds } : pending;
}

export async function studentRemovalStatus(db: ApplicationDatabase, actor: Actor, operation: unknown, ids: unknown, postgres: boolean, compact = false, fenceMissing = false) {
  authorize(actor);
  const { operationId, studentIds } = studentRemovalInput(operation, ids);
  let receipt = await readReceipt(db, actor, operationId, studentIds, true);
  if(!receipt&&fenceMissing){
    const metadata=JSON.stringify({studentIds,reason:"The operation was not accepted. It is safely fenced; no deletion can start with this identity."});
    // Share the deletion transaction's actor lock. If its COMMIT is in flight,
    // this waits and observes the durable receipt before fencing anything.
    await db.batch([db.prepare("UPDATE accounts SET id=id WHERE id=?").bind(actor.id),db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) SELECT ?,?,'STUDENT_REMOVAL_NOT_ACCEPTED','STUDENT_BATCH',?,? WHERE NOT EXISTS(SELECT 1 FROM student_removal_operations WHERE id=?) ON CONFLICT(id) DO NOTHING").bind(`student-removal-fenced:${operationId}`,actor.id,operationId,metadata,operationId)]);
    receipt=await readReceipt(db,actor,operationId,studentIds,true);
  }
  if(!receipt){const fenced=await db.prepare("SELECT account_id,metadata FROM audit_logs WHERE id=? AND action='STUDENT_REMOVAL_NOT_ACCEPTED'").bind(`student-removal-fenced:${operationId}`).first<Row>();if(fenced){const data=JSON.parse(String(fenced.metadata));if(fenced.account_id!==actor.id||JSON.stringify(data.studentIds)!==JSON.stringify(studentIds))throw new StudentRemovalError("Operation identity belongs to another account or selection.",409,"REMOVAL_MISMATCH","NOT_REMOVED");return {ok:true,operationId,outcome:"NOT_REMOVED",error:data.reason};}}

  if (!receipt || !Number(receipt.completed)) {
    const jsonIds = postgres ? "SELECT jsonb_array_elements_text(CAST(? AS jsonb))" : "SELECT value FROM json_each(?)";
    const present = await db.prepare(`SELECT id FROM students WHERE id IN (${jsonIds}) ORDER BY id`).bind(JSON.stringify(studentIds)).all<Row>();
    return { ok: true, operationId, outcome: "UNCONFIRMED", presentStudentIds: present.results.map(row => String(row.id)),
      ...(!fenceMissing ? {verificationBlocked:true,verificationCode:receipt?"LEGACY_RECEIPT_INCOMPLETE":"LEGACY_RECEIPT_MISSING"} : {}),
      error: !fenceMissing ? (receipt?"The historical receipt is incomplete. Its outcome requires investigation; current Student presence does not prove rollback.":"No receipt was found for this historical operation. Its outcome requires investigation; current Student presence does not prove rollback.") : "Removal is not yet confirmed. Check the result again; do not submit another deletion." };
  }
  if (compact) {
    const selectedIds = postgres ? "SELECT jsonb_array_elements_text(CAST(? AS jsonb))" : "SELECT value FROM json_each(?)";
    // Confirmation must not wait for aggregates over every affected Class's
    // entire Attendance history. Home refreshes counts once after completion.
    const snapshotName=postgres?"CAST(s.snapshot_json AS jsonb)->'entity'->>'english_full_name'":"json_extract(s.snapshot_json,'$.entity.english_full_name')";
    // Recover only readable names for the already-authorized exact receipt.
    // No Student metadata or complete Recovery snapshot is returned to clients.
    const projection=await db.prepare(`WITH selected(student_id) AS (${selectedIds}) SELECT selected.student_id,st.id AS present_id,COALESCE(${snapshotName},st.english_full_name) AS student_name FROM selected LEFT JOIN students st ON st.id=selected.student_id LEFT JOIN recovery_snapshots s ON s.id=(? || ':' || selected.student_id) ORDER BY selected.student_id`).bind(JSON.stringify(studentIds),operationId).all<Row>();
    const present=projection.results.filter(row=>row.present_id!=null);
    return { ok: true, outcome: "COMPLETED", operationId, studentsPermanentlyRemoved: true,
      studentIds: studentIds.filter(id => !present.some(row => row.present_id === id)), restoredStudentIds: present.map(row => String(row.present_id)), sessionCounts: [],
      studentNames:Object.fromEntries(projection.results.filter(row=>typeof row.student_name==='string').map(row=>[String(row.student_id),String(row.student_name)])),
      timing: { snapshot_ms: Number(receipt.snapshot_ms), database_ms: Number(receipt.database_ms) } };
  }
  const { stmt, affected, selected } = statements(db, operationId, postgres);
  const classScope="(?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))";
  const scoped=(sql:string)=>stmt(sql).bind(operationId,actor.role,actor.teacherId??null,actor.teacherId??null);
  const results = await db.batch([
    scoped(`SELECT e.class_id,e.student_id,e.status AS enrolment_status,st.status AS student_status,st.english_full_name,st.preferred_name,st.level FROM enrolments e JOIN students st ON st.id=e.student_id JOIN classes c ON c.id=e.class_id WHERE e.class_id IN (${affected}) AND e.status='ACTIVE' AND st.status='ACTIVE' AND ${classScope} ORDER BY e.class_id,st.english_full_name`),
    scoped(`SELECT s.id,s.class_id,s.status,
      (SELECT COUNT(*) FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=s.class_id AND e.status='ACTIVE' AND st.status='ACTIVE') AS roster_count,
      COUNT(ar.id) AS total_count,SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present_count,
      SUM(CASE WHEN ar.status IN ('ABSENT','LEAVE') THEN 1 ELSE 0 END) AS absent_count,SUM(CASE WHEN ar.status='LEAVE' THEN 1 ELSE 0 END) AS leave_count,SUM(CASE WHEN ar.status='LATE' THEN 1 ELSE 0 END) AS late_count
      FROM attendance_sessions s JOIN classes c ON c.id=s.class_id LEFT JOIN attendance_records ar ON ar.attendance_session_id=s.id WHERE s.class_id IN (${affected}) AND ${classScope} GROUP BY s.id,s.class_id,s.status`),
    db.prepare("SELECT COUNT(*) AS count FROM students WHERE status='ACTIVE'"),
    db.prepare(`SELECT COUNT(*) AS total,SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) AS present FROM attendance_records ar JOIN attendance_sessions s ON s.id=ar.attendance_session_id JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id WHERE s.status='CLOSED' AND ar.status IN ('PRESENT','LATE','ABSENT','LEAVE') AND li.status NOT IN ('CANCELLED','REPLACED') AND li.lesson_date<=?${actor.role === "TEACHER" ? " AND (c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?))" : ""}`).bind(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),...(actor.role === "TEACHER" ? [actor.teacherId,actor.teacherId] : [])),
    stmt(`SELECT id FROM students WHERE id IN (${selected}) ORDER BY id`),
    ...(actor.role==="TEACHER"?[scoped(`SELECT c.id FROM classes c WHERE c.id IN (${affected}) AND ${classScope} ORDER BY c.id`)]:[]),
  ]);
  const rate = results[3].results[0];
  return { ok: true, outcome: "COMPLETED", operationId, studentsPermanentlyRemoved: true, studentIds: studentIds.filter(id => !results[4].results.some(row => String(row.id) === id)), restoredStudentIds: results[4].results.map(row => String(row.id)),
    affectedClassIds: actor.role==="TEACHER"?results[5].results.map(row=>String(row.id)):parseIds(receipt.affected_class_ids), rosters: results[0].results, sessionCounts: results[1].results,
    activeStudentCount: Number(results[2].results[0].count), attendanceRate: Number(rate.total) ? Math.round(Number(rate.present) / Number(rate.total) * 100) : null,
    timing: { snapshot_ms: Number(receipt.snapshot_ms), database_ms: Number(receipt.database_ms) } };
}

export async function bulkPermanentlyRemoveStudents(db: ApplicationDatabase, actor: Actor, operation: unknown, ids: unknown, postgres: boolean, compact = false) {
  authorize(actor);
  const { operationId, studentIds } = studentRemovalInput(operation, ids);
  const started = performance.now();
  const receipt = await readReceipt(db, actor, operationId, studentIds);
  if (Number(receipt?.completed)) return studentRemovalStatus(db, actor, operationId, studentIds, postgres, compact);
  const { stmt, selected, pending, clock, snapshot, classJson } = statements(db, operationId, postgres);
  const expires = new Date(Date.now() + RECOVERY_RETENTION_DAYS * 86400000).toISOString();
  try {
    await db.batch([
      db.prepare(`INSERT INTO student_removal_operations(id,requested_by_account_id,student_ids,student_count,validated_count,expires_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).bind(operationId, actor.id, JSON.stringify(studentIds), studentIds.length, studentIds.length, expires),
      // Lock the durable operation first (same-operation retries wait here), then
      // the account and Student FK parents. Snapshots are read under these locks.
      stmt("UPDATE student_removal_operations SET id=id WHERE id=$op"),
      stmt(`UPDATE accounts SET id=id WHERE id=(SELECT requested_by_account_id FROM student_removal_operations WHERE id=$op) AND ${pending}`),
      stmt(`UPDATE students SET id=id WHERE id IN (${selected}) AND ${pending}`),
      db.prepare(`UPDATE student_removal_operations SET validated_count=CASE WHEN requested_by_account_id=? AND student_ids=? AND EXISTS(SELECT 1 FROM accounts WHERE id=? AND role=? AND status='ACTIVE') AND NOT EXISTS(SELECT 1 FROM audit_logs WHERE id=('student-removal-fenced:' || student_removal_operations.id)) AND (completed=1 OR (SELECT COUNT(*) FROM students WHERE id IN (${postgres ? "SELECT jsonb_array_elements_text(CAST(student_ids AS jsonb))" : "SELECT value FROM json_each(student_ids)"}))=student_count) THEN student_count ELSE -1 END WHERE id=?`).bind(actor.id, JSON.stringify(studentIds), actor.id, actor.actorRole ?? actor.role, operationId),
      stmt(`UPDATE enrolments SET id=id WHERE student_id IN (${selected}) AND ${pending}`),
      stmt(`UPDATE attendance_records SET id=id WHERE student_id IN (${selected}) AND ${pending}`),
      stmt(`UPDATE student_removal_operations SET affected_class_ids=${classJson},stage_started_ms=${clock} WHERE id=$op AND completed=0`),
      stmt(`INSERT INTO recovery_snapshots(id,entity_type,entity_id,snapshot_version,snapshot_json,deleted_by_account_id,deleted_by_role,expires_at,restore_status,calendar_cleanup_status)
        SELECT $op || ':' || st.id,'STUDENT',st.id,1,${snapshot},r.requested_by_account_id,a.role,${postgres ? "CAST(r.expires_at AS timestamptz)" : "r.expires_at"},'AVAILABLE','NOT_REQUIRED'
        FROM students st JOIN student_removal_operations r ON r.id=$op JOIN accounts a ON a.id=r.requested_by_account_id WHERE st.id IN (${selected}) AND r.completed=0`),
      // A CHECK receipt makes a missing/ignored snapshot an atomic failure.
      stmt(`UPDATE student_removal_operations SET validated_count=CASE WHEN (SELECT COUNT(*) FROM recovery_snapshots s WHERE s.id LIKE ($op || ':%') AND s.restore_status='AVAILABLE')=student_count THEN student_count ELSE -1 END,snapshot_ms=${clock}-stage_started_ms,stage_started_ms=${clock} WHERE id=$op AND completed=0`),
      stmt(`INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata)
        SELECT $op || ':audit:' || st.id,r.requested_by_account_id,'STUDENT_PERMANENT_REMOVE','STUDENT',st.id,'{"operationId":"' || r.id || '","recoveryRetentionDays":90}'
        FROM students st JOIN student_removal_operations r ON r.id=$op WHERE st.id IN (${selected}) AND ${pending}`),
      stmt(`DELETE FROM attendance_records WHERE student_id IN (${selected}) AND ${pending}`),
      stmt(`DELETE FROM enrolments WHERE student_id IN (${selected}) AND ${pending}`),
      stmt(`DELETE FROM students WHERE id IN (${selected}) AND ${pending}`),
      stmt(`UPDATE student_removal_operations SET validated_count=CASE WHEN NOT EXISTS(SELECT 1 FROM students WHERE id IN (${selected})) THEN student_count ELSE -1 END,completed=1,database_ms=${clock}-stage_started_ms WHERE id=$op AND completed=0`),
    ]);
  } catch (error) {
    console.error("brightpath_student_removal_failure", { operation_id: operationId, transaction_ms: Math.round(performance.now() - started), reason: error instanceof Error ? error.message : "database failure" });
    // A lost COMMIT response is ambiguous. Read the receipt rather than claiming
    // rollback or encouraging a new operation against these Students.
    try { const result = await studentRemovalStatus(db, actor, operationId, studentIds, postgres, compact); if (result.outcome === "COMPLETED") return result; } catch { /* retain uncertainty */ }
    const message = error instanceof Error ? error.message : "";
    const rollbackKnown = Boolean(error && typeof error === "object" && "transactionRolledBack" in error && error.transactionRolledBack) || /constraint|does not exist|no such table|no such column/i.test(message);
    if (rollbackKnown) {
      const reason = /foreign key/i.test(message) ? "A related Student dependency blocked removal." : /student_removal_complete_check/i.test(message) ? "The selection or account changed, or a recovery snapshot was incomplete." : "A recovery snapshot or database write failed.";
      throw new StudentRemovalError(`${reason} The transaction was rolled back; no Students were removed by this operation.`, 503, "STUDENT_REMOVAL_ROLLED_BACK", "NOT_REMOVED", /foreign key|student_removal_complete_check/i.test(message));
    }
    throw new StudentRemovalError("Removal could not be confirmed. A snapshot, dependency or database check failed, or the response was lost. Check the result before doing anything else; do not submit another deletion.", 503, "STUDENT_REMOVAL_UNCONFIRMED");
  }
  const result = await studentRemovalStatus(db, actor, operationId, studentIds, postgres, compact);
  console.info("brightpath_student_removal_timing", { operation_id: operationId, ...result.timing, transaction_and_projection_ms: Math.round(performance.now() - started) });
  return result;
}
