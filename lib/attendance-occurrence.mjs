/** Resolve attendance only through the durable lesson-instance identity. */
export function attendanceSessionForOccurrence(occurrence, sessions) {
  const occurrenceId = String(occurrence?.occurrence_id ?? occurrence?.id ?? "");
  if (!occurrenceId) return undefined;
  return sessions.find((session) => String(session?.lesson_instance_id ?? "") === occurrenceId);
}
