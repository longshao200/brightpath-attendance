export function lessonCalendarSyncRequested(value) {
  return value === true || value === "true" || value === "on";
}

export function initialLessonCalendarSync(teacherCalendarConnected, teacherDefaultEnabled) {
  return Boolean(teacherCalendarConnected) && Boolean(teacherDefaultEnabled);
}
