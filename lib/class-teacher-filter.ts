// Classes / My Classes page: the row of Teacher avatars above the Class cards.
// Display only. It reads the Class Teachers roster the page already has and
// changes no data, so permissions stay on the server as before.

import type { TeacherLabelColor } from "./teacher-label-colors";

type Chip = { id: string; name: string; color: TeacherLabelColor; placeholder?: boolean };
type Row = Record<string, unknown>;

export type ClassTeacherOption = { id: string; name: string; color: TeacherLabelColor; count: number };

/**
 * Who a Class is listed under. A Class led by a placeholder label such as Trial Class
 * is listed only under that label, so a meeting with every Teacher on it does not add
 * one to each of them. Any other Class is listed under each real Teacher on it.
 */
export function classFilterTeachers(classId: unknown, members: (classId: unknown) => Chip[]): Chip[] {
  const team = members(classId).filter((teacher) => teacher.id);
  if (team[0]?.placeholder) return [team[0]];
  return team.filter((teacher) => !teacher.placeholder);
}

/**
 * Avatars for the row, with how many Classes each has. Sorted A to Z; with selfId
 * (a Teacher's own page) that Teacher comes first.
 */
export function classTeacherFilterOptions(classes: Row[], members: (classId: unknown) => Chip[], selfId?: string | null): ClassTeacherOption[] {
  const options = new Map<string, ClassTeacherOption>();
  for (const classRow of classes) {
    for (const teacher of classFilterTeachers(classRow.id, members)) {
      const option = options.get(teacher.id) ?? { id: teacher.id, name: teacher.name, color: teacher.color, count: 0 };
      option.count += 1;
      options.set(teacher.id, option);
    }
  }
  const self = selfId ? String(selfId) : "";
  return [...options.values()].sort((a, b) => Number(b.id === self) - Number(a.id === self) || a.name.localeCompare(b.name));
}

/** Classes listed under this avatar. An empty id keeps every Class. */
export function filterClassesByTeacher<T extends Row>(classes: T[], teacherId: string, members: (classId: unknown) => Chip[]): T[] {
  if (!teacherId) return classes;
  return classes.filter((classRow) => classFilterTeachers(classRow.id, members).some((teacher) => teacher.id === teacherId));
}
