/** Apply a confirmed deletion immediately; the subsequent GET remains authoritative. */
export function applyTeacherPermanentRemoval(data, result) {
  const teacherId = String(result.teacherId);
  const sessions = new Set((result.removedSessionIds ?? []).map(String));
  const lessons = new Set((result.removedLessonIds ?? []).map(String));
  const records = new Set((result.removedRecordIds ?? []).map(String));
  const retainHistory = row => String(row.teacher_id ?? '') !== teacherId
    && !sessions.has(String(row.session_id ?? row.id));
  const clearTeacher = row => ({ ...row,
    ...(String(row.teacher_id ?? '') === teacherId ? { teacher_id: null, teacher_name: null } : {}),
    ...(String(row.previous_teacher_id ?? '') === teacherId ? { previous_teacher_id: null } : {}),
    ...(String(row.substitute_teacher_id ?? '') === teacherId ? { substitute_teacher_id: null, substitute_teacher_name: null } : {}),
  });
  const next = { ...data,
    teachers: data.teachers.filter(row => String(row.id) !== teacherId),
    classes: data.classes.map(clearTeacher),
    removedClasses: data.removedClasses?.map(clearTeacher),
    classTeachers: data.classTeachers.filter(row => String(row.teacher_id) !== teacherId),
    slotTeachers: data.slotTeachers.filter(row => String(row.teacher_id) !== teacherId),
    sessions: data.sessions.filter(retainHistory),
    history: data.history.filter(retainHistory),
    historyRecords: data.historyRecords.filter(row => retainHistory(row) && !records.has(String(row.id))),
  };
  for (const key of ['attendanceLessons', 'upcoming', 'substituteDuties']) {
    if (Array.isArray(data[key])) next[key] = data[key].filter(row => !lessons.has(String(row.occurrence_id ?? row.id)))
      .map(row => ({ ...clearTeacher(row), ...(sessions.has(String(row.session_id ?? row.session?.id ?? ''))
        ? { session_id: null, session: null, attendance_state: 'NOT_RECORDED', lesson_note: null } : {}) }));
  }
  return next;
}
