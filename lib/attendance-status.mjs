// Compatibility projection only. Never rewrite the persisted historical value.
export function attendanceStatus(value) {
  const status = String(value ?? 'PENDING');
  return status === 'LEAVE' ? 'ABSENT' : status === 'LATE' ? 'PRESENT' : status;
}
export function attendanceMarker(value) {
  const status = attendanceStatus(value);
  return status === 'PRESENT' ? 'P' : status === 'ABSENT' ? 'A' : '';
}
