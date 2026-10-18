import { malaysiaLessonWindow } from "@/lib/lesson-time";

export function qrWindow(row: Record<string, unknown>, now = Date.now()) {
  const { start, end } = malaysiaLessonWindow(String(row.lesson_date), String(row.start_time), String(row.end_time));
  const cutoff = end.getTime() + 15 * 60_000;
  const expiry = row.qr_expires_at ? Math.min(cutoff, new Date(String(row.qr_expires_at)).getTime()) : cutoff;
  return { start: start.getTime(), cutoff, expiry, downloadable: Number.isFinite(cutoff) && now < cutoff, active: now >= start.getTime() && now < expiry };
}
