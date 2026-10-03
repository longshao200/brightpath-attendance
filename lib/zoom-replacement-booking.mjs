export function eligibleZoomReplacementLessons(rows, today, windowEnd) {
  return rows.filter((row) => row.type === "REGULAR"
    && row.status === "ACTIVE"
    && String(row.lesson_date) >= today
    && String(row.lesson_date) <= windowEnd
    && !row.attendance_finalized
    && !row.has_replacement
    && !row.has_open_replacement_booking);
}
