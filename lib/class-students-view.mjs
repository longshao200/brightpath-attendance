export const EMPTY_CLASS_STUDENTS_MESSAGE = "No students enrolled";
export const CLASS_STUDENTS_PREVIEW_LIMIT = 5;

export function buildClassStudentsPreview(students) {
  const total = students.length;
  return {
    total,
    preview: students.slice(0, CLASS_STUDENTS_PREVIEW_LIMIT),
    isEmpty: total === 0,
    showViewAll: total > CLASS_STUDENTS_PREVIEW_LIMIT,
    actionLabel: total > CLASS_STUDENTS_PREVIEW_LIMIT ? `View all ${total} students` : "Manage students",
  };
}
