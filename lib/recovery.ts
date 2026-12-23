import { getDb, normalizeStudentName } from "@/lib/server-auth";
import { normalizePlatform } from "@/lib/platform.mjs";

export const RECOVERY_RETENTION_DAYS = 90;

type Actor = { id: string; role: "MAIN_ADMIN" | "TEACHER" };
type Snapshot = Record<string, unknown>;

// Student snapshots written on SQLite 3.54+ before the subtype fix stored these
// arrays as JSON strings. Decode them on read; stored rows are never rewritten.
const SNAPSHOT_ARRAY_FIELDS = ["enrolments", "historicalAttendanceReferences"] as const;

export function parseSnapshot(value: unknown): Snapshot {
  const snapshot = (value && typeof value === "object" ? value : JSON.parse(String(value))) as Snapshot;
  for (const field of SNAPSHOT_ARRAY_FIELDS) {
    const stored = snapshot[field];
    if (typeof stored !== "string") continue;
    const decoded: unknown = JSON.parse(stored);
    if (!Array.isArray(decoded)) throw new Error(`Recovery snapshot field ${field} is not a list.`);
    snapshot[field] = decoded;
  }
  return snapshot;
}

export async function createClassRecoverySnapshot(classId: string, actor: Actor) {
  const db = getDb();
  const classRow = await db.prepare("SELECT * FROM classes WHERE id=? LIMIT 1").bind(classId).first<Record<string, unknown>>();
  if (!classRow) throw new Error("Class not found.");
  const [enrolments, lessons, calendarLinks, attendanceReferences, classTeachers, weeklySlots, slotTeachers, slotProviderMappings, zoomMappings, zoomBookings, zoomRestoreReceipts] = await Promise.all([
    db.prepare("SELECT * FROM enrolments WHERE class_id=?").bind(classId).all<Record<string, unknown>>(),
    db.prepare(`SELECT * FROM lesson_instances WHERE class_id=? AND lesson_date>=CURRENT_DATE AND status NOT IN ('COMPLETED','CANCELLED')`).bind(classId).all<Record<string, unknown>>(),
    db.prepare(`SELECT l.id, l.lesson_instance_id, l.teacher_id, l.provider, l.google_calendar_id, l.google_event_id, l.sync_status, l.last_error_code, li.type, li.lesson_date, li.status AS lesson_status
      FROM lesson_calendar_links l JOIN lesson_instances li ON li.id=l.lesson_instance_id
      WHERE li.class_id=? AND li.lesson_date>=CURRENT_DATE AND li.status!='COMPLETED'`).bind(classId).all<Record<string, unknown>>(),
    db.prepare("SELECT id, lesson_instance_id, status FROM attendance_sessions WHERE class_id=?").bind(classId).all<Record<string, unknown>>(),
    db.prepare("SELECT * FROM class_teachers WHERE class_id=? ORDER BY created_at,teacher_id").bind(classId).all<Record<string, unknown>>(),
    db.prepare("SELECT * FROM class_weekly_slots WHERE class_id=? ORDER BY created_at,id").bind(classId).all<Record<string, unknown>>(),
    db.prepare("SELECT st.* FROM class_slot_teachers st JOIN class_weekly_slots ws ON ws.id=st.slot_id WHERE ws.class_id=? ORDER BY st.created_at,st.teacher_id").bind(classId).all<Record<string, unknown>>(),
    db.prepare("SELECT pm.* FROM class_slot_provider_mappings pm JOIN class_weekly_slots ws ON ws.id=pm.slot_id WHERE ws.class_id=? ORDER BY pm.slot_id,pm.provider").bind(classId).all<Record<string, unknown>>(),
    db.prepare("SELECT * FROM zoom_class_mappings WHERE class_id=?").bind(classId).all<Record<string, unknown>>(),
    db.prepare("SELECT * FROM zoom_booking_requests WHERE class_id=?").bind(classId).all<Record<string, unknown>>(),
    db.prepare("SELECT * FROM audit_logs WHERE action='ZOOM_RESTORE_PROVIDER' AND ((entity_type='CLASS' AND entity_id=?) OR (entity_type='LESSON_INSTANCE' AND entity_id IN (SELECT id FROM lesson_instances WHERE class_id=?)))").bind(classId,classId).all<Record<string, unknown>>(),
  ]);
  const snapshot = { entity: classRow, enrolments: enrolments.results, futureLessons: lessons.results, calendarMappings: calendarLinks.results, historicalAttendanceReferences: attendanceReferences.results, classTeachers: classTeachers.results, weeklySlots: weeklySlots.results, slotTeachers: slotTeachers.results, slotProviderMappings: slotProviderMappings.results, zoomMappings: zoomMappings.results, zoomBookings: zoomBookings.results, zoomRestoreReceipts: zoomRestoreReceipts.results };
  // V3 retains the original attendance graph in place, including its FK parents.
  // The recovery row marks the archived Class as permanently removed until restore.
  // Retain even an initially empty graph: Attendance can start/finalize while
  // provider cleanup is awaited, after this snapshot has already been read.
  const snapshotVersion = 3;
  const snapshotId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + RECOVERY_RETENTION_DAYS * 86400000).toISOString();
  const cleanupStatus = calendarLinks.results.some((row) => row.google_event_id) ? "PENDING" : "NOT_REQUIRED";
  await db.prepare(`INSERT INTO recovery_snapshots
    (id,entity_type,entity_id,snapshot_version,snapshot_json,deleted_by_account_id,deleted_by_role,expires_at,restore_status,calendar_cleanup_status)
    VALUES (?,'CLASS',?,?,?,?,?,?,?,?)`)
    .bind(snapshotId, classId, snapshotVersion, JSON.stringify(snapshot), actor.id, actor.role, expiresAt, "DELETE_FAILED", cleanupStatus).run();
  return { snapshotId, snapshot, calendarMappings: calendarLinks.results };
}

