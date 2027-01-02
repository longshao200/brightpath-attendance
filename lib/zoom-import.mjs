import { INACTIVE_OCCURRENCE_STATUSES, resolveZoomMeetingDuration, zoomSlotSeriesExpiry } from "./zoom-recurrence.mjs";
import { zoomSeriesReferenceSql } from "./zoom-slot-reference.mjs";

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

const SUBJECT_TOKENS = [
  "Additional Mathematics", "Additional Maths", "Mathematics", "Maths", "History", "Physics", "Chemistry", "Biology", "Science",
  "数学", "历史", "物理", "化学", "生物", "科学", "华文", "英文", "英语", "国语", "马来文",
];

/** Return a subject only when a known academic token is unambiguous. */
export function deriveZoomSubject(topic) {
  const normalized = String(topic ?? "").replace(/\s*[·-]\s*(Replacement|Extra)\s*$/i, "").replace(/【[^】]*】/g, " ");
  const matches = SUBJECT_TOKENS.filter((subject) => normalized.toLocaleLowerCase().includes(subject.toLocaleLowerCase()));
  const distinct = matches.filter((subject, index) => !matches.some((other, otherIndex) => otherIndex !== index && other.length > subject.length && other.toLocaleLowerCase().includes(subject.toLocaleLowerCase())));
  return distinct.length === 1 ? distinct[0] : null;
}

export function zoomMeetingImportKind(topic) {
  const value = String(topic ?? "").trim();
  if (/(?:^|[·\-–—:\s])Replacement\s*$/i.test(value)) return "REPLACEMENT";
  if (/(?:^|[·\-–—:\s])Extra\s*$/i.test(value)) return "EXTRA";
  return "REGULAR";
}

