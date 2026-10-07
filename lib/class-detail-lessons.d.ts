export function isRetiredScheduleOccurrence(row: Record<string, unknown>, today: string): boolean;

export function classDetailLessonAccess(
  row: Record<string, unknown>,
  user: { role: string; teacherId?: string | null },
  classRow: Record<string, unknown>,
  slot: Record<string, unknown> | undefined,
  classTeachers: Record<string, unknown>[],
  teachers: Record<string, unknown>[],
): { canOperate: boolean; canClaim: boolean; inMyLessons: boolean };

