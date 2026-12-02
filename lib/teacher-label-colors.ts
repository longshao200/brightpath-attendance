// Client-approved Teacher color labels.
//
// Colors are keyed by the Teacher's account username (case-insensitive) and
// resolved per stable teacher_id. Display names (English or Chinese) are never
// used to pick a color, so two Teachers with the same name stay distinct.
//
// Teacher colors are an identity cue only. Lesson status colors (Regular,
// Replacement, Extra, Cancelled, Pending), ACTIVE badges and Zoom Account tabs
// keep their own styling and must not read from this module.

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

export type TeacherLabelColor = {
  /** Label background, or the client-approved HEX for a known Teacher. */
  background: string;
  /** Border drawn around the label so pale colors stay visible on white. */
  border: string;
  /** Stronger shade of the same color, used for accent bars. */
  accent: string;
  /** Readable text color for the background. */
  text: string;
  /** false when the Teacher is unknown, unassigned or has no approved color. */
  known: boolean;
};

export const TEACHER_LABEL_FALLBACK: Readonly<TeacherLabelColor> = Object.freeze({
  background: "#F1F5F9",
  border: "#CBD5E1",
  accent: "#94A3B8",
  text: "#334155",
  known: false,
});

const HEX = /^#[0-9a-f]{6}$/i;

export function normalizeTeacherLabelUsername(username: unknown): string {
  return typeof username === "string" ? username.trim().toLowerCase() : "";
}

export function teacherLabelHexForUsername(username: unknown): string | null {
  const key = normalizeTeacherLabelUsername(username);
  return key && Object.prototype.hasOwnProperty.call(TEACHER_LABEL_COLORS, key) ? TEACHER_LABEL_COLORS[key] : null;
}

function channels(hex: string) {
  return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
}

function shade(hex: string, amount: number) {
  return `#${channels(hex).map((value) => Math.round(value * (1 - amount)).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

function luminance(hex: string) {
  const [r, g, b] = channels(hex).map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function teacherLabelColorFromHex(hex: unknown): TeacherLabelColor {
  if (typeof hex !== "string" || !HEX.test(hex)) return { ...TEACHER_LABEL_FALLBACK };
  const background = hex.toUpperCase();
  return {
    background,
    border: shade(background, 0.22),
    accent: shade(background, 0.38),
    text: luminance(background) > 0.35 ? "#0F172A" : "#FFFFFF",
    known: true,
  };
}

/**
 * Maps teacher_id to its approved HEX. A row may carry `label_color`
 * (resolved on the server, used where usernames are not sent to the client)
 * or `username` (Main Admin projection).
 */
export function buildTeacherLabelColorIndex(teachers: readonly Record<string, unknown>[] | null | undefined): Map<string, string> {
  const index = new Map<string, string>();
  for (const row of teachers ?? []) {
    const id = row?.id == null ? "" : String(row.id);
    if (!id) continue;
    const provided = typeof row.label_color === "string" && HEX.test(row.label_color) ? row.label_color.toUpperCase() : null;
    const hex = provided ?? teacherLabelHexForUsername(row.username);
    if (hex) index.set(id, hex);
  }
  return index;
}

export function teacherLabelColor(index: ReadonlyMap<string, string>, teacherId: unknown): TeacherLabelColor {
  const id = teacherId == null ? "" : String(teacherId);
  if (!id || id === "null" || id === "undefined") return { ...TEACHER_LABEL_FALLBACK };
  return teacherLabelColorFromHex(index.get(id));
}

/** Server-side helper: adds `label_color` to a teacher row from its username. */
export function withTeacherLabelColor<T extends Record<string, unknown>>(row: T, username: unknown): T & { label_color: string | null } {
  return { ...row, label_color: teacherLabelHexForUsername(username) };
}
