function applyOccurrence(rows, occurrence, status, attendanceState) {
  if (!Array.isArray(rows) || !occurrence) return rows;
  const occurrenceId = String(occurrence.id ?? occurrence.occurrence_id ?? "");
  if (!occurrenceId) return rows;
  return rows.map((row) => {
    if (String(row.occurrence_id ?? row.id ?? "") !== occurrenceId) return row;
    return {
      ...row,
      ...occurrence,
      status,
      occurrence_status: status,
      ...(attendanceState ? { attendance_state: attendanceState } : {}),
    };
  });
}

export function applyLessonCancellation(data, response) {
  if (!data || !response) return data;
  const cancelled = response.cancelledOccurrence;
  const restored = response.reactivatedOccurrence;
  return {
    ...data,
    upcoming: applyOccurrence(
      applyOccurrence(data.upcoming, cancelled, "CANCELLED", "CANCELLED"),
      restored,
      "ACTIVE",
      "UPCOMING",
    ),
    attendanceLessons: applyOccurrence(
      applyOccurrence(data.attendanceLessons, cancelled, "CANCELLED", "CANCELLED"),
      restored,
      "ACTIVE",
      "UPCOMING",
    ),
    substituteDuties: applyOccurrence(data.substituteDuties, cancelled, "CANCELLED"),
  };
}