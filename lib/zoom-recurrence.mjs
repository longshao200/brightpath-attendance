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
