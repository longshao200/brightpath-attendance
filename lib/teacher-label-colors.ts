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
    // Keep the border close to the approved colour while preserving a clear edge.
    border: shade(background, 0.12),
    accent: shade(background, 0.25),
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
export type TeacherChip = { id: string; name: string; color: TeacherLabelColor; placeholder?: boolean };
export type LessonTeachers = (row: Row) => TeacherChip[];

/** Use only relationships already visible to the signed-in user. */
export function buildTeacherDisplay(data: { teachers: Row[]; classTeachers: Row[]; weeklySlots: Row[]; slotTeachers?: Row[] }, colorFor: (id: unknown) => TeacherLabelColor) {
  const names = new Map(data.teachers.map(t => [String(t.id), t.english_name]));
  const placeholders = new Set(data.teachers.filter(t => t.label_placeholder === true).map(t => String(t.id)));
  const teams = new Map<string, Map<string, TeacherChip>>();
  const slots = new Map(data.weeklySlots.map(s => [String(s.id), s]));
  function chip(id: unknown, name: unknown): TeacherChip {
    const chip: TeacherChip = { id: String(id ?? ""), name: String(names.get(String(id)) ?? name ?? "Unassigned"), color: colorFor(id) };
    if (placeholders.has(chip.id)) chip.placeholder = true;
    return chip;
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
    const oneOffTeam = row.type !== "REGULAR" && Number(row.team_assignment ?? 0) === 1;
    if (oneOffTeam || (row.type === "REGULAR" && slot?.assignment_mode === "TEAM" && slot.class_id === row.class_id)) {
      const members = team(row.class_id);
      if (members.length) return members;
      return [chip(null, "Teaching Team")];
    }
    return [chip(null, row.teacher_name)];
  }
  /** Every active Teacher of the Class, in the same display order Class Detail uses. */
  function members(classId: unknown): TeacherChip[] {
    const seen = new Set<string>();
    return data.classTeachers
      .filter(row => String(row.class_id) === String(classId))
      .sort((a, b) => Number(a.display_order ?? Infinity) - Number(b.display_order ?? Infinity))
      .filter(row => {
        const id = String(row.teacher_id ?? "");
        if (!row.teacher_id || row.teacher_status === "DISABLED" || seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map(row => chip(row.teacher_id, row.teacher_name));
  }
  /** Who teaches one weekly slot: its own Teacher, or the whole Class team for a Teaching Team slot. */
  function slot(slotId: unknown): { team: boolean; teachers: TeacherChip[] } {
    const row = slots.get(String(slotId));
    if (!row) return { team: false, teachers: [] };
    if (row.assignment_mode === "TEAM") return { team: true, teachers: members(row.class_id) };
    const seen = new Set<string>();
    const teachers = (data.slotTeachers ?? [])
      .filter(item => String(item.slot_id) === String(slotId) && item.teacher_id && !seen.has(String(item.teacher_id)) && seen.add(String(item.teacher_id)))
      .map(item => chip(item.teacher_id, item.teacher_name));
    return { team: false, teachers };
  }
  return { team, lesson, members, slot };
}

/** Hard stops keep each teammate's exact HEX visible even on compact cards. */
export function classTeacherStyle(color: TeacherLabelColor, group: TeacherChip[] = []): import("react").CSSProperties & Record<`--class-${string}`, string> {
  const primary = group[0]?.color ?? color;
  return {
    "--class-tint": primary.background,
    "--class-accent": primary.border,
    "--class-stripe": "none",
    "--class-ink": primary.text,
  };
}

function hue(hex: string) {
  const [r, g, b] = channels(hex).map((value) => value / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), light = (max + min) / 2;
  if (max === min) return { h: 0, s: 0 };
  const d = max - min;
  const s = light > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: Math.round(h * 60), s: Math.round(s * 100) };
}

const NEUTRAL_TONES = {
  "--tone-head": "#EEF2F6", "--tone-body": "#F8FAFC", "--tone-line": "#D9E0E8", "--tone-edge": "#E2E8F0", "--tone-edge-dark": "#263244",
  "--tone-head-dark": "#1B2533", "--tone-body-dark": "#151E2A", "--tone-line-dark": "#2B394C",
};

/**
 * Classes page cards and Class Detail only: a darker header tint and a lighter body tint.
 * Only the hue of the approved HEX is kept; lightness and saturation are the same for every
 * Teacher, so dark colours no longer turn grey and pale colours no longer vanish.
 * Other screens keep classTeacherStyle and the shared 22% surface.
 */
export function classToneStyle(color: TeacherLabelColor): import("react").CSSProperties & Record<`--${string}`, string> {
  const base = classTeacherStyle(color);
  if (!color.known || !HEX.test(color.background)) return { ...base, ...NEUTRAL_TONES };
  const { h, s } = hue(color.background);
  const body = Math.min(Math.max(s, 30), 60), head = Math.min(Math.max(s, 30), 70);
  return {
    ...base,
    "--tone-head": `hsl(${h} ${head}% 85%)`,
    "--tone-body": `hsl(${h} ${body}% 95%)`,
    "--tone-line": `hsl(${h} ${body}% 73%)`, "--tone-edge": `hsl(${h} ${Math.min(body, 42)}% 86%)`, "--tone-edge-dark": `hsl(${h} ${Math.round(body * 0.4)}% 26%)`,
    "--tone-head-dark": `hsl(${h} ${Math.round(head * 0.5)}% 22%)`,
    "--tone-body-dark": `hsl(${h} ${Math.round(body * 0.4)}% 15%)`,
    "--tone-line-dark": `hsl(${h} ${Math.round(body * 0.5)}% 32%)`,
  };
}
