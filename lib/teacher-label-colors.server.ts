// SERVER ONLY. Import this module only from server API code (app/api/**).
//
// It holds the client-approved Teacher account username -> HEX mapping. Teacher
// usernames must not reach browser JavaScript, so client components resolve
// colors from the server-provided `label_color` field through
// lib/teacher-label-colors.ts instead. tests/teacher-label-colors.test.mjs
// checks the emitted client assets for these usernames.

export const TEACHER_LABEL_COLORS: Readonly<Record<string, string>> = Object.freeze({
  ngck: "#FFF2CC",
  douglasbjf: "#DDF2F0",
  foov: "#00FFFF",
  jackiepyh: "#DDF2F0",
  jordantzh: "#F9CB9C",
  khorre: "#F9FFDB",
  leeps: "#C9DAF8",
  lewjc: "#E4DFEC",
  lingjs: "#FFFF00",
  tanyq: "#00FF00",
  tarran: "#B3E4FF",
  tsaiyt: "#FFE599",
  yapfy: "#A8D08D",
  trialclass: "#E7E6E6",
});

/** Case-insensitive username lookup; null when the username has no approved color. */
export function teacherLabelHexForUsername(username: unknown): string | null {
  const key = typeof username === "string" ? username.trim().toLowerCase() : "";
  return key && Object.prototype.hasOwnProperty.call(TEACHER_LABEL_COLORS, key) ? TEACHER_LABEL_COLORS[key] : null;
}

/** Adds `label_color` to a teacher row from its account username. */
export function withTeacherLabelColor<T extends Record<string, unknown>>(row: T, username: unknown): T & { label_color: string | null } {
  return { ...row, label_color: teacherLabelHexForUsername(username) };
}
