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
    const crossesMidnight = endTime.slice(0, 5) < startTime.slice(0, 5);
    const endDate = crossesMidnight
      ? new Date(Date.parse(`${occurrence.lesson_date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
      : String(occurrence.lesson_date);
    const end = new Date(`${endDate}T${endTime.length === 5 ? `${endTime}:00` : endTime}+08:00`).getTime();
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
    if (url.protocol !== "https:" || url.username || url.password || !(host === "zoom.us" || host.endsWith(".zoom.us") || host === "zoom.com" || host.endsWith(".zoom.com"))) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function zoomMeetingRequestKey(selectionVersion, lesson) {
  return JSON.stringify([
    selectionVersion,
    lesson?.class_id ?? null,
    lesson?.class_slot_id ?? null,
    lesson?.occurrence_id ?? null,
    lesson?.lesson_date ?? null,
    lesson?.start_time ?? null,
    lesson?.end_time ?? null,
    lesson?.type ?? null,
    lesson?.booking_id ?? null,
    lesson?.provider_account_key ?? null,
    lesson?.zoom_meeting_id ?? null,
    lesson?.provider_meeting_id ?? null,
  ]);
}