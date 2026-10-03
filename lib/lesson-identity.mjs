export function lessonIdentity(row) {
  return [row.class_name, row.subject]
    .filter((value) => typeof value === "string" && value.trim())
    .join(" · ");
}
