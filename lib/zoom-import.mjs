const MALAYSIA_TIME_ZONE = "Asia/Kuala_Lumpur";

function malaysiaParts(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: MALAYSIA_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}`, weeklyDay: weekdays[get("weekday")] };
}

export function normalizeZoomMeeting(meeting, hostName = "Unknown Zoom host") {
  const start = malaysiaParts(meeting?.start_time);
  const duration = Number(meeting?.duration);
  const recurrence = meeting?.recurrence && typeof meeting.recurrence === "object" ? meeting.recurrence : null;
  const weeklyDays = String(recurrence?.weekly_days ?? "").split(",").filter(Boolean);
  const supported = Boolean(start && meeting?.type === 8 && recurrence?.type === 2 && Number(recurrence?.repeat_interval ?? 1) === 1 && weeklyDays.length === 1 && duration > 0);
  const endDate = start && Number.isFinite(duration) ? malaysiaParts(new Date(new Date(meeting.start_time).getTime() + duration * 60000).toISOString()) : null;
  const safeSchedule = supported && endDate?.date === start.date;
  return {
    meetingId: String(meeting?.id ?? ""), topic: String(meeting?.topic ?? "Untitled Zoom meeting"), hostId: String(meeting?.host_id ?? ""), hostName,
    meetingType: Number(meeting?.type ?? 0), startDate: start?.date ?? null, weeklyDay: start?.weeklyDay ?? null, startTime: start?.time ?? null,
    endTime: endDate?.time ?? null, duration: Number.isFinite(duration) ? duration : null, timezone: String(meeting?.timezone ?? "UTC"), status: String(meeting?.status ?? ""),
    recurrenceType: recurrence?.type ?? null, recurrenceInterval: recurrence?.repeat_interval ?? null, weeklyDays, recurrenceEndDate: recurrence?.end_date_time ?? null,
    recurrenceEndTimes: recurrence?.end_times ?? null, occurrences: Array.isArray(meeting?.occurrences) ? meeting.occurrences.map((row) => ({ startTime: row?.start_time, duration: row?.duration, status: row?.status })) : [],
    supported: Boolean(safeSchedule), unsupportedReason: safeSchedule ? null : "Unsupported recurrence",
  };
}

export function schedulesMatch(meeting, classRow) {
  return meeting.supported && Number(classRow.weekly_day) === meeting.weeklyDay && String(classRow.start_time).slice(0, 5) === meeting.startTime && String(classRow.end_time).slice(0, 5) === meeting.endTime;
}
