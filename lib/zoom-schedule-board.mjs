export const ZOOM_SCHEDULE_START_HOUR = 6;
export const ZOOM_SCHEDULE_END_HOUR = 24;
export const ZOOM_SCHEDULE_HOUR_HEIGHT = 44;

export function zoomScheduleGeometry(startMinute, endMinute) {
  if (!Number.isFinite(startMinute) || !Number.isFinite(endMinute)) return null;
  const rangeStart = ZOOM_SCHEDULE_START_HOUR * 60;
  const rangeEnd = ZOOM_SCHEDULE_END_HOUR * 60;
  const normalizedEnd = endMinute === 0 && startMinute > 0 ? rangeEnd : endMinute;
  if (normalizedEnd <= startMinute || normalizedEnd <= rangeStart || startMinute >= rangeEnd) return null;
  const visibleStart = Math.max(startMinute, rangeStart);
  const visibleEnd = Math.min(normalizedEnd, rangeEnd);
  return {
    top: (visibleStart - rangeStart) / 60 * ZOOM_SCHEDULE_HOUR_HEIGHT,
    height: Math.max(1, (visibleEnd - visibleStart) / 60 * ZOOM_SCHEDULE_HOUR_HEIGHT - 2),
  };
}

const operational = (row) => !["CANCELLED", "REJECTED", "REPLACED", "COMPLETED"].includes(String(row.status));
const rowMinute = (value) => { const match = String(value ?? "").match(/^(\d{1,2}):(\d{2})/); return match ? Number(match[1]) * 60 + Number(match[2]) : null; };

export function zoomScheduleLaneGeometry(rows) {
  const result = new Map();
  const ordered = [...rows].sort((left, right) => String(left.start_time).localeCompare(String(right.start_time)) || String(left.id).localeCompare(String(right.id)));
  for (const row of ordered) {
    const start = rowMinute(row.start_time), end = rowMinute(row.end_time);
    const overlaps = start !== null && end !== null && operational(row) && ordered.some((other) => {
      if (other === row || !operational(other) || String(other.lesson_date) !== String(row.lesson_date) || String(other.provider_account_key ?? "") === String(row.provider_account_key ?? "")) return false;
      const otherStart = rowMinute(other.start_time), otherEnd = rowMinute(other.end_time);
      return otherStart !== null && otherEnd !== null && start < otherEnd && end > otherStart;
    });
    const account = String(row.provider_account_key ?? "");
    result.set(String(row.id), overlaps
      ? account === "ZOOM_ACCOUNT_2" ? { left: "calc(50% + 2px)", width: "calc(50% - 6px)", lane: 2 } : { left: 4, width: "calc(50% - 6px)", lane: 1 }
      : { left: 4, width: "calc(100% - 8px)", lane: 0 });
  }
  return result;
}
