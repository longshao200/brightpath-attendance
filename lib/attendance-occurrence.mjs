/** Resolve attendance only through the durable lesson-instance identity. */
export function attendanceSessionForOccurrence(occurrence, sessions) {
  const occurrenceId = String(occurrence?.occurrence_id ?? occurrence?.id ?? "");
  if (!occurrenceId) return undefined;
  return sessions.find((session) => String(session?.lesson_instance_id ?? "") === occurrenceId);
}

/** Apply a successful Finalize to its durable session and occurrence only. */
export function applyAttendanceFinalization(data, response) {
  const saved = response?.session;
  if (!saved?.id || saved.status !== "CLOSED" || !saved.lesson_instance_id) return data;
  const cached = data.sessions.find((row) => String(row.id) === String(saved.id))
    ?? data.history.find((row) => String(row.id) === String(saved.id));
  const session = { ...cached, ...saved, display_status: "CLOSED", qr_available: 0 };
  const project = (row) => {
    const occurrenceId = String(row.occurrence_id ?? row.id ?? "");
    // A generated Regular row may still be on screen after its first session
    // materializes. Resolve only that exact Class/Slot/date/time snapshot.
    const materialized = !occurrenceId && row.type === "REGULAR" && session.type === "REGULAR"
      && Boolean(session.class_id && session.lesson_date && session.start_time && session.end_time)
      && String(row.class_id) === String(session.class_id)
      && String(row.class_slot_id ?? "") === String(session.class_slot_id ?? "")
      && String(row.lesson_date) === String(session.lesson_date)
      && String(row.start_time) === String(session.start_time) && String(row.end_time) === String(session.end_time);
    if (occurrenceId !== String(session.lesson_instance_id) && String(row.session_id ?? "") !== String(session.id) && !materialized) return row;
    return { ...row, ...(materialized ? { occurrence_id: session.lesson_instance_id, occurrence_key: `instance:${session.lesson_instance_id}` } : {}),
      status: "COMPLETED", occurrence_status: "COMPLETED", attendance_state: "CLOSED", session_id: session.id, session };
  };
  return {
    ...data,
    sessions: data.sessions.filter((row) => String(row.id) !== String(session.id)),
    history: [session, ...data.history.filter((row) => String(row.id) !== String(session.id))],
    historyRecords: Array.isArray(response.records)
      ? [...data.historyRecords.filter((row) => String(row.session_id) !== String(session.id)), ...response.records]
      : data.historyRecords,
    attendanceLessons: data.attendanceLessons.map(project),
    upcoming: data.upcoming.map(project),
    substituteDuties: data.substituteDuties?.map((row) => String(row.occurrence_id) === String(session.lesson_instance_id)
      ? { ...row, status: "COMPLETED", attendance_status: "CLOSED", session_id: session.id, lesson_note: session.lesson_note, closed_at: session.closed_at }
      : row),
  };
}

/** QR remains the check-in source; corrections describe the later Teacher action. */
export function attendanceMethodLabel(row) {
  if (row.method === "QR" && Boolean(Number(row.manually_corrected))) return "Teacher Update (QR check-in)";
  if (row.method === "MANUAL_CORRECTION") return "Teacher Update";
  return String(row.method ?? "—").replaceAll("_", " ");
}
