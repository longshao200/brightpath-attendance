export const EMPTY_CLASS_STUDENTS_MESSAGE = "No students enrolled";
export const CLASS_STUDENTS_PREVIEW_LIMIT = 5;

export function buildClassStudentsPreview(students = []) {
  const roster = Array.isArray(students) ? students : [];
  const total = roster.length;
  return {
    total,
    preview: roster.slice(0, CLASS_STUDENTS_PREVIEW_LIMIT),
    isEmpty: total === 0,
    showViewAll: total > CLASS_STUDENTS_PREVIEW_LIMIT,
    actionLabel: total > CLASS_STUDENTS_PREVIEW_LIMIT ? `View all ${total} students` : "Manage students",
  };
}