export async function createStudentRecoverySnapshot(studentId: string, actor: Actor) {
  const db = getDb();
  const student = await db.prepare("SELECT * FROM students WHERE id=? LIMIT 1").bind(studentId).first<Record<string, unknown>>();
  if (!student) throw new Error("Student not found.");
  const [enrolments, attendanceReferences] = await Promise.all([
    db.prepare("SELECT * FROM enrolments WHERE student_id=?").bind(studentId).all<Record<string, unknown>>(),
    db.prepare(`SELECT ar.id, ar.attendance_session_id, ar.class_id, ar.status, ar.check_in_time
      FROM attendance_records ar WHERE ar.student_id=?`).bind(studentId).all<Record<string, unknown>>(),
  ]);
  const snapshot = { entity: student, enrolments: enrolments.results, historicalAttendanceReferences: attendanceReferences.results };
  const snapshotId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + RECOVERY_RETENTION_DAYS * 86400000).toISOString();
  await db.prepare(`INSERT INTO recovery_snapshots
    (id,entity_type,entity_id,snapshot_version,snapshot_json,deleted_by_account_id,deleted_by_role,expires_at,restore_status,calendar_cleanup_status)
    VALUES (?,'STUDENT',?,1,?,?,?,?,'AVAILABLE','NOT_REQUIRED')`)
    .bind(snapshotId, studentId, JSON.stringify(snapshot), actor.id, actor.role, expiresAt).run();
  return { snapshotId };
}

export async function markDeleteFailed(snapshotId: string) {
  await getDb().prepare("UPDATE recovery_snapshots SET restore_status='DELETE_FAILED' WHERE id=? AND restore_status='AVAILABLE'").bind(snapshotId).run();
}

