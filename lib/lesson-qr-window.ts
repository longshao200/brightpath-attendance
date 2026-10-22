import { malaysiaLessonWindow } from "@/lib/lesson-time";

export function qrWindow(row: Record<string, unknown>, now = Date.now()) {
  const { start, end } = malaysiaLessonWindow(String(row.lesson_date), String(row.start_time), String(row.end_time));
  const scheduledCutoff = end.getTime() + 15 * 60_000;
  const activated = row.manual_activated_at ? new Date(String(row.manual_activated_at)).getTime() : NaN;
  const manualCutoff = row.manual_cutoff_at ? new Date(String(row.manual_cutoff_at)).getTime() : NaN;
  const manual = Number.isFinite(activated) && Number.isFinite(manualCutoff);
  const cutoff = manual ? Math.min(scheduledCutoff, manualCutoff) : scheduledCutoff;
  const activeStart = manual ? Math.min(start.getTime(), activated) : start.getTime();
  const expiry = row.qr_expires_at ? Math.min(cutoff, new Date(String(row.qr_expires_at)).getTime()) : cutoff;
  return { start: activeStart, cutoff, expiry, downloadable: Number.isFinite(cutoff) && now < cutoff, active: now >= activeStart && now < expiry };
}
