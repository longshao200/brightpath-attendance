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
  // A committed receipt is independent of a later Archive/Restore or response
  // delivery. Use the existing audit ledger; no new schema/migration is needed.
  const operationId = typeof body.operationId === "string" ? body.operationId : "";
  if(operationId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(operationId))throw new Response(JSON.stringify({error:"Invalid Student operation identity."}),{status:400});
  const receiptId = `student-bulk:${operationId}`;
  const intent = {version:1,mode,classId,studentIds:ids,role:actor.role,teacherId:actor.teacherId??null,state:"REGISTERED"};
  const readReceipt = async (registered?:Row) => {
    if(!operationId)return null;
    const row=registered??await db.prepare("SELECT account_id,metadata FROM audit_logs WHERE id=? AND action='STUDENT_BULK_OPERATION'").bind(receiptId).first<Row>();
    if(!row)return null;
    const receipt=JSON.parse(String(row.metadata));
    if(row.account_id!==actor.id || receipt.mode!==mode || receipt.classId!==classId || JSON.stringify(receipt.studentIds)!==json || receipt.role!==actor.role || receipt.teacherId!==(actor.teacherId??null))throw new Response(JSON.stringify({error:"Operation identity belongs to another account, scope or selection."}),{status:409});
    return receipt;
  };
  const registered=operationId&&!checkOnly?(await db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES(?,?,'STUDENT_BULK_OPERATION','STUDENT_BATCH',?,?) ON CONFLICT(id) DO UPDATE SET id=audit_logs.id RETURNING account_id,metadata").bind(receiptId,actor.id,operationId,JSON.stringify(intent)).all<Row>()).results[0]:undefined;
  let receipt=await readReceipt(registered);
  if(operationId&&checkOnly&&!receipt&&body.receiptVersion===1){
    // An absent receipt alone is not proof: fence the delayed original POST
    // under its actor lock. A concurrently accepted intent wins the unique key.
    const results=ids.map(studentId=>({studentId,status:"FAILED",reason:"The operation was not accepted. It is now safely fenced; retry may submit a new operation."}));
    await db.batch([db.prepare("UPDATE accounts SET id=id WHERE id=?").bind(actor.id),db.prepare("INSERT INTO audit_logs(id,account_id,action,entity_type,entity_id,metadata) VALUES(?,?,'STUDENT_BULK_OPERATION','STUDENT_BATCH',?,?) ON CONFLICT(id) DO NOTHING").bind(receiptId,actor.id,operationId,JSON.stringify({...intent,state:"FAILED",results}))]);
    receipt=await readReceipt();
  }
  if(receipt?.state==="FAILED")return {ok:true,operationId,mode,classId,studentIds:[],results:receipt.results};
  const receiptPending=postgres?"CAST(metadata AS jsonb)->>'state'='REGISTERED'":"json_extract(metadata,'$.state')='REGISTERED'";
  const writeGuard=guard+(operationId?` AND EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND ${receiptPending})`:"");
  const writeValues=[...guardValues,...(operationId?[receiptId]:[])];
  const state = () => db.prepare(`SELECT st.id,st.status,st.english_full_name,
    CASE WHEN EXISTS(SELECT 1 FROM enrolments e WHERE e.student_id=st.id AND e.class_id=? AND e.status='ACTIVE') THEN 1 ELSE 0 END AS enrolled,
    CASE WHEN ${guard} THEN 1 ELSE 0 END AS allowed FROM students st WHERE st.${selected} ORDER BY st.id`).bind(classId,...guardValues,json);
  let rows: Row[];
  let roster: Row[] | undefined;
  if (operationId && ((checkOnly && (receipt || body.receiptVersion===1)) || receipt?.state === "COMPLETED")) {
    if(receipt?.state!=="COMPLETED")return {ok:true,operationId,mode,classId,accepted:Boolean(receipt),studentIds:[],results:ids.map(studentId=>({studentId,status:"UNCONFIRMED",reason:receipt?"Accepted operation is still processing; automatic verification continues.":"Acceptance is not yet confirmed; automatic verification continues."}))};
    rows=receipt.rows;
  }
  else if (checkOnly) rows = (await state().all<Row>()).results;
  else {
    const statements = postgres && mode === "archive" ? [] : [...(operationId?[db.prepare("UPDATE audit_logs SET id=id WHERE id=?").bind(receiptId)]:[]),db.prepare("UPDATE accounts SET id=id WHERE id=?").bind(actor.id)];
    if (mode !== "archive") statements.push(db.prepare("UPDATE classes SET id=id WHERE id=?").bind(classId));
    if(mode!=="archive")statements.push(db.prepare(`UPDATE students SET id=id WHERE ${selected}`).bind(json));
    // Every write rechecks the active actor and saved Class relationship under
    // the transaction locks. Students are centre-wide shared records.
    if (mode === "enrol") statements.push(db.prepare(`INSERT INTO enrolments(id,class_id,student_id,status)
      SELECT lower(hex(randomblob(16))),?,st.id,'ACTIVE' FROM students st WHERE st.${selected} AND st.status='ACTIVE' AND ${writeGuard}
      ON CONFLICT(class_id,student_id) DO UPDATE SET status='ACTIVE',ended_at=NULL WHERE enrolments.status!='ACTIVE'`).bind(classId,json,...writeValues));
    if (mode === "remove") statements.push(db.prepare(`UPDATE enrolments SET status='INACTIVE',ended_at=CURRENT_TIMESTAMP WHERE class_id=? AND student_id IN (${list}) AND status='ACTIVE' AND ${writeGuard}`).bind(classId,json,...writeValues));
    if (mode === "archive" && !postgres) statements.push(
      db.prepare(`UPDATE students SET status='ARCHIVED',updated_at=CURRENT_TIMESTAMP WHERE ${selected} AND status='ACTIVE' AND ${writeGuard}`).bind(json,...writeValues),
      db.prepare(`UPDATE enrolments SET status='INACTIVE',ended_at=COALESCE(ended_at,CURRENT_TIMESTAMP) WHERE student_id IN (SELECT id FROM students WHERE ${selected} AND status='ARCHIVED') AND status='ACTIVE' AND ${writeGuard}`).bind(json,...writeValues),
      db.prepare(`DELETE FROM attendance_records WHERE student_id IN (SELECT id FROM students WHERE ${selected} AND status='ARCHIVED') AND status='PENDING' AND method IS NULL AND check_in_time IS NULL AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN') AND ${writeGuard}`).bind(json,...writeValues),
    );
    const capture = `SELECT st.id,st.status,CASE WHEN EXISTS(SELECT 1 FROM enrolments e WHERE e.student_id=st.id AND e.class_id=? AND e.status='ACTIVE') THEN 1 ELSE 0 END AS enrolled,CASE WHEN ${guard} THEN 1 ELSE 0 END AS allowed FROM students st WHERE st.${selected}`;
    const rowsJson=postgres?`COALESCE((SELECT jsonb_agg(to_jsonb(item)) FROM (${capture}) item),'[]'::jsonb)`:`(SELECT COALESCE(json_group_array(json_object('id',item.id,'status',item.status,'enrolled',item.enrolled,'allowed',item.allowed)),json('[]')) FROM (${capture}) item)`;
    const receiptMeta=postgres?`(CAST(? AS jsonb)||jsonb_build_object('state','COMPLETED','rows',${rowsJson}))::text`:`json_set(?,'$.state','COMPLETED','$.rows',json(${rowsJson}))`;
    const saveReceipt=()=>db.prepare(`UPDATE audit_logs SET metadata=${receiptMeta} WHERE id=? AND ${receiptPending} RETURNING metadata`).bind(JSON.stringify(intent),classId,...guardValues,json,receiptId);
    if(mode!=="archive"||!postgres){if(operationId)statements.push(saveReceipt());else statements.push(state());}
    const includeRoster=body.compact!==true&&mode!=="archive";
    if(includeRoster)statements.push(db.prepare(`SELECT e.class_id,e.student_id,e.status AS enrolment_status,e.enrolled_at,e.ended_at,st.status AS student_status,st.english_full_name,st.preferred_name,st.level FROM enrolments e JOIN students st ON st.id=e.student_id WHERE e.class_id=? AND e.status='ACTIVE' AND st.status='ACTIVE' AND ${guard} ORDER BY st.english_full_name`).bind(classId,...guardValues));
    try {
      if(postgres&&mode==="archive") {
        // Writable CTEs share one PostgreSQL transaction/snapshot and one
        // adapter round trip. Actor -> Student key locks order the cleanup;
        // RETURNING supplies the new state instead of rereading old MVCC rows.
        const archive=db.prepare(`WITH ${operationId?`intent AS (SELECT id FROM audit_logs WHERE id=? AND ${receiptPending} FOR UPDATE),`:""} input_ids AS (SELECT jsonb_array_elements_text(CAST(? AS jsonb)) AS id),
          actor AS (UPDATE accounts a SET id=a.id WHERE a.id=? AND a.role=? AND a.status='ACTIVE' AND (a.role='MAIN_ADMIN' OR a.teacher_id=?) ${operationId?'AND EXISTS(SELECT 1 FROM intent)':''} RETURNING a.id),
          archived AS (UPDATE students st SET id=st.id,status='ARCHIVED',updated_at=CASE WHEN st.status='ACTIVE' THEN CURRENT_TIMESTAMP ELSE st.updated_at END
            WHERE st.id IN (SELECT id FROM input_ids) AND st.status IN ('ACTIVE','ARCHIVED') AND EXISTS(SELECT 1 FROM actor) RETURNING st.id),
          ended AS (UPDATE enrolments SET status='INACTIVE',ended_at=COALESCE(ended_at,CURRENT_TIMESTAMP)
            WHERE student_id IN (SELECT id FROM archived) AND status='ACTIVE' RETURNING id),
          cleared AS (DELETE FROM attendance_records WHERE student_id IN (SELECT id FROM archived) AND status='PENDING' AND method IS NULL AND check_in_time IS NULL
            AND attendance_session_id IN (SELECT id FROM attendance_sessions WHERE status='OPEN') RETURNING id)
          , output AS (SELECT st.id,st.english_full_name,CASE WHEN st.id IN (SELECT id FROM archived) THEN 'ARCHIVED' ELSE st.status END AS status,
            0 AS enrolled,CASE WHEN EXISTS(SELECT 1 FROM actor) THEN 1 ELSE 0 END AS allowed FROM students st WHERE st.id IN (SELECT id FROM input_ids) ORDER BY st.id)
          ${operationId?`, saved AS (UPDATE audit_logs SET metadata=(CAST(? AS jsonb)||jsonb_build_object('state','COMPLETED','rows',COALESCE((SELECT jsonb_agg(to_jsonb(output)) FROM output),'[]'::jsonb)))::text WHERE id=? AND ${receiptPending} RETURNING metadata)`:""}
          ${operationId?"SELECT metadata FROM saved":"SELECT * FROM output"}`)
          .bind(...(operationId?[receiptId]:[]),json,actor.id,actor.actorRole??actor.role,actor.teacherId??null,...(operationId?[JSON.stringify(intent),receiptId]:[]));
        const saved=(await db.batch([archive]))[0].results;
        rows=operationId?(saved[0]?.metadata?JSON.parse(String(saved[0].metadata)).rows:(await readReceipt())?.rows??[]):saved;
      } else {
        const saved=await db.batch(statements),output=saved.at(includeRoster?-2:-1)?.results??[];rows=operationId?(output[0]?.metadata?JSON.parse(String(output[0].metadata)).rows:(await readReceipt())?.rows??[]):output;if(includeRoster)roster=saved.at(-1)?.results??[];
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : "Database failure";
      const rolledBack = /constraint/i.test(message) || Boolean(error && typeof error === "object" && "transactionRolledBack" in error && error.transactionRolledBack);
      const results=ids.map(studentId => ({studentId,status:rolledBack?"FAILED":"UNCONFIRMED",reason:rolledBack?"The transaction was rolled back; the requested change was not made.":"The database outcome is unconfirmed; automatic verification continues."}));
      if(rolledBack&&operationId)await db.prepare(`UPDATE audit_logs SET metadata=? WHERE id=? AND ${receiptPending}`).bind(JSON.stringify({...intent,state:"FAILED",results}),receiptId).run();
      return { ok: true, mode, classId, studentIds: [], splitSafe: rolledBack && /constraint/i.test(message), results };
    }
  }
  const results = ids.map(studentId => {
    const row = rows.find(r => r.id === studentId);
    if (!row) return { studentId, status: checkOnly&&!receipt?"UNCONFIRMED":"FAILED", reason: checkOnly&&!receipt?"The Student identity is no longer available; the older operation has no receipt.":"Student no longer exists." };
    if (!Number(row.allowed)) return { studentId, status: checkOnly&&!receipt?"UNCONFIRMED":"FAILED", reason: "Account or Class permission changed; the outcome requires authorized verification." };
    if (mode !== "remove" && mode !== "archive" && row.status !== "ACTIVE") return { studentId, status: checkOnly&&!receipt?"UNCONFIRMED":"FAILED", reason: checkOnly&&!receipt?"The current archived state does not confirm the older enrolment outcome.":"Student is archived." };
    const done = mode === "archive" ? row.status === "ARCHIVED" : mode === "enrol" ? Number(row.enrolled) === 1 : Number(row.enrolled) === 0;
    return { studentId, status: done ? "SUCCEEDED" : checkOnly&&receipt?.state!=="COMPLETED" ? "UNCONFIRMED" : "FAILED", reason: done ? "" : "The requested state was not confirmed." };
  });
  const supersededStudentIds:string[]=[];
  if(operationId&&(checkOnly||receipt?.state==="COMPLETED")){
    const current=(await state().all<Row>()).results;
    for(const item of results.filter(row=>row.status==="SUCCEEDED")){const row=current.find(row=>row.id===item.studentId);const desired=row && Number(row.allowed) && (mode==="archive"?row.status==="ARCHIVED":mode==="enrol"?row.status==="ACTIVE"&&Number(row.enrolled)===1:Number(row.enrolled)===0);if(!desired){supersededStudentIds.push(item.studentId);item.reason="The operation completed; a newer Student change was preserved.";}}
  }
  const studentIds = results.filter(r => r.status === "SUCCEEDED").map(r => r.studentId);
  return { ok: true, operationId, mode, classId, studentIds, results, supersededStudentIds, ...(roster?{roster,rosterCount:roster.length}:{}), ...(mode==="archive"?{status:"ARCHIVED"}:{}) };
}
