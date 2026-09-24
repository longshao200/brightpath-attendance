export type TimetableLesson = {
  key: string;
  className: string;
  subject: string;
  date: string;
  startTime: string;
  endTime: string;
  type: string;
  status: string;
  teacherId: string;
};

export function timeToMinutes(value: string) {
  const [hours, minutes] = value.slice(0, 5).split(":").map(Number);
  return hours * 60 + minutes;
}

export function formatClock(value: string) {
  const minutes = timeToMinutes(value);
  const hours = Math.floor(minutes / 60);
  return `${hours % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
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
    .filter((row) => String(row.teacher_id) === teacherId)
    .map((row) => {
      const classRow = classMap.get(String(row.class_id));
      const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
      return {
        key: String(row.occurrence_key ?? row.id),
        className: String(row.class_name ?? classRow?.name ?? "Class"),
        subject: String(row.subject ?? classRow?.subject ?? "No subject"),
        date: String(row.lesson_date),
        startTime: String(row.start_time ?? classRow?.start_time ?? "00:00"),
        endTime: String(row.end_time ?? classRow?.end_time ?? "00:30"),
        type: String(row.type ?? "REGULAR"),
        status: occurrenceStatus,
        teacherId: String(row.teacher_id),
      };
    })
    .sort((a, b) => `${a.date} ${a.startTime} ${a.className}`.localeCompare(`${b.date} ${b.startTime} ${b.className}`));
}
