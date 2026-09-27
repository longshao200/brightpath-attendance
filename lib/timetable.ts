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
  substituteTeacherId?: string | null;
  substituteTeacherName?: string | null;
  isSubstitute?: boolean;
  isCovered?: boolean;
  attendanceState?: string;
  platform?: string;
};

export type PositionedTimetableLesson = TimetableLesson & { lane: number; laneCount: number };
export const TIMETABLE_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const DEFAULT_TIMETABLE_START = 8 * 60;
const DEFAULT_TIMETABLE_END = 18 * 60;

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
  const [hours, minutes] = value.slice(0, 5).split(":").map(Number);
  return hours * 60 + minutes;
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
  if (!lessons.length) return { start: DEFAULT_TIMETABLE_START, end: DEFAULT_TIMETABLE_END };
  const earliest = Math.min(...lessons.map((lesson) => timeToMinutes(lesson.startTime)));
  const latest = Math.max(...lessons.map((lesson) => timeToMinutes(lesson.endTime)));
  return {
    start: Math.max(0, Math.floor((earliest - 60) / 60) * 60),
    end: Math.min(24 * 60, Math.ceil((latest + 60) / 60) * 60),
  };
}

/** Assigns overlapping lessons to parallel visual tracks without changing occurrence data. */
export function positionTimetableOverlaps(lessons: TimetableLesson[]): PositionedTimetableLesson[] {
  const ordered = [...lessons].sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  const result: PositionedTimetableLesson[] = [];
  let cluster: TimetableLesson[] = [];
  let clusterEnd = -1;
  const flush = () => {
    if (!cluster.length) return;
    const laneEnds: number[] = [];
    const assigned = cluster.map((lesson) => {
      const start = timeToMinutes(lesson.startTime);
      let lane = laneEnds.findIndex((end) => end <= start);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = timeToMinutes(lesson.endTime);
      return { lesson, lane };
    });
    result.push(...assigned.map(({ lesson, lane }) => ({ ...lesson, lane, laneCount: laneEnds.length })));
    cluster = [];
  };
  for (const lesson of ordered) {
    const start = timeToMinutes(lesson.startTime);
    if (cluster.length && start >= clusterEnd) flush();
    cluster.push(lesson);
    clusterEnd = Math.max(clusterEnd, timeToMinutes(lesson.endTime));
  }
  flush();
  return result;
}

/** Builds the single canonical week dataset consumed by both the grid and its PDF export. */
export function buildTimetableDataset(
  occurrences: Record<string, unknown>[],
  classes: Record<string, unknown>[],
  teacherId: string,
  weekStart: string,
  weekEnd: string,
): TimetableLesson[] {
  const classMap = new Map(classes.map((row) => [String(row.id), row]));
  return occurrences
    .filter((row) => String(row.lesson_date) >= weekStart && String(row.lesson_date) <= weekEnd)
    .filter((row) => String(row.teacher_id) === teacherId || String(row.substitute_teacher_id ?? "") === teacherId)
    .filter((row) => String(row.occurrence_status ?? row.status ?? "ACTIVE") !== "REPLACED")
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
        substituteTeacherId: row.substitute_teacher_id ? String(row.substitute_teacher_id) : null,
        substituteTeacherName: row.substitute_teacher_name ? String(row.substitute_teacher_name) : null,
        isSubstitute: String(row.substitute_teacher_id ?? "") === teacherId,
        isCovered: String(row.teacher_id) === teacherId && Boolean(row.substitute_teacher_id),
        attendanceState: String(row.attendance_state ?? ""),
        platform: timetablePlatformLabel(row.platform_type ?? classRow?.platform_type, row.platform_other_name ?? classRow?.platform_other_name),
      };
    })
    .sort((a, b) => `${a.date} ${a.startTime} ${a.className}`.localeCompare(`${b.date} ${b.startTime} ${b.className}`));
}