// Lessons Zoom still holds: a deleted or cancelled occurrence says nothing about the schedule.
function occurrenceSchedule(meeting, timeZone) {
  return (Array.isArray(meeting?.occurrences) ? meeting.occurrences : [])
    .filter((row) => !INACTIVE_OCCURRENCE_STATUSES.has(String(row?.status ?? "").trim().toLowerCase()))
    .map((row) => {
      const parts = zonedParts(row?.start_time, timeZone);
      return parts ? { row, parts, instant: new Date(row.start_time).getTime() } : null;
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

/** Read the Weekly Schedule rows of a weekly series from its lessons.
 * A Class edited in BrightPath keeps one meeting for rows at different times,
 * and its Extras and Replacements are single lessons moved on that meeting.
 * On each weekday of the series, lessons in date order at one time make a row;
 * a time that starts after another one ends is a second row. A lesson on a
 * weekday outside the series, a second lesson on one date, and one lesson at
 * another time in the middle of a row are moved lessons: Zoom does not say
 * whether they are an Extra or a Replacement, so they are listed, never guessed.
 * `lessons` are sorted {date, time, minutes, weekday}. Pure. */
export function readWeeklyRows(lessons, weekdays) {
  const rows = [], moved = lessons.filter((lesson) => !weekdays.includes(lesson.weekday));
  for (const weekday of weekdays) {
    const own = lessons.filter((lesson) => lesson.weekday === weekday), keyOf = (lesson) => `${lesson.time}/${lesson.minutes}`;
    const count = new Map();
    for (const lesson of own) count.set(keyOf(lesson), (count.get(keyOf(lesson)) ?? 0) + 1);
    const often = (lesson) => count.get(keyOf(lesson));
    // One lesson a date: the time this weekday uses most.
    const byDate = new Map();
    for (const lesson of own) {
      const kept = byDate.get(lesson.date);
      if (kept) moved.push(often(lesson) > often(kept) ? kept : lesson);
      if (!kept || often(lesson) > often(kept)) byDate.set(lesson.date, lesson);
    }
    const most = Math.max(0, ...count.values());
    const split = (list) => list.reduce((runs, lesson) => {
      if (runs.length && keyOf(runs.at(-1)[0]) === keyOf(lesson)) runs.at(-1).push(lesson); else runs.push([lesson]);
      return runs;
    }, []);
    // Take out single middle lessons, the rarest time first, and join what is left.
    let runs = split([...byDate.values()]);
    for (;;) {
      const single = runs.slice(1, -1).filter((run) => run.length === 1 && often(run[0]) < most).sort((a, b) => often(a[0]) - often(b[0]))[0];
      if (!single) break;
      moved.push(single[0]);
      runs = split(runs.filter((run) => run !== single).flat());
    }
    runs.forEach((run, index) => rows.push({ weekday, time: run[0].time, minutes: run[0].minutes, startDate: run[0].date, lastDate: run.at(-1).date,
      // The next row on this weekday, or a single last lesson at its own time, bounds this one.
      bounded: index < runs.length - 1 || (runs.length > 1 && run.length === 1) }));
  }
  return { rows, moved: moved.sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`)) };
}

export function normalizeZoomMeeting(meeting, hostName = "Unknown Zoom host", providerAccountKey = "ZOOM_ACCOUNT_1") {
  const parentMeetingId = String(meeting?.parent_meeting_id ?? meeting?.recurring_meeting_id ?? meeting?.id ?? "");
  const meetingType = Number(meeting?.type ?? 0);
  const timezone = validTimeZone(meeting?.timezone);
  const recurrence = meeting?.recurrence && typeof meeting.recurrence === "object" ? meeting.recurrence : null;
  const recurrenceType = Number(recurrence?.type);
  const recurrenceInterval = Number(recurrence?.repeat_interval ?? 1);
  const occurrences = occurrenceSchedule(meeting, timezone);
  const declaredWeeklyDays = zoomWeeklyDays(recurrence?.weekly_days);
  const durationResolution = resolveZoomMeetingDuration(meeting);
  // Lessons of different lengths are normal in a weekly series that holds rows
  // at different times. Any invalid or missing duration still fails closed.
  const mixedDurations = durationResolution.reason === "OCCURRENCE_DURATION_CONFLICT" && recurrenceType === 2;
  const lessons = occurrences.map(({ row, parts }) => ({ date: parts.date, time: parts.time, weekday: parts.weeklyDay, minutes: Number(row.duration || meeting?.duration) }));
  const read = recurrenceType === 2 && (durationResolution.ok || mixedDurations)
    ? readWeeklyRows(lessons, declaredWeeklyDays.length ? [...new Set(declaredWeeklyDays)] : [...new Set(lessons.map((lesson) => lesson.weekday))])
    : { rows: [], moved: [] };
  // The meeting's own start is its first lesson that belongs to a row, never a moved one.
  const firstRow = [...read.rows].sort((a, b) => `${a.startDate}${a.time}`.localeCompare(`${b.startDate}${b.time}`))[0];
  const chosenOccurrence = occurrences.find(({ parts }) => firstRow && parts.date === firstRow.startDate && parts.time === firstRow.time) ?? occurrences[0] ?? null;
  const providerStart = chosenOccurrence?.row?.start_time ?? meeting?.start_time;
  const start = zonedParts(providerStart, timezone);
  const durationMinutes = durationResolution.ok ? durationResolution.duration : mixedDurations && firstRow ? firstRow.minutes : null;
  const occurrenceWeeklyDays = [...new Set(occurrences.map(({ parts }) => parts.weeklyDay))];
  const derivedWeeklyDays = occurrenceWeeklyDays.length ? occurrenceWeeklyDays : start ? [start.weeklyDay] : [];
  const importKind = zoomMeetingImportKind(meeting?.topic);
  // A Zoom type 2 meeting has one fixed start and no recurrence. Replacement and
  // Extra one-offs keep their own workflow and are never imported as a Class.
  const oneTime = meetingType === 2 && !recurrence && importKind === "REGULAR";
  const weeklyDays = oneTime ? (start ? [start.weeklyDay] : [])
    : declaredWeeklyDays.length ? [...new Set(declaredWeeklyDays)] : derivedWeeklyDays;

  let recurrenceSupportState = "SUPPORTED_WEEKLY";
  if (meetingType === 3) recurrenceSupportState = "NO_FIXED_TIME";
  else if (oneTime) recurrenceSupportState = timezone && start && Number.isFinite(durationMinutes) && durationMinutes > 0 ? "SUPPORTED_ONE_TIME" : "MALFORMED_SCHEDULE";
  else if (recurrenceType === 1) recurrenceSupportState = "DAILY_UNSUPPORTED";
  else if (recurrenceType === 3) recurrenceSupportState = "MONTHLY_UNSUPPORTED";
  else if (recurrenceType === 2 && recurrenceInterval !== 1) recurrenceSupportState = "NON_WEEKLY_INTERVAL";
  else if (!timezone || !start || !Number.isFinite(durationMinutes) || durationMinutes <= 0) recurrenceSupportState = "MALFORMED_SCHEDULE";
  else if (recurrenceType === 2 && weeklyDays.length < 1) recurrenceSupportState = "INSUFFICIENT_PROVIDER_DATA";
  else if (recurrenceType !== 2 && !(meetingType === 8 && occurrencesProveWeekly(occurrences))) recurrenceSupportState = "INSUFFICIENT_PROVIDER_DATA";

  if (recurrenceSupportState === "SUPPORTED_WEEKLY" && declaredWeeklyDays.length === 1 && start.weeklyDay !== declaredWeeklyDays[0]) {
    recurrenceSupportState = "MALFORMED_SCHEDULE";
  }

  const end = start && Number.isFinite(durationMinutes) ? zonedParts(addMinutes(providerStart, durationMinutes), timezone) : null;
  if (recurrenceSupportState === "SUPPORTED_WEEKLY" && !end) recurrenceSupportState = "MALFORMED_SCHEDULE";
  // A Weekly Slot cannot end on the next calendar day.
  if (recurrenceSupportState === "SUPPORTED_ONE_TIME" && (!end || end.date !== start.date)) recurrenceSupportState = "MALFORMED_SCHEDULE";
  const supported = recurrenceSupportState === "SUPPORTED_WEEKLY" || recurrenceSupportState === "SUPPORTED_ONE_TIME";
  const supportedOneTime = recurrenceSupportState === "SUPPORTED_ONE_TIME";
  const dateForWeekday = (weekday) => {
    const occurrence = occurrences.find(({ parts }) => parts.weeklyDay === weekday);
    if (occurrence) return occurrence.parts.date;
    if (!start) return null;
    const delta = (weekday - start.weeklyDay + 7) % 7;
    const date = new Date(`${start.date}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + delta);
    return date.toISOString().slice(0, 10);
  };
  const weeklySchedules = supportedOneTime
    // Date-bounded: Start Date = End Date = the meeting's local date.
    ? [{ weekday: start.weeklyDay, startDate: start.date, startTime: start.time, endTime: end.time, endDate: start.date, endDateReliable: false, oneTime: true }]
    : supported ? weeklyDays.flatMap((weekday) => {
    // Prefill an End Date only from Zoom's exact recurrence end; otherwise leave it open.
    const expiry = zoomSlotSeriesExpiry(meeting, { weekday });
    const rows = read.rows.filter((row) => row.weekday === weekday);
    if (rows.length) return rows.map((row) => {
      const known = !row.bounded && expiry.status === "RELIABLE" && Boolean(expiry.expiryDate) && String(expiry.expiryDate) >= row.startDate;
      return { weekday, startDate: row.startDate, startTime: row.time, endTime: localIsoParts(addMinutes(`${row.startDate}T${row.time}`, row.minutes)).time,
        endDate: row.bounded ? row.lastDate : known ? expiry.expiryDate : null, endDateReliable: known, ...(row.bounded ? { endDateBounded: true } : {}) };
    });
    const firstDate = dateForWeekday(weekday);
    const reliable = expiry.status === "RELIABLE" && Boolean(expiry.expiryDate) && (!firstDate || String(expiry.expiryDate) >= firstDate);
    return { weekday, startDate: dateForWeekday(weekday), startTime: start.time, endTime: end?.time ?? null, endDate: reliable ? expiry.expiryDate : null, endDateReliable: reliable };
  }) : [];
  const movedLessons = supported ? read.moved.map((lesson) => ({ date: lesson.date, startTime: lesson.time, endTime: localIsoParts(addMinutes(`${lesson.date}T${lesson.time}`, lesson.minutes)).time })) : [];
  return {
    providerAccountKey,
    meetingId: parentMeetingId, occurrenceMeetingId: String(meeting?.id ?? ""), topic: String(meeting?.topic ?? "Untitled Zoom meeting"), hostId: String(meeting?.host_id ?? ""), hostName,
    meetingType, startDate: start?.date ?? null, weeklyDay: supported ? weeklyDays[0] : null, weeklyDays, weeklySchedules, movedLessons, startTime: start?.time ?? null,
    endTime: end?.time ?? null, duration: Number.isFinite(durationMinutes) ? durationMinutes : null, durationMinutes: Number.isFinite(durationMinutes) ? durationMinutes : null,
    durationDiagnostics: durationResolution,
    timezone: timezone ?? String(meeting?.timezone ?? ""), status: String(meeting?.status ?? ""), recurrenceType: Number.isFinite(recurrenceType) ? recurrenceType : null,
    recurrenceInterval: Number.isFinite(recurrenceInterval) ? recurrenceInterval : null, recurrenceEndDate: recurrence?.end_date_time ?? null,
    recurrenceEndTimes: recurrence?.end_times ?? null,
    occurrences: (Array.isArray(meeting?.occurrences) ? meeting.occurrences : []).map((row) => ({ startTime: row?.start_time, duration: row?.duration, status: row?.status })),
    recurrenceSupportState, supported, oneTime: supportedOneTime, importKind, oneOff: importKind !== "REGULAR", detectedSubject: deriveZoomSubject(meeting?.topic),
    unsupportedReason: supported || importKind !== "REGULAR" ? null : SUPPORT_REASONS[recurrenceSupportState] ?? "Schedule information unavailable",
  };
}

/** Collapse provider rows only when they resolve to the same exact parent ID. */
export function groupZoomImportCandidates(meetings) {
  const grouped = new Map();
  for (const meeting of meetings) {
    const providerAccountKey = meeting.providerAccountKey ?? "ZOOM_ACCOUNT_1";
    const key = JSON.stringify([providerAccountKey, meeting.meetingId, meeting.hostId ?? ""]);
    if (!meeting.meetingId) continue;
    const existing = grouped.get(key);
    if (!existing) grouped.set(key, { ...meeting, providerAccountKey });
    else {
      const occurrences = [...(existing.occurrences ?? []), ...(meeting.occurrences ?? [])];
      const byStart = new Map(occurrences.map((row) => [String(row.startTime ?? ""), row]));
      grouped.set(key, { ...existing, ...meeting, occurrences: [...byStart.values()].filter((row) => row.startTime).sort((a, b) => String(a.startTime).localeCompare(String(b.startTime))) });
    }
  }
  return [...grouped.values()];
}

export function zoomImportIdentity(providerAccountKey, meetingId) {
  return `${String(providerAccountKey)}:${String(meetingId)}`;
}

export function zoomImportMutationId(providerAccountKey, meetingId) {
  if (meetingId === undefined) {
    meetingId = providerAccountKey;
    providerAccountKey = "ZOOM_ACCOUNT_1";
  }
  const value = `brightpath:zoom-import:${zoomImportIdentity(providerAccountKey, meetingId)}`;
  const chunks = [2166136261, 2246822507, 3266489909, 668265263].map((seed) => {
    let hash = seed >>> 0;
    for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619) >>> 0;
    return hash.toString(16).padStart(8, "0");
  }).join("");
  return `${chunks.slice(0, 8)}-${chunks.slice(8, 12)}-4${chunks.slice(13, 16)}-a${chunks.slice(17, 20)}-${chunks.slice(20, 32)}`;
}

export function schedulesMatch(meeting, classRow) {
  // Any row of the meeting may be the Class's own first row.
  if (meeting.supported && (meeting.weeklySchedules ?? []).some((row) => Number(row.weekday) === Number(classRow.weekly_day)
    && row.startTime === String(classRow.start_time).slice(0, 5) && row.endTime === String(classRow.end_time).slice(0, 5))) return true;
  return meeting.supported && meeting.weeklyDays.includes(Number(classRow.weekly_day)) && String(classRow.start_time).slice(0, 5) === meeting.startTime && String(classRow.end_time).slice(0, 5) === meeting.endTime;
}

/** Verify Import navigation against exact persisted ownership, never topic/time.
 * Legacy Classes have no V2 slots. Once V2 exists, an exact provider pointer
 * must prove ownership (including shared recurring-series members).
 */
export const zoomImportOwnershipSelect = `SELECT m.*,c.name AS class_name,c.weekly_day,c.start_time,c.end_time,
  CASE WHEN c.status='ARCHIVED' AND EXISTS (SELECT 1 FROM recovery_snapshots r
    WHERE r.entity_type='CLASS' AND r.entity_id=c.id AND r.snapshot_version=3
      AND r.restore_status='AVAILABLE') THEN 1 ELSE 0 END AS permanently_removed,
  CASE WHEN c.id IS NOT NULL AND (
    (m.class_slot_id IS NULL AND c.platform_type='ZOOM' AND NOT EXISTS (
      SELECT 1 FROM class_weekly_slots ws WHERE ws.class_id=m.class_id))
    OR EXISTS (SELECT 1 FROM class_weekly_slots ws JOIN class_slot_provider_mappings pm
      ON pm.slot_id=ws.id AND pm.provider='ZOOM'
      WHERE ws.class_id=m.class_id AND pm.provider_account_key=m.provider_account_key
        AND (pm.external_resource_id=m.zoom_meeting_id
          OR ${zoomSeriesReferenceSql('pm.external_resource_id', 'm.zoom_meeting_id', 'ws.id')})
        AND (m.class_slot_id IS NULL OR EXISTS (
          SELECT 1 FROM class_weekly_slots anchor WHERE anchor.id=m.class_slot_id AND anchor.class_id=m.class_id)))
  ) THEN 1 ELSE 0 END AS ownership_verified
  FROM zoom_class_mappings m LEFT JOIN classes c ON c.id=m.class_id`;

export function zoomImportDisposition(mapping) {
  if (!mapping || Number(mapping.permanently_removed)) return 'UNLINKED';
  if (mapping.disposition === 'LINKED' && !Number(mapping.ownership_verified)) return 'REVIEW_REQUIRED';
  return mapping.disposition;
}
