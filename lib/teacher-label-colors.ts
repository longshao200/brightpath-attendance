// Client-safe Teacher color labels.
//
// This module holds no usernames. The client-approved username -> HEX mapping
// lives in lib/teacher-label-colors.server.ts and is applied on the server, which
// sends each teacher row a `label_color`. Here a color is resolved only from the
// stable teacher_id and that server-provided value; display names (English or
// Chinese) are never used, so same-name Teachers stay distinct.
//
// Teacher colors are an identity cue only. Lesson status colors (Regular,
// Replacement, Extra, Cancelled, Pending), ACTIVE badges and Zoom Account tabs
// keep their own styling and must not read from this module.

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

/** Maps teacher_id to the server-provided `label_color`. */
export function buildTeacherLabelColorIndex(teachers: readonly Record<string, unknown>[] | null | undefined): Map<string, string> {
  const index = new Map<string, string>();
  for (const row of teachers ?? []) {
    const id = row?.id == null ? "" : String(row.id);
    if (!id) continue;
    if (typeof row.label_color === "string" && HEX.test(row.label_color)) index.set(id, row.label_color.toUpperCase());
  }
  return index;
}

export function teacherLabelColor(index: ReadonlyMap<string, string>, teacherId: unknown): TeacherLabelColor {
  const id = teacherId == null ? "" : String(teacherId);
  if (!id || id === "null" || id === "undefined") return { ...TEACHER_LABEL_FALLBACK };
  return teacherLabelColorFromHex(index.get(id));
}

/** Class identity follows the class teacher, independent of individual lesson assignments. */
export function classTeacherStyle(color: TeacherLabelColor): import("react").CSSProperties & Record<`--class-${string}`, string> {
  return {
    "--class-tint": color.background,
    "--class-accent": color.accent,
    "--class-ink": color.text,
  } as const;
}
