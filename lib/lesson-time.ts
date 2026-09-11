const MALAYSIA_OFFSET = "+08:00";

export function timeMinutes(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

export function addIsoDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function malaysiaLessonWindow(lessonDate: string, startTime: string, endTime: string) {
  const crossesMidnight = timeMinutes(endTime) < timeMinutes(startTime);
  const endDate = crossesMidnight ? addIsoDays(lessonDate, 1) : lessonDate;
  return {
    start: new Date(`${lessonDate}T${startTime}:00${MALAYSIA_OFFSET}`),
    end: new Date(`${endDate}T${endTime}:00${MALAYSIA_OFFSET}`),
    crossesMidnight,
  };
}

export function malaysiaLessonTiming(lessonDate: string, startTime: string, endTime: string, now = Date.now()) {
  const window = malaysiaLessonWindow(lessonDate, startTime, endTime);
  const start = window.start.getTime();
  const end = window.end.getTime();
  return {
    ...window,
    before: now < start,
    active: now >= start && now < end,
    ended: now >= end,
  };
}
