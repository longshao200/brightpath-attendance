type Member = Record<string, unknown>;

export function displayTeam(rows: Member[], classId: unknown) {
  // Stable sort preserves the existing API order for unranked memberships.
  return rows.filter(row => String(row.class_id) === String(classId))
    .sort((a, b) => Number(a.display_order ?? Infinity) - Number(b.display_order ?? Infinity));
}

export function moveTeacher(ids: string[], id: string, target: number) {
  const from = ids.indexOf(id);
  if (from < 0 || target < 0 || target >= ids.length || from === target) return ids;
  const next = ids.slice();
  next.splice(from, 1);
  next.splice(target, 0, id);
  return next;
}

export function sameMembers(before: string[], after: string[]) {
  return before.length === after.length && new Set(after).size === after.length &&
    before.every(id => after.includes(id));
}

// Apply a permutation in one statement. A stale roster must change zero rows.
export function orderUpdate(classId: string, ids: string[]) {
  if (!ids.length || !sameMembers(ids, ids)) throw new Error("Invalid teacher order.");
  const ranks = ids.map((_, index) => `WHEN ? THEN ${index}`).join(" ");
  const marks = ids.map(() => "?").join(",");
  return {
    sql: `UPDATE class_teachers SET display_order = CASE teacher_id ${ranks} END
      WHERE class_id=? AND (SELECT COUNT(*) FROM class_teachers WHERE class_id=?)=?
      AND (SELECT COUNT(*) FROM class_teachers WHERE class_id=? AND teacher_id IN (${marks}))=?`,
    args: [...ids, classId, classId, ids.length, classId, ...ids, ids.length],
  };
}
