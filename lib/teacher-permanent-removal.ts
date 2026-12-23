import type { ApplicationDatabase } from "@/lib/database";
import { sha256 } from "@/lib/password-security.mjs";

type Row = Record<string, unknown>;
type Context = { teacher: string; date: string; time: string; email: string; name: string; postgres: boolean };
type Dependency = { kind: string; id: string; label: string; reason: string };
type Count = { key: string; label: string; sql: string };
type Catalogue = { columns: Map<string, Set<string>>; nonNull: Set<string>; references: Row[] };
export type TeacherRemovalPreview = { teacher: Row; impact: Record<string, number>; labels: Record<string, string>; blockers: Dependency[]; previewToken: string };
export class TeacherRemovalError extends Error {
  constructor(message: string, public status: number, public code: string, public preview?: TeacherRemovalPreview) { super(message); }
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
function statement(db: ApplicationDatabase, sql: string, context: Context) {
  // Bind each context value once, rather than repeating it in deeply nested
  // dependency predicates (D1 limits the number of bindings per statement).
  const keys = [...new Set(sql.match(/\$(teacher|date|time|email|name)\b/g) ?? [])].map(key => key.slice(1) as "teacher" | "date" | "time" | "email" | "name");
  if (!keys.length) return db.prepare(sql);
  const inputs = keys.map(key => `CAST(? AS ${context.postgres && (key === "date" || key === "time") ? key : "text"}) AS ${quote(key)}`).join(",");
  const source = sql.replace(/\$(teacher|date|time|email|name)\b/g, (_, key: string) => `(SELECT ${quote(key)} FROM removal_input)`);
  return db.prepare(`WITH removal_input AS (SELECT ${inputs}) ${source}`).bind(...keys.map(key => context[key]));
}
function localContext(teacher: Row, now: Date, postgres: boolean): Context {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const part = (type: string) => parts.find(item => item.type === type)!.value;
  return { teacher: String(teacher.id), email: String(teacher.email), name: String(teacher.english_name), postgres, date: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}:${part("second")}` };
}

async function catalogue(db: ApplicationDatabase, postgres: boolean): Promise<Catalogue> {
  const columnSql = postgres ? "SELECT table_name,column_name,CASE WHEN is_nullable='NO' THEN 1 ELSE 0 END AS non_null FROM information_schema.columns WHERE table_schema='brightpath'"
    : `SELECT m.name AS table_name,p.name AS column_name,p."notnull" AS non_null FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type='table'`;
  const referenceSql = postgres ? `SELECT k.table_name,k.column_name,c.table_name AS parent_table FROM information_schema.table_constraints t
    JOIN information_schema.key_column_usage k ON k.constraint_schema=t.constraint_schema AND k.constraint_name=t.constraint_name
    JOIN information_schema.constraint_column_usage c ON c.constraint_schema=t.constraint_schema AND c.constraint_name=t.constraint_name
    WHERE t.constraint_type='FOREIGN KEY' AND t.table_schema='brightpath' AND c.table_name IN ('teachers','accounts','lesson_instances','attendance_sessions')`
    : `SELECT m.name AS table_name,f."from" AS column_name,f."table" AS parent_table FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f
      WHERE m.type='table' AND f."table" IN ('teachers','accounts','lesson_instances','attendance_sessions')`;
  const results = await db.batch([db.prepare(columnSql), db.prepare(referenceSql)]);
  const columns = new Map<string, Set<string>>();
  const nonNull = new Set<string>();
  for (const row of results[0].results) { const name = String(row.table_name); if (!columns.has(name)) columns.set(name, new Set()); columns.get(name)!.add(String(row.column_name)); if(Number(row.non_null))nonNull.add(`${name}.${row.column_name}`); }
  return { columns, nonNull, references: results[1].results };
}

// Session ownership is actual Teacher first, with only the legacy NULL fallback.
// A scheduled Teacher must not take another Teacher's completed Attendance away.
const ownedSession = `(s.teacher_id=$teacher OR (s.teacher_id IS NULL AND EXISTS (SELECT 1 FROM lesson_instances owner WHERE owner.id=s.lesson_instance_id AND owner.teacher_id=$teacher)))`;
const sessions = `SELECT s.id FROM attendance_sessions s WHERE ${ownedSession}`;
const accounts = `SELECT id FROM accounts WHERE teacher_id=$teacher`;
const exclusiveLesson = `COALESCE((li.teacher_id=$teacher
  AND NOT EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id AND NOT ${ownedSession})
  AND NOT EXISTS (SELECT 1 FROM lesson_instances child WHERE child.replaces_lesson_id=li.id AND (child.teacher_id IS NULL OR child.teacher_id!=$teacher))
  AND NOT EXISTS (SELECT 1 FROM lesson_calendar_links link WHERE link.lesson_instance_id=li.id AND link.teacher_id!=$teacher)
  AND NOT EXISTS (SELECT 1 FROM zoom_booking_requests booking WHERE booking.approved_lesson_id=li.id AND booking.teacher_id!=$teacher)),FALSE)`;
const lessons = `SELECT li.id FROM lesson_instances li WHERE ${exclusiveLesson}`;
const records = `SELECT id FROM attendance_records WHERE attendance_session_id IN (${sessions})`;
const futureLesson = `(li.lesson_date>$date OR (li.lesson_date=$date AND li.end_time>$time))`;
const affectedClasses = `SELECT c.id FROM classes c WHERE c.teacher_id=$teacher OR c.previous_teacher_id=$teacher
  OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=$teacher)
  OR EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN class_slot_teachers st ON st.slot_id=ws.id WHERE ws.class_id=c.id AND st.teacher_id=$teacher)`;
const auditOwned = `COALESCE(((entity_type='TEACHER' AND entity_id=$teacher)
  OR (entity_type='ACCOUNT' AND entity_id IN (${accounts}))
  OR (entity_type IN ('ATTENDANCE_SESSION','SESSION') AND entity_id IN (${sessions}))
  OR (entity_type='ATTENDANCE_RECORD' AND entity_id IN (${records}))
  OR (entity_type IN ('LESSON','LESSON_INSTANCE') AND entity_id IN (${lessons}))
  OR (entity_type='ZOOM_BOOKING' AND entity_id IN (SELECT id FROM zoom_booking_requests WHERE teacher_id=$teacher))),FALSE)`;

const required: Record<string, string[]> = {
  teachers: ["id","email","english_name","status"], accounts: ["id","teacher_id","role"], classes: ["id","name","teacher_id","previous_teacher_id","status"],
  class_teachers: ["class_id","teacher_id"], class_weekly_slots: ["id","class_id","status","assignment_mode"], class_slot_teachers: ["slot_id","teacher_id"],
  lesson_instances: ["id","teacher_id","substitute_teacher_id","replaces_lesson_id","class_id","lesson_date","end_time","status"],
  attendance_sessions: ["id","teacher_id","lesson_instance_id","lesson_note"], attendance_records: ["id","attendance_session_id"],
  lesson_calendar_links: ["id","lesson_instance_id","teacher_id","google_event_id"], zoom_booking_requests: ["id","teacher_id","approved_lesson_id","provider_status","provider_meeting_id","reviewed_by_account_id"],
  audit_logs: ["id","account_id","entity_type","entity_id","metadata"], activation_tokens: ["teacher_id"], auth_sessions: ["account_id"], students: ["created_by_account_id"],
  teacher_permanent_removals: ["teacher_id","operation_id","confirmed_status"],
};

const knownReferences = new Set([
  "accounts.teacher_id", "activation_tokens.teacher_id", "teacher_access_email_attempts.teacher_id", "classes.teacher_id", "classes.previous_teacher_id", "class_teachers.teacher_id", "class_slot_teachers.teacher_id",
  "lesson_instances.teacher_id", "lesson_instances.substitute_teacher_id", "attendance_sessions.teacher_id", "zoom_booking_requests.teacher_id", "lesson_calendar_links.teacher_id", "google_calendar_oauth_states.teacher_id", "teacher_calendar_connections.teacher_id",
  "auth_sessions.account_id", "password_reset_tokens.account_id", "google_calendar_oauth_states.account_id", "audit_logs.account_id", "students.created_by_account_id", "zoom_class_mappings.acted_by_account_id", "zoom_booking_requests.reviewed_by_account_id",
  "recovery_snapshots.deleted_by_account_id", "recovery_snapshots.restored_by_account_id", "system_restore_jobs.requested_by_account_id", "system_recovery_audit.main_admin_account_id",
  "attendance_records.attendance_session_id", "attendance_sessions.lesson_instance_id", "lesson_calendar_links.lesson_instance_id", "zoom_booking_requests.approved_lesson_id", "lesson_calendar_policy_transitions.lesson_instance_id",
]);

function countsFor(catalogue: Catalogue): Count[] {
  const rows: Count[] = [
    { key:"accounts", label:"Login accounts", sql:`SELECT COUNT(*) FROM accounts WHERE teacher_id=$teacher` },
    { key:"sessions", label:"Attendance sessions", sql:`SELECT COUNT(*) FROM attendance_sessions s WHERE ${ownedSession}` },
    { key:"records", label:"Attendance records", sql:`SELECT COUNT(*) FROM attendance_records WHERE attendance_session_id IN (${sessions})` },
    { key:"notes", label:"Lesson Notes", sql:`SELECT COUNT(*) FROM attendance_sessions s WHERE ${ownedSession} AND s.lesson_note IS NOT NULL AND s.lesson_note!=''` },
    { key:"lessons", label:"Exclusive lesson records", sql:`SELECT COUNT(*) FROM lesson_instances li WHERE ${exclusiveLesson}` },
    { key:"sharedLessons", label:"Shared lessons retained; Teacher reference removed", sql:`SELECT COUNT(*) FROM lesson_instances li WHERE (li.teacher_id=$teacher OR li.substitute_teacher_id=$teacher) AND NOT (${exclusiveLesson})` },
    { key:"teams", label:"Class Teaching Team memberships", sql:"SELECT COUNT(*) FROM class_teachers WHERE teacher_id=$teacher" },
    { key:"slots", label:"Weekly Slot memberships", sql:"SELECT COUNT(*) FROM class_slot_teachers WHERE teacher_id=$teacher" },
    { key:"classes", label:"Classes retained; old owner references removed", sql:"SELECT COUNT(*) FROM classes WHERE teacher_id=$teacher OR previous_teacher_id=$teacher" },
    { key:"authSessions", label:"Login sessions", sql:`SELECT COUNT(*) FROM auth_sessions WHERE account_id IN (${accounts})` },
    { key:"activationTokens", label:"Activation / Admin reset tokens", sql:"SELECT COUNT(*) FROM activation_tokens WHERE teacher_id=$teacher" },
    { key:"bookings", label:"Personal Zoom booking records", sql:"SELECT COUNT(*) FROM zoom_booking_requests WHERE teacher_id=$teacher" },
    { key:"calendarLinks", label:"Personal Calendar mapping records", sql:"SELECT COUNT(*) FROM lesson_calendar_links WHERE teacher_id=$teacher" },
    { key:"audits", label:"Personal and deleted-history audit records", sql:`SELECT COUNT(*) FROM audit_logs WHERE ${auditOwned}` },
    { key:"auditSources", label:"Shared audit records retained; actor anonymized", sql:`SELECT COUNT(*) FROM audit_logs WHERE account_id IN (${accounts}) AND NOT (${auditOwned})` },
  ];
  for (const [table,column,label] of [["password_reset_tokens","account_id","Recovery tokens"],["google_calendar_oauth_states","teacher_id","Calendar authorization states"],["teacher_calendar_connections","teacher_id","Personal Calendar settings"],["teacher_access_email_attempts","teacher_id","Invitation email tracking"]]) {
    if (catalogue.columns.has(table)) rows.push({ key:table, label, sql:`SELECT COUNT(*) FROM ${quote(table)} WHERE ${quote(column)} ${column==='account_id'?`IN (${accounts})`:'=$teacher'}${table==='google_calendar_oauth_states'?` OR account_id IN (${accounts})`:''}` });
  }
  if (catalogue.columns.has("email_deliveries")) rows.push({ key:"email_deliveries",label:"Personal reminder delivery records",sql:"SELECT COUNT(*) FROM email_deliveries WHERE LOWER(recipient_email)=LOWER($email)" });
  return rows;
}

function blockersFor(catalogue: Catalogue): Array<{ kind: string; reason: string; sql: string }> {
  const queries = [
    { kind:"AMBIGUOUS_HISTORY", reason:"The actual/scheduled Teacher for this history is missing. Resolve its ownership before removal; shared history cannot be guessed.", sql:`SELECT s.id,c.name || ' — ' || CAST(li.lesson_date AS text) AS label FROM attendance_sessions s JOIN lesson_instances li ON li.id=s.lesson_instance_id JOIN classes c ON c.id=s.class_id
      WHERE s.teacher_id IS NULL AND li.teacher_id IS NULL AND (c.teacher_id=$teacher OR c.previous_teacher_id=$teacher OR li.substitute_teacher_id=$teacher)` },
    { kind:"FIXED_SLOT", reason:"Reassign this active FIXED/legacy slot before removing the Teacher.", sql:`SELECT ws.id,c.name || ' — ' || CASE ws.weekday WHEN 0 THEN 'Sun' WHEN 1 THEN 'Mon' WHEN 2 THEN 'Tue' WHEN 3 THEN 'Wed' WHEN 4 THEN 'Thu' WHEN 5 THEN 'Fri' ELSE 'Sat' END || ' ' || CAST(ws.start_time AS text) || '–' || CAST(ws.end_time AS text) AS label FROM class_weekly_slots ws JOIN classes c ON c.id=ws.class_id WHERE c.status='ACTIVE' AND ws.status='ACTIVE' AND ws.assignment_mode!='TEAM'
      AND (EXISTS (SELECT 1 FROM class_slot_teachers st WHERE st.slot_id=ws.id AND st.teacher_id=$teacher)
        OR (ws.assignment_mode='LEGACY' AND NOT EXISTS (SELECT 1 FROM class_slot_teachers st WHERE st.slot_id=ws.id) AND (c.teacher_id=$teacher OR (c.teacher_id IS NULL AND c.previous_teacher_id=$teacher))))` },
    { kind:"CLASS_ASSIGNMENT", reason:"Reassign the active Class or add an active Teaching Team member first.", sql:`SELECT c.id,c.name AS label FROM classes c WHERE c.status='ACTIVE' AND c.id IN (${affectedClasses}) AND (
      (NOT EXISTS (SELECT 1 FROM class_weekly_slots ws WHERE ws.class_id=c.id AND ws.status='ACTIVE') AND (c.teacher_id=$teacher OR (c.teacher_id IS NULL AND c.previous_teacher_id=$teacher)))
      OR (NOT EXISTS (SELECT 1 FROM class_teachers ct JOIN teachers t ON t.id=ct.teacher_id WHERE ct.class_id=c.id AND ct.teacher_id!=$teacher AND t.status='ACTIVE')
        AND NOT EXISTS (SELECT 1 FROM teachers t WHERE t.id=c.teacher_id AND t.id!=$teacher AND t.status='ACTIVE')))` },
    { kind:"FUTURE_LESSON", reason:"Reassign this future lesson before removing the Teacher.", sql:`SELECT li.id,c.name || ' — ' || CAST(li.lesson_date AS text) || ' ' || CAST(li.start_time AS text) || '–' || CAST(li.end_time AS text) AS label FROM lesson_instances li JOIN classes c ON c.id=li.class_id WHERE li.status='ACTIVE' AND ${futureLesson} AND (li.teacher_id=$teacher OR li.substitute_teacher_id=$teacher)` },
    { kind:"ZOOM_BOOKING", reason:"Reassign future bookings or verify external Zoom cleanup first; provider identity cannot be discarded.", sql:`SELECT b.id,c.name || ' — ' || CAST(b.lesson_date AS text) || ' ' || CAST(b.start_time AS text) || '–' || CAST(b.end_time AS text) AS label FROM zoom_booking_requests b JOIN classes c ON c.id=b.class_id WHERE b.teacher_id=$teacher AND (
      b.provider_status='CREATING' OR (b.provider_meeting_id IS NOT NULL AND b.provider_status NOT IN ('CANCELLED','PROVIDER_MISSING'))
      OR (b.status IN ('PENDING','BOOKED') AND (b.lesson_date>$date OR (b.lesson_date=$date AND b.end_time>$time))))` },
    { kind:"CALENDAR_MAPPING", reason:"Verify cleanup of this mapped Calendar event before removing the Teacher.", sql:"SELECT l.id,c.name AS label FROM lesson_calendar_links l JOIN lesson_instances li ON li.id=l.lesson_instance_id JOIN classes c ON c.id=li.class_id WHERE l.teacher_id=$teacher AND l.google_event_id IS NOT NULL" },
    { kind:"ACCOUNT_ROLE", reason:"A linked administrative account cannot be deleted as a Teacher account.", sql:"SELECT id,role AS label FROM accounts WHERE teacher_id=$teacher AND role!='TEACHER'" },
  ];
  if (catalogue.columns.has("teacher_access_email_attempts")) queries.push({ kind:"EMAIL_IN_FLIGHT",reason:"Verify the in-flight or unconfirmed email attempt first.",sql:"SELECT teacher_id AS id,'Teacher email' AS label FROM teacher_access_email_attempts WHERE teacher_id=$teacher AND status IN ('SENDING','UNCONFIRMED')" });
  if (catalogue.columns.has("email_deliveries")) queries.push({ kind:"REMINDER_IN_FLIGHT",reason:"Verify the in-flight reminder first.",sql:"SELECT id,'Reminder email' AS label FROM email_deliveries WHERE LOWER(recipient_email)=LOWER($email) AND status='SENDING'" },
    { kind:"SHARED_EMAIL",reason:"Reminder ownership is ambiguous because another Teacher shares this email.",sql:"SELECT id,english_name AS label FROM teachers WHERE id!=$teacher AND LOWER(email)=LOWER($email)" });
  const nullableReferences = [
    {table:"students",column:"created_by_account_id",filter:`created_by_account_id IN (${accounts})`},
    {table:"classes",column:"teacher_id",filter:"teacher_id=$teacher"},
    {table:"classes",column:"previous_teacher_id",filter:"previous_teacher_id=$teacher"},
    {table:"lesson_instances",column:"teacher_id",filter:`teacher_id=$teacher AND id NOT IN (${lessons})`},
    {table:"lesson_instances",column:"substitute_teacher_id",filter:`substitute_teacher_id=$teacher AND id NOT IN (${lessons})`},
    {table:"audit_logs",column:"account_id",filter:`account_id IN (${accounts}) AND NOT (${auditOwned})`},
    {table:"zoom_booking_requests",column:"reviewed_by_account_id",filter:`reviewed_by_account_id IN (${accounts}) AND teacher_id!=$teacher`},
  ];
  for (const ref of nullableReferences) {
    if (catalogue.nonNull.has(`${ref.table}.${ref.column}`)) queries.push({kind:"REQUIRED_REFERENCE",reason:`${ref.table}.${ref.column} is required and cannot be detached safely. Resolve this dependency first.`,sql:`SELECT id,'${ref.table}.${ref.column}' AS label FROM ${quote(ref.table)} WHERE ${ref.filter}`});
  }
  for (const ref of catalogue.references) {
    if (knownReferences.has(`${ref.table_name}.${ref.column_name}`)) continue;
    const parent = String(ref.parent_table);
    const ids = parent==='teachers' ? "SELECT $teacher" : parent==='accounts' ? accounts : parent==='attendance_sessions' ? sessions : lessons;
    queries.push({ kind:"UNSUPPORTED_DEPENDENCY",reason:`Cannot safely clean ${ref.table_name}.${ref.column_name}; resolve this dependency first.`,sql:`SELECT CAST(${quote(String(ref.column_name))} AS text) AS id,'${String(ref.table_name).replaceAll("'","''")}.${String(ref.column_name).replaceAll("'","''")}' AS label FROM ${quote(String(ref.table_name))} WHERE ${quote(String(ref.column_name))} IN (${ids})` });
  }
  return queries;
}

async function inspect(db: ApplicationDatabase, teacherId: string, postgres: boolean, now: Date) {
  const teacher = await db.prepare("SELECT id,english_name,email,status FROM teachers WHERE id=?").bind(teacherId).first<Row>();
  if (!teacher) throw new TeacherRemovalError("Teacher not found.",404,"TEACHER_NOT_FOUND");
  const schema = await catalogue(db,postgres);
  const missing = Object.entries(required).flatMap(([table,columns])=>columns.filter(column=>!schema.columns.get(table)?.has(column)).map(column=>({kind:"SCHEMA",id:`${table}.${column}`,label:`${table}.${column}`,reason:"The database schema does not support safe Teacher removal. Review/apply the required migration first."})));
  if (missing.length) return { teacher,schema,context:localContext(teacher,now,postgres),counts:[] as Count[],rules:[] as ReturnType<typeof blockersFor>,preview:{teacher,impact:{},labels:{},blockers:missing,previewToken:""} as TeacherRemovalPreview };
  const context=localContext(teacher,now,postgres),counts=countsFor(schema),rules=blockersFor(schema);
  const results=await db.batch([statement(db,`SELECT ${counts.map(count=>`(${count.sql}) AS ${quote(count.key)}`).join(",")}`,context),...rules.map(rule=>statement(db,rule.sql,context)), statement(db,`SELECT id,metadata FROM audit_logs WHERE account_id IN (${accounts}) AND NOT (${auditOwned})`,context)]);
  const impact=Object.fromEntries(counts.map(count=>[count.key,Number(results[0].results[0]?.[count.key]??0)]));
  const blockers=rules.flatMap((rule,index)=>results[index+1].results.map(row=>({kind:rule.kind,id:String(row.id),label:String(row.label),reason:rule.reason})));
  for (const audit of results[rules.length+1].results) {
    try { if (typeof audit.metadata === "string") JSON.parse(audit.metadata); }
    catch { blockers.push({kind:"AUDIT_METADATA",id:String(audit.id),label:`Audit record ${String(audit.id)}`,reason:"Shared audit metadata cannot be safely anonymized. Resolve this dependency first."}); }
  }
  if (teacher.status!=="DISABLED") blockers.unshift({kind:"ACTIVE_TEACHER",id:teacherId,label:String(teacher.english_name),reason:"Archive this Teacher before permanently removing them."});
  const labels=Object.fromEntries(counts.map(count=>[count.key,count.label]));
  const previewToken=await sha256(JSON.stringify({teacher,impact,blockers}));
  return {teacher,schema,context,counts,rules,preview:{teacher,impact,labels,blockers,previewToken}};
}
export async function previewTeacherRemoval(db: ApplicationDatabase, teacherId: string, postgres=false, now=new Date()) { return (await inspect(db,teacherId,postgres,now)).preview; }

export async function permanentlyRemoveTeacher(db: ApplicationDatabase, teacherId: string, confirmed: boolean, previewToken: string, postgres=false, now=new Date()) {
  if (!confirmed || !previewToken) throw new TeacherRemovalError("Review the impact summary and confirm permanent removal first.",428,"TEACHER_REMOVAL_CONFIRMATION_REQUIRED");
  let inspected;
  try { inspected=await inspect(db,teacherId,postgres,now); }
  catch(error) {
    if (error instanceof TeacherRemovalError && error.code==="TEACHER_NOT_FOUND") {
      const receipt=await db.prepare("SELECT teacher_id FROM teacher_permanent_removals WHERE teacher_id=?").bind(teacherId).first();
      if(receipt)return {ok:true,teacherPermanentlyDeleted:true,teacherId,alreadyRemoved:true};
    }
    throw error;
  }
  const {teacher,schema,context,counts,rules,preview}=inspected;
  if(preview.blockers.length)throw new TeacherRemovalError("Cannot permanently remove this Teacher. Resolve the listed dependencies first.",409,"TEACHER_REMOVAL_BLOCKED",preview);
  if(previewToken!==preview.previewToken)throw new TeacherRemovalError("The removal impact changed. Review the updated summary and confirm again.",409,"TEACHER_REMOVAL_CHANGED",preview);
  const operationId=crypto.randomUUID();
  // Updating primary keys to themselves obtains PostgreSQL FOR UPDATE locks,
  // blocking concurrent FK inserts/reassignments. D1 serializes this write batch.
  // The receipt CHECK then asserts status, counts and blockers inside the SAME
  // transaction. If any guard or FK fails, every deletion and receipt rolls back.
  const writes=[
    statement(db,"UPDATE teachers SET id=id WHERE id=$teacher",context),
    statement(db,`UPDATE accounts SET id=id WHERE teacher_id=$teacher`,context),
    statement(db,`UPDATE classes SET id=id WHERE id IN (${affectedClasses})`,context),
    statement(db,`UPDATE class_weekly_slots SET id=id WHERE class_id IN (${affectedClasses})`,context),
    statement(db,`UPDATE lesson_instances SET id=id WHERE teacher_id=$teacher OR substitute_teacher_id=$teacher`,context),
    statement(db,`UPDATE attendance_sessions SET id=id WHERE id IN (${sessions})`,context),
    statement(db,`UPDATE attendance_records SET id=id WHERE attendance_session_id IN (${sessions})`,context),
    statement(db,`UPDATE zoom_booking_requests SET id=id WHERE teacher_id=$teacher OR approved_lesson_id IN (${lessons}) OR reviewed_by_account_id IN (${accounts})`,context),
  ];
  const guard=`(SELECT status FROM teachers WHERE id=$teacher)='DISABLED' AND (SELECT email FROM teachers WHERE id=$teacher)=$email AND (SELECT english_name FROM teachers WHERE id=$teacher)=$name AND ${counts.map(count=>`(${count.sql})=${preview.impact[count.key]}`).join(" AND ")} AND ${rules.map(rule=>`NOT EXISTS (${rule.sql})`).join(" AND ")}`;
  // Bind operation ID separately; the condition never relies on a UI boolean.
  const guarded=statement(db,`INSERT INTO teacher_permanent_removals(teacher_id,operation_id,confirmed_status) SELECT $teacher,'${operationId}',CASE WHEN ${guard} THEN 'DISABLED' ELSE 'CHANGED' END`,context);
  writes.push(guarded);
  const sessionIndex=writes.length;writes.push(statement(db,`SELECT id FROM attendance_sessions WHERE id IN (${sessions})`,context));
  const lessonIndex=writes.length;writes.push(statement(db,`SELECT id FROM lesson_instances WHERE id IN (${lessons})`,context));
  const recordIndex=writes.length;writes.push(statement(db,`SELECT id FROM attendance_records WHERE id IN (${records})`,context));
  const retainedAudits=await statement(db,`SELECT id,metadata FROM audit_logs WHERE account_id IN (${accounts}) AND NOT (${auditOwned})`,context).all<Row>();
  const accountRows=await statement(db,`SELECT id,username FROM accounts WHERE teacher_id=$teacher`,context).all<Row>();
  const personalValues=new Set([teacherId,String(teacher.english_name),String(teacher.email),...accountRows.results.flatMap(row=>[String(row.id),String(row.username)])]);
  const personalKey=/teacher_?(id|ids|name|email)|account_?id|^(username|email|english_?name)$/i;
  const anonymize=(value:unknown,key=""):unknown=>typeof value==='string'&&personalKey.test(key)&&personalValues.has(value)?null:Array.isArray(value)?value.map(item=>anonymize(item,key)):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([name,item])=>[name,anonymize(item,name)])):value;
  for(const audit of retainedAudits.results){
    let metadata:unknown=null;try{metadata=audit.metadata==null?null:anonymize(typeof audit.metadata==='string'?JSON.parse(audit.metadata):audit.metadata);}catch{throw new TeacherRemovalError("A shared audit record cannot be safely anonymized. Resolve the audit dependency first.",409,"TEACHER_REMOVAL_AUDIT_BLOCKED",preview);}
    const source=audit.metadata==null?null:typeof audit.metadata==='string'?audit.metadata:JSON.stringify(audit.metadata);
    const sql=`UPDATE audit_logs SET account_id=NULL,metadata=? WHERE id=? AND ${source==null?'metadata IS NULL':'metadata=?'}`;
    writes.push(db.prepare(sql).bind(metadata==null?null:JSON.stringify(metadata),audit.id,...(source==null?[]:[source])));
  }
  writes.push(statement(db,`DELETE FROM audit_logs WHERE ${auditOwned}`,context));
  // Records/notes are removed BEFORE their sessions, and sessions before lessons.
  writes.push(statement(db,`DELETE FROM attendance_records WHERE attendance_session_id IN (${sessions})`,context));
  writes.push(statement(db,`DELETE FROM attendance_sessions WHERE id IN (${sessions})`,context));
  writes.push(statement(db,`DELETE FROM zoom_booking_requests WHERE teacher_id=$teacher`,context));
  writes.push(statement(db,`DELETE FROM lesson_calendar_links WHERE teacher_id=$teacher`,context));
  if(schema.columns.has("lesson_calendar_policy_transitions"))writes.push(statement(db,`DELETE FROM lesson_calendar_policy_transitions WHERE lesson_instance_id IN (${lessons})`,context));
  writes.push(statement(db,`DELETE FROM lesson_instances WHERE id IN (${lessons})`,context));
  writes.push(statement(db,"UPDATE lesson_instances SET teacher_id=NULL WHERE teacher_id=$teacher",context));
  writes.push(statement(db,"UPDATE lesson_instances SET substitute_teacher_id=NULL,substitute_reason=NULL WHERE substitute_teacher_id=$teacher",context));
  writes.push(statement(db,"DELETE FROM class_slot_teachers WHERE teacher_id=$teacher",context));
  writes.push(statement(db,"DELETE FROM class_teachers WHERE teacher_id=$teacher",context));
  writes.push(statement(db,"UPDATE classes SET teacher_id=NULL WHERE teacher_id=$teacher",context));
  writes.push(statement(db,"UPDATE classes SET previous_teacher_id=NULL WHERE previous_teacher_id=$teacher",context));
  for(const [table,column] of [["auth_sessions","account_id"],["password_reset_tokens","account_id"],["google_calendar_oauth_states","teacher_id"],["teacher_calendar_connections","teacher_id"],["teacher_access_email_attempts","teacher_id"],["activation_tokens","teacher_id"]]) {
    if(schema.columns.has(table))writes.push(statement(db,`DELETE FROM ${quote(table)} WHERE ${quote(column)} ${column==='account_id'?`IN (${accounts})`:'=$teacher'}${table==='google_calendar_oauth_states'?` OR account_id IN (${accounts})`:''}`,context));
  }
  // Zoom login viewer rows have no foreign key; clear them so access cannot outlive the Teacher.
  if(schema.columns.has("zoom_account_login_viewers"))writes.push(statement(db,"DELETE FROM zoom_account_login_viewers WHERE teacher_id=$teacher",context));
  if(schema.columns.has("email_deliveries"))writes.push(statement(db,"DELETE FROM email_deliveries WHERE LOWER(recipient_email)=LOWER($email)",context));
  for(const [table,column] of [["students","created_by_account_id"],["zoom_class_mappings","acted_by_account_id"],["zoom_booking_requests","reviewed_by_account_id"],["recovery_snapshots","deleted_by_account_id"],["recovery_snapshots","restored_by_account_id"],["system_restore_jobs","requested_by_account_id"],["system_recovery_audit","main_admin_account_id"]]){
    if(schema.columns.get(table)?.has(column))writes.push(statement(db,`UPDATE ${quote(table)} SET ${quote(column)}=NULL WHERE ${quote(column)} IN (${accounts})`,context));
  }
  writes.push(statement(db,"DELETE FROM accounts WHERE teacher_id=$teacher",context));
  writes.push(statement(db,"DELETE FROM teachers WHERE id=$teacher",context));
  let results;
  try { results=await db.batch(writes); }
  catch (error) {
    const existing=await db.prepare("SELECT id FROM teachers WHERE id=?").bind(teacherId).first();
    if(!existing&&await db.prepare("SELECT teacher_id FROM teacher_permanent_removals WHERE teacher_id=?").bind(teacherId).first())return {ok:true,teacherPermanentlyDeleted:true,teacherId,alreadyRemoved:true};
    const refreshed=await previewTeacherRemoval(db,teacherId,postgres,now);
    if (!refreshed.blockers.length) {
      const message=error instanceof Error?error.message:"";
      const namedReference=[...schema.columns].flatMap(([table,columns])=>[...columns].map(column=>`${table}.${column}`)).find(name=>message.includes(name));
      const cause=namedReference?`The database refused cleanup of ${namedReference}. No deletion was committed.`:/foreign key/i.test(message)?"A database foreign-key dependency prevented atomic cleanup.":/teacher_permanent_removals|confirmed_status/i.test(message)?"The reviewed state changed while the transaction was being validated.":"The database rejected atomic cleanup. No deletion was committed.";
      refreshed.blockers.push({kind:"DATABASE_CONSTRAINT",id:"atomic_cleanup",label:namedReference??"Atomic cleanup",reason:cause});
    }
    throw new TeacherRemovalError("Permanent removal was rolled back. The Teacher remains archived. Review changed dependencies or database constraints before retrying.",409,"TEACHER_REMOVAL_ROLLED_BACK",refreshed);
  }
  return {ok:true,teacherPermanentlyDeleted:true,teacherId,removed:preview.impact,removedSessionIds:results[sessionIndex].results.map(row=>String(row.id)),removedLessonIds:results[lessonIndex].results.map(row=>String(row.id)),removedRecordIds:results[recordIndex].results.map(row=>String(row.id))};
}
