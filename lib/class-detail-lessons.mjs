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

/** Presentation follows the existing occurrence authorization and claim API. */
export function classDetailLessonAccess(row, user, classRow, slot, classTeachers, teachers) {
  const teacherId = user.role === "TEACHER" ? String(user.teacherId ?? "") : "";
  const assigned = Boolean(teacherId) && (String(row.teacher_id ?? "") === teacherId
    || String(row.substitute_teacher_id ?? "") === teacherId);
  const shared = row.type === "REGULAR" && slot?.assignment_mode === "TEAM"
    && String(slot.id) === String(row.class_slot_id)
    && String(slot.class_id) === String(classRow.id)
    && String(row.class_id) === String(classRow.id);
  const teamMember = Boolean(teacherId) && classTeachers.some((member) =>
    String(member.class_id) === String(classRow.id) && String(member.teacher_id) === teacherId);
  const unclaimed = shared && !row.teacher_id && !row.substitute_teacher_id;
  const canClaim = unclaimed && !row.session_id && !row.session && teamMember
    && teachers.some((teacher) => String(teacher.id) === teacherId && teacher.status === "ACTIVE")
    && classRow.status === "ACTIVE" && slot.status === "ACTIVE"
    && String(row.occurrence_status ?? row.status ?? "ACTIVE") === "ACTIVE"
    && ["UPCOMING", "AVAILABLE", "NOT_RECORDED"].includes(String(row.attendance_state));
  return {
    canOperate: user.role === "MAIN_ADMIN" || assigned,
    canClaim: Boolean(canClaim),
    inMyLessons: user.role === "MAIN_ADMIN" || assigned || Boolean(canClaim),
  };
}

