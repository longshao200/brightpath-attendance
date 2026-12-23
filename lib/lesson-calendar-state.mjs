/** Provider status is a projection of saved recipients and mappings, never the operator. */
const PENDING_MAX_AGE_MS = 5 * 60 * 1000;
const timestamp = value => value instanceof Date ? value.getTime() : value ? Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(String(value)) ? String(value) : String(value).replace(' ', 'T') + 'Z') : NaN;

export function lessonCalendarState(lesson, classRow, slot, team, connections, mappings, now = Date.now()) {
  const enabled = Boolean(lesson.calendar_sync_enabled) && (lesson.type !== 'REGULAR' || Boolean(classRow.calendar_sync_enabled));
  // Teaching Team: a TEAM Regular slot, or a one-off Extra / Replacement scheduled for the whole team.
  const ids = (lesson.type === 'REGULAR' && slot?.assignment_mode === 'TEAM') || (lesson.type !== 'REGULAR' && Number(lesson.team_assignment ?? 0) === 1)
    ? team.filter(member => String(member.class_id) === String(lesson.class_id) && member.teacher_status === 'ACTIVE').map(member => String(member.teacher_id))
    : lesson.teacher_id ? [String(lesson.teacher_id)] : [];
  const owned = mappings.filter(link => String(link.lesson_instance_id) === String(lesson.id ?? lesson.occurrence_id));
  const recipients = ids.map(teacherId => {
    const connection = connections.find(row => String(row.teacher_id) === teacherId);
    const link = owned.find(row => String(row.teacher_id) === teacherId && String(row.google_calendar_id) === String(connection?.calendar_id || 'primary'));
    const status = link?.sync_status === 'FAILED' ? 'FAILED' : !enabled || (connection && !Boolean(connection.calendar_sync_default_enabled)) ? 'OFF'
      : !connection ? 'NOT_CONNECTED' : link?.sync_status === 'SYNCED' && link.google_event_id ? 'SYNCED'
        : link?.sync_status === 'FAILED' ? 'FAILED' : 'PENDING';
    const pendingSince = Math.max(...[link?.updated_at ?? lesson.updated_at ?? lesson.created_at, classRow.updated_at].map(timestamp).filter(Number.isFinite));
    const interrupted = Boolean(lesson.occurrence_id ?? lesson.id) && lesson.occurrence_id !== null && status === 'PENDING' && Number.isFinite(pendingSince) && now - pendingSince >= PENDING_MAX_AGE_MS
      && String(lesson.occurrence_status ?? lesson.status) === 'ACTIVE' && Date.parse(`${lesson.lesson_date}T${String(lesson.start_time).slice(0,5)}:00+08:00`) > now;
    return { teacherId, calendarId: connection ? String(connection.calendar_id || 'primary') : null, status: interrupted ? 'FAILED' : status, errorCode: interrupted ? 'SYNC_NOT_COMPLETED' : link?.last_error_code ?? null };
  });
  // A retired recipient whose cleanup failed remains visible and retryable.
  for (const link of owned) if (link.sync_status === 'FAILED' && !recipients.some(recipient => recipient.teacherId === String(link.teacher_id) && recipient.calendarId === String(link.google_calendar_id))) {
    recipients.push({ teacherId: String(link.teacher_id), calendarId: String(link.google_calendar_id), status: 'FAILED', errorCode: link.last_error_code ?? null });
  }
  if (lesson.type === 'REPLACEMENT' && lesson.replaces_lesson_id) for (const link of mappings.filter(link => String(link.lesson_instance_id) === String(lesson.replaces_lesson_id) && link.sync_status === 'FAILED')) {
    recipients.push({teacherId:String(link.teacher_id),calendarId:String(link.google_calendar_id),status:'FAILED',errorCode:link.last_error_code ?? null});
  }
  const statuses = recipients.map(recipient => recipient.status);
  const status = statuses.includes('FAILED') ? statuses.includes('SYNCED') ? 'PARTIAL_FAILED' : 'FAILED'
    : statuses.includes('PENDING') ? 'PENDING' : statuses.includes('NOT_CONNECTED') ? statuses.includes('SYNCED') ? 'PARTIAL_NOT_CONNECTED' : 'NOT_CONNECTED'
      : statuses.includes('SYNCED') ? 'SYNCED' : 'OFF';
  return { calendar_sync_status: status, calendar_recipients: recipients };
}

export function lessonCalendarStatusLabel(status) {
  return ({ OFF: 'Calendar Off', NOT_CONNECTED: 'Calendar Not Connected', PENDING: 'Calendar pending',
    PARTIAL_FAILED: 'Calendar partially failed', PARTIAL_NOT_CONNECTED: 'Calendar partially connected', FAILED: 'Calendar sync failed', SYNCED: 'Calendar synced' })[status] ?? 'Calendar pending';
}

export function classCalendarStatus(enabled, lessons) {
  const statuses=lessons.filter(lesson=>lesson.type==='REGULAR' && String(lesson.occurrence_status ?? lesson.status)==='ACTIVE').map(lesson=>lesson.calendar_sync_status);
  if (!enabled && !statuses.some(status=>['FAILED','PARTIAL_FAILED'].includes(status))) return 'AUTO_SYNC_OFF';
  if(statuses.some(status=>status==='PARTIAL_FAILED'))return 'PARTIAL_FAILED';
  if(statuses.some(status=>status==='FAILED'))return statuses.includes('SYNCED')?'PARTIAL_FAILED':'SYNC_FAILED';
  if(statuses.some(status=>status==='PARTIAL_NOT_CONNECTED'))return 'PARTIAL_NOT_CONNECTED';
  if(statuses.includes('PENDING'))return 'SYNCING';
  if(statuses.includes('NOT_CONNECTED'))return statuses.includes('SYNCED')?'PARTIAL_NOT_CONNECTED':'NOT_CONNECTED';
  return statuses.includes('SYNCED')?'SYNCED':statuses.length?'AUTO_SYNC_OFF':'SYNCING';
}
