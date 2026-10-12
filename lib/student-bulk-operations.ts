import type { ApplicationDatabase } from "@/lib/database";

type Actor = { id: string; role: string; actorRole?: string; teacherId?: string | null };
type Row = Record<string, unknown>;
export type StudentBulkMode = "enrol" | "remove" | "archive";
export async function studentBulkOperation(db: ApplicationDatabase, actor: Actor, body: Row, postgres: boolean, checkOnly = false) {
  if (!["MAIN_ADMIN", "TEACHER"].includes(actor.role)) throw new Response(JSON.stringify({ error: "Student management access denied." }), { status: 403 });
  if (!Array.isArray(body.studentIds) || !body.studentIds.length || body.studentIds.length > 200 || body.studentIds.some(v => typeof v !== "string" || !v.trim() || v.length > 200)) throw new Response(JSON.stringify({ error: "Select 1 to 200 valid Student IDs." }), { status: 400 });
  const ids = [...new Set((body.studentIds as string[]).map(v => v.trim()))].sort();
  const mode = String(body.mode) as StudentBulkMode;
  if (!["enrol", "remove", "archive"].includes(mode)) throw new Response(JSON.stringify({ error: "Invalid Student operation." }), { status: 400 });
  const classId = typeof body.classId === "string" ? body.classId : "";
  const list = postgres ? "SELECT jsonb_array_elements_text(CAST(? AS jsonb))" : "SELECT value FROM json_each(?)";
  const account = "EXISTS(SELECT 1 FROM accounts a WHERE a.id=? AND a.role=? AND a.status='ACTIVE' AND (a.role='MAIN_ADMIN' OR a.teacher_id=?))";
  const classAccess = "EXISTS(SELECT 1 FROM classes c WHERE c.id=? AND c.status='ACTIVE' AND (?='MAIN_ADMIN' OR c.teacher_id=? OR EXISTS(SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)))";
  const guard = account + (mode === "archive" ? "" : ` AND ${classAccess}`);
  const guardValues = [actor.id, actor.actorRole ?? actor.role, actor.teacherId ?? null, ...(mode === "archive" ? [] : [classId, actor.role, actor.teacherId ?? null, actor.teacherId ?? null])];
  const access = mode === "archive" ? true : await db.prepare(`SELECT 1 AS allowed WHERE ${guard}`).bind(...guardValues).first();
  if (!access) throw new Response(JSON.stringify({ error: "Account or Class not found or access denied." }), { status: 403 });
  const selected = `id IN (${list})`;
  const json = JSON.stringify(ids);
  const state = () => db.prepare(`SELECT st.id,st.status,st.english_full_name,
    CASE WHEN EXISTS(SELECT 1 FROM enrolments e WHERE e.student_id=st.id AND e.class_id=? AND e.status='ACTIVE') THEN 1 ELSE 0 END AS enrolled,
    CASE WHEN ${guard} THEN 1 ELSE 0 END AS allowed FROM students st WHERE st.${selected} ORDER BY st.id`).bind(classId,...guardValues,json);
  let rows: Row[];
  let roster: Row[] | undefined;
  if (checkOnly) rows = (await state().all<Row>()).results;
  else {
    const statements = postgres && mode === "archive" ? [] : [db.prepare("UPDATE accounts SET id=id WHERE id=?").bind(actor.id)];
    if (mode !== "archive") statements.push(db.prepare("UPDATE classes SET id=id WHERE id=?").bind(classId));
    if(mode!=="archive")statements.push(db.prepare(`UPDATE students SET id=id WHERE ${selected}`).bind(json));
    // Every write rechecks the active actor and saved Class relationship under
    // the transaction locks. Students are centre-wide shared records.
    if (mode === "enrol") statements.push(db.prepare(`INSERT INTO enrolments(id,class_id,student_id,status)
      SELECT lower(hex(randomblob(16))),?,st.id,'ACTIVE' FROM students st WHERE st.${selected} AND st.status='ACTIVE' AND ${guard}
      ON CONFLICT(class_id,student_id) DO UPDATE SET status='ACTIVE',ended_at=NULL WHERE enrolments.status!='ACTIVE'`).bind(classId,json,...guardValues));
    if (mode === "remove") statements.push(db.prepare(`UPDATE enrolments SET status='INACTIVE',ended_at=CURRENT_TIMESTAMP WHERE class_id=? AND student_id IN (${list}) AND status='ACTIVE' AND ${guard}`).bind(classId,json,...guardValues));
    if (mode === "archive" && !postgres) statements.push(
      db.prepare(`UPDATE students SET status='ARCHIVED',updated_at=CURRENT_TIMESTAMP WHERE ${selected} AND status='ACTIVE' AND ${guard}`).bind(json,...guardValues),
      db.prepare(`UPDATE enrolments SET status='INACTIVE',ended_at=COALESCE(ended_at,CURRENT_TIMESTAMP) WHERE student_id IN (SELECT id FROM students WHERE ${selected} AND status='ARCHIVED') AND status='ACTIVE' AND ${guard}`).bind(json,...guardValues),
      db.prepare(`DELETE FROM attendance_records WHERE student_id IN (SELECT id FROM students WHERE ${selected} AND status='ARCHIVED') AND status='PENDING' AND method IS NULL AND check_in_time IS NULL AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN') AND ${guard}`).bind(json,...guardValues),
    );
    if(mode!=="archive"||!postgres)statements.push(state());
    const includeRoster=body.compact!==true&&mode!=="archive";
    if(includeRoster)statements.push(db.prepare(`SELECT e.class_id,e.student_id,e.status AS enrolment_status,e.enrolled_at,e.ended_at,st.status AS student_status,st.english_full_name,st.preferred_name,st.level FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' AND ${guard} ORDER BY st.english_full_name`).bind(classId,...guardValues));
    try {
      if(postgres&&mode==="archive") {
        // Writable CTEs share one PostgreSQL transaction/snapshot and one
        // adapter round trip. Actor -> Student key locks order the cleanup;
        // RETURNING supplies the new state instead of rereading old MVCC rows.
        const archive=db.prepare(`WITH input_ids AS (SELECT jsonb_array_elements_text(CAST(? AS jsonb)) AS id),
          actor AS (UPDATE accounts a SET id=a.id WHERE a.id=? AND a.role=? AND a.status='ACTIVE' AND (a.role='MAIN_ADMIN' OR a.teacher_id=?) RETURNING a.id),
          archived AS (UPDATE students st SET id=st.id,status='ARCHIVED',updated_at=CASE WHEN st.status='ACTIVE' THEN CURRENT_TIMESTAMP ELSE st.updated_at END
            WHERE st.id IN (SELECT id FROM input_ids) AND st.status IN ('ACTIVE','ARCHIVED') AND EXISTS(SELECT 1 FROM actor) RETURNING st.id),
          ended AS (UPDATE enrolments SET status='INACTIVE',ended_at=COALESCE(ended_at,CURRENT_TIMESTAMP)
            WHERE student_id IN (SELECT id FROM archived) AND status='ACTIVE' RETURNING id),
          cleared AS (DELETE FROM attendance_records WHERE student_id IN (SELECT id FROM archived) AND status='PENDING' AND method IS NULL AND check_in_time IS NULL
            AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN') RETURNING id)
          SELECT st.id,st.english_full_name,CASE WHEN st.id IN (SELECT id FROM archived) THEN 'ARCHIVED' ELSE st.status END AS status,
            0 AS enrolled,CASE WHEN EXISTS(SELECT 1 FROM actor) THEN 1 ELSE 0 END AS allowed FROM students st WHERE st.id IN (SELECT id FROM input_ids) ORDER BY st.id`)
          .bind(json,actor.id,actor.actorRole??actor.role,actor.teacherId??null);
        rows=(await db.batch([archive]))[0].results;
      } else {
        const saved=await db.batch(statements);rows=saved.at(includeRoster?-2:-1)?.results??[];if(includeRoster)roster=saved.at(-1)?.results??[];
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : "Database failure";
      const rolledBack = /constraint/i.test(message) || Boolean(error && typeof error === "object" && "transactionRolledBack" in error && error.transactionRolledBack);
      return { ok: true, mode, classId, studentIds: [], splitSafe: rolledBack && /constraint/i.test(message), results: ids.map(studentId => ({ studentId, status: rolledBack ? "FAILED" : "UNCONFIRMED", reason: rolledBack ? "The batch was rolled back because a dependency or database write failed." : "The database outcome is unconfirmed; reconciling current state." })) };
    }
  }
  const results = ids.map(studentId => {
    const row = rows.find(r => r.id === studentId);
    if (!row) return { studentId, status: "FAILED", reason: "Student no longer exists." };
    if (!Number(row.allowed)) return { studentId, status: "FAILED", reason: "Account or Class permission changed." };
    if (mode !== "remove" && mode !== "archive" && row.status !== "ACTIVE") return { studentId, status: "FAILED", reason: "Student is archived." };
    const done = mode === "archive" ? row.status === "ARCHIVED" : mode === "enrol" ? Number(row.enrolled) === 1 : Number(row.enrolled) === 0;
    return { studentId, status: done ? "SUCCEEDED" : checkOnly ? "UNCONFIRMED" : "FAILED", reason: done ? "" : "The requested state was not confirmed." };
  });
  const studentIds = results.filter(r => r.status === "SUCCEEDED").map(r => r.studentId);
  return { ok: true, mode, classId, studentIds, results, ...(roster?{roster,rosterCount:roster.length}:{}), ...(mode==="archive"?{status:"ARCHIVED"}:{}) };
}
