export const DEFAULT_TIMETABLE_START = 8 * 60;
export const DEFAULT_TIMETABLE_END = 18 * 60;

export function timetableMinutes(value) {
  const [hours, minutes] = String(value).slice(0, 5).split(":").map(Number);
  return hours * 60 + minutes;
}

/** Browser and PDF visible range: one-hour context, rounded to whole hours. */
export function timetableVisibleRange(lessons) {
  if (!lessons.length) return { start: DEFAULT_TIMETABLE_START, end: DEFAULT_TIMETABLE_END };
  const earliest = Math.min(...lessons.map((lesson) => timetableMinutes(lesson.startTime)));
  const latest = Math.max(...lessons.map((lesson) => timetableMinutes(lesson.endTime)));
  return {
    start: Math.max(0, Math.floor((earliest - 60) / 60) * 60),
    end: Math.min(24 * 60, Math.ceil((latest + 60) / 60) * 60),
  };
}

/** Shared minute-proportional coordinate used by browser percentages and PDF points. */
export function timetableIntervalGeometry(startTime, endTime, rangeStart, rangeEnd) {
  const duration = Math.max(60, rangeEnd - rangeStart);
  const start = Math.min(rangeEnd, Math.max(rangeStart, timetableMinutes(startTime)));
  const end = Math.min(rangeEnd, Math.max(start, timetableMinutes(endTime)));
  return { offset: (start - rangeStart) / duration, span: (end - start) / duration };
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
