export const DEFAULT_TIMETABLE_START = 6 * 60;
export const DEFAULT_TIMETABLE_END = 24 * 60;

export function timetableMinutes(value) {
  const [hours, minutes] = String(value).slice(0, 5).split(":").map(Number);
  return hours * 60 + minutes;
}

/** Standard 6 AM day, expanded to the actual hour when accepted lessons start earlier. */
export function timetableVisibleRange(lessons = []) {
  const validStarts = lessons.map((lesson) => timetableMinutes(lesson.startTime)).filter(Number.isFinite);
  const earliest = validStarts.length ? Math.min(...validStarts) : DEFAULT_TIMETABLE_START;
  return { start: Math.min(DEFAULT_TIMETABLE_START, Math.floor(earliest / 60) * 60), end: DEFAULT_TIMETABLE_END };
}

/** Shared minute-proportional coordinate used by browser percentages and PDF points. */
export function timetableIntervalGeometry(startTime, endTime, rangeStart, rangeEnd) {
  const duration = Math.max(60, rangeEnd - rangeStart);
  const start = Math.min(rangeEnd, Math.max(rangeStart, timetableMinutes(startTime)));
  const end = Math.min(rangeEnd, Math.max(start, timetableMinutes(endTime)));
  return { offset: (start - rangeStart) / duration, span: (end - start) / duration };
}

/** One column definition used by both the date header and timetable body. */
export function timetableGridTemplate(timeColumnWidth, dayColumnWidth, dayCount = 7) {
  return `${timeColumnWidth}px repeat(${dayCount}, ${dayColumnWidth}px)`;
}

/** Pixel geometry relative to the 6 AM grid origin; sticky UI is deliberately absent. */
export function timetableIntervalPixels(startTime, endTime, rangeStart, rangeEnd, gridHeight) {
  const geometry = timetableIntervalGeometry(startTime, endTime, rangeStart, rangeEnd);
  return { offset: geometry.offset * gridHeight, span: geometry.span * gridHeight };
}

/** The date row sticks immediately after exactly one measured toolbar border box. */
export function timetableDateHeaderOffset(toolbarHeight) {
  return Math.max(0, Math.ceil(Number(toolbarHeight) || 0));
}

/** Stable interval partitioning shared by browser and PDF day rows. */
export function positionTimetableIntervals(lessons) {
  const ordered = [...lessons].sort((a, b) =>
    timetableMinutes(a.startTime) - timetableMinutes(b.startTime)
    || timetableMinutes(a.endTime) - timetableMinutes(b.endTime)
    || String(a.key).localeCompare(String(b.key))
  );
  const laneEnds = [];
  const positioned = ordered.map((lesson) => {
    const start = timetableMinutes(lesson.startTime);
    let lane = laneEnds.findIndex((end) => end <= start);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = timetableMinutes(lesson.endTime);
    return { ...lesson, lane };
  });
  const laneCount = Math.max(1, laneEnds.length);
  return positioned.map((lesson) => ({ ...lesson, laneCount }));
}
