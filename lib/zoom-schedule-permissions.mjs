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
