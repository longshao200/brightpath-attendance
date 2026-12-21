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

// Read the Worker secret at request time. Never send the directory to the client.
function configuredColor(key: string): string | null {
  if (!key || typeof process === "undefined") return null;
  const raw = process.env.BRIGHTPATH_TEACHER_COLORS;
  if (!raw) return null;
  try {
    const palette = JSON.parse(raw);
    if (!palette || typeof palette !== "object" || Array.isArray(palette)) return null;
    const color = palette[key];
    return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : null;
  } catch {
    return null;
  }
}

/** Case-insensitive username lookup; null when the username has no approved color. */
export function teacherLabelHexForUsername(username: unknown): string | null {
  const key = typeof username === "string" ? username.trim().toLowerCase() : "";
  return configuredColor(key) ?? (key && Object.prototype.hasOwnProperty.call(TEACHER_LABEL_COLORS, key) ? TEACHER_LABEL_COLORS[key] : null);
}

/** Adds `label_color` to a teacher row from its account username. */
export function withTeacherLabelColor<T extends Record<string, unknown>>(row: T, username: unknown): T & { label_color: string | null } {
  return { ...row, label_color: teacherLabelHexForUsername(username) };
}
