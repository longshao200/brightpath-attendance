// SERVER ONLY. Import this module only from server API code (app/api/**).
//
// This approved table is the source of truth for Teacher account username -> HEX.
// Usernames must not reach browser JavaScript; clients receive only label_color.
// Keep this mapping aligned with the approved Colour Sample table.

export const TEACHER_LABEL_COLORS: Readonly<Record<string, string>> = Object.freeze({
  tsaiyt: "#FFD6DF",
  ngck: "#FFF59D",
  tanyq: "#90CAF9",
  tarran: "#64B5F6",
  lewjc: "#E1BEE7",
  yapfy: "#51624A",
  jackiepyh: "#B04F6F",
  yeawyj: "#C4B5FD",
  khorre: "#2E1065",
  douglasbjf: "#FF8A4C",
  foov: "#EF5350",
  leeps: "#8C6B4F",
  lingjs: "#26C6DA",
  trialclass: "#BBDEFB",
});

// Shared placeholder accounts (for example the Trial Class account) are listed on
// Classes cards but never chosen as the Teacher whose colour identifies the Class.
// Only the boolean label_placeholder reaches the client, never the username.
const PLACEHOLDER_TEACHER_USERNAMES: ReadonlySet<string> = new Set(["trialclass"]);

// Read the Worker secret at request time. Never send the directory to the client.
// The approved table takes precedence for listed usernames. The Worker secret may
// provide colors only for additional usernames not yet in the approved table.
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
  return (key && Object.prototype.hasOwnProperty.call(TEACHER_LABEL_COLORS, key) ? TEACHER_LABEL_COLORS[key] : null) ?? configuredColor(key);
}

/** Adds label_color and label_placeholder to a teacher row from its account username. */
export function withTeacherLabelColor<T extends Record<string, unknown>>(row: T, username: unknown): T & { label_color: string | null; label_placeholder: boolean } {
  const key = typeof username === "string" ? username.trim().toLowerCase() : "";
  return { ...row, label_color: teacherLabelHexForUsername(username), label_placeholder: PLACEHOLDER_TEACHER_USERNAMES.has(key) };
}
