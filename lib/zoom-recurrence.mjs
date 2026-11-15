export const ZOOM_WEEKLY_OCCURRENCES = 50;

export function zoomWeeklyRecurrence(weeklyDay) {
  const day = Number(weeklyDay);
  if (!Number.isInteger(day) || day < 0 || day > 6) throw new Error("zoom_weekly_day_invalid");
  return { type: 2, repeatInterval: 1, weeklyDays: String(day + 1), endTimes: ZOOM_WEEKLY_OCCURRENCES };
}

function malaysiaDate(value) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function addDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Validate the provider projection, rather than treating a successful POST/PATCH as proof. */
export function validateZoomWeeklyMeeting(meeting, expected, minimumOccurrences = 5) {
  const recurrence = meeting?.recurrence;
  const occurrences = Array.isArray(meeting?.occurrences)
    ? meeting.occurrences.filter((item) => item?.status !== "deleted" && item?.start_time)
    : [];
  const dates = occurrences.map((item) => malaysiaDate(item.start_time));
  const today = expected.currentDate ?? malaysiaDate(new Date());
  let firstExpectedDate = expected.startDate;
  while (firstExpectedDate < today) firstExpectedDate = addDays(firstExpectedDate, 7);
  const expectedDates = Array.from({ length: minimumOccurrences }, (_, index) => addDays(firstExpectedDate, index * 7));
  const errors = [];
  if (meeting?.type !== 8) errors.push("meeting_type");
  if (meeting?.timezone !== "Asia/Kuala_Lumpur") errors.push("timezone");
  if (recurrence?.type !== 2) errors.push("recurrence_type");
  if (Number(recurrence?.repeat_interval) !== 1) errors.push("repeat_interval");
  if (String(recurrence?.weekly_days ?? "") !== String(expected.weeklyDays)) errors.push("weekly_days");
  if (occurrences.length < minimumOccurrences) errors.push("occurrence_count");
  if (!expectedDates.every((date) => dates.includes(date))) errors.push("occurrence_dates");
  return { valid: errors.length === 0, errors, occurrenceCount: occurrences.length, expectedDates, occurrenceDates: dates };
}

function zonedCalendarDate(value, timeZone) {
  const instant = new Date(value);
  if (typeof value !== "string" || Number.isNaN(instant.getTime())) return null;
  let zone = MALAYSIA_TIMEZONE;
  try { new Intl.DateTimeFormat("en", { timeZone }).format(); zone = timeZone; } catch { /* keep Malaysia */ }
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(instant);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const MALAYSIA_TIMEZONE = "Asia/Kuala_Lumpur";

/**
 * Read-only recurrence expiry of one exact Zoom meeting for one Weekly Slot weekday.
 * RELIABLE only from Zoom's own `recurrence.end_date_time`, or from an occurrence list
 * proven complete (its length equals `recurrence.end_times`). Anything else is UNKNOWN.
 * This never concludes that a meeting ID is missing; callers report 404/3001 separately.
 */
export function zoomSlotSeriesExpiry(meeting, { weekday } = {}) {
  const unknown = (reason) => ({ status: "UNKNOWN", expiryDate: null, source: null, reason });
  if (!meeting || typeof meeting !== "object") return unknown("NO_MEETING_DATA");
  if (Number(meeting.type) !== 8) return { status: "NOT_RECURRING", expiryDate: null, source: null, reason: "NOT_FIXED_TIME_RECURRING" };
  const recurrence = meeting.recurrence && typeof meeting.recurrence === "object" ? meeting.recurrence : null;
  if (!recurrence || Number(recurrence.type) !== 2) return unknown("NOT_WEEKLY");
  const day = Number(weekday);
  if (!Number.isInteger(day) || day < 0 || day > 6) return unknown("WEEKDAY_INVALID");
  const declaredDays = String(recurrence.weekly_days ?? "").split(",").map((value) => Number(value.trim()) - 1).filter((value) => value >= 0 && value <= 6);
  if (declaredDays.length && !declaredDays.includes(day)) return unknown("WEEKDAY_NOT_IN_SERIES");
  const timeZone = typeof meeting.timezone === "string" && meeting.timezone ? meeting.timezone : MALAYSIA_TIMEZONE;
  if (recurrence.end_date_time) {
    const endDate = zonedCalendarDate(recurrence.end_date_time, timeZone);
    if (!endDate) return unknown("END_DATE_MALFORMED");
    // Last date on or before the provider end date that falls on this slot's weekday.
    const end = new Date(`${endDate}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() - ((end.getUTCDay() - day + 7) % 7));
    return { status: "RELIABLE", expiryDate: end.toISOString().slice(0, 10), source: "END_DATE_TIME", reason: null };
  }
  const occurrences = Array.isArray(meeting.occurrences) ? meeting.occurrences : [];
  const endTimes = Number(recurrence.end_times);
  if (!Number.isInteger(endTimes) || endTimes < 1 || occurrences.length !== endTimes) return unknown("OCCURRENCES_INCOMPLETE");
  const dates = occurrences
    .filter((item) => item?.status !== "deleted")
    .map((item) => zonedCalendarDate(item?.start_time, timeZone))
    .filter((date) => date && new Date(`${date}T00:00:00Z`).getUTCDay() === day)
    .sort();
  if (!dates.length) return unknown("NO_OCCURRENCE_ON_WEEKDAY");
  return { status: "RELIABLE", expiryDate: dates.at(-1), source: "COMPLETE_OCCURRENCES", reason: null };
}
