import { weeklySlotDuplicateError } from "@/lib/weekly-slot-duplicates.mjs";
import { getDb } from "@/lib/server-auth";
import { normalizePlatform } from "@/lib/platform.mjs";
import { normalizeGoogleMeetCode } from "@/lib/google-meet.mjs";
import { weekdayFromCalendarDate } from "@/lib/calendar-date.mjs";
import { ZOOM_PROVIDER_ACCOUNTS } from "@/lib/zoom-provider-accounts.mjs";
import { text, required, id } from "@/lib/app-api/request-values";
import { deriveClassWeekday } from "@/lib/app-api/access";
import { malaysiaNow } from "@/lib/app-api/occurrences";

type WeeklySlotInput = { id: string; weekday: number; startDate: string; endDate: string | null; startTime: string; endTime: string; platformType: string; platformOtherName: string | null; meetCode: string | null; providerAccountKey: string | null; status: "ACTIVE" | "DISABLED"; teacherIds: string[]; assignmentMode: "FIXED" | "TEAM"; legacyMappingSource?: boolean };

export function stringIds(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.map(text).filter(Boolean))] : [];
}

export function weeklySlotInputs(value: unknown): WeeklySlotInput[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length === 0) throw new Error("At least one Weekly Slot is required when using the V2 schedule.");
  const seen = new Set<string>();
  const slots = value.map((raw, index): WeeklySlotInput => {
    if (!raw || typeof raw !== "object") throw new Error(`Weekly Slot ${index + 1} is invalid.`);
    const source = raw as Record<string, unknown>;
    const slotId = text(source.id) || id();
    if (seen.has(slotId)) throw new Error("Weekly Slot IDs must be unique.");
    seen.add(slotId);
    const startDate = required(source.startDate, `Weekly Schedule ${index + 1} Start Date`);
    const weekday = deriveClassWeekday(startDate);
    // Optional, inclusive End Date. Empty keeps the slot open-ended.
    const endDate = text(source.endDate) || null;
    if (endDate) { try { weekdayFromCalendarDate(endDate); } catch { throw new Error(`Weekly Schedule ${index + 1} End Date must be a valid date.`); } }
    if (endDate && endDate < startDate) throw new Error(`Weekly Schedule ${index + 1} End Date cannot be earlier than its Start Date.`);
    // One time format (HH:MM): a stored "20:30:00" and a typed "20:30" are the same time.
    const startTime = required(source.startTime, `Weekly Slot ${index + 1} Start Time`).slice(0, 5);
    const endTime = required(source.endTime, `Weekly Slot ${index + 1} End Time`).slice(0, 5);
    if (endTime <= startTime) throw new Error(`Weekly Slot ${index + 1} must end after it starts.`);
    const platform = normalizePlatform(source.platformType, source.platformOtherName);
    // Only a Google Meet slot keeps a Meet code; any other Platform clears it.
    let meetCode: string | null = null;
    if (platform.platformType === "GOOGLE_MEET") {
      try { meetCode = normalizeGoogleMeetCode(source.meetCode); }
      catch (error) { throw new Error(`Weekly Schedule ${index + 1}: ${error instanceof Error ? error.message : "Enter a valid Google Meet code or link."}`); }
    }
    const teacherIds = stringIds(source.teacherIds);
    if (Array.isArray(source.teacherIds) && source.teacherIds.map(text).filter(Boolean).length !== teacherIds.length) throw new Error(`Weekly Schedule ${index + 1} contains a duplicate Teacher.`);
    if (teacherIds.length > 1) throw new Error(`Weekly Schedule ${index + 1} supports one Teacher.`);
    if (source.assignmentMode != null && !["FIXED", "TEAM"].includes(String(source.assignmentMode))) throw new Error("Invalid Weekly Schedule assignment mode.");
    const assignmentMode = source.assignmentMode === "TEAM" ? "TEAM" : "FIXED";
    if (assignmentMode === "FIXED" && teacherIds.length !== 1) throw new Error(`Weekly Schedule ${index + 1} must select a Teacher or Teaching Team.`);
    if (assignmentMode === "TEAM" && teacherIds.length) throw new Error(`Weekly Schedule ${index + 1} cannot combine Teaching Team with a fixed Teacher.`);
    const providerAccountKey = platform.platformType === "ZOOM" ? required(source.providerAccountKey, `Weekly Schedule ${index + 1} Zoom Account`) : null;
    if (providerAccountKey && !ZOOM_PROVIDER_ACCOUNTS.some((account) => account.key === providerAccountKey)) throw new Error(`Weekly Schedule ${index + 1} has an invalid Zoom Account.`);
    return { id: slotId, weekday, startDate, endDate, startTime, endTime, platformType: platform.platformType, platformOtherName: platform.platformOtherName, meetCode, providerAccountKey, status: source.status === "DISABLED" ? "DISABLED" : "ACTIVE", teacherIds, assignmentMode, legacyMappingSource: source.legacyMappingSource === true };
  });
  // Add Class, Import and Edit Class share one duplicate rule (see the module).
  const duplicate = weeklySlotDuplicateError(slots);
  if (duplicate) throw new Error(duplicate);
  return slots;
}

