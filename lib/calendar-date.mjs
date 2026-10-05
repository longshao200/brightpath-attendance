const ISO_CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Derive a weekday from a calendar date without local-time or timezone conversion. */
export function weekdayFromCalendarDate(value) {
  const match = String(value ?? "").match(ISO_CALENDAR_DATE);
  if (!match) throw new Error("Select a valid Start Date.");
  const [, year, month, day] = match;
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error("Select a valid Start Date.");
  return parsed.getUTCDay();
}
