import { attendanceStatus } from "./attendance-status.mjs";
export type AttendanceSummaryInput = {
  student_id: unknown;
  student_name: unknown;
  status: unknown;
};

export type StudentAttendanceSummary = {
  id: string;
  name: string;
  totalLessons: number;
  present: number;
  absent: number;
  leave: number;
  attendanceRate: number;
};

// LATE has always been reported as attended in BrightPath. Unknown and pending
// states are deliberately omitted rather than silently being called an absence.
export function buildStudentAttendanceSummary(rows: AttendanceSummaryInput[]): StudentAttendanceSummary[] {
  const summaries = new Map<string, StudentAttendanceSummary>();
  for (const row of rows) {
    const status = attendanceStatus(row.status);
    if (!["PRESENT", "LATE", "ABSENT", "LEAVE"].includes(status)) continue;
    const id = String(row.student_id);
    const item = summaries.get(id) ?? { id, name: String(row.student_name), totalLessons: 0, present: 0, absent: 0, leave: 0, attendanceRate: 0 };
    item.totalLessons += 1;
    if (status === "PRESENT" || status === "LATE") item.present += 1;
    else if (status === "ABSENT") item.absent += 1;
    else item.absent += 1;
    item.attendanceRate = item.totalLessons ? Math.round((item.present / item.totalLessons) * 1000) / 10 : 0;
    summaries.set(id, item);
  }
  return [...summaries.values()].sort((left, right) => left.name.localeCompare(right.name,"en")||left.id.localeCompare(right.id,"en"));
}

export function formatAttendanceRate(rate: number) {
  return `${rate.toFixed(1)}%`;
}
