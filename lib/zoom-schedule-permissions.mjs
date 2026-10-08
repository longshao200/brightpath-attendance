export function zoomSchedulePermissions(user) {
  const role = user && (user.role === "MAIN_ADMIN" || user.role === "TEACHER") ? user.role : null;
  const teacherId = role === "TEACHER" && typeof user.teacherId === "string" && user.teacherId ? user.teacherId : null;
  return {
    roleKnown: role !== null,
    canApprove: role === "MAIN_ADMIN",
    canRequest: role === "MAIN_ADMIN" || Boolean(teacherId),
    canCancelRequest(requesterTeacherId) {
      return Boolean(teacherId) && String(requesterTeacherId) === teacherId;
    },
  };
}
// Class relationships only: being a substitute on an unrelated occurrence does
// not grant Class booking permission. Restrict slot assignments to active Zoom slots.
export const zoomBookingTeacherScope = `(c.teacher_id=?
  OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
  OR EXISTS (SELECT 1 FROM class_weekly_slots access_ws JOIN class_slot_teachers access_st ON access_st.slot_id=access_ws.id
    WHERE access_ws.class_id=c.id AND access_ws.status='ACTIVE' AND access_ws.platform_type='ZOOM' AND access_st.teacher_id=?))`;

export const zoomBookableClassScope = `(c.platform_type='ZOOM' OR EXISTS
  (SELECT 1 FROM class_weekly_slots zoom_ws WHERE zoom_ws.class_id=c.id AND zoom_ws.status='ACTIVE' AND zoom_ws.platform_type='ZOOM'))`;
