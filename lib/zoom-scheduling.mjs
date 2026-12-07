export const ZOOM_BOOKING_STATUSES = ["PENDING", "BOOKED", "REJECTED", "CANCELLED"];
export const ZOOM_LESSON_TYPES = ["REPLACEMENT", "EXTRA"];

// Compare Malaysia wall-clock values, including seconds returned by the database.
// String ordering incorrectly treats 18:00:00 as later than the same boundary 18:00.
function wallClockSeconds(value) {
  const match = String(value ?? "").match(/^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/);
  if (!match) throw new Error("Invalid Zoom schedule time.");
  const [, hour, minute, second = "0"] = match;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) >= 60) throw new Error("Invalid Zoom schedule time.");
  return Number(hour) * 3600 + Number(minute) * 60 + Number(second);
}

export function intervalsOverlap(existingStart, existingEnd, newStart, newEnd) {
  const [start, end, candidateStart, candidateEnd] = [existingStart, existingEnd, newStart, newEnd].map(wallClockSeconds);
  return start < candidateEnd && candidateStart < end;
}

// Database `time` values reach the browser as "HH:MM:SS" (PostgreSQL), and a time
// input keeps that value untouched. Booking input is minute precision, so a
// whole-minute "HH:MM:00" is the same instant as "HH:MM". Any other value
// (real seconds, blank, malformed) is returned unchanged for validation to reject.
export function normalizeZoomWallClock(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^(\d{2}:\d{2}):00(?:\.0+)?$/);
  return match ? match[1] : text;
}

export function validateZoomBookingInput(input) {
  if (!ZOOM_LESSON_TYPES.includes(input.type)) throw new Error("Type must be Replacement or Extra Lesson.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.lessonDate)) throw new Error("Select a valid Date.");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.endTime)) throw new Error("Select valid Start and End Times.");
  if (input.startTime >= input.endTime) throw new Error("End Time must be later than Start Time.");
}

export function capacityConflict(items, candidate, capacity = 1, excludedBookingId = "") {
  const occupied = items.filter((item) => (!excludedBookingId || String(item.bookingId ?? "") !== excludedBookingId)
    && item.date === candidate.date
    && item.active !== false
    && intervalsOverlap(item.start, item.end, candidate.start, candidate.end));
  return occupied.length >= Math.max(1, Number(capacity) || 1) ? occupied : [];
}
