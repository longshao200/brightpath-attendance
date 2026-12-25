import { zoomLifecycleV3Enabled } from '@/lib/zoom-api';
import type { ApplicationDatabase } from "@/lib/database";
import { deterministicRegularLessonId, futureRegularDates } from "@/lib/regular-lesson-dates.mjs";
import { syncLessonToGoogle } from "@/lib/google-calendar-sync";

export type MaterializationResult = {
  lessonIds: string[];
  createdIds: string[];
  changedIds: string[];
  removedIds: string[];
  removalFailures: number;
};

export type CalendarSyncSummary = { synced: number; failed: number; skipped: number };

export async function materializeFutureRegularLessons(
  db: ApplicationDatabase,
  classId: string,
  fromDate: string,
  occurrenceLimit = 8,
): Promise<MaterializationResult> {
  const classRule = await db.prepare(`SELECT id, teacher_id, weekly_day, start_date, start_time, end_time
    FROM classes WHERE id=? AND status='ACTIVE' LIMIT 1`).bind(classId).first<Record<string, unknown>>();
  if (!classRule) return { lessonIds: [], createdIds: [], changedIds: [], removedIds: [], removalFailures: 0 };
  const slotRows = await db.prepare(`SELECT s.id, s.assignment_mode, s.weekday AS weekly_day, COALESCE(s.start_date,c.start_date) AS start_date, s.end_date, s.start_time, s.end_time,
    CASE WHEN s.assignment_mode='TEAM' THEN NULL ELSE COALESCE((SELECT st.teacher_id FROM class_slot_teachers st WHERE st.slot_id=s.id ORDER BY st.created_at,st.teacher_id LIMIT 1), CASE WHEN s.assignment_mode='LEGACY' THEN c.teacher_id END) END AS teacher_id
    FROM class_weekly_slots s JOIN classes c ON c.id=s.class_id
    WHERE s.class_id=? AND s.status='ACTIVE' ORDER BY s.created_at,s.id`).bind(classId).all<Record<string, unknown>>();
  // V2 is authoritative whenever at least one active Slot exists. Otherwise the
  // unchanged Class columns remain the single legacy recurrence definition.
  const rules = slotRows.results.length ? slotRows.results : [{ ...classRule, id: null }];
  const recordedV3=(await db.prepare("SELECT li.id,li.class_slot_id,li.lesson_date,li.original_occurrence_date,li.status,a.metadata FROM lesson_instances li JOIN audit_logs a ON a.entity_id=li.id AND a.id='zoom-v3-resource:' || li.id AND a.action='ZOOM_LIFECYCLE_V3' WHERE li.class_id=? AND li.type='REGULAR'").bind(classId).all<Record<string,unknown>>()).results;
  // A lesson that an Extra gave back is a plain weekly lesson again: it follows the schedule like the others.
  const givenBack=new Set(recordedV3.filter(row=>{const pointer=JSON.parse(String(row.metadata??'null'));return row.status==='ACTIVE'&&String(pointer?.receiptKey??'').startsWith('zoom-extra-move:')&&!pointer.cancelled&&!pointer.softCancelled;}).map(row=>String(row.id)));
  const protectedV3=typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled() ? recordedV3.filter(row=>!givenBack.has(String(row.id))) : [];
  const protectedIds=new Set(protectedV3.map(row=>String(row.id)));

  const existing = await db.prepare(`SELECT li.id, li.class_slot_id, li.lesson_date, li.teacher_id, li.start_time, li.end_time, li.status, li.reason,
    EXISTS (SELECT 1 FROM lesson_qr_credentials q WHERE COALESCE(q.active_lesson_instance_id,q.lesson_instance_id)=li.id AND q.revoked=0 AND q.revision=li.qr_revision) AS has_issued_qr,
    EXISTS (SELECT 1 FROM audit_logs a WHERE a.id='zoom-extra-source:'||li.id) AS lent_to_extra,
    EXISTS (SELECT 1 FROM audit_logs a WHERE a.action='CLASS_SCHEDULE_RETIREMENT' AND a.entity_type='LESSON' AND a.entity_id=li.id) AS retired_by_schedule,
    EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id AND s.status IN ('OPEN','CLOSED')) AS has_finalized_attendance
    FROM lesson_instances li WHERE li.class_id=? AND li.type='REGULAR' AND li.lesson_date>=?
    ORDER BY li.lesson_date`).bind(classId, fromDate).all<Record<string, unknown>>();
  const canResume = (row: Record<string, unknown>) => row.status === "CANCELLED" && row.reason === "Class schedule changed" && Boolean(row.retired_by_schedule) && !Boolean(row.has_finalized_attendance);
  // While an Extra borrows it again, its Zoom record belongs to that loan.
  for (const row of existing.results) if (row.lent_to_extra && givenBack.has(String(row.id))) protectedIds.add(String(row.id));
  const dropRecord = (id: unknown) => givenBack.has(String(id)) ? [db.prepare("UPDATE audit_logs SET id=?,action='ZOOM_EXTRA_RETURN_SUPERSEDED' WHERE id=? AND action='ZOOM_LIFECYCLE_V3'")
    .bind(`zoom-v3-resource:${String(id)}:superseded:${crypto.randomUUID()}`, `zoom-v3-resource:${String(id)}`)] : [];
  const byRuleDate = new Map(existing.results.map((row) => [`${String(row.class_slot_id ?? "legacy")}:${String(row.lesson_date)}`, row]));
  const targets = rules.flatMap((rule) => {
    const slotKey = String(rule.id ?? "legacy");
    const finalizedDates = new Set(existing.results
      .filter((row) => String(row.class_slot_id ?? "legacy") === slotKey && ((row.status !== "ACTIVE" && !canResume(row)) || Boolean(row.has_finalized_attendance)))
      .map((row) => String(row.lesson_date)));
    return futureRegularDates(rule, fromDate, occurrenceLimit, finalizedDates).map((date) => ({ rule, date }));
  });
  const validKeys = new Set(targets.map(({ rule, date }) => `${String(rule.id ?? "legacy")}:${date}`));
  const result: MaterializationResult = { lessonIds: [], createdIds: [], changedIds: [], removedIds: [], removalFailures: 0 };
  const writes = [];
  const preexistingIds = new Set(existing.results.map((row) => String(row.id)));

  for (const row of existing.results) {
    if(protectedIds.has(String(row.id)))continue;
    const issuedRule = rules.find(rule=>String(rule.id??'')===String(row.class_slot_id??''));
    // An Extra borrows the last lesson of the schedule: its row stays until the Extra gives it back.
    if(row.lent_to_extra && issuedRule && String(row.lesson_date)>=String(issuedRule.start_date) && (!issuedRule.end_date || String(row.lesson_date)<=String(issuedRule.end_date).slice(0,10))
      && new Date(`${row.lesson_date}T00:00:00Z`).getUTCDay()===Number(issuedRule.weekly_day))continue;
    // An issued QR keeps a lesson only inside its slot's inclusive Start/End Date window.
    if(row.has_issued_qr && issuedRule && String(row.lesson_date)>=String(issuedRule.start_date)
      && (!issuedRule.end_date || String(row.lesson_date)<=String(issuedRule.end_date).slice(0,10))
      && new Date(`${row.lesson_date}T00:00:00Z`).getUTCDay()===Number(issuedRule.weekly_day)
      && String(row.start_time).slice(0,5)===String(issuedRule.start_time).slice(0,5)
      && String(row.end_time).slice(0,5)===String(issuedRule.end_time).slice(0,5)
      && (issuedRule.assignment_mode==='TEAM'||String(row.teacher_id??'')===String(issuedRule.teacher_id??'')))continue;
    const date = String(row.lesson_date);
    const key = `${String(row.class_slot_id ?? "legacy")}:${date}`;
    if (validKeys.has(key) || row.status !== "ACTIVE" || Boolean(row.has_finalized_attendance)) continue;
    writes.push(db.prepare(`UPDATE lesson_instances SET status='CANCELLED',
      reason='Class schedule changed', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))`).bind(row.id));
    writes.push(db.prepare(`INSERT INTO audit_logs(id,action,entity_type,entity_id,metadata)
      SELECT ?, 'CLASS_SCHEDULE_RETIREMENT','LESSON',?,? WHERE EXISTS (
        SELECT 1 FROM lesson_instances WHERE id=? AND status='CANCELLED' AND reason='Class schedule changed')`)
      .bind(crypto.randomUUID(),row.id,JSON.stringify({classId,classSlotId:row.class_slot_id ?? null}),row.id));
    writes.push(...dropRecord(row.id));
    result.removedIds.push(String(row.id));
  }

  for (const { rule, date } of targets) {
    const slotId = rule.id ? String(rule.id) : null;
    if(protectedV3.some(row=>String(row.class_slot_id??'')===String(slotId??'')&&(String(row.original_occurrence_date??row.lesson_date)===date||String(row.lesson_date)===date)))continue;
    const row = byRuleDate.get(`${slotId ?? "legacy"}:${date}`);
    if (row) {
      if ((row.status !== "ACTIVE" && !canResume(row)) || Boolean(row.has_finalized_attendance) || protectedIds.has(String(row.id))) continue;
      if (canResume(row)) {
        writes.push(db.prepare(`UPDATE lesson_instances SET status='ACTIVE',reason=NULL,updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND status='CANCELLED' AND reason='Class schedule changed'
          AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))`)
          .bind(row.id));
        result.changedIds.push(String(row.id));
      }
      const effectiveTeacherId = rule.assignment_mode === "TEAM" ? row.teacher_id : rule.teacher_id;
      const teacherChanged = String(row.teacher_id ?? "") !== String(effectiveTeacherId ?? "");
      const changed = teacherChanged || String(row.start_time).slice(0, 5) !== String(rule.start_time).slice(0, 5)
        || String(row.end_time).slice(0, 5) !== String(rule.end_time).slice(0, 5);
      if (changed) {
        writes.push(...dropRecord(row.id));
        writes.push(db.prepare(`UPDATE lesson_instances SET teacher_id=CASE WHEN ?='TEAM' THEN teacher_id ELSE ? END, start_time=?, end_time=?, updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND status='ACTIVE' AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))`).bind(rule.assignment_mode ?? "LEGACY", effectiveTeacherId, rule.start_time, rule.end_time, row.id));
        result.changedIds.push(String(row.id));
      }
      result.lessonIds.push(String(row.id));
      continue;
    }
    const lessonId = deterministicRegularLessonId(classId, date, slotId);
    writes.push(db.prepare(`INSERT INTO lesson_instances
        (id, class_id, class_slot_id, teacher_id, type, lesson_date, start_time, end_time)
        SELECT ?, ?, ?, ?, 'REGULAR', ?, ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM lesson_instances WHERE class_id=? AND type='REGULAR' AND lesson_date=?
          AND ((class_slot_id=? ) OR (class_slot_id IS NULL AND ? IS NULL)))`)
        .bind(lessonId, classId, slotId, rule.teacher_id, date, rule.start_time, rule.end_time, classId, date, slotId, slotId));
  }
  if (writes.length) await db.batch(writes);
  const refreshed = await db.prepare(`SELECT id,class_slot_id,lesson_date,status FROM lesson_instances
    WHERE class_id=? AND type='REGULAR' AND lesson_date>=? ORDER BY lesson_date,id`).bind(classId, fromDate).all<Record<string, unknown>>();
  for (const row of refreshed.results) {
    const key = `${String(row.class_slot_id ?? "legacy")}:${String(row.lesson_date)}`;
    if (row.status !== "ACTIVE" || !validKeys.has(key)) continue;
    const lessonId = String(row.id);
    result.lessonIds.push(lessonId);
    if (!preexistingIds.has(lessonId)) result.createdIds.push(lessonId);
  }
  return result;
}

