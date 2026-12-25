export function calendarLifecycleNotice(action, result) {
  const prefix = action === 'restore_class' ? 'Class restored.'
    : action === 'retry_calendar_sync' ? 'Calendar retry finished.'
    : action === 'cancel_lesson' && (result.reactivatedOccurrence || result.calendarRestoredLessonId) ? 'Replacement removed. Original Regular lesson restored.' : null;
  if (!prefix) return null;
  const details = [];
  // Owner rule 2026-12-25: a failed Calendar sync is reported only to someone who pressed Retry.
  const retry = action === 'retry_calendar_sync';
  if (result.calendarReconnectRequired) details.push('Reconnect Google Calendar in Settings, then retry Calendar sync.');
  else if (retry && result.calendarSync === 'PARTIAL_FAILED') details.push('Some Teacher calendars failed. Retry Calendar sync from Class details.');
  else if (retry && result.calendarSync === 'FAILED') details.push('Google Calendar sync failed. Retry Calendar sync from Class details.');
  else if (result.calendarSync === 'PENDING') details.push('Google Calendar sync pending. Check Class details for its result.');
  else if (result.calendarSync === 'SYNCED') details.push('Google Calendar synced.');
  if (result.calendarNotConnected || result.calendarSync === 'NOT_CONNECTED') details.push('Teacher Google Calendar not connected. Auto Sync On does not connect an account; connect in Settings, then retry Calendar sync.');
  if (result.calendarCleanupWarning) details.push(String(result.calendarCleanupWarning));
  return [prefix, ...details].join(' ');
}
