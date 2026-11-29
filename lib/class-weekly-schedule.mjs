import { weekdayFromCalendarDate } from "./calendar-date.mjs";

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const hhmm = (value) => String(value ?? "").slice(0, 5);

function slotWeekday(slot) {
  // Start Date is authoritative for a V2 weekly slot; fall back to the stored weekday.
  try { return weekdayFromCalendarDate(String(slot.start_date ?? "").slice(0, 10)); } catch { /* use stored weekday */ }
  const stored = Number(slot.weekday);
  return Number.isInteger(stored) && stored >= 0 && stored <= 6 ? stored : null;
}

/**
 * Read-only projection of a Class's ACTIVE weekly slots for the Class card.
 * Each entry is one line: { id, day, time }. Sorted Sunday→Saturday, then start time.
 * Classes without V2 slots fall back to the legacy class start/end time (no day).
 */
export function classWeeklySchedule(classRow, weeklySlots) {
  const classId = String(classRow?.id ?? "");
  const rows = (weeklySlots ?? [])
    .filter((slot) => String(slot.class_id) === classId && slot.status === "ACTIVE")
    .map((slot) => ({ id: String(slot.id), weekday: slotWeekday(slot), start: hhmm(slot.start_time), end: hhmm(slot.end_time) }))
    .sort((a, b) => (a.weekday ?? 7) - (b.weekday ?? 7) || a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
    .map(({ id, weekday, start, end }) => ({ id, day: weekday === null ? "" : WEEKDAY_NAMES[weekday], time: `${start}–${end}` }));
  if (rows.length) return rows;
  if (classRow?.start_time && classRow?.end_time) return [{ id: `${classId}-legacy`, day: "", time: `${hhmm(classRow.start_time)}–${hhmm(classRow.end_time)}` }];
  return [];
}
