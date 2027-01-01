import type { Data } from "@/components/home/types";

export type View = "dashboard" | "timetable" | "zoom" | "students" | "teachers" | "classes" | "attendance" | "history" | "reports" | "recovery" | "settings";

export function activeRosterForClass(data: Data, classId: unknown) {
  const classStudents = Array.isArray(data.classStudents) ? data.classStudents : [];
  return Array.from(
    new Map(
      classStudents
        .filter((row) => String(row.class_id) === String(classId))
        .map((row): [string, Record<string, unknown>] => {
          const student = data.students.find((profile) => String(profile.id) === String(row.student_id));
          return [String(row.student_id), student ? { ...row, level: student.level } : row];
        }),
    ).values(),
  );
}

export const labels: Record<View, string> = {
  dashboard: "Dashboard",
  timetable: "Timetable",
  zoom: "Zoom Schedule",
  students: "Students",
  teachers: "Teachers",
  classes: "Classes",
  attendance: "QR Attendance",
  history: "Attendance History",
  reports: "Reports",
  recovery: "Recovery Center",
  settings: "Settings",
};

export function getMalaysiaDefaults() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  const format = (value: number) => `${String(Math.floor(value / 60) % 24).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    start: format(Math.max(0, minutes - 10)),
    end: format(Math.min(1439, minutes + 80)),
  };
}

export function addIsoDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function malaysiaWeek(offset: number) {
  const today = getMalaysiaDefaults().date;
  const monday = addIsoDays(weekForDate(today).start, offset * 7);
  return { start: monday, end: addIsoDays(monday, 6) };
}

export function weekForDate(date: string) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const start = addIsoDays(date, -((weekday + 6) % 7));
  return { start, end: addIsoDays(start, 6) };
}

export function formatLessonDate(date: unknown) {
  return new Date(`${String(date)}T00:00:00Z`).toLocaleDateString("en-MY", { weekday: "long", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function formatWeekRange(start: string, end: string) {
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  const startLabel = startDate.toLocaleDateString("en-MY", { day: "numeric", month: "short", year: startDate.getUTCFullYear() === endDate.getUTCFullYear() ? undefined : "numeric", timeZone: "UTC" });
  const endLabel = endDate.toLocaleDateString("en-MY", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return `${startLabel} – ${endLabel}`;
}

export class ApiError extends Error {
  data: Record<string, unknown>;
  status: number;
  constructor(message: string, data: Record<string, unknown>, status: number) {
    super(message);
    this.data = data;
    this.status = status;
  }
}