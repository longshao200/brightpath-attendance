const MALAYSIA_TIME_ZONE = "Asia/Kuala_Lumpur";

function storedUtcDate(value: unknown) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const hasTimeZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const normalized = hasTimeZone ? raw : `${raw.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatMalaysiaDateTime(value: unknown) {
  const date = storedUtcDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: MALAYSIA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

export function formatMalaysiaTime(value: unknown) {
  const date = storedUtcDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: MALAYSIA_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}
