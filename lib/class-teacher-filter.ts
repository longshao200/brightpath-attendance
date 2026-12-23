// Classes / My Classes page: the row of Teacher avatars above the Class cards.
// Display only. It reads the Class Teachers roster the page already has and
// changes no data, so permissions stay on the server as before.

import type { TeacherLabelColor } from "./teacher-label-colors";

type Chip = { id: string; name: string; color: TeacherLabelColor; placeholder?: boolean };
type Row = Record<string, unknown>;

export type ClassTeacherOption = { id: string; name: string; color: TeacherLabelColor; count: number };

/** Real Teachers on at least one listed Class, A to Z, with how many Classes each has. Placeholder labels such as Trial Class are left out. */
export function classTeacherFilterOptions(classes: Row[], members: (classId: unknown) => Chip[]): ClassTeacherOption[] {
  const options = new Map<string, ClassTeacherOption>();
  for (const classRow of classes) {
    for (const teacher of members(classRow.id)) {
      if (!teacher.id || teacher.placeholder) continue;
      const option = options.get(teacher.id) ?? { id: teacher.id, name: teacher.name, color: teacher.color, count: 0 };
      option.count += 1;
      options.set(teacher.id, option);
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Classes that have this Teacher in their Teachers list. An empty id keeps every Class. */
export function filterClassesByTeacher<T extends Row>(classes: T[], teacherId: string, members: (classId: unknown) => Chip[]): T[] {
  if (!teacherId) return classes;
  return classes.filter((classRow) => members(classRow.id).some((teacher) => teacher.id === teacherId));
}
