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
    text: luminance(background) >= 0.18 ? "#000000" : "#FFFFFF",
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

type Row = Record<string, unknown>;
export type TeacherChip = { id: string; name: string; color: TeacherLabelColor };
export type LessonTeachers = (row: Row) => TeacherChip[];

/** Use only relationships already visible to the signed-in user. */
export function buildTeacherDisplay(data: { teachers: Row[]; classTeachers: Row[]; weeklySlots: Row[] }, colorFor: (id: unknown) => TeacherLabelColor) {
  const names = new Map(data.teachers.map(t => [String(t.id), t.english_name]));
  const teams = new Map<string, Map<string, TeacherChip>>();
  const slots = new Map(data.weeklySlots.map(s => [String(s.id), s]));
  function chip(id: unknown, name: unknown): TeacherChip {
    return { id: String(id ?? ""), name: String(names.get(String(id)) ?? name ?? "Unassigned"), color: colorFor(id) };
  }
  // The API orders class_teachers by created_at then teacher_id.
  // Keep only the first active assignment for each Class.
  for (const member of data.classTeachers) {
    if (!member.teacher_id || member.teacher_status === "DISABLED") continue;
    const key = String(member.class_id);
    if (teams.has(key)) continue;
    teams.set(key, new Map([[String(member.teacher_id), chip(member.teacher_id, member.teacher_name)]]));
  }
  function team(id: unknown): TeacherChip[] {
    const first = teams.get(String(id))?.values().next().value as TeacherChip | undefined;
    return first ? [first] : [];
  }
  function lesson(row: Row): TeacherChip[] {
    if (row.substitute_teacher_id) return [chip(row.substitute_teacher_id, row.substitute_teacher_name)];
    if (row.teacher_id) return [chip(row.teacher_id, row.teacher_name)];
    const slot = slots.get(String(row.class_slot_id));
    if (row.type === "REGULAR" && slot?.assignment_mode === "TEAM" && slot.class_id === row.class_id) {
      const members = team(row.class_id);
      if (members.length) return members;
      return [chip(null, "Teaching Team")];
    }
    return [chip(null, row.teacher_name)];
  }
  return { team, lesson };
}

/** Hard stops keep each teammate's exact HEX visible even on compact cards. */
export function classTeacherStyle(color: TeacherLabelColor, group: TeacherChip[] = []): import("react").CSSProperties & Record<`--class-${string}`, string> {
  const primary = group[0]?.color ?? color;
  const stripe = group.length > 1 ? `linear-gradient(to bottom, ${group.map(({ color }, i) =>
    `${color.background} ${100*i/group.length}% ${100*(i+1)/group.length}%`).join(", ")})` : "none";
  return {
    "--class-tint": group.length > 1 ? TEACHER_LABEL_FALLBACK.background : primary.background,
    "--class-accent": primary.border,
    "--class-stripe": stripe,
    "--class-ink": group.length > 1 ? TEACHER_LABEL_FALLBACK.text : primary.text,
  };
}
