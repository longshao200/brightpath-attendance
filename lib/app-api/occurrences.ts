import { zoomLifecycleV3Enabled } from "@/lib/zoom-api";
import { addIsoDays as addDays, malaysiaLessonTiming } from "@/lib/lesson-time";
import { attendanceSessionForOccurrence } from "@/lib/attendance-occurrence.mjs";

export function malaysiaNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

/** Index rows once instead of rescanning the whole list for every lesson or Class. */
export function groupRows(rows: Record<string, unknown>[], key: (row: Record<string, unknown>) => unknown) {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const value = String(key(row));
    const group = groups.get(value);
    if (group) group.push(row); else groups.set(value, [row]);
  }
  return groups;
}

export function buildEffectiveOccurrences(classRows: Record<string, unknown>[], instanceRows: Record<string, unknown>[], slotRows: Record<string, unknown>[], today: string, selectedWeekStart: string, selectedWeekEnd: string) {
  const rangeStart = selectedWeekStart < addDays(today, -14) ? selectedWeekStart : addDays(today, -14);
  const rangeEnd = selectedWeekEnd > addDays(today, 70) ? selectedWeekEnd : addDays(today, 70);
  const instancesByClass = groupRows(instanceRows, (row) => row.class_id);
  const slotsByClass = groupRows(slotRows, (slot) => slot.class_id);
  const generated = classRows.flatMap((classRow) => {
    const classId = String(classRow.id);
    const classInstances = instancesByClass.get(classId) ?? [];
    const instances = classInstances.filter((row) => String(row.lesson_date) >= rangeStart && String(row.lesson_date) <= rangeEnd);
    const regularKeys = new Set(instances.filter((row) => row.type === "REGULAR").map((row) => `${String(row.class_slot_id ?? "legacy")}:${String(row.lesson_date)}`));
    if(typeof zoomLifecycleV3Enabled==='function'&&zoomLifecycleV3Enabled())for(const row of classInstances)if(row.type==='REGULAR'&&row.original_occurrence_date)regularKeys.add(`${String(row.class_slot_id??'legacy')}:${String(row.original_occurrence_date)}`);
    const regularById = new Map(classInstances.filter((row) => row.type === "REGULAR").map((row) => [String(row.id), row]));
    const replacementKeys = new Set(classInstances.filter((row) => row.type === "REPLACEMENT" && row.status !== "CANCELLED").map((row) => {
      const original = regularById.get(String(row.replaces_lesson_id ?? ""));
      return `${String(original?.class_slot_id ?? "legacy")}:${String(original?.lesson_date ?? row.original_occurrence_date)}`;
    }));
    const occurrences: Record<string, unknown>[] = instances.map((row) => ({
      ...row,
      occurrence_id: row.id,
      occurrence_key: `instance:${row.id}`,
      occurrence_status: row.status,
    }));
    const activeSlots = (slotsByClass.get(classId) ?? []).filter((slot) => slot.status === "ACTIVE");
    const rules = activeSlots.length ? activeSlots : [{ id: null, weekday: classRow.weekly_day, start_time: classRow.start_time, end_time: classRow.end_time, teacher_id: classRow.teacher_id, teacher_name: classRow.teacher_name }];
    for (const rule of rules) for (let date = rangeStart; date <= rangeEnd; date = addDays(date, 1)) {
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      const slotId = rule.id ? String(rule.id) : null;
      const recurrenceKey = `${slotId ?? "legacy"}:${date}`;
      if (date < String(rule.start_date ?? classRow.start_date) || (rule.end_date && date > String(rule.end_date).slice(0, 10)) || weekday !== Number(rule.weekday) || regularKeys.has(recurrenceKey)) continue;
      occurrences.push({
        occurrence_id: null,
        occurrence_key: `${replacementKeys.has(recurrenceKey) ? "replaced" : "regular"}:${classId}:${slotId ?? "legacy"}:${date}`,
        class_id: classId,
        class_slot_id: slotId,
        class_name: classRow.name,
        platform_type: rule.platform_type ?? rule.platformType ?? classRow.platform_type,
        platform_other_name: rule.platform_other_name ?? rule.platformOtherName ?? classRow.platform_other_name,
        teacher_id: slotId ? rule.teacher_id ?? null : classRow.teacher_id,
        teacher_name: slotId ? rule.teacher_name ?? null : classRow.teacher_name,
        type: "REGULAR",
        status: replacementKeys.has(recurrenceKey) ? "REPLACED" : "ACTIVE",
        occurrence_status: replacementKeys.has(recurrenceKey) ? "REPLACED" : "ACTIVE",
        lesson_date: date,
        start_time: rule.start_time,
        end_time: rule.end_time,
        calendar_sync_enabled: classRow.calendar_sync_enabled,
        reason: replacementKeys.has(recurrenceKey) ? "Replacement scheduled" : null,
      });
    }
    return occurrences;
  });
  const included = new Set(generated.map((row) => String(row.id ?? row.occurrence_id ?? "" )).filter(Boolean));
  for (const row of instanceRows) if (!included.has(String(row.id))) generated.push({ ...row, occurrence_id: row.id, occurrence_key: `instance:${row.id}`, occurrence_status: row.status });
  return generated.sort((a, b) => `${a.lesson_date} ${a.start_time}`.localeCompare(`${b.lesson_date} ${b.start_time}`));
}

export function buildAttendanceLessons(effectiveOccurrences: Record<string, unknown>[], today: string, now: number, sessionRows: Record<string, unknown>[], historyRows: Record<string, unknown>[], selectedWeekStart: string, selectedWeekEnd: string) {
  const sessionsByLesson = groupRows([...sessionRows, ...historyRows], (row) => row.lesson_instance_id ?? "");
  const sessionFor = (row: Record<string, unknown>) => attendanceSessionForOccurrence(row, sessionsByLesson.get(String(row.occurrence_id ?? row.id ?? "")) ?? []);
  const rangeStart = selectedWeekStart < addDays(today, -14) ? selectedWeekStart : addDays(today, -14);
  const rangeEnd = selectedWeekEnd > today ? selectedWeekEnd : today;
  return effectiveOccurrences
    .filter((row) => (String(row.lesson_date) >= rangeStart && String(row.lesson_date) <= rangeEnd)
      || (String(row.lesson_date) >= today && Boolean(sessionFor(row))))
    .map((row): Record<string, unknown> => {
      const occurrenceStatus = String(row.occurrence_status ?? row.status ?? "ACTIVE");
      if (occurrenceStatus === "CANCELLED" || occurrenceStatus === "REPLACED") return { ...row, attendance_state: occurrenceStatus, attendance_started: false, session_id: null, session: null };
      const session = sessionFor(row);
      const timing = malaysiaLessonTiming(String(row.lesson_date), String(row.start_time), String(row.end_time), now);
      const attendanceState = session?.status === "CLOSED" ? "CLOSED" : timing.ended ? "NOT_RECORDED" : session?.status === "OPEN" ? "OPEN" : timing.active ? "AVAILABLE" : "UPCOMING";
      return { ...row, attendance_state: attendanceState, attendance_started: !timing.before, crosses_midnight: timing.crossesMidnight, session_id: session?.id ?? null, session };
    })
    .sort((a, b) => `${b.lesson_date} ${b.start_time}`.localeCompare(`${a.lesson_date} ${a.start_time}`));
}