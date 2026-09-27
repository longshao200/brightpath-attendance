/** Geometry shared by the timetable PDF renderer and its regression fixtures. */
export const PDF_LAYOUT = Object.freeze({
  pageWidth: 842, pageHeight: 595, pageMargin: 22, dayWidth: 58,
  contentTop: 478, contentBottom: 28, hourHeaderHeight: 38,
  emptyRowHeight: 27, baseRowHeight: 49, laneHeight: 45, rowPadding: 3,
});

const minutes = (value) => {
  const [hours, mins] = String(value).slice(0, 5).split(":").map(Number);
  return hours * 60 + mins;
};
const addDays = (date, amount) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
};
const finiteClamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : minimum));

export function authoritativeSubject(value) {
  const subject = typeof value === "string" ? value.trim() : "";
  return subject && !["undefined", "null", "unknown", "??"].includes(subject.toLowerCase()) ? subject : "Subject not set";
}

/** Uses actual lesson intervals for lanes; minimum display widths never affect time geometry. */
export function buildPdfDays(lessons, weekStart, rangeStart, rangeEnd, timelineLeft, timelineWidth) {
  const duration = Math.max(60, rangeEnd - rangeStart);
  return Array.from({ length: 7 }, (_, index) => {
    const date = addDays(weekStart, index);
    const rows = lessons.filter((lesson) => lesson.date === date).sort((a, b) => minutes(a.startTime) - minutes(b.startTime));
    const laneEnds = [];
    const blocks = rows.map((lesson) => {
      const lessonStart = finiteClamp(minutes(lesson.startTime), rangeStart, rangeEnd);
      const lessonEnd = finiteClamp(minutes(lesson.endTime), lessonStart, rangeEnd);
      let lane = laneEnds.findIndex((end) => end <= lessonStart);
      if (lane < 0) lane = laneEnds.length;
      laneEnds[lane] = lessonEnd;
      const left = timelineLeft + ((lessonStart - rangeStart) / duration) * timelineWidth;
      const right = timelineLeft + ((lessonEnd - rangeStart) / duration) * timelineWidth;
      return { ...lesson, subject: authoritativeSubject(lesson.subject), lane, left, width: Math.max(0, right - left) };
    });
    const laneCount = Math.max(1, laneEnds.length);
    return { index, date, laneCount, blocks, height: blocks.length ? Math.max(PDF_LAYOUT.baseRowHeight, laneCount * PDF_LAYOUT.laneHeight + PDF_LAYOUT.rowPadding * 2) : PDF_LAYOUT.emptyRowHeight };
  });
}

/** Finds the fewest day-based pages, then chooses the most balanced valid split. */
export function paginatePdfDays(days, availableHeight) {
  const total = days.reduce((sum, day) => sum + day.height, 0);
  if (total <= availableHeight) return [days];
  const pages = [];
  let cursor = 0;
  while (cursor < days.length) {
    let bestEnd = cursor + 1;
    let used = days[cursor].height;
    while (bestEnd < days.length && used + days[bestEnd].height <= availableHeight) {
      used += days[bestEnd].height;
      bestEnd++;
    }
    pages.push(days.slice(cursor, bestEnd));
    cursor = bestEnd;
  }
  if (pages.length === 2) {
    let bestSplit = pages[0].length, bestDifference = Infinity;
    for (let split = 1; split < days.length; split++) {
      const first = days.slice(0, split).reduce((sum, day) => sum + day.height, 0);
      const second = total - first;
      if (first <= availableHeight && second <= availableHeight && Math.abs(first - second) < bestDifference) {
        bestDifference = Math.abs(first - second); bestSplit = split;
      }
    }
    return [days.slice(0, bestSplit), days.slice(bestSplit)];
  }
  return pages;
}

export function pdfVisibleRange(lessons) {
  if (!lessons.length) return { start: 8 * 60, end: 18 * 60 };
  const earliest = Math.min(...lessons.map((lesson) => minutes(lesson.startTime)));
  const latest = Math.max(...lessons.map((lesson) => minutes(lesson.endTime)));
  const start = finiteClamp(Math.floor(earliest / 60) * 60, 0, 23 * 60);
  return { start, end: finiteClamp(Math.max(start + 60, Math.ceil(latest / 60) * 60), 60, 24 * 60) };
}