export async function restoreSnapshot(snapshotId: string, accountId: string) {
  const db = getDb();
  const row = await db.prepare("SELECT * FROM recovery_snapshots WHERE id=? LIMIT 1").bind(snapshotId).first<Record<string, unknown>>();
  if (!row) return { status: 404, body: { error: "Recovery snapshot not found." } };
  if (row.restore_status === "RESTORED") return { status: 200, body: { ok: true, alreadyRestored: true, warnings: [] } };
  if (row.restore_status !== "AVAILABLE") return { status: 409, body: { error: "This recovery snapshot is not available for restore." } };
  if (Date.parse(String(row.expires_at)) <= Date.now()) return { status: 410, body: { error: "This recovery snapshot has expired." } };
  const collisionTable = row.entity_type === "CLASS" ? "classes" : "students";
  const existing = await db.prepare(`SELECT id,status FROM ${collisionTable} WHERE id=? LIMIT 1`).bind(row.entity_id).first<Record<string, unknown>>();
  const retainedClass = row.entity_type === "CLASS" && Number(row.snapshot_version) === 3 && existing?.status === "ARCHIVED";
  if (row.entity_type === "CLASS" && Number(row.snapshot_version) === 3 && !retainedClass) {
    return { status: 409, body: { error: "The retained Class history anchor is missing or changed. Nothing was recreated or overwritten." } };
  }
  if (existing && !retainedClass) {
    return { status: 409, body: { error: `The original ${String(row.entity_type).toLowerCase()} ID is already in use. Nothing was overwritten.` } };
  }
  const snapshot = parseSnapshot(row.snapshot_json);
  if (retainedClass) {
    // Import and Recovery serialize on the same provider identity. A transferred
    // meeting must never be reclaimed by restoring its former BrightPath Class.
    const identities = (snapshot.zoomMappings as Record<string, unknown>[] | undefined) ?? [];
    const statements = identities.map(mapping => db.prepare("UPDATE zoom_class_mappings SET class_id=class_id WHERE provider_account_key=? AND zoom_meeting_id=?").bind(mapping.provider_account_key,mapping.zoom_meeting_id));
    const guards = identities.map(() => "EXISTS (SELECT 1 FROM zoom_class_mappings WHERE provider_account_key=? AND zoom_meeting_id=? AND class_id=?)");
    const bindings = identities.flatMap(mapping => [mapping.provider_account_key,mapping.zoom_meeting_id,row.entity_id]);
    statements.push(db.prepare(`UPDATE recovery_snapshots SET restore_status='RESTORING' WHERE id=? AND restore_status='AVAILABLE'${guards.length ? ' AND '+guards.join(' AND ') : ''}`).bind(snapshotId,...bindings));
    const result = await db.batch(statements);
    if (result[result.length-1].meta.changes !== 1) return {status:409,body:{error:"Recovery is unavailable because a Zoom association changed or this snapshot is already being restored. The meeting was not reclaimed."}};
  } else {
    const claimed = await db.prepare("UPDATE recovery_snapshots SET restore_status='RESTORING' WHERE id=? AND restore_status='AVAILABLE'").bind(snapshotId).run();
    if (claimed.meta.changes !== 1) return { status: 409, body: { error: "Restore is already in progress." } };
  }
  try {
    const result = row.entity_type === "CLASS" ? await restoreClass(snapshot, retainedClass) : await restoreStudent(snapshot);
    await db.prepare("UPDATE recovery_snapshots SET restore_status='RESTORED',restored_at=CURRENT_TIMESTAMP,restored_by_account_id=? WHERE id=? AND restore_status='RESTORING'").bind(accountId, snapshotId).run();
    return { status: 200, body: { ok: true, restored: true, entityType: row.entity_type, entityId: row.entity_id, ...result } };
  } catch (error) {
    await db.prepare("UPDATE recovery_snapshots SET restore_status='AVAILABLE' WHERE id=? AND restore_status='RESTORING'").bind(snapshotId).run().catch(() => undefined);
    throw error;
  }
}

