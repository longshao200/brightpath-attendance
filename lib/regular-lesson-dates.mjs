export function addIsoDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function futureRegularDates(classRule, fromDate, occurrenceLimit = 8, excludedDates = new Set()) {
  if (!Number.isInteger(occurrenceLimit) || occurrenceLimit < 1) throw new Error("occurrenceLimit must be a positive integer");
  const firstAllowed = String(classRule.start_date) > fromDate ? String(classRule.start_date) : fromDate;
  const firstDay = new Date(`${firstAllowed}T00:00:00Z`);
  const offset = (Number(classRule.weekly_day) - firstDay.getUTCDay() + 7) % 7;
  const firstOccurrence = addIsoDays(firstAllowed, offset);
  // An inclusive slot End Date bounds the series; excluded dates cannot extend it.
  const lastAllowed = regularEndDate(classRule);
  const dates = [];
  for (let date = firstOccurrence, scanned = 0; dates.length < occurrenceLimit; date = addIsoDays(date, 7), scanned += 1) {
    if (lastAllowed && date > lastAllowed) break;
    if (scanned > occurrenceLimit + excludedDates.size + 520) break;
    if (!excludedDates.has(date)) dates.push(date);
  }
  return dates;
}

/** Inclusive Weekly Slot End Date as YYYY-MM-DD, or null when the slot is open-ended. */
export function regularEndDate(rule) {
  const value = rule?.end_date == null ? "" : String(rule.end_date).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/** @param {string} classId @param {string} lessonDate @param {string | null} [classSlotId] */
export function deterministicRegularLessonId(classId, lessonDate, classSlotId = null) {
  return classSlotId ? `regular:${classId}:${classSlotId}:${lessonDate}` : `regular:${classId}:${lessonDate}`;
}

export function currentMalaysiaDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
