import type { ApplicationDatabase } from "@/lib/database";
import { deterministicRegularLessonId, futureRegularDates } from "@/lib/regular-lesson-dates.mjs";
import { deleteFutureRegularGoogleEvent, syncLessonToGoogle } from "@/lib/google-calendar-sync";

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
  weeksAhead = 8,
): Promise<MaterializationResult> {
  const classRule = await db.prepare(`SELECT id, teacher_id, weekly_day, start_date, start_time, end_time
    FROM classes WHERE id=? AND status='ACTIVE' LIMIT 1`).bind(classId).first<Record<string, unknown>>();
  if (!classRule) return { lessonIds: [], createdIds: [], changedIds: [], removedIds: [], removalFailures: 0 };
  const dates = futureRegularDates(classRule, fromDate, weeksAhead);
  const validDates = new Set(dates);
  const windowEnd = new Date(`${fromDate}T00:00:00Z`);
  windowEnd.setUTCDate(windowEnd.getUTCDate() + weeksAhead * 7 - 1);
  const existing = await db.prepare(`SELECT li.id, li.lesson_date, li.teacher_id, li.start_time, li.end_time, li.status,
    EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.lesson_instance_id=li.id) AS has_attendance
    FROM lesson_instances li WHERE li.class_id=? AND li.type='REGULAR' AND li.lesson_date>=? AND li.lesson_date<=?
    ORDER BY li.lesson_date`).bind(classId, fromDate, windowEnd.toISOString().slice(0, 10)).all<Record<string, unknown>>();
  const byDate = new Map(existing.results.map((row) => [String(row.lesson_date), row]));
  const result: MaterializationResult = { lessonIds: [], createdIds: [], changedIds: [], removedIds: [], removalFailures: 0 };

  for (const row of existing.results) {
    const date = String(row.lesson_date);
    if (validDates.has(date) || row.status !== "ACTIVE" || Boolean(row.has_attendance)) continue;
    const removed = await deleteFutureRegularGoogleEvent(String(row.id), fromDate);
    if (removed.status === "FAILED") {
      result.removalFailures += 1;
      continue;
    }
    await db.prepare(`UPDATE lesson_instances SET status='CANCELLED',
      reason='Class schedule changed', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'`).bind(row.id).run();
    result.removedIds.push(String(row.id));
  }

  for (const date of dates) {
    const row = byDate.get(date);
    if (row) {
      if (row.status !== "ACTIVE" || Boolean(row.has_attendance)) continue;
      const teacherChanged = String(row.teacher_id ?? "") !== String(classRule.teacher_id ?? "");
      if (teacherChanged) {
        const removed = await deleteFutureRegularGoogleEvent(String(row.id), fromDate);
        if (removed.status === "FAILED") {
          result.removalFailures += 1;
          continue;
        }
      }
      const changed = teacherChanged || String(row.start_time).slice(0, 5) !== String(classRule.start_time).slice(0, 5)
        || String(row.end_time).slice(0, 5) !== String(classRule.end_time).slice(0, 5);
      if (changed) {
        await db.prepare(`UPDATE lesson_instances SET teacher_id=?, start_time=?, end_time=?, updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND status='ACTIVE'`).bind(classRule.teacher_id, classRule.start_time, classRule.end_time, row.id).run();
        result.changedIds.push(String(row.id));
      }
      result.lessonIds.push(String(row.id));
      continue;
    }
    const lessonId = deterministicRegularLessonId(classId, date);
    try {
      await db.prepare(`INSERT INTO lesson_instances
        (id, class_id, teacher_id, type, lesson_date, start_time, end_time)
        SELECT ?, ?, ?, 'REGULAR', ?, ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM lesson_instances WHERE class_id=? AND type='REGULAR' AND lesson_date=?)`)
        .bind(lessonId, classId, classRule.teacher_id, date, classRule.start_time, classRule.end_time, classId, date).run();
    } catch {
      // A concurrent materializer uses the same deterministic ID; reload below.
    }
    const created = await db.prepare(`SELECT id, status FROM lesson_instances
      WHERE class_id=? AND type='REGULAR' AND lesson_date=? ORDER BY created_at LIMIT 1`).bind(classId, date).first<Record<string, unknown>>();
    if (created?.status === "ACTIVE") {
      result.lessonIds.push(String(created.id));
      if (String(created.id) === lessonId) result.createdIds.push(lessonId);
    }
  }
  return result;
}

export async function syncRegularLessons(lessonIds: string[]): Promise<CalendarSyncSummary> {
  const summary: CalendarSyncSummary = { synced: 0, failed: 0, skipped: 0 };
  for (const lessonId of [...new Set(lessonIds)]) {
    const sync = await syncLessonToGoogle(lessonId);
    if (sync.status === "SYNCED") summary.synced += 1;
    else if (sync.status === "FAILED") summary.failed += 1;
    else summary.skipped += 1;
  }
  return summary;
}

export async function maintainRegularLessonWindow(db: ApplicationDatabase, fromDate: string, classLimit = 10) {
  const classes = await db.prepare(`SELECT id FROM classes WHERE status='ACTIVE'
    ORDER BY RANDOM() LIMIT ?`).bind(classLimit).all<Record<string, unknown>>();
  const total: CalendarSyncSummary & { classes: number; created: number } = { classes: 0, created: 0, synced: 0, failed: 0, skipped: 0 };
  for (const classRow of classes.results) {
    const materialized = await materializeFutureRegularLessons(db, String(classRow.id), fromDate, 8);
    const sync = await syncRegularLessons(materialized.createdIds);
    total.classes += 1;
    total.created += materialized.createdIds.length;
    total.synced += sync.synced;
    total.failed += sync.failed + materialized.removalFailures;
    total.skipped += sync.skipped;
  }
  return total;
}
