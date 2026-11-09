const englishNames = new Intl.Collator("en", { sensitivity: "accent" });

/** Compare names without case differences; keep homonyms distinct by stable student ID. */
export function compareStudentsByEnglishName(a, b) {
  const nameOrder = englishNames.compare(String(a.english_full_name ?? ""), String(b.english_full_name ?? ""));
  const aId = String(a.student_id ?? a.id ?? ""), bId = String(b.student_id ?? b.id ?? "");
  return nameOrder || (aId < bId ? -1 : aId > bId ? 1 : 0);
}
