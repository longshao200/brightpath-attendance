/**
 * Future Regular occurrences retired by a Weekly Schedule edit remain durable
 * audit evidence, but are no longer operational lessons in Class Detail.
 * Explicit user cancellations and completed attendance are intentionally not
 * covered by this presentation rule.
 */
export function isRetiredScheduleOccurrence(row, today) {
  return String(row.type) === "REGULAR"
    && String(row.attendance_state) === "CANCELLED"
    && String(row.reason) === "Class schedule changed"
    && String(row.lesson_date) >= today;
}

