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

export const INACTIVE_OCCURRENCE_STATUSES = new Set(["deleted", "cancelled", "canceled"]);

function durationField(value) {
  if (value === undefined || value === null || value === "") return { present: false, valid: false, value: null };
  const minutes = typeof value === "number" ? value : typeof value === "string" && /^\s*\d+(?:\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(minutes) && minutes > 0 ? { present: true, valid: true, value: minutes } : { present: true, valid: false, value: null };
}

/**
 * The one duration of a Zoom meeting, shared by Import and Account Migration.
 * Every applicable (non-deleted, non-cancelled) occurrence counts: its own
 * positive duration wins, and a missing one falls back to a valid top-level
 * duration. Any explicit invalid duration, or conflicting effective
 * occurrence durations, fails closed. With no applicable occurrences the
 * valid top-level duration is used. A top-level value that differs from
 * consistent occurrence durations is diagnostic only. Diagnostics carry
 * numbers and reason codes only, never provider text or links.
 */
export function resolveZoomMeetingDuration(meeting, { expectedDuration } = {}) {
  const top = durationField(meeting?.duration);
  const expected = durationField(expectedDuration);
  const applicable = (Array.isArray(meeting?.occurrences) ? meeting.occurrences : [])
    .filter((row) => row && typeof row === "object" && !INACTIVE_OCCURRENCE_STATUSES.has(String(row.status ?? "").trim().toLowerCase()));
  const occurrenceDurations = applicable.map((row) => {
    const own = durationField(row.duration);
    return own.present ? (own.valid ? own.value : null) : (top.valid ? top.value : null);
  });
  const diagnostics = (resolvedDuration, reason) => ({
    ok: reason === null,
    duration: resolvedDuration,
    reason,
    expectedDuration: expected.valid ? expected.value : null,
    topLevelDuration: top.valid ? top.value : null,
    occurrenceDurations,
    resolvedDuration,
    source: resolvedDuration === null ? null : applicable.length ? "OCCURRENCES" : "TOP_LEVEL",
    topLevelMismatch: resolvedDuration !== null && applicable.length > 0 && top.valid && top.value !== resolvedDuration,
    matchesExpected: resolvedDuration === null || !expected.valid ? null : resolvedDuration === expected.value,
  });
  if (top.present && !top.valid) return diagnostics(null, "TOP_LEVEL_DURATION_INVALID");
  if (applicable.some((row) => { const own = durationField(row.duration); return own.present && !own.valid; })) return diagnostics(null, "OCCURRENCE_DURATION_INVALID");
  if (!applicable.length) return top.valid ? diagnostics(top.value, null) : diagnostics(null, "DURATION_MISSING");
  if (occurrenceDurations.some((value) => value === null)) return diagnostics(null, "OCCURRENCE_DURATION_MISSING");
  const distinct = [...new Set(occurrenceDurations)];
  if (distinct.length !== 1) return diagnostics(null, "OCCURRENCE_DURATION_CONFLICT");
  return diagnostics(distinct[0], null);
}
