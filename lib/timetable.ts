import { positionTimetableIntervals, timetableMinutes, timetableVisibleRange } from "./timetable-geometry.mjs";

export type TimetableLesson = {
  key: string;
  classId: string;
  className: string;
  subject: string;
  date: string;
  startTime: string;
  endTime: string;
  type: string;
  status: string;
  teacherId: string;
  teacherName: string;
  substituteTeacherId?: string | null;
  substituteTeacherName?: string | null;
  isSubstitute?: boolean;
  isCovered?: boolean;
  attendanceState?: string;
  qrExpiresAt?: string | null;
  qrBlocked?: boolean;
  platform?: string;
  platformType?: string;
  originalOccurrenceDate?: string | null;
};

export const RESOLVED_LESSON_STATUSES = new Set(["CANCELLED", "REPLACED"]);

/** Lesson identity and lifecycle are deliberately separate dimensions. */
export function isResolvedLesson(lesson: Pick<TimetableLesson, "status" | "attendanceState" | "isCovered">) {
  return RESOLVED_LESSON_STATUSES.has(lesson.status) ||
    RESOLVED_LESSON_STATUSES.has(lesson.attendanceState ?? "") ||
    lesson.attendanceState === "CLOSED";
}

/** The authoritative Dashboard Action Required predicate. */
export function isActionRequiredLesson(
  lesson: Pick<TimetableLesson, "status" | "attendanceState" | "isCovered">,
  primaryStatus: string,
  calendarSyncStatus = "",
) {
  if (isResolvedLesson(lesson)) return false;
  return primaryStatus === "NOW" || primaryStatus === "ATTENDANCE REQUIRED" || ["FAILED","PARTIAL_FAILED"].includes(calendarSyncStatus);
}

export type PositionedTimetableLesson = TimetableLesson & { lane: number; laneCount: number };
export const TIMETABLE_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

export function addTimetableDays(date: string, amount: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

export function timetableWeekStart(date: string) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addTimetableDays(date, -((weekday + 6) % 7));
}

export function timetableClassColorIndex(classId: string, paletteSize: number) {
  let hash = 0;
  for (const character of classId) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return paletteSize > 0 ? hash % paletteSize : 0;
}

export function timeToMinutes(value: string) {
  return timetableMinutes(value);
}

export function formatClock(value: string) {
  const minutes = timeToMinutes(value);
  const hours = Math.floor(minutes / 60);
  return `${hours % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

export function timetablePlatformLabel(type: unknown, otherName?: unknown) {
  if (type === "ZOOM") return "Zoom";
  if (type === "GOOGLE_MEET") return "Google Meet";
  if (type === "MICROSOFT_TEAMS") return "Microsoft Teams";
  return String(otherName || type || "Other").replaceAll("_", " ");
}

export function visibleTimetableRange(lessons: TimetableLesson[]) {
  return timetableVisibleRange(lessons);
}

/** Assigns overlapping lessons to parallel visual tracks without changing occurrence data. */
export function positionTimetableOverlaps(lessons: TimetableLesson[]): PositionedTimetableLesson[] {
  return [...positionTimetableIntervals(lessons)];
}

/** Attendance rows win over upcoming rows for the same occurrence key. */
export function mergeTimetableOccurrences(upcoming: Record<string, unknown>[], attendance: Record<string, unknown>[]) {
  const rows = new Map<string, Record<string, unknown>>();
  upcoming.forEach((row) => rows.set(String(row.occurrence_key), row));
  attendance.forEach((row) => rows.set(String(row.occurrence_key), row));
  return [...rows.values()];
}

/** Hour bands for the Centre calendar: 8 AM to 10 PM, widened to fit earlier or later lessons. */
export function centreCalendarHours(lessons: Pick<TimetableLesson, "startTime" | "endTime">[]) {
  const starts = lessons.map((lesson) => timeToMinutes(lesson.startTime)).filter(Number.isFinite);
  const ends = lessons.map((lesson) => timeToMinutes(lesson.endTime)).filter(Number.isFinite);
  const start = Math.min(8 * 60, ...starts.map((value) => Math.floor(value / 60) * 60));
  const end = Math.min(24 * 60, Math.max(22 * 60, ...ends.map((value) => Math.ceil(value / 60) * 60)));
  return Array.from({ length: Math.max(1, (end - start) / 60) }, (_, index) => start + index * 60);
}

/** Builds the single canonical week dataset consumed by both the grid and its PDF export. */
export function buildTimetableDataset(
  occurrences: Record<string, unknown>[],
  classes: Record<string, unknown>[],
  teacherId: string | null,
  weekStart: string,
  weekEnd: string,
): TimetableLesson[] {
  const classMap = new Map(classes.map((row) => [String(row.id), row]));
  return occurrences
    .filter((row) => String(row.lesson_date) >= weekStart && String(row.lesson_date) <= weekEnd)
    .filter((row) => !teacherId || classMap.get(String(row.class_id))?.shared_teacher_view === true || String(row.teacher_id) === teacherId || (Array.isArray(classMap.get(String(row.class_id))?.teaching_team_ids) && (classMap.get(String(row.class_id))?.teaching_team_ids as string[]).includes(teacherId)) || String(classMap.get(String(row.class_id))?.teacher_id) === teacherId)
    // Hide cancelled rows only after merging occurrence and attendance data.
    .filter((row) => !["REPLACED", "CANCELLED"].includes(String(row.occurrence_status ?? row.status ?? "ACTIVE")) && row.attendance_state !== "CANCELLED")
    .map((row) => {
      const classRow = classMap.get(String(row.class_id));
      const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
      return {
        key: String(row.occurrence_key ?? row.id),
        classId: String(row.class_id),
        className: String(classRow?.display_name ?? row.class_name ?? classRow?.name ?? "Class"),
        subject: String(row.subject ?? classRow?.subject ?? "No subject"),
        date: String(row.lesson_date),
        startTime: String(row.start_time ?? classRow?.start_time ?? "00:00"),
        endTime: String(row.end_time ?? classRow?.end_time ?? "00:30"),
        type: String(row.type ?? "REGULAR"),
        status: occurrenceStatus,
        teacherId: String(row.teacher_id),
        teacherName: String(row.teacher_name ?? (row.teacher_id ? classRow?.teacher_name : "Teaching Team") ?? "Teacher"),
        attendanceState: String(row.attendance_state ?? ""),
        platformType: String(row.platform_type ?? classRow?.platform_type ?? "OTHER"),
        platform: timetablePlatformLabel(row.platform_type ?? classRow?.platform_type, row.platform_other_name ?? classRow?.platform_other_name),
        originalOccurrenceDate: row.original_occurrence_date ? String(row.original_occurrence_date) : null,
      };
    })
    .sort((a, b) => `${a.date} ${a.startTime} ${a.className}`.localeCompare(`${b.date} ${b.startTime} ${b.className}`));
}