export async function syncRegularLessons(lessonIds: string[], operation?: string): Promise<CalendarSyncSummary> {
  const summary: CalendarSyncSummary = { synced: 0, failed: 0, skipped: 0 };
  for (const lessonId of [...new Set(lessonIds)]) {
    const sync = await syncLessonToGoogle(lessonId,{operation});
    if (sync.status === "SYNCED") summary.synced += 1;
    else if (sync.status === "FAILED") summary.failed += 1;
    else summary.skipped += 1;
  }
  return summary;
}

export async function maintainRegularLessonWindow(db: ApplicationDatabase, fromDate: string, classLimit = 10) {
  const classes = await db.prepare(`SELECT id, calendar_sync_enabled FROM classes WHERE status='ACTIVE'
    ORDER BY RANDOM() LIMIT ?`).bind(classLimit).all<Record<string, unknown>>();
  const total: CalendarSyncSummary & { classes: number; created: number } = { classes: 0, created: 0, synced: 0, failed: 0, skipped: 0 };
  for (const classRow of classes.results) {
    const materialized = await materializeFutureRegularLessons(db, String(classRow.id), fromDate, 8);
    const sync = await syncRegularLessons(materialized.lessonIds);
    total.classes += 1;
    total.created += materialized.createdIds.length;
    total.synced += sync.synced;
    total.failed += sync.failed + materialized.removalFailures;
    total.skipped += sync.skipped;
  }
  const legacy = await db.prepare(`SELECT li.id FROM lesson_instances li JOIN classes c ON c.id=li.class_id
    LEFT JOIN lesson_calendar_policy_transitions p ON p.lesson_instance_id=li.id AND p.policy_version=1
    WHERE c.status='ACTIVE' AND li.status='ACTIVE' AND li.substitute_teacher_id IS NOT NULL AND li.lesson_date>=?
      AND p.lesson_instance_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=li.id AND ats.status IN ('OPEN','CLOSED'))
    ORDER BY li.updated_at,li.id LIMIT ?`).bind(fromDate,classLimit).all<Record<string,unknown>>();
  for (const row of legacy.results) {
    const result = await syncLessonToGoogle(String(row.id), {operation:"legacy_assignment_transition"});
    if (result.status === "FAILED") { total.failed += 1; continue; }
    await db.prepare(`INSERT INTO lesson_calendar_policy_transitions(lesson_instance_id,policy_version) VALUES(?,1)
      ON CONFLICT(lesson_instance_id) DO UPDATE SET policy_version=excluded.policy_version,reconciled_at=CURRENT_TIMESTAMP`).bind(row.id).run();
    if (result.status === "SYNCED") total.synced += 1;
    else total.skipped += 1;
  }
  return total;
}
