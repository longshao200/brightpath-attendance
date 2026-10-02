const DEFAULT_TIME_ZONE = "Asia/Kuala_Lumpur";
const SUPPORT_REASONS = {
  MULTI_DAY_WEEKLY: "Multiple weekly days",
  NO_FIXED_TIME: "Recurring meeting has no fixed schedule",
  MONTHLY_UNSUPPORTED: "Monthly recurrence is not supported yet",
  DAILY_UNSUPPORTED: "Daily recurrence is not supported yet",
  NON_WEEKLY_INTERVAL: "Only weekly recurrence is supported",
  MALFORMED_SCHEDULE: "Schedule information is malformed",
  INSUFFICIENT_PROVIDER_DATA: "Schedule information unavailable",
};

function validTimeZone(value) {
  const timeZone = typeof value === "string" && value.trim() ? value.trim() : DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format();
    return timeZone;
  } catch {
    return null;
  }
}

function localIsoParts(value) {
  const match = typeof value === "string" ? value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/) : null;
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const date = `${year}-${month}-${day}`;
  return { date, time: `${hour}:${minute}`, weeklyDay: new Date(`${date}T00:00:00Z`).getUTCDay() };
}

function zonedParts(value, timeZone) {
  if (!timeZone) return null;
  const local = localIsoParts(value);
  if (local) return local;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}`, weeklyDay: weekdays[get("weekday")] };
}

function zoomWeeklyDays(value) {
  return String(value ?? "").split(",").map((day) => Number(day.trim())).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7).map((day) => day - 1);
}

function addMinutes(value, minutes) {
  const local = localIsoParts(value);
  if (local) {
    const [year, month, day] = local.date.split("-").map(Number);
    const [hour, minute] = local.time.split(":").map(Number);
    return new Date(Date.UTC(year, month - 1, day, hour, minute + minutes)).toISOString().slice(0, 16);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : new Date(date.getTime() + minutes * 60000).toISOString();
}

function occurrenceSchedule(meeting, timeZone) {
  return (Array.isArray(meeting?.occurrences) ? meeting.occurrences : [])
    .map((row) => {
      const parts = zonedParts(row?.start_time, timeZone);
      const duration = Number(row?.duration ?? meeting?.duration);
      return parts && Number.isFinite(duration) && duration > 0 ? { row, parts, duration, instant: new Date(row.start_time).getTime() } : null;
    })
    .filter(Boolean)
    .sort((left, right) => left.instant - right.instant);
}

function occurrencesProveWeekly(occurrences) {
  if (occurrences.length < 2) return false;
  const first = occurrences[0];
  return occurrences.every(({ parts }) => parts.weeklyDay === first.parts.weeklyDay && parts.time === first.parts.time)
    && occurrences.slice(1).every(({ parts }, index) => {
      const previous = occurrences[index].parts.date;
      const days = (Date.parse(`${parts.date}T00:00:00Z`) - Date.parse(`${previous}T00:00:00Z`)) / 86400000;
      return days > 0 && days % 7 === 0;
    });
}

export function normalizeZoomMeeting(meeting, hostName = "Unknown Zoom host") {
  const meetingType = Number(meeting?.type ?? 0);
  const timezone = validTimeZone(meeting?.timezone);
  const recurrence = meeting?.recurrence && typeof meeting.recurrence === "object" ? meeting.recurrence : null;
  const recurrenceType = Number(recurrence?.type);
  const recurrenceInterval = Number(recurrence?.repeat_interval ?? 1);
  const occurrences = occurrenceSchedule(meeting, timezone);
  const chosenOccurrence = occurrences[0] ?? null;
  const providerStart = chosenOccurrence?.row?.start_time ?? meeting?.start_time;
  const start = zonedParts(providerStart, timezone);
  const durationMinutes = chosenOccurrence?.duration ?? Number(meeting?.duration);
  const declaredWeeklyDays = zoomWeeklyDays(recurrence?.weekly_days);
  const occurrenceWeeklyDays = [...new Set(occurrences.map(({ parts }) => parts.weeklyDay))];
  const derivedWeeklyDays = occurrenceWeeklyDays.length ? occurrenceWeeklyDays : start ? [start.weeklyDay] : [];
  const weeklyDays = declaredWeeklyDays.length ? [...new Set(declaredWeeklyDays)] : derivedWeeklyDays;

  let recurrenceSupportState = "SUPPORTED_WEEKLY";
  if (meetingType === 3) recurrenceSupportState = "NO_FIXED_TIME";
  else if (recurrenceType === 1) recurrenceSupportState = "DAILY_UNSUPPORTED";
  else if (recurrenceType === 3) recurrenceSupportState = "MONTHLY_UNSUPPORTED";
  else if (recurrenceType === 2 && recurrenceInterval !== 1) recurrenceSupportState = "NON_WEEKLY_INTERVAL";
  else if (recurrenceType === 2 && weeklyDays.length > 1) recurrenceSupportState = "MULTI_DAY_WEEKLY";
  else if (!timezone || !start || !Number.isFinite(durationMinutes) || durationMinutes <= 0) recurrenceSupportState = "MALFORMED_SCHEDULE";
  else if (recurrenceType === 2 && weeklyDays.length !== 1) recurrenceSupportState = "INSUFFICIENT_PROVIDER_DATA";
  else if (recurrenceType !== 2 && !(meetingType === 8 && occurrencesProveWeekly(occurrences))) recurrenceSupportState = "INSUFFICIENT_PROVIDER_DATA";

  if (recurrenceSupportState === "SUPPORTED_WEEKLY" && declaredWeeklyDays.length === 1 && start.weeklyDay !== declaredWeeklyDays[0]) {
    recurrenceSupportState = "MALFORMED_SCHEDULE";
  }

  const end = start && Number.isFinite(durationMinutes) ? zonedParts(addMinutes(providerStart, durationMinutes), timezone) : null;
  if (recurrenceSupportState === "SUPPORTED_WEEKLY" && !end) recurrenceSupportState = "MALFORMED_SCHEDULE";
  const supported = recurrenceSupportState === "SUPPORTED_WEEKLY";
  return {
    meetingId: String(meeting?.id ?? ""), topic: String(meeting?.topic ?? "Untitled Zoom meeting"), hostId: String(meeting?.host_id ?? ""), hostName,
    meetingType, startDate: start?.date ?? null, weeklyDay: supported ? weeklyDays[0] : null, weeklyDays, startTime: start?.time ?? null,
    endTime: end?.time ?? null, duration: Number.isFinite(durationMinutes) ? durationMinutes : null, durationMinutes: Number.isFinite(durationMinutes) ? durationMinutes : null,
    timezone: timezone ?? String(meeting?.timezone ?? ""), status: String(meeting?.status ?? ""), recurrenceType: Number.isFinite(recurrenceType) ? recurrenceType : null,
    recurrenceInterval: Number.isFinite(recurrenceInterval) ? recurrenceInterval : null, recurrenceEndDate: recurrence?.end_date_time ?? null,
    recurrenceEndTimes: recurrence?.end_times ?? null,
    occurrences: (Array.isArray(meeting?.occurrences) ? meeting.occurrences : []).map((row) => ({ startTime: row?.start_time, duration: row?.duration, status: row?.status })),
    recurrenceSupportState, supported, unsupportedReason: supported ? null : SUPPORT_REASONS[recurrenceSupportState] ?? "Schedule information unavailable",
  };
}

export function schedulesMatch(meeting, classRow) {
  return meeting.supported && Number(classRow.weekly_day) === meeting.weeklyDay && String(classRow.start_time).slice(0, 5) === meeting.startTime && String(classRow.end_time).slice(0, 5) === meeting.endTime;
}
