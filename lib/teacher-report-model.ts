export type TeacherReportClass = {
  id: string;
  name: string;
  teacherId: string;
  teacherName: string;
  startDate: string;
  weeklyDay: number;
  startTime: string;
  endTime: string;
};
export type TeacherReportInstance = {
  id: string;
  classId: string;
  type: string;
  date: string;
  status: string;
  originalDate?: string | null;
};
export type TeacherReportSession = {
  id: string;
  classId: string;
  lessonInstanceId: string;
  type: string;
  date: string;
  status: string;
};
export type TeacherReportRow = {
  teacherId: string;
  teacherName: string;
  classId: string;
  className: string;
  lessons: number;
  completed: number;
  notCompleted: number;
};
const day = (value: string) => new Date(`${value}T00:00:00Z`).getUTCDay();
const add = (value: string, n: number) => {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
};
export function buildTeacherReport(
  classes: TeacherReportClass[],
  instances: TeacherReportInstance[],
  sessions: TeacherReportSession[],
  start: string,
  end: string,
  nowDate: string,
  nowTime: string,
) {
  const byInstance = new Map(
    sessions.map((row) => [row.lessonInstanceId, row]),
  );
  const byNatural = new Map(
    sessions.map((row) => [`${row.classId}:${row.date}:${row.type}`, row]),
  );
  return classes
    .map((classRow) => {
      const own = instances.filter(
        (row) =>
          row.classId === classRow.id && row.date >= start && row.date <= end,
      );
      const explicitRegular = new Set(
        own.filter((row) => row.type === "REGULAR").map((row) => row.date),
      );
      const replaced = new Set(
        instances
          .filter(
            (row) =>
              row.classId === classRow.id &&
              row.type === "REPLACEMENT" &&
              row.status !== "CANCELLED" &&
              row.originalDate,
          )
          .map((row) => String(row.originalDate)),
      );
      const occurrences = own
        .filter(
          (row) => row.status !== "CANCELLED" && row.status !== "REPLACED",
        )
        .map((row) => ({ id: row.id, date: row.date, type: row.type }));
      for (let date = start; date <= end; date = add(date, 1))
        if (
          date >= classRow.startDate &&
          day(date) === classRow.weeklyDay &&
          !explicitRegular.has(date) &&
          !replaced.has(date)
        )
          occurrences.push({ id: "", date, type: "REGULAR" });
      let completed = 0,
        notCompleted = 0;
      for (const occurrence of occurrences) {
        const session =
          (occurrence.id ? byInstance.get(occurrence.id) : undefined) ??
          byNatural.get(`${classRow.id}:${occurrence.date}:${occurrence.type}`);
        if (session?.status === "CLOSED") completed++;
        else if (
          session?.status === "OPEN" ||
          occurrence.date < nowDate ||
          (occurrence.date === nowDate && classRow.endTime <= nowTime)
        )
          notCompleted++;
      }
      return {
        teacherId: classRow.teacherId,
        teacherName: classRow.teacherName,
        classId: classRow.id,
        className: classRow.name,
        // Lessons is the complete effective schedule in the selected period. Future
        // occurrences belong in this total, but are intentionally not incomplete.
        lessons: occurrences.length,
        completed,
        notCompleted,
      };
    })
    .filter((row) => row.lessons > 0);
}
