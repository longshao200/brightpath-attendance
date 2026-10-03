const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^\s*(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*$/;

function parseDate(value) {
  if (typeof value !== "string") return null;
  const match = DATE_PATTERN.exec(value);
  if (!match) return null;
  const [, year, month, day] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return null;
  return date;
}

export function normalizeTime(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = TIME_PATTERN.exec(String(value));
  if (!match) return null;
  const hour = Number(match[1]), minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function minutes(value) {
  const normalized = normalizeTime(value);
  if (!normalized) return null;
  const [hour, minute] = normalized.split(":").map(Number);
  return hour * 60 + minute;
}

export function displayTime(value, fallback = "—") {
  const normalized = normalizeTime(value);
  if (!normalized) return fallback;
  const [hour, minute] = normalized.split(":").map(Number);
  const date = new Date(Date.UTC(2000, 0, 1, hour, minute));
  return new Intl.DateTimeFormat("en-MY", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }).format(date);
}

function displayDate(value, options, fallback = "—") {
  const date = parseDate(value);
  return date ? new Intl.DateTimeFormat("en-MY", { ...options, timeZone: "UTC" }).format(date) : fallback;
}

export function weekRangeDate(value) {
  return displayDate(value, { day: "numeric", month: "short", year: "numeric" });
}

export function weekRangeLabel(startValue, endValue) {
  const start = parseDate(startValue), end = parseDate(endValue);
  if (!start || !end) return "—";
  const startDay = start.getUTCDate(), endDay = end.getUTCDate();
  const startMonth = new Intl.DateTimeFormat("en-MY", { month: "long", timeZone: "UTC" }).format(start);
  const endMonth = new Intl.DateTimeFormat("en-MY", { month: "long", timeZone: "UTC" }).format(end);
  const startYear = start.getUTCFullYear(), endYear = end.getUTCFullYear();
  if (startYear !== endYear) return `${startDay} ${startMonth} ${startYear}–${endDay} ${endMonth} ${endYear}`;
  if (startMonth !== endMonth) return `${startDay} ${startMonth}–${endDay} ${endMonth} ${endYear}`;
  return `${startDay}–${endDay} ${endMonth} ${endYear}`;
}

export function malaysiaToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Kuala_Lumpur" }).format(now);
}

export function weekday(value) {
  return displayDate(value, { weekday: "short" });
}

export function monthDay(value) {
  return displayDate(value, { day: "numeric", month: "short" });
}

export function addDays(value, days) {
  const date = parseDate(value);
  if (!date || !Number.isFinite(days)) return "";
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function startOfWeek(value) {
  const date = parseDate(value);
  if (!date) return "";
  return addDays(value, -((date.getUTCDay() + 6) % 7));
}