async function restoreClass(snapshot: Snapshot, retained = false) {
  const db = getDb();
  const entity = snapshot.entity as Record<string, unknown>;
  const warnings: string[] = [];
  if (retained) {
    for (const reference of (snapshot.historicalAttendanceReferences as Record<string, unknown>[] | undefined) ?? []) {
      if (!(await db.prepare("SELECT id FROM attendance_sessions WHERE id=? AND class_id=? AND lesson_instance_id=?").bind(reference.id, entity.id, reference.lesson_instance_id).first())) {
        throw new Error("The retained Attendance graph is incomplete. Restore the original data from a verified system recovery point.");
      }
    }
  }
  let teacherId = entity.teacher_id ? String(entity.teacher_id) : null;
  if (teacherId && !(await db.prepare("SELECT id FROM teachers WHERE id=? LIMIT 1").bind(teacherId).first())) {
    teacherId = null;
    warnings.push("Original Teacher no longer exists; the Class was restored as unassigned.");
  }
  let previousTeacherId = entity.previous_teacher_id ? String(entity.previous_teacher_id) : null;
  if (previousTeacherId && !(await db.prepare("SELECT id FROM teachers WHERE id=? LIMIT 1").bind(previousTeacherId).first())) previousTeacherId = null;
  let platform: { platformType: string; platformOtherName: string | null };
  try { platform = normalizePlatform(entity.platform_type, entity.platform_other_name ?? entity.location); }
  catch { platform = { platformType: "OTHER", platformOtherName: String(entity.location || "Legacy platform") }; warnings.push("Legacy platform data was restored as Other and should be reviewed."); }
  if (!retained) await db.prepare(`INSERT INTO classes (id,name,subject,teacher_id,previous_teacher_id,weekly_day,start_date,start_time,end_time,location,platform_type,platform_other_name,calendar_sync_enabled,notes,status,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(entity.id, entity.name, entity.subject, teacherId, previousTeacherId, entity.weekly_day, entity.start_date, entity.start_time, entity.end_time, entity.location ?? null, platform.platformType, platform.platformOtherName, entity.calendar_sync_enabled ? 1 : 0, entity.notes ?? null, entity.status ?? "ACTIVE", entity.created_at, entity.updated_at).run();
  const availableTeachers = new Set<string>();
  for (const relation of (snapshot.classTeachers as Record<string, unknown>[] | undefined) ?? []) {
    const relationTeacherId = String(relation.teacher_id);
    if (!(await db.prepare("SELECT id FROM teachers WHERE id=? LIMIT 1").bind(relationTeacherId).first())) { warnings.push(`Teaching Team member ${relationTeacherId} no longer exists and was skipped.`); continue; }
    availableTeachers.add(relationTeacherId);
    await db.prepare("INSERT INTO class_teachers (class_id,teacher_id,created_at) VALUES (?,?,?) ON CONFLICT(class_id,teacher_id) DO NOTHING").bind(entity.id, relationTeacherId, relation.created_at).run();
  }
  for (const slot of retained ? [] : (snapshot.weeklySlots as Record<string, unknown>[] | undefined) ?? []) {
    // end_date is absent (open-ended) in snapshots written before Weekly Slot End Date existed,
    // and meet_code is absent in snapshots written before the Google Meet code existed.
    await db.prepare(`INSERT INTO class_weekly_slots (id,class_id,weekday,start_date,end_date,start_time,end_time,assignment_mode,platform_type,platform_other_name,meet_code,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(slot.id, entity.id, slot.weekday, slot.start_date, slot.end_date ?? null, slot.start_time, slot.end_time, slot.assignment_mode ?? "LEGACY", slot.platform_type, slot.platform_other_name ?? null, slot.meet_code ?? null, slot.status, slot.created_at, slot.updated_at).run();
  }
  for (const relation of (snapshot.slotTeachers as Record<string, unknown>[] | undefined) ?? []) {
    if (!availableTeachers.has(String(relation.teacher_id))) continue;
    await db.prepare("INSERT INTO class_slot_teachers (slot_id,teacher_id,created_at) VALUES (?,?,?) ON CONFLICT(slot_id,teacher_id) DO NOTHING").bind(relation.slot_id, relation.teacher_id, relation.created_at).run();
  }
  let providerReconciliationRequired = false;
  for (const mapping of (snapshot.slotProviderMappings as Record<string, unknown>[] | undefined) ?? []) {
    const inserted = await db.prepare(`INSERT INTO class_slot_provider_mappings (id,slot_id,provider,provider_account_key,external_resource_id,status,created_at,updated_at)
      VALUES (?,?,?,?,?,'DISABLED',?,?) ON CONFLICT(slot_id,provider) DO NOTHING`).bind(mapping.id, mapping.slot_id, mapping.provider, mapping.provider_account_key, `slot:${String(mapping.slot_id)}`, mapping.created_at, mapping.updated_at).run();
    if (inserted.meta.changes) providerReconciliationRequired = true;
  }
  if (providerReconciliationRequired) warnings.push("Zoom schedule ownership was restored; provider reconciliation is required before the Class is provider-ready.");
  let skippedStudents = 0;
  for (const enrolment of (snapshot.enrolments as Record<string, unknown>[] | undefined) ?? []) {
    if (!(await db.prepare("SELECT id FROM students WHERE id=? LIMIT 1").bind(enrolment.student_id).first())) { skippedStudents += 1; continue; }
    await db.prepare(`INSERT INTO enrolments (id,class_id,student_id,status,enrolled_at,ended_at) VALUES (?,?,?,?,?,?) ON CONFLICT(class_id,student_id) DO NOTHING`).bind(enrolment.id, entity.id, enrolment.student_id, enrolment.status, enrolment.enrolled_at, enrolment.ended_at ?? null).run();
  }
  if (skippedStudents) warnings.push(`${skippedStudents} enrolment${skippedStudents === 1 ? " was" : "s were"} skipped because the Student no longer exists.`);
  // Existing requests retain provider lifecycle ownership. Restore only frozen source metadata,
  // and never synthesize a booked provider request from an old snapshot.
  for(const booking of (snapshot.zoomBookings as Record<string,unknown>[] | undefined) ?? []) {
    if(booking.original_platform_type !== undefined)await db.prepare("UPDATE zoom_booking_requests SET original_platform_type=? WHERE id=? AND class_id=?").bind(booking.original_platform_type ?? null,booking.id,entity.id).run();
  }
  let skippedLessons = 0;
  const reconciliationLessonIds: string[] = [];
  for (const lesson of (snapshot.futureLessons as Record<string, unknown>[] | undefined) ?? []) {
    const keptLesson = retained ? await db.prepare("SELECT id,teacher_id,team_assignment,status,calendar_sync_enabled FROM lesson_instances WHERE id=? AND class_id=?").bind(lesson.id, entity.id).first<Record<string, unknown>>() : null;
    if (keptLesson) {
      if (entity.calendar_sync_enabled && keptLesson.calendar_sync_enabled && (keptLesson.teacher_id || Number(keptLesson.team_assignment ?? 0) === 1) && keptLesson.status === "ACTIVE") reconciliationLessonIds.push(String(keptLesson.id));
      continue;
    }
    const conflict = await db.prepare("SELECT id FROM lesson_instances WHERE id=? OR (class_id=? AND COALESCE(class_slot_id,'')=? AND type=? AND lesson_date=? AND status='ACTIVE') LIMIT 1").bind(lesson.id, entity.id, lesson.class_slot_id ?? "", lesson.type, lesson.lesson_date).first();
    if (conflict) { skippedLessons += 1; continue; }
    // A Teaching Team Extra / Replacement keeps its team assignment and stays without a single Teacher.
    const lessonTeam = lesson.type !== "REGULAR" && Number(lesson.team_assignment ?? 0) === 1 ? 1 : 0;
    const lessonTeacherId = lessonTeam ? null : lesson.teacher_id && await db.prepare("SELECT id FROM teachers WHERE id=? LIMIT 1").bind(lesson.teacher_id).first() ? lesson.teacher_id : lesson.class_slot_id ? null : teacherId;
    await db.prepare(`INSERT INTO lesson_instances (id,class_id,class_slot_id,teacher_id,substitute_teacher_id,team_assignment,type,status,lesson_date,start_time,end_time,original_occurrence_date,replaces_lesson_id,reason,calendar_sync_enabled,platform_type,platform_other_name,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(lesson.id, entity.id, lesson.class_slot_id ?? null, lessonTeacherId, lesson.substitute_teacher_id ?? null, lessonTeam, lesson.type, lesson.status, lesson.lesson_date, lesson.start_time, lesson.end_time, lesson.original_occurrence_date ?? null, lesson.replaces_lesson_id ?? null, lesson.reason ?? null, lesson.calendar_sync_enabled ? 1 : 0, lesson.platform_type ?? null, lesson.platform_other_name ?? null, lesson.created_at, lesson.updated_at).run();
    if (entity.calendar_sync_enabled && lesson.calendar_sync_enabled && (lessonTeacherId || lessonTeam) && lesson.status === "ACTIVE") reconciliationLessonIds.push(String(lesson.id));
  }
  if (skippedLessons) warnings.push(`${skippedLessons} future lesson${skippedLessons === 1 ? " was" : "s were"} skipped because an active occurrence conflicts.`);
  if (retained) {
    // Never insert sessions/records or alter their Teacher, roster, note or timestamps.
    await db.prepare(`UPDATE classes SET status=?,teacher_id=?,previous_teacher_id=?,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND status='ARCHIVED'`).bind(entity.status ?? "ACTIVE",teacherId,previousTeacherId,entity.id).run();
  } else if (((snapshot.historicalAttendanceReferences as unknown[] | undefined) ?? []).length) {
    warnings.push("This older snapshot contains only Attendance references. Deleted sessions and records cannot be recovered from it; restore the original data from a verified system recovery point.");
  }
  if (entity.calendar_sync_enabled && teacherId) warnings.push("Google Calendar reconciliation is pending; old provider event IDs were not reused.");
  return { warnings, calendarReconciliationPending: Boolean(entity.calendar_sync_enabled && teacherId), reconciliationLessonIds };
}

async function restoreStudent(snapshot: Snapshot) {
  const db = getDb();
  const entity = snapshot.entity as Record<string, unknown>;
  const warnings: string[] = [];
  await db.prepare(`INSERT INTO students (id,english_full_name,normalized_english_name,preferred_name,phone,guardian_name,guardian_contact,school,level,notes,created_by_account_id,status,created_at,updated_at,father_phone,mother_phone)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(entity.id, entity.english_full_name, entity.normalized_english_name ?? normalizeStudentName(String(entity.english_full_name)), entity.preferred_name ?? null, entity.phone ?? null, entity.guardian_name ?? null, entity.guardian_contact ?? null, entity.school ?? null, entity.level ?? null, entity.notes ?? null, entity.created_by_account_id ?? null, entity.status ?? "ACTIVE", entity.created_at, entity.updated_at, entity.father_phone ?? null, entity.mother_phone ?? null).run();
  let skippedClasses = 0;
  for (const enrolment of (snapshot.enrolments as Record<string, unknown>[] | undefined) ?? []) {
    if (!(await db.prepare("SELECT id FROM classes WHERE id=? LIMIT 1").bind(enrolment.class_id).first())) { skippedClasses += 1; continue; }
    await db.prepare(`INSERT INTO enrolments (id,class_id,student_id,status,enrolled_at,ended_at) VALUES (?,?,?,?,?,?) ON CONFLICT(class_id,student_id) DO NOTHING`).bind(enrolment.id, enrolment.class_id, entity.id, enrolment.status, enrolment.enrolled_at, enrolment.ended_at ?? null).run();
  }
  if (skippedClasses) warnings.push(`${skippedClasses} enrolment${skippedClasses === 1 ? " was" : "s were"} skipped because the Class no longer exists.`);
  if ((snapshot.historicalAttendanceReferences as unknown[] | undefined)?.length) warnings.push("Historical Attendance references were preserved in the snapshot and were not recreated to avoid duplicates.");
  return { warnings };
}
