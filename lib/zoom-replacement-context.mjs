/** Preserve the selected occurrence's identity; never infer a sibling slot. */
export function zoomReplacementContext(lesson, mappings = [], notes = '') {
  const slotId = String(lesson.class_slot_id ?? '');
  const mapping = slotId ? mappings.find(row => String(row.slot_id) === slotId && row.provider === 'ZOOM') : null;
  const account = String(lesson.original_provider_account_key ?? lesson.provider_account_key ?? mapping?.provider_account_key ?? '');
  return {
    type: 'REPLACEMENT', classId: String(lesson.class_id), originalLessonId: String(lesson.occurrence_id ?? lesson.id ?? ''),
    classSlotId: slotId, originalProviderAccountKey: account,
    originalMeetingId: String(lesson.original_zoom_meeting_id ?? lesson.zoom_meeting_id ?? mapping?.external_resource_id ?? ''),
    providerAccountKey: account, originalLessonDate: String(lesson.lesson_date ?? ''),
    originalStartTime: String(lesson.start_time ?? '').slice(0, 5), originalEndTime: String(lesson.end_time ?? '').slice(0, 5), notes,
  };
}

export function clearZoomReplacementSource(form) {
  return { ...form, originalLessonId: '', classSlotId: '', originalProviderAccountKey: '', originalMeetingId: '',
    originalLessonDate: '', originalStartTime: '', originalEndTime: '' };
}