export function v2RelationshipStatements(db: ReturnType<typeof getDb>, classId: string, teacherIds: string[], slots: WeeklySlotInput[], replace: boolean) {
  const statements = replace ? [
    db.prepare("DELETE FROM class_teachers WHERE class_id=?").bind(classId),
    db.prepare("UPDATE class_weekly_slots SET status='DISABLED',updated_at=CURRENT_TIMESTAMP WHERE class_id=?").bind(classId),
  ] : [];
  for (const teacherId of teacherIds) statements.push(db.prepare("INSERT INTO class_teachers (class_id,teacher_id) VALUES (?,?) ON CONFLICT(class_id,teacher_id) DO NOTHING").bind(classId, teacherId));
  for (const slot of slots) {
    if (slot.assignmentMode === "TEAM") statements.push(db.prepare(`UPDATE lesson_instances SET teacher_id=NULL,updated_at=CURRENT_TIMESTAMP
      WHERE class_id=? AND class_slot_id=? AND type='REGULAR' AND status='ACTIVE' AND lesson_date>=?
        AND EXISTS (SELECT 1 FROM class_weekly_slots ws WHERE ws.id=lesson_instances.class_slot_id AND ws.assignment_mode!='TEAM')
        AND NOT EXISTS (SELECT 1 FROM attendance_sessions ats WHERE ats.lesson_instance_id=lesson_instances.id AND ats.status IN ('OPEN','CLOSED'))`)
      .bind(classId,slot.id,malaysiaNow().date));
    statements.push(db.prepare(`INSERT INTO class_weekly_slots (id,class_id,weekday,start_date,end_date,start_time,end_time,assignment_mode,platform_type,platform_other_name,meet_code,status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET weekday=excluded.weekday,start_date=excluded.start_date,end_date=excluded.end_date,start_time=excluded.start_time,end_time=excluded.end_time,assignment_mode=excluded.assignment_mode,
      platform_type=excluded.platform_type,platform_other_name=excluded.platform_other_name,meet_code=excluded.meet_code,status=excluded.status,updated_at=CURRENT_TIMESTAMP
      WHERE class_weekly_slots.class_id=excluded.class_id`).bind(slot.id,classId,slot.weekday,slot.startDate,slot.endDate,slot.startTime,slot.endTime,slot.assignmentMode,slot.platformType,slot.platformOtherName,slot.meetCode,slot.status));
    statements.push(db.prepare("DELETE FROM class_slot_teachers WHERE slot_id=?").bind(slot.id));
    for (const teacherId of slot.teacherIds) statements.push(db.prepare(`INSERT INTO class_slot_teachers (slot_id,teacher_id)
      SELECT ?,? WHERE EXISTS (SELECT 1 FROM class_teachers WHERE class_id=? AND teacher_id=?)
      ON CONFLICT(slot_id,teacher_id) DO NOTHING`).bind(slot.id,teacherId,classId,teacherId));
    if (slot.platformType === "ZOOM" && slot.providerAccountKey) statements.push(db.prepare(`INSERT INTO class_slot_provider_mappings (id,slot_id,provider,provider_account_key,external_resource_id,status)
      VALUES (?,?, 'ZOOM', ?, ?, 'DISABLED')
      ON CONFLICT(slot_id,provider) DO UPDATE SET provider_account_key=excluded.provider_account_key,
      status=CASE WHEN class_slot_provider_mappings.provider_account_key=excluded.provider_account_key THEN class_slot_provider_mappings.status ELSE 'DISABLED' END,
      updated_at=CURRENT_TIMESTAMP`).bind(id(),slot.id,slot.providerAccountKey,`slot:${slot.id}`));
  }
  if (replace) statements.push(db.prepare(`UPDATE class_slot_provider_mappings SET status='DISABLED',updated_at=CURRENT_TIMESTAMP
    WHERE provider='ZOOM' AND slot_id IN (SELECT id FROM class_weekly_slots WHERE class_id=? AND (status!='ACTIVE' OR platform_type!='ZOOM'))`).bind(classId));
  return statements;
}

export async function validateTeachingTeam(db: ReturnType<typeof getDb>, rawTeacherIds: unknown, team: string[], slots: WeeklySlotInput[] | null) {
  const submitted = Array.isArray(rawTeacherIds) ? rawTeacherIds.map(text).filter(Boolean) : [];
  if (submitted.length !== new Set(submitted).size) throw new Error("A Teacher cannot be added to the Teaching Team twice.");
  const slotIds = slots?.flatMap((slot) => slot.teacherIds) ?? [];
  if (slotIds.some((teacherId) => !team.includes(teacherId))) throw new Error("Every Weekly Schedule Teacher must belong to the Teaching Team.");
  if (!team.length && slots?.some((slot) => slot.assignmentMode === "TEAM")) throw new Error("A shared Weekly Schedule requires a Teaching Team.");
  if (!team.length) return;
  const placeholders = team.map(() => "?").join(",");
  const active = await db.prepare(`SELECT id FROM teachers WHERE status='ACTIVE' AND id IN (${placeholders})`).bind(...team).all<Record<string, unknown>>();
  const activeIds = new Set(active.results.map((row) => String(row.id)));
  if (team.some((teacherId) => !activeIds.has(teacherId))) throw new Response(JSON.stringify({ error: "The Teaching Team contains an inactive or unauthorized Teacher." }), { status: 403 });
}