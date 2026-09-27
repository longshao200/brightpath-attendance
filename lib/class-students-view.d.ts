export type ClassStudentRow = Record<string, unknown>;
export type ClassStudentsPreview = Readonly<{
  total: number;
  preview: readonly ClassStudentRow[];
  isEmpty: boolean;
  showViewAll: boolean;
  actionLabel: string;
}>;

export declare const EMPTY_CLASS_STUDENTS_MESSAGE: "No students enrolled";
export declare const CLASS_STUDENTS_PREVIEW_LIMIT: 5;
export declare function buildClassStudentsPreview(students?: readonly ClassStudentRow[] | null): ClassStudentsPreview;
