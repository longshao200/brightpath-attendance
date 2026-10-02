const FALLBACK = "—";

function parseDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === "string" ? value : "");
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

export function minutes(value) {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(typeof value === "string" ? value.trim() : "");
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

export function displayTime(value) {
  const total = minutes(value);
  if (total === null) return FALLBACK;
  const date = new Date(Date.UTC(2000, 0, 1, Math.floor(total / 60), total % 60));
  return new Intl.DateTimeFormat("en-MY", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC" }).format(date);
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

function formatDate(value, options) {
  const date = parseDate(value);
  return date ? new Intl.DateTimeFormat("en-MY", { ...options, timeZone: "UTC" }).format(date) : FALLBACK;
}

export const weekday = (value) => formatDate(value, { weekday: "short" });
export const monthDay = (value) => formatDate(value, { day: "numeric", month: "short" });
export const weekRangeDate = (value) => formatDate(value, { day: "numeric", month: "short", year: "numeric" });
