export declare function attendanceSessionForOccurrence(
  occurrence: Record<string, unknown>,
  sessions: Record<string, unknown>[],
): Record<string, unknown> | undefined;
export declare function applyAttendanceFinalization<T extends {
  sessions: Record<string, unknown>[];
  history: Record<string, unknown>[];
  historyRecords: Record<string, unknown>[];
  attendanceLessons: Record<string, unknown>[];
  upcoming: Record<string, unknown>[];
  substituteDuties?: Record<string, unknown>[];
}>(data: T, response: Record<string, unknown>): T;
export declare function attendanceMethodLabel(row: Record<string, unknown>): string;
