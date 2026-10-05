export function addIsoDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function futureRegularDates(classRule, fromDate, weeksAhead = 8) {
  if (!Number.isInteger(weeksAhead) || weeksAhead < 1) throw new Error("weeksAhead must be a positive integer");
  const firstAllowed = String(classRule.start_date) > fromDate ? String(classRule.start_date) : fromDate;
  const windowEnd = addIsoDays(fromDate, weeksAhead * 7 - 1);
  if (firstAllowed > windowEnd) return [];
  const firstDay = new Date(`${firstAllowed}T00:00:00Z`);
  const offset = (Number(classRule.weekly_day) - firstDay.getUTCDay() + 7) % 7;
  const firstOccurrence = addIsoDays(firstAllowed, offset);
  const dates = [];
  for (let date = firstOccurrence; date <= windowEnd; date = addIsoDays(date, 7)) dates.push(date);
  return dates;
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
