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

/** Operations follow the saved Class team, independently of lesson attribution. */
export function classDetailLessonAccess(row, user, classRow, _slot, classTeachers) {
  const teacherId = String(user.teacherId ?? "");
  const authorized = user.role === "MAIN_ADMIN" || (user.role === "TEACHER" && Boolean(teacherId)
    && (String(classRow.teacher_id ?? "") === teacherId || classTeachers.some((member) =>
      String(member.class_id) === String(classRow.id) && String(member.teacher_id) === teacherId)));
  const sameClass = String(row.class_id) === String(classRow.id);
  return { canOperate: Boolean(authorized && sameClass && classRow.status === "ACTIVE"), canClaim: false, inMyLessons: Boolean(authorized && sameClass) };
}
