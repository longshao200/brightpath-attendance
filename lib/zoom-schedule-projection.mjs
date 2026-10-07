import { attendanceSessionForOccurrence } from "./attendance-occurrence.mjs";

export function zoomAttendanceState(occurrence, sessions, now = Date.now()) {
  const lessonStatus = String(occurrence?.status ?? "");
  if (lessonStatus === "CANCELLED" || lessonStatus === "REPLACED") return lessonStatus;
  const session = attendanceSessionForOccurrence(occurrence, sessions);
  if (session?.status === "OPEN" || session?.status === "CLOSED") return session.status;
  if (session) return "UNKNOWN";
  if (occurrence?.lesson_date && occurrence?.start_time && occurrence?.end_time) {
    const startTime = String(occurrence.start_time).slice(0, 8);
    const endTime = String(occurrence.end_time).slice(0, 8);
    const start = new Date(`${occurrence.lesson_date}T${startTime.length === 5 ? `${startTime}:00` : startTime}+08:00`).getTime();
    const endDate = endTime.slice(0, 5) < startTime.slice(0, 5)
      ? new Date(`${occurrence.lesson_date}T00:00:00Z`).toISOString().slice(0, 10)
      : String(occurrence.lesson_date);
    const nextEndDate = endDate === occurrence.lesson_date
      ? endDate
      : new Date(Date.parse(`${occurrence.lesson_date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    const end = new Date(`${nextEndDate}T${endTime.length === 5 ? `${endTime}:00` : endTime}+08:00`).getTime();
    if (now >= end) return "NOT_RECORDED";
    return now >= start ? "AVAILABLE" : "UPCOMING";
  }
  return "UNKNOWN";
}

export function zoomMeetingJoinUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || !(host === "zoom.us" || host.endsWith(".zoom.us") || host === "zoom.com" || host.endsWith(".zoom.com"))) return null;
    return url.toString();
  } catch {
    return null;
  }
}