export function zoomSchedulePermissions(user) {
  const role = user && (user.role === "MAIN_ADMIN" || user.role === "TEACHER") ? user.role : null;
  const teacherId = role === "TEACHER" && typeof user.teacherId === "string" && user.teacherId ? user.teacherId : null;
  return {
    roleKnown: role !== null,
    canApprove: role === "MAIN_ADMIN",
    canRequest: role === "MAIN_ADMIN" || Boolean(teacherId && user.zoomSchedulingEnabled === true),
  };
}
// Booking access is the saved Class team plus legacy owner.
export const zoomBookingTeacherScope = `(c.teacher_id=?
  OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id=c.id AND ct.teacher_id=?)
  OR EXISTS (SELECT 1 FROM class_teachers ct2 WHERE ct2.class_id=c.id AND ct2.teacher_id=?))`;

export const zoomBookableClassScope = `(c.platform_type='ZOOM' OR EXISTS
  (SELECT 1 FROM class_weekly_slots zoom_ws WHERE zoom_ws.class_id=c.id AND zoom_ws.status='ACTIVE' AND zoom_ws.platform_type='ZOOM'))`;
